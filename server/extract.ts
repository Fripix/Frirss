import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { parseHTML } from 'linkedom';
import { Readability } from '@mozilla/readability';
import { jsonTooDeep } from './jsonDepth.js';
import { closeHeadings, markupTooComplex, type MisclosedHeading } from './markupBounds.js';
import { lowercaseAttributeNames } from './attributeNames.js';
import { languageTag } from './languageTag.js';

export interface ExtractedArticle {
  title: string;
  content: string;
  excerpt: string;
  byline: string;
  siteName: string;
  length: number;
  /**
   * La langue que la page déclare (`<html lang>`, lue par Readability),
   * étiquette BCP 47 vérifiée (`languageTag`). Absente quand la page n'en
   * déclare pas de valable : rien n'est deviné. N'entre ni dans le HTML ni
   * dans le texte extraits.
   */
  lang?: string;
}

/**
 * Nombre d'extractions qu'on accepte d'avoir en cours ou en attente — donc,
 * depuis la 1.9.0, le nombre maximal de workers d'analyse vivants à la fois.
 *
 * `parseHTML` + `Readability` sont **entièrement synchrones**, et leur coût
 * n'est PAS borné par la taille de la page : il croît comme le CUBE de la
 * profondeur d'imbrication (M-01, campagne 1.9.0). Mesuré avec les modules de
 * ce dépôt : une page plate de 2 Mo coûte ~0,3 s, mais 1000 `<div>` imbriqués
 * (23 Ko) en coûtaient 17,8 s, 2000 (46 Ko) 158 s, et 5000 laissaient Node à
 * 100 % plus de quatre minutes. Quand cette analyse tournait sur la boucle
 * principale, c'était autant de temps où l'instance entière — `/api/health`,
 * le proxy de tous les comptes — ne répondait plus.
 *
 * D'où les deux couches qui l'entourent désormais :
 * - un **refus rapide** juste après l'analyse HTML, avant toute passe
 *   Readability (`EXTRACT_MAX_DEPTH`, `EXTRACT_MAX_ELEMENTS`) ;
 * - l'analyse elle-même dans un **`worker_thread`**, arrêté au bout de
 *   `EXTRACT_WORKER_TIMEOUT_MS` (`extractInWorker`). La boucle principale reste
 *   libre pendant tout ce temps.
 *
 * Ce que compte `pending` : les requêtes ARRIVÉES à l'analyse et pas encore
 * reparties — le compteur est pris à l'entrée, tenu pendant l'attente du tour
 * ET pendant le travail du worker, et rendu dans un `finally`. Il borne donc à
 * la fois la file et le nombre de workers (et leur mémoire) : au plus cinq
 * analyses à la fois, chacune bornée à 10 s.
 *
 * Au-delà, la requête est REFUSÉE plutôt que mise en attente (503 portant
 * `busy`) : un échec passager, que le client ne retient pas — « Réessayer »
 * reste possible, le passage suivant reprend l'article — quand une file sans
 * borne coûterait la mémoire du serveur et la patience du lecteur. Le client
 * ne se replie PAS sur son propre extracteur : il referait dans l'onglet
 * l'analyse refusée ici, sans borne de durée — 14 s de gel sur une page lente
 * (N-2, vérification 1.9.0).
 *
 * Une part par compte (campagnes 1.11.5-r2 et r3) : un compte tient au plus
 * `EXTRACT_MAX_PENDING_PER_ACCOUNT` places, TROIS, deux de moins que la file,
 * et la dernière place libre ne va qu'à un compte qui n'en tient aucune (un
 * compte qui en tient déjà une n'en prend une autre que s'il en reste au
 * moins une libre après lui). Cinq requêtes d'un même compte, relancées dès
 * leur retour, tenaient toute la file (0 article sur 45 pour les autres) ;
 * puis deux comptes à quatre places la tenaient encore (4 + 1, 0 article sur
 * 44). Avec trois places par compte, deux comptes en tiennent au plus quatre
 * dans tout ordre (3 + 1 : le second ne prend pas la dernière), et la
 * cinquième reste au premier compte sans place. Un compte seul passe de
 * cinq (1.11.4) à trois analyses à la fois : ses boucles de préparation en lancent
 * une à la fois, seul un lecteur qui ouvre beaucoup d'articles complets en
 * même temps attend un peu plus. Trois comptes et plus peuvent encore remplir
 * la file (3 + 1 + 1) : c'est la file partagée.
 */
export const EXTRACT_MAX_PENDING = 5;

/** Places de la file qu'un même compte peut tenir à la fois. */
export const EXTRACT_MAX_PENDING_PER_ACCOUNT = EXTRACT_MAX_PENDING - 2;

/** La file d'extraction est pleine — échec passager, sans repli du client. */
export class ExtractorBusyError extends Error {}

let pending = 0;
/** Places tenues par compte (absent : aucune). */
const pendingByAccount = new Map<string, number>();
/** Fin de file : chaque analyse s'accroche à la précédente. */
let tail: Promise<unknown> = Promise.resolve();

/** Extractions en cours ou en attente — pour les tests et le diagnostic. */
export function extractPending(): number {
  return pending;
}

/**
 * Exécute `run` (l'analyse, synchrone ou confiée à un worker) à son tour de
 * file, pour `account` (sa part de la file) quand il est nommé.
 *
 * La file n'entoure QUE l'analyse : la tenir pendant la récupération réseau de
 * la page rendrait le débit de l'instance égal à celui du site le plus lent.
 *
 * `setImmediate` entre deux départs, et pas un simple `await` : une promesse
 * déjà réglée ne rend la main qu'aux micro-tâches, donc enchaînerait N
 * immobilisations sans que la boucle traite la moindre entrée-sortie — ce qui
 * reste vrai pour un `run` synchrone.
 *
 * `return await` et pas `return` : avec un `run` asynchrone (le worker), un
 * simple `return` exécuterait le `finally` AVANT la fin du travail, et
 * `pending` ne compterait plus les workers vivants.
 */
export async function withExtractSlot<T>(run: () => T | Promise<T>, account?: string): Promise<T> {
  if (pending >= EXTRACT_MAX_PENDING) throw new ExtractorBusyError();
  const held = account === undefined ? 0 : pendingByAccount.get(account) ?? 0;
  if (held >= EXTRACT_MAX_PENDING_PER_ACCOUNT) throw new ExtractorBusyError();
  // La dernière place libre : seulement pour un compte qui n'en tient aucune.
  if (held > 0 && pending >= EXTRACT_MAX_PENDING - 1) throw new ExtractorBusyError();
  pending++;
  if (account !== undefined) pendingByAccount.set(account, held + 1);
  const turn = tail.then(() => new Promise<void>((resolve) => setImmediate(resolve)));
  // La file avance même si un tour échoue : sans ce `catch`, une seule analyse
  // en erreur laisserait une promesse rejetée en fin de file et bloquerait
  // toutes les suivantes.
  tail = turn.catch(() => {});
  try {
    await turn;
    return await run();
  } finally {
    pending--;
    if (account !== undefined) {
      const left = (pendingByAccount.get(account) ?? 1) - 1;
      if (left > 0) pendingByAccount.set(account, left);
      else pendingByAccount.delete(account);
    }
  }
}

// ── Refus rapide d'une page trop complexe (M-01) ─────────────────────
// Deux mesures, aux mêmes seuils :
// - sur le TEXTE, AVANT `parseHTML` (`markupTooComplex`, `markupBounds.ts`) :
//   un balayage linéaire qui estime la pile de htmlparser2. C'est le vrai
//   refus rapide. L'analyse HTML n'est PAS bon marché sur une page piégée :
//   linkedom est quadratique en profondeur (50 000 `<div>` imbriqués coûtaient
//   1,2 s, 390 000 `<div>` jamais fermés 42 s, avant que l'arbre ne soit
//   mesuré — relecture 1.9.0) ; le balayage, lui, coûte ~4 ms pour 2 Mo ;
// - sur l'ARBRE, juste après `parseHTML` (`assertTreeBounded`) : un filet,
//   si l'estimation du texte et l'arbre réel venaient à diverger. Son coût
//   est celui d'un parcours de l'arbre, une fois celui-ci construit.
// Sur le corpus réel (275 pages), l'estimation et l'arbre coïncident exactement.
//
// Calibrage (2026-11-06, 38 pages réelles du corpus de la campagne — Ars,
// CERT-FR, Cloudflare, go.dev, Krebs, Next, Numerama, Schneier, The Verge… —
// plus deux longues pages Wikipédia de 2 et 3 Mo) : profondeur maximale
// relevée 34, éléments 21 828. Les seuils laissent donc une marge de 7× sur la
// profondeur et de près de 3× sur le nombre d'éléments.
//
// Coût AU seuil, sur une page faite pour coûter : 256 niveaux seuls ≈ 0,17 s ;
// 60 000 éléments à 16 niveaux ≈ 0,9 s. Sous les seuils, une page à la fois
// large ET profonde peut encore coûter plusieurs secondes (40 chaînes de
// 200 niveaux ≈ 2 s) : celle-là est bornée par le délai du worker, pas ici.

/** Profondeur d'imbrication maximale acceptée (`<html>` compte pour 1). */
export const EXTRACT_MAX_DEPTH = 256;

/** Nombre d'éléments maximal accepté. */
export const EXTRACT_MAX_ELEMENTS = 60_000;

/**
 * La page est refusée pour sa complexité : imbrication (`depth`), nombre
 * d'éléments (`elements`) ou mémoire du worker épuisée (`memory`). Échec
 * DÉFINITIF : la route le dit, le serveur le garde quelques minutes, et le
 * client ne se replie pas sur son propre extracteur.
 */
export class PageTooComplexError extends Error {
  constructor(readonly reason: 'depth' | 'elements' | 'memory') {
    super(`Page too complex (${reason})`);
    this.name = 'PageTooComplexError';
  }
}

/**
 * L'analyse a dépassé `EXTRACT_WORKER_TIMEOUT_MS`. PAS un refus pour
 * complexité (relecture 1.9.0) : un serveur chargé — cinq analyses à la fois,
 * une machine lente — peut dépasser le délai sur une page ordinaire. Ni gardé
 * par le serveur, ni retenu par le client, qui peut réessayer ; mais le client
 * ne se replie pas sur son propre extracteur, qui paierait la même analyse
 * dans l'onglet.
 */
export class ExtractTimeoutError extends Error {
  constructor() {
    super('Extraction timed out');
    this.name = 'ExtractTimeoutError';
  }
}

/**
 * Le worker est mort sans rendre de réponse : sorti de lui-même (« extract
 * worker exited ») ou tombé sur une erreur hors de l'analyse (autre que la
 * mémoire épuisée, qui est un refus pour complexité). Rendu jusqu'ici comme le
 * 502 nu d'un site injoignable, il renvoyait le client sur son propre
 * extracteur, qui refaisait l'analyse dans l'onglet sans borne de durée.
 * Échec PASSAGER, qui se dit (`crashed`) : ni gardé par le serveur, ni retenu
 * par le client, « Réessayer » possible, et pas de repli.
 */
export class ExtractWorkerCrashedError extends Error {
  constructor(readonly detail: string) {
    super(`Extract worker crashed (${detail})`);
    this.name = 'ExtractWorkerCrashedError';
  }
}

type ParsedDocument = ReturnType<typeof parseHTML>['document'];

/**
 * `parseHTML`, puis les noms d'attributs en minuscules, comme les lit le
 * navigateur : linkedom garde le `srcSet` de React, que Readability et nos
 * règles, qui lisent `srcset`, manquaient (REG-343, `attributeNames.ts`).
 */
function parsePage(html: string): ReturnType<typeof parseHTML> {
  const parsed = parseHTML(html);
  if (parsed.document.documentElement) lowercaseAttributeNames(parsed.document.documentElement as unknown as Element);
  return parsed;
}

/** Lève `PageTooComplexError` au premier seuil dépassé. Itératif : une pile
 *  d'appels récursive casserait (`RangeError`) bien avant les seuils. */
function assertTreeBounded(doc: ParsedDocument): void {
  const root = doc.documentElement as unknown as Element | null;
  if (!root) return;
  let elements = 0;
  const stack: Array<[Element, number]> = [[root, 1]];
  while (stack.length) {
    const [el, depth] = stack.pop()!;
    if (depth > EXTRACT_MAX_DEPTH) throw new PageTooComplexError('depth');
    if (++elements > EXTRACT_MAX_ELEMENTS) throw new PageTooComplexError('elements');
    for (let child = el.firstElementChild; child; child = child.nextElementSibling) stack.push([child, depth + 1]);
  }
}

// ── Un document entier pour Readability (C-03, quatrième round) ──────
// Un navigateur construit toujours `<html>`, `<head>` et `<body>`, et range
// dans le `<body>` tout contenu, même écrit hors de lui. linkedom construit
// l'arbre tel qu'il est écrit : une page vide ou de texte seul n'a pas de
// racine, et `document.head` levait une TypeError ; une page dont le contenu
// n'est pas sous un `<body>` (SVG seul, fragment, `<div>` après `</html>`,
// balises facultatives omises, `<head>` ouvert et jamais fermé — RX-01 :
// linkedom y laisse tout le contenu) en faisait lever une dans Readability, qui
// remonte de son candidat jusqu'au `<body>` et tombait sur le document. La
// route rendait un 502 nu, et le client se repliait sur son propre
// extracteur — qui, lui, lisait la page.
//
// Le document est donc complété comme le ferait le navigateur, et seulement
// quand il le faut : une page ordinaire (un seul élément racine, `<html>`, qui
// a son `<body>`) n'est pas touchée. Sans aucun élément, il n'y a rien à lire :
// `extractArticle` rend `null` (422 « Not extractable »).

/** Ce qu'un navigateur range dans `<head>` tant que le corps n'a pas commencé. */
const HEAD_ONLY = new Set(['title', 'meta', 'link', 'base', 'style']);
/** Ce qui reste aussi dans un `<head>` écrit, quand le navigateur le lit (RX-01). */
const IN_HEAD_TOO = new Set(['script', 'noscript', 'template']);

/** Complète `doc` en `<html>` + `<head>` + `<body>` ; `false` s'il n'a aucun élément. */
function wholeDocument(doc: ParsedDocument): boolean {
  const top = Array.from(doc.childNodes as unknown as ArrayLike<Node>);
  const roots = top.filter((node) => node.nodeType === 1) as Element[];
  if (!roots.length) return false;
  const childOf = (parent: Element, tag: string) => Array.from(parent.children).find((child) => child.tagName === tag) ?? null;
  let html = roots.find((root) => root.tagName === 'HTML') ?? null;
  if (roots.length === 1 && html && isOrdinary(html)) return true;

  const make = (tag: string) => doc.createElement(tag) as unknown as Element;
  if (!html) {
    html = make('html');
    (doc as unknown as Element).append(html);
  }
  let head = childOf(html, 'HEAD');
  if (!head) {
    head = make('head');
    html.prepend(head);
  }
  // Ce qui est écrit avant `<html>` ouvre la page ; ce qui suit `</html>` la
  // ferme.
  const opening: Node[] = [];
  const closing: Node[] = [];
  let afterHtml = false;
  for (const node of top) {
    if (node === html) afterHtml = true;
    else if (node.nodeType !== 10) (afterHtml ? closing : opening).push(node);
  }
  // Un `<head>` jamais fermé garde le contenu chez linkedom (RX-01) ; le
  // navigateur le ferme au premier élément qui n'y a pas sa place.
  // Jamais en arguments (`push(...)`, `prepend(...)`, `append(...)`) :
  // quelques centaines de milliers de nœuds dépassent la pile (RZ-06).
  for (const node of spilledFromHead(head)) opening.push(node);
  // Dans `<html>`, hors de `<head>` et `<body>` : ce qui précède `<body>` ouvre
  // la page, ce qui le suit la ferme ; sans `<body>`, tout l'ouvre.
  let body = childOf(html, 'BODY');
  const afterBody: Node[] = [];
  let pastBody = false;
  for (const node of Array.from(html.childNodes)) {
    if (node === head) continue;
    if (node === body) pastBody = true;
    else (pastBody ? afterBody : opening).push(node);
  }
  const tail = afterBody.concat(closing);
  if (!body) {
    body = make('body');
    html.append(body);
  }
  // Avant tout contenu, `title`, `meta`… vont dans `<head>` ; le reste, dans
  // l'ordre, en tête du `<body>`.
  const content: Node[] = [];
  for (const node of opening) {
    if (!content.length && headOnly(node)) head.append(node);
    else content.push(node);
  }
  const first = body.firstChild;
  for (const node of unwrapSections(content)) body.insertBefore(node, first);
  for (const node of unwrapSections(tail)) body.append(node);
  return true;
}

/** Une page ordinaire : `<html>` ne porte que `<head>`, `<body>`, des blancs et des commentaires, et rien ne déborde de `<head>`. */
function isOrdinary(html: Element): boolean {
  let body = false;
  for (let node = html.firstChild; node; node = node.nextSibling) {
    const tag = node.nodeType === 1 ? (node as Element).tagName : '';
    if (tag === 'BODY') body = true;
    else if (tag === 'HEAD') { if (spilledFromHead(node as Element).length) return false; }
    else if (!headOnly(node) || node.nodeType === 1) return false;
  }
  return body;
}

/**
 * Ce que linkedom laisse dans un `<head>` jamais fermé (RX-01) : tout, à
 * partir du premier nœud qui n'y a pas sa place — sauf `<title>`, que linkedom
 * ne cherche que dans `<head>` (le navigateur le trouve partout).
 */
function spilledFromHead(head: Element): Node[] {
  const spilled: Node[] = [];
  for (let node = head.firstChild; node; node = node.nextSibling) {
    if (!spilled.length && (headOnly(node) || (node.nodeType === 1 && IN_HEAD_TOO.has((node as Element).tagName.toLowerCase())))) continue;
    if (node.nodeType === 1 && (node as Element).tagName === 'TITLE') continue;
    spilled.push(node);
  }
  return spilled;
}

/** Un second `<html>`, `<head>` ou `<body>` égaré n'est pas imbriqué : il disparaît, son contenu reste à sa place. */
function unwrapSections(nodes: Node[]): Node[] {
  return nodes.flatMap((node) => {
    if (node.nodeType !== 1 || !['HTML', 'HEAD', 'BODY'].includes((node as Element).tagName)) return [node];
    const children = Array.from(node.childNodes);
    (node as Element).remove();
    return children;
  });
}

/** Un nœud qui ne commence pas le corps de la page : `title`, `meta`…, un blanc, un commentaire. */
function headOnly(node: Node): boolean {
  if (node.nodeType === 1) return HEAD_ONLY.has((node as Element).tagName.toLowerCase());
  return node.nodeType === 8 || (node.nodeType === 3 && !(node.textContent || '').trim());
}

// ── L'analyse dans un worker (M-01) ──────────────────────────────────

/**
 * Délai accordé à une analyse. Une vraie page de 2 Mo s'analyse en moins d'une
 * seconde (0,57 s pour la plus lourde du corpus) ; au-delà de 10 s, c'est le
 * plus souvent un piège — mais pas forcément : un serveur chargé peut le
 * dépasser sur une page ordinaire, d'où `ExtractTimeoutError`, un échec qui
 * n'est pas gardé. Le client abandonne de toute façon à 20 s.
 */
export const EXTRACT_WORKER_TIMEOUT_MS = 10_000;

/**
 * Plafond de tas d'un worker. Une page de 2 Mo n'en demande que quelques
 * dizaines de Mo ; le plafond empêche cinq workers piégés d'épuiser la mémoire
 * du processus qui sert toute l'instance.
 */
const WORKER_MAX_OLD_GENERATION_MB = 256;

/**
 * Le fichier du worker, et comment le lancer. En production (`server-dist/`,
 * image Docker), le `.js` compilé par `tsc` est à côté de ce module. En
 * développement (`tsx`) et sous vitest, seul le source `.ts` existe : il est
 * lancé avec le chargeur de `tsx` (`--import tsx`), qui résout aussi les
 * imports `.js` → `.ts` du worker.
 */
let entryCache: { url: URL; execArgv: string[] | undefined } | undefined;
function workerEntry(): { url: URL; execArgv: string[] | undefined } {
  if (entryCache) return entryCache;
  const compiled = new URL('./extractWorker.js', import.meta.url);
  entryCache = existsSync(fileURLToPath(compiled))
    ? { url: compiled, execArgv: undefined }
    : { url: new URL('./extractWorker.ts', import.meta.url), execArgv: ['--import', 'tsx'] };
  return entryCache;
}

/** Ce que le worker renvoie — le seul format qui traverse la frontière. */
export type WorkerReply =
  | { ok: true; article: ExtractedArticle | null }
  | { ok: false; tooComplex?: PageTooComplexError['reason']; message: string };

/**
 * `extractArticle` dans un `worker_thread`, arrêté au bout de `timeoutMs`.
 *
 * La boucle principale ne fait qu'attendre un message : un piège qui coûterait
 * des minutes n'immobilise plus que son worker, et ce worker est terminé
 * (`terminate()` interrompt aussi une boucle JavaScript synchrone) à
 * l'échéance. Un dépassement est rendu comme `ExtractTimeoutError` ; un worker
 * mort sans réponse, comme `ExtractWorkerCrashedError`.
 *
 * Un worker par analyse, pas de réserve : démarrer un worker coûte quelques
 * dizaines de millisecondes, négligeables devant la récupération de la page,
 * et un worker terminé à l'échéance ne laisse ainsi rien derrière lui.
 */
export function extractInWorker(url: string, html: string, timeoutMs = EXTRACT_WORKER_TIMEOUT_MS): Promise<ExtractedArticle | null> {
  const entry = workerEntry();
  return new Promise((resolve, reject) => {
    const worker = new Worker(entry.url, {
      workerData: { url, html },
      execArgv: entry.execArgv,
      resourceLimits: { maxOldGenerationSizeMb: WORKER_MAX_OLD_GENERATION_MB },
    });
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
      // Le résultat est en main : le worker n'a plus rien à faire.
      void worker.terminate();
    };
    const timer = setTimeout(() => settle(() => reject(new ExtractTimeoutError())), timeoutMs);
    worker.once('message', (reply: WorkerReply) => settle(() => {
      if (reply.ok) resolve(reply.article);
      else if (reply.tooComplex) reject(new PageTooComplexError(reply.tooComplex));
      else reject(new Error(reply.message));
    }));
    // Mort sans réponse : un plantage, pas un refus de la page — sauf la
    // mémoire épuisée, que la page a provoquée (`tooComplex`).
    worker.once('error', (err: Error & { code?: string }) => settle(() => {
      reject(err.code === 'ERR_WORKER_OUT_OF_MEMORY' ? new PageTooComplexError('memory')
        : new ExtractWorkerCrashedError(err.code || err.name || 'error'));
    }));
    worker.once('exit', (code) => settle(() => reject(new ExtractWorkerCrashedError(`exit ${code}`))));
  });
}

/**
 * Seuil de Readability : le nombre de caractères qu'une passe doit trouver
 * pour être acceptée. En deçà, Readability refait une passe en écartant moins
 * (candidats « improbables » gardés, poids des classes ignoré…), puis rend la
 * plus longue. Ce n'est donc jamais un refus : un seuil plus haut ne rend
 * aucune page « non extractible », il empêche de se contenter trop tôt.
 *
 * 500 est la valeur par défaut de Readability. FriRSS posait 50, depuis le
 * premier commit et sans raison écrite : sur la nouvelle mise en page du
 * CERT-FR, la première passe écartait le corps et gardait la seule section
 * « Solutions » — 135 caractères au lieu de 2 800, perte silencieuse (L-04).
 * Même valeur que le repli du navigateur (`src/utils/extractContent.ts`).
 */
export const READABILITY_CHAR_THRESHOLD = 500;

/**
 * Extrait le corps lisible d'une page. **Le HTML rendu est BRUT — il n'est PAS
 * assaini.** `onclick`, `onerror` et le reste survivent tels quels.
 *
 * L'assainissement se fait chez le client, à la réception (`sanitizeExtracted()`),
 * comme pour sa propre extraction. Afficher ce contenu sans passer par là est
 * une faille XSS, pas un raccourci.
 *
 * Décision du 2026-09-04, à ne pas « corriger » de bonne foi : assainir ici a
 * été tenté et abandonné parce que `createDOMPurify` sur la fenêtre de
 * `linkedom` ne filtre **rien** — il lui manque `NodeFilter`, DOMPurify bascule
 * silencieusement en mode « environnement non supporté » et rend son entrée
 * telle quelle, sans lever d'erreur. Le filet existait, y croire suffisait à
 * supprimer le vrai. Quiconque veut réintroduire un assainissement serveur doit
 * d'abord **prouver qu'il filtre** (un test qui injecte un `onerror` et le voit
 * disparaître), avant de toucher au client.
 *
 * `null` quand Readability ne trouve pas d'article, ou que la page n'a aucun
 * élément (vide, texte seul) : l'appelant le dit plutôt que de renvoyer un
 * corps vide.
 *
 * Lève `PageTooComplexError` quand la page dépasse `EXTRACT_MAX_DEPTH` ou
 * `EXTRACT_MAX_ELEMENTS` — vérifié sur le texte avant l'analyse HTML, puis sur
 * l'arbre avant toute passe Readability (M-01).
 * Synchrone : la route ne l'appelle qu'à travers `extractInWorker`.
 */
export function extractArticle(url: string, html: string): ExtractedArticle | null {
  const strict = strictPass(url, html);
  if (!strict) return null;
  // La garde de non-perte (REG-229) : ce que le conteneur de l'article porte
  // et que Readability a laissé y est remis, à sa place. Elle ne fait jamais
  // échouer une extraction : en cas d'erreur, le résultat reste celui de
  // Readability.
  let article: ExtractedArticle;
  try {
    article = withNotes(withoutLoss(strict, parseFragment, url), strict.frame?.notes ?? [], parseFragment, url);
    article = withProductNames(article, strict.frame?.products ?? [], parseFragment, url);
  } catch {
    article = strict.article;
  }
  return onceEach(article, url);
}

/**
 * Le résultat sans ses doublons (`withoutRepeats`, REG-225, REG-226). Comme la
 * garde, ce dernier tri ne fait jamais échouer une extraction.
 */
/**
 * Les ancres de la page restent dans la page (campagne 1.12.0-r2). Readability
 * rend absolu un lien `#id` (le document lu n'a pas l'adresse de la page), et
 * le lecteur ouvrait la source dans un nouvel onglet en cliquant un
 * intertitre (JFrog Research, Node.js, GitHub, Tailscale) ou une entrée de
 * sommaire. Un lien vers `<page>#id` dont la cible (`id`, `a[name]`) est dans
 * le résultat redevient `#id` ; sans cible, il mène à la source à cette ancre
 * (`<page>#id`, absolu, comme avant). L'ancre d'un intertitre qui ne mène
 * qu'à lui-même est déroulée : son texte reste, le lien part, sa cible reste.
 * Un lien vers une autre page, ou une autre adresse de la même page, ne
 * change pas. Le volet fait défiler jusqu'à la cible (`inPageAnchor.ts`).
 */
function keepAnchorsInPage(root: Element, base: string): boolean {
  let page: URL;
  try {
    page = new URL(base);
  } catch {
    return false;
  }
  const links = Array.from(root.querySelectorAll('a[href*="#"]')) as Element[];
  if (!links.length) return false;
  const ids = new Set<string>();
  for (const el of Array.from(root.querySelectorAll('[id], a[name]')) as Element[]) {
    const id = el.getAttribute('id');
    if (id) ids.add(id);
    const name = el.tagName.toLowerCase() === 'a' ? el.getAttribute('name') : null;
    if (name) ids.add(name);
  }
  let changed = false;
  for (const link of links) {
    let target: URL;
    try {
      target = new URL((link.getAttribute('href') || '').trim(), page);
    } catch {
      continue;
    }
    if (target.hash.length < 2 || target.origin !== page.origin || target.pathname !== page.pathname || target.search !== page.search) continue;
    let id = target.hash.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // Une ancre mal codée se compare telle quelle.
    }
    // Sans cible dans le résultat, le lien mène à la source, à cette ancre.
    if (!ids.has(id)) {
      if (link.getAttribute('href') !== target.href) { link.setAttribute('href', target.href); changed = true; }
      continue;
    }
    const heading = link.closest('h1, h2, h3, h4, h5, h6');
    let itself = false;
    for (let up: Element | null = link; heading && up; up = up.parentElement) {
      if (up.getAttribute('id') === id || (up === link && up.getAttribute('name') === id)) { itself = true; break; }
      if (up === heading) break;
    }
    if (itself && heading) {
      // La cible que porte l'ancre (son `id`, son `name`) reste dans la page :
      // sur l'intertitre s'il n'en a pas, sinon dans un élément vide à sa
      // place. Home Assistant écrit `<h2>… <a name="x" href="#x"></a></h2>`,
      // et son sommaire perdait ses 47 cibles (relecture, campagne 1.12.0-r2).
      for (const carried of [link.getAttribute('id'), link.getAttribute('name')]) {
        if (!carried || heading.getAttribute('id') === carried) continue;
        if (!heading.hasAttribute('id')) {
          heading.setAttribute('id', carried);
        } else {
          const mark = link.ownerDocument!.createElement('span');
          mark.setAttribute('id', carried);
          link.parentNode!.insertBefore(mark, link);
        }
      }
      while (link.firstChild) link.parentNode!.insertBefore(link.firstChild, link);
      link.remove();
    } else {
      link.setAttribute('href', target.hash);
    }
    changed = true;
  }
  return changed;
}

function onceEach(article: ExtractedArticle, base: string): ExtractedArticle {
  try {
    const root = parseFragment(article.content);
    const repeated = withoutRepeats(root, base);
    // Les ancres internes, ensuite : une seule relecture du résultat (campagne 1.12.0-r2).
    const noticed = dropAdNotices(root);
    if (!keepAnchorsInPage(root, base) && !repeated && !noticed) return article;
    return { ...article, content: root.innerHTML, length: (root.textContent || '').length };
  } catch {
    return article;
  }
}

/** La passe nettoyée seule, bornes comprises, et le conteneur de l'article. */
function strictPass(url: string, html: string): Pass | null {
  // Le refus rapide d'abord, sur le texte : l'analyse HTML d'une page piégée
  // coûte déjà le carré de sa profondeur, Readability le cube.
  const misclosed: MisclosedHeading[] = [];
  const tooComplex = markupTooComplex(html, { maxDepth: EXTRACT_MAX_DEPTH, maxElements: EXTRACT_MAX_ELEMENTS }, misclosed);
  if (tooComplex) throw new PageTooComplexError(tooComplex);
  // `<h3>Partie</h2>` : le titre se ferme là, comme dans le navigateur.
  return extractWith(url, closeHeadings(html, misclosed));
}

/**
 * `extractArticle` sans la garde de non-perte — pour les tests, qui vérifient
 * que la garde ne touche pas aux pages où rien ne manque.
 */
export function extractWithoutGuard(url: string, html: string): ExtractedArticle | null {
  const strict = strictPass(url, html);
  return strict ? onceEach(strict.article, url) : null;
}

/**
 * La garde de non-perte appliquée à des morceaux donnés (tests de ses règles,
 * sans dépendre du choix de Readability) : `page` est la page, dont le
 * conteneur est lu comme par l'extraction (nettoyée, avant Readability),
 * `result` le résultat de Readability. Rend le contenu.
 */
export function guardForTests(input: { page: string; result: string; title?: string; base?: string }): { content: string } {
  const base = input.base ?? 'https://example.com/a';
  const { document } = parsePage(input.page);
  const page = document.documentElement as unknown as Element;
  resolveLazyImages(page);
  gradesAsText(page);
  keepCodeControlsAsText(page);
  keepProseButtons(page);
  decodeProtectedEmails(page);
  showHeadingAnchors(page);
  dropUnshownTexts(page);
  stripBoilerplate(page);
  joinSplitBody(page);
  const root = parseFragment(input.result);
  const pass: Pass = {
    article: { title: input.title ?? '', content: input.result, excerpt: '', byline: '', siteName: '', length: (root.textContent || '').length },
    textContent: root.textContent || '',
    frame: frameOf(document, base),
  };
  const noted = withNotes(withoutLoss(pass, parseFragment, base), pass.frame?.notes ?? [], parseFragment, base);
  return { content: withProductNames(noted, pass.frame?.products ?? [], parseFragment, base).content };
}

/** `withoutRepeats` sur un HTML donné (tests de ses règles) : le HTML rendu, inchangé si rien n'est répété. */
export function withoutRepeatsForTests(html: string, base = 'https://example.com/a', stats?: RepeatStats): string {
  const root = parseFragment(html);
  return withoutRepeats(root, base, stats) ? root.innerHTML : html;
}

/** Le corps d'un document neuf qui porte `html` — pour relire un résultat. */
function parseFragment(html: string): Element {
  const { document } = parsePage(`<!doctype html><html><head></head><body>${html}</body></html>`);
  return document.body as unknown as Element;
}

/**
 * Une passe d'extraction, et ce qu'elle a mesuré de la page avant Readability :
 * le conteneur de l'article (`frameOf`), pour la garde de non-perte.
 */
interface Pass { article: ExtractedArticle; textContent: string; frame: Frame | null }

function extractWith(url: string, html: string): Pass | null {
  const load = () => {
    const { document } = parsePage(html);
    // Rien à lire sans élément ; et Readability veut un document entier (C-03).
    if (!wholeDocument(document)) return null;
    // Une URL relative dans la page ne veut rien dire pour le navigateur, qui
    // reçoit le HTML sans savoir d'où il vient. `<base>` les résout ici.
    const base = document.createElement('base');
    base.setAttribute('href', url);
    document.head.prepend(base);
    // Images et médias paresseux, boutons d'agrandissement, avant toute passe (A1).
    resolveLazyImages(document.documentElement as unknown as Element);
    gradesAsText(document.documentElement as unknown as Element);
    // Les contrôles posés dans du code deviennent texte (REG-219).
    keepCodeControlsAsText(document.documentElement as unknown as Element);
    // Un mot de la phrase écrit dans un bouton se lit.
    keepProseButtons(document.documentElement as unknown as Element);
    // Les adresses e-mail protégées par Cloudflare se lisent en clair.
    decodeProtectedEmails(document.documentElement as unknown as Element);
    // Le texte d’un intertitre écrit dans son ancre `aria-hidden` se lit (campagne 1.12.0).
    showHeadingAnchors(document.documentElement as unknown as Element);
    // Ce que la page ne montre pas, et que Readability montrerait (campagne 1.12.0-r2).
    dropUnshownTexts(document.documentElement as unknown as Element);
    return document;
  };
  // Les blocs étrangers à l'article sortent avant toute passe (M-04).
  const clean = (doc: ParsedDocument) => {
    // `documentElement` et pas `body` : linkedom produit parfois DEUX `<body>`
    // (The Verge), et `document.body` désigne alors le premier, vide.
    if (doc.documentElement) {
      stripBoilerplate(doc.documentElement as unknown as Element);
      // Après le nettoyage : un bloc retiré ne compte plus dans un groupe.
      joinSplitBody(doc.documentElement as unknown as Element);
      keepNoteCalls(doc.documentElement as unknown as Element);
    }
    return doc;
  };

  const document = load();
  if (!document) return null;
  assertTreeBounded(document);
  // Avant le nettoyage, qui retire un `<footer class="footnotes">`.
  const notes = notesOf(document, url);
  const products = productNamesOf(document, url);
  clean(document);
  // Mesurés AVANT Readability, qui modifie le document qu'il lit.
  const mainLength = mainContainerTextLength(document);
  const frame = frameOf(document, url, notes, products);
  const parsed = new ArticleReader(document as never, { charThreshold: READABILITY_CHAR_THRESHOLD }).parse();
  if (!parsed?.content) return null;

  let content = parsed.content;
  let length = parsed.length || 0;
  let textContent = parsed.textContent || '';
  // Une liste n'est pas un article (A4-02) : si Readability n'a gardé qu'elle,
  // l'article est relu sans elle, puis elle y est remise à sa place.
  const list = onlyAList(content);
  if (list) {
    const retry = clean(load()!);
    const around = keepOnlyMainContainer(retry) ? aroundTheList(retry, list) : null;
    if (around) ({ content, length, textContent } = around);
  }
  if (mainLength != null && keptTooLittle(textContent, mainLength)) {
    const retry = clean(load()!);
    if (keepOnlyMainContainer(retry)) {
      const again = new ArticleReader(retry as never, MAIN_CONTAINER_OPTIONS).parse();
      if (again?.content && recoveredMore(again.textContent || '', textContent)) {
        content = again.content;
        length = again.length || 0;
        textContent = again.textContent || '';
      }
    }
  }

  // Les voiles de consentement sortent ici, après toutes les passes (V2-02).
  const unveiled = withoutVeils({ content, length, textContent });
  // La langue de la page, seulement si elle est bien formée : la clé est
  // absente sinon, pas `undefined` (le JSON rendu reste celui d'avant).
  const lang = languageTag(parsed.lang);
  return {
    article: {
      title: parsed.title || '',
      content: unveiled.content,
      excerpt: parsed.excerpt || '',
      byline: parsed.byline || '',
      siteName: parsed.siteName || '',
      length: unveiled.length,
      ...(lang ? { lang } : {}),
    },
    textContent: unveiled.textContent ?? textContent,
    frame,
  };
}

// ── Garde de non-perte : la page vérifie Readability (1.9.0, REG-229) ─
// Readability CHOISIT un bloc et le nettoie ; on ne lui fait plus confiance
// pour ne rien laisser. Le nettoyage (M-04) et la réunion du corps réparti
// changent le bloc qu'il choisit, et le texte voisin du bloc choisi sort ; et
// Readability lui-même se trompe de bloc : chapeau et image d'en-tête de The
// Verge, d'Ars Technica et du blog de Google (REG-220), chapeau que la page
// certifie (REG-230), corps entier du blog de Docker, où il retenait les
// cartes « articles liés » (REG-229), suite d'un dossier de Clubic (REG-231).
//
// La garde compare son résultat au CONTENEUR que la page désigne elle-même
// (`articleContainer` : un `[itemprop=articleBody]` dominant, sinon un
// `<article>` de premier niveau dominant, sinon un `<main>` ou un
// `[role=main]` unique — aucun sur une page de liste), lu avant Readability
// dans la page NETTOYÉE ; remonté jusqu'au `<h1>` qui porte le titre de la
// page s'il grossit peu (`withItsTitle`), sans ce qui suit le conteneur dans
// l'ancêtre. Ce conteneur est découpé en blocs (paragraphe, intertitre,
// liste, citation, tableau, figure, média). Un bloc est LU quand le résultat porte chacune de
// ses phrases suivies (25 caractères, 8 dans une écriture sans espaces — la
// règle du corpus) et chacune de ses images (à la taille près,
// `imageIdentity`), et ses entrées courtes aussi ; un texte court se lit en
// mots entiers (« écran » n'est pas lu dans « écrans »), mais deux `<span>`
// collés sont deux textes. Les blocs non lus sont REMIS à leur place, sans
// rien retirer au résultat, dans cinq cas :
// 1. PREUVE : le bloc porte une phrase que la page certifie être l'article —
//    `articleBody` ou `description` d'un objet JSON-LD de type article,
//    `og:description`, `description`, `twitter:description` ;
// 2. EN-TÊTE : il précède le premier bloc lu (chapeau, image d'en-tête et
//    légende ; tout le corps chez Docker, dont les cartes suivent) — avant
//    le titre, seulement dans son habillage (pas un bandeau « tendances ») ;
// 3. TROU : il est entre le premier et le dernier bloc lu (un corps coupé par
//    une publicité, ou réparti en blocs que Readability n'a pas tous pris) ;
// 4. SUITE : il suit le dernier bloc lu avec le MÊME GABARIT que l'un des
//    trois derniers — même parent, ou un parent de même balise et de même
//    classe non vide (la suite d'un dossier de Clubic, en `div.slate-content`
//    cousins) —, et n'est pas dans une carte ;
// 5. RÉSULTAT COURT : le résultat est sous le seuil de Readability (rendu
//    « au plus long » faute de mieux, L-04) — tout ce qui le suit dans le
//    conteneur (REG-221 : les paliers d'une page courte).
// Les bornes du corps lu sont les blocs du conteneur où se SITUE un bloc du
// résultat (`locate`), d'au moins 25 caractères, ni `<h1>` ni texte du
// titre, ni faits de liens, ni dans une carte (sauf s'il n'a que cela :
// Docker). Un bloc fait à plus de moitié de liens (vitrine « Voici le X à
// Y € », liste « liés », fil d'Ariane) n'est remis que sur PREUVE — sauf une
// liste du corps dont chaque entrée porte du texte hors lien (les offres
// d'un bon plan : « … au lieu de 149 € »). Un lien qui écrit sa propre
// adresse est du texte (`spellsItsAddress`, #6).
//
// Jamais remis, preuve ou pas : un bloc hors du conteneur (lien d'évitement,
// colonne voisine) ; ce que le nettoyage retire (lettre, « Related », pied) ;
// un voile de consentement (V2-02) ; ce que la page masque (`hiddenOnPage` :
// `hidden`, `aria-hidden`, style en ligne, classe de masquage que rien ne
// re-montre à une taille d'écran — REG-225 ; sauf un paragraphe `aria-hidden`
// qui porte une phrase, que la page montre : `shownProse`) ; la signature de l'auteur
// (`BYLINE_SIGNALS`, REG-223) ; les commentaires (`isComments`) ; ce que la
// page soustrait aux extraits des moteurs (`keptFromSnippets`) ; un panneau
// de réglages (`controlPanels`) ; un contrôle ou son libellé ; un cadre
// intégré qui n'est pas une vidéo ; un bloc que le résultat lit déjà, ni le
// titre (affiché à part, son `<h1>` même quand `<title>` le coupe). Un
// paragraphe dont le résultat lit au moins la moitié des phrases, et le
// début et la fin des autres dans un même de ses blocs, n'est pas remis : Readability l'a retouché
// (un appel de note retiré), il ne l'a pas perdu.
//
// Ce qui est remis : une copie du bloc de la page, nettoyée comme Readability
// nettoie (`remittable` : scripts, contrôles, repli des médias, classes et
// styles retirés, adresses rendues absolues, image paresseuse résolue), sans
// ce que le résultat lit déjà (une légende, une entrée de liste : pas de
// doublon ; un bloc d'une section remise, `sectionsAfter`, revient entier),
// à sa place dans l'ordre de la page — avant le premier bloc du
// résultat qui le suit dans le conteneur, sinon après le dernier qui le
// précède. Une seule copie de ce qui se répète (un chapeau écrit pour deux
// mises en page) : un bloc remis compte aussitôt comme lu. Le résultat n'est
// jamais remplacé.
//
// Elle remplace la garde du témoin (REG-220 à REG-224 : relire la page
// intacte comme en 1.8.0, puis remettre ce que ce témoin gardait avant le
// corps), dont elle fait un sur-ensemble sans passe Readability de plus.
//
// Coût : aucune passe Readability de plus. Une copie du conteneur, faite
// avant que Readability ne modifie le document, et des recherches de texte
// indexées (`KeptText`) et bornées (`Scan` : 32 fois le texte du conteneur et
// du résultat, plus 8 millions de caractères) ; budget épuisé, la garde
// s'abstient EN ENTIER. Un bloc court n'est cherché que s'il est candidat.
// Le texte du résultat est fait de morceaux — le résultat, puis chaque bloc
// remis —, jamais recollés (REG-234 : mille blocs remis faisaient relire mille
// fois un texte qui grossissait).
//
// Même garde dans le repli du navigateur (`src/utils/extractContent.ts`) ;
// toute modification de l'une va avec l'autre, et avec `EXTRACT_VERSION`.

/**
 * Un bloc de texte ou de média, lu dans la page ou dans un résultat.
 * `excluded` : dans la page, sous la signature de l'auteur (`BYLINE_SIGNALS`),
 * dans les commentaires (`isComments`) ou un panneau de réglages
 * (`controlPanels`) — la garde ne le remet jamais.
 */
class Unit {
  private normCache?: string;
  private trackedCache?: string[];
  private shortCache?: string[];
  /**
   * `blocks` : le texte lisible, par bloc. `images` : une liste d'adresses par
   * image ou média (`src`, puis, dans la page, les variantes en réserve).
   */
  constructor(readonly el: Element, private readonly blocks: string[], readonly images: string[][], readonly excluded = false) {}
  /** Longueur du texte brut. */
  get size(): number {
    let length = 0;
    for (const block of this.blocks) length += block.length + 1;
    return length;
  }
  /** Texte normalisé, encadré d'espaces (`normalized`) — calculé à la première lecture. */
  get norm(): string {
    return this.normCache ??= ` ${normalized(this.blocks.join(' '))} `;
  }
  /** Ses blocs (coupés aux fins de bloc et aux `<br>`), normalisés. */
  get parts(): string[] {
    return this.blocks.map(normalized).filter(Boolean);
  }
  /** Phrases suivies, normalisées — calculées à la première lecture. */
  get tracked(): string[] {
    return this.trackedCache ??= this.blocks.flatMap(sentencesOf).filter(isTracked);
  }
  /**
   * Le texte (normalisé) de chaque entrée courte d'un bloc qui en contient —
   * une entrée de liste, une cellule sans phrase suivie (« Price: 499 € ») :
   * le bloc n'est lu que si elles le sont aussi (RC-04).
   */
  get shortLeaves(): string[] {
    if (this.shortCache) return this.shortCache;
    const out: string[] = [];
    if (!this.el.firstElementChild) return this.shortCache = out;
    for (const leaf of Array.from(this.el.querySelectorAll(LEAF_BLOCKS)) as Element[]) {
      if (Array.from(leaf.children).some((child) => BLOCKS.has(child.tagName.toLowerCase()))) continue;
      const blocks = blocksOf(leaf);
      if (blocks.flatMap(sentencesOf).some(isTracked)) continue;
      const text = normalized(blocks.join(' '));
      if (text) out.push(text);
    }
    return this.shortCache = out;
  }
}

/** Le conteneur de l'article, découpé en blocs, et les phrases que la page certifie. */
interface Frame { root: Element; units: Unit[]; evidence: string[]; notes: Note[]; products: ProductName[] }

/** Éléments lus comme un seul bloc. */
const UNIT_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'dl', 'blockquote', 'pre', 'table', 'figure', 'picture', 'img', 'video', 'audio', 'iframe']);
/** Médias : un bloc à eux seuls, sans texte lisible (le texte de repli ne se lit pas). */
const MEDIA_TAGS = 'video, audio, iframe';
const MEDIA_UNITS = new Set(['video', 'audio', 'iframe']);
/** Ce qui reste d'un média remis : ses sources et ses pistes. */
const MEDIA_PARTS = new Set(['source', 'track']);
/**
 * Un cadre intégré qui est une vidéo : `allowedVideoRegex` de Readability
 * 0.6.0, ce qu'il garde lui-même. Un autre cadre (CodePen, publicité,
 * formulaire) ne se remet pas : le lecteur le retire de toute façon.
 */
const VIDEO_FRAME = /\/\/(www\.)?((dailymotion|youtube|youtube-nocookie|player\.vimeo|v\.qq|bilibili|live\.bilibili)\.com|(archive|upload\.wikimedia)\.org|player\.twitch\.tv)/i;

/** Un média qui se lit : une vidéo, un son, ou un cadre qui est une vidéo. */
function isMedia(el: Element): boolean {
  return el.tagName.toLowerCase() !== 'iframe' || VIDEO_FRAME.test(el.getAttribute('src') || '');
}
/** Ce qui ne se lit pas : scripts, textes de repli des médias, contrôles. */
const UNREAD = new Set(['script', 'style', 'template', 'noscript', 'audio', 'video', 'object', 'iframe', 'svg', 'canvas', 'button', 'select', 'textarea']);
/** Fins de bloc, pour découper les phrases comme le corpus. */
const BLOCK_ENDS = new Set(['p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'th', 'blockquote', 'figcaption', 'br', 'div', 'tr', 'dt', 'dd', 'pre', 'figure', 'section', 'article', 'header', 'footer', 'aside', 'ul', 'ol', 'dl', 'table', 'caption']);
/** Un élément de bloc : un texte qui le contient n'est pas un paragraphe à lui seul. */
const BLOCKS = new Set([...UNIT_TAGS, ...BLOCK_ENDS].filter((tag) => tag !== 'br' && tag !== 'img' && !MEDIA_UNITS.has(tag)));
const SPACED_ENDS = new Set(['.', '!', '?', '…', '؟']);
const WIDE_ENDS = new Set(['。', '！', '？']);
const CLOSERS = new Set(['"', "'", '”', '’', '»', ')', ']', '）', '」', '』', '》', '〉', '】']);
const NO_SPACE_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;
/** Une phrase plus courte ne compte pas (dates, rubriques, « Credit: ») — la règle du corpus. */
const TRACKED_MIN = 25;
const TRACKED_MIN_NO_SPACE = 8;

/** Forme comparable : NFKC, minuscules, ponctuation et blancs réduits à une espace. */
function normalized(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s\u00ad\u200b]+/gu, ' ').trim();
}

/** `needle` (normalisé) se lit-il, mots entiers, dans `haystack` (normalisé, encadré d'espaces) ? */
function reads(haystack: string, needle: string): boolean {
  return haystack.includes(` ${needle} `);
}

function isTracked(sentence: string): boolean {
  if (sentence.length < TRACKED_MIN_NO_SPACE) return false;
  // Au-delà du double du seuil, même tout en paires de substitution, la phrase compte.
  if (sentence.length >= 2 * TRACKED_MIN) return true;
  const letters = sentence.match(/\p{L}/gu)?.length ?? 0;
  const wide = sentence.match(NO_SPACE_SCRIPT)?.length ?? 0;
  return [...sentence].length >= (letters && wide / letters >= 0.3 ? TRACKED_MIN_NO_SPACE : TRACKED_MIN);
}

/** Les phrases d'un bloc de texte : ponctuation forte (comme le corpus). */
function sentencesOf(block: string): string[] {
  // Par unité de code : toutes les ponctuations cherchées sont du plan de base.
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < block.length;) {
    if (!WIDE_ENDS.has(block[i]) && !SPACED_ENDS.has(block[i])) { i++; continue; }
    const wide = WIDE_ENDS.has(block[i]);
    let j = i + 1;
    while (j < block.length && (WIDE_ENDS.has(block[j]) || SPACED_ENDS.has(block[j]))) j++;
    while (j < block.length && CLOSERS.has(block[j])) j++;
    if (wide || j >= block.length || /\s/.test(block[j])) {
      out.push(block.slice(start, j));
      start = j;
    }
    i = j;
  }
  out.push(block.slice(start));
  return out.map(normalized).filter(Boolean);
}

/** Le texte lisible de `el`, découpé en blocs (fins de bloc, textes de repli exclus). */
function blocksOf(el: Element): string[] {
  const blocks: string[] = [];
  let current = '';
  const stack: Array<Node | null> = [el];
  while (stack.length) {
    const node = stack.pop();
    // `null` : la fin d'un bloc.
    if (node === null) { blocks.push(current); current = ''; continue; }
    if (node!.nodeType === 3) { current += node!.textContent || ''; continue; }
    if (node!.nodeType !== 1) continue;
    const tag = (node as Element).tagName.toLowerCase();
    if (UNREAD.has(tag)) continue;
    if (BLOCK_ENDS.has(tag)) { blocks.push(current); current = ''; stack.push(null); }
    const children = Array.from(node!.childNodes);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  blocks.push(current);
  return blocks.map((block) => block.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** Adresse absolue, ou `null` (une image en ligne `data:` n'en a pas). */
function absolute(value: string | null, base: string): string | null {
  const v = value?.trim();
  if (!v || /^data:/i.test(v)) return null;
  try { return new URL(v, base).href; } catch { return null; }
}

/** Une adresse de fichier image, telle qu'une page la range dans un attribut `data-*`. */
const IMAGE_FILE = /\.(?:jpe?g|png|gif|webp|avif)(?:[?#]|$)/i;

/** Les candidats d'un `srcset` : leurs adresses, sans les largeurs. */
function srcsetAddresses(value: string | null): string[] {
  return (value || '').split(',').map((candidate) => candidate.trim().split(/\s+/)[0]).filter(Boolean);
}

/** Les adresses d'une image : `src`, `srcset`, puis, dans la page (`lenient`), celles qu'elle a en réserve. */
function imageAddresses(img: Element, base: string, lenient: boolean): string[] {
  const values: Array<string | null> = [img.getAttribute('src'), ...srcsetAddresses(img.getAttribute('srcset'))];
  if (lenient) {
    for (const attr of Array.from(img.attributes)) {
      if (!attr.name.startsWith('data-')) continue;
      for (const candidate of srcsetAddresses(attr.value)) if (IMAGE_FILE.test(candidate)) values.push(candidate);
    }
    if (img.parentElement?.tagName.toLowerCase() === 'picture') {
      for (const source of Array.from(img.parentElement.children)) {
        for (const attr of ['srcset', 'data-srcset']) values.push(...srcsetAddresses(source.getAttribute(attr)));
      }
    }
  }
  return values.map((value) => absolute(value, base)).filter((value): value is string => !!value);
}

/** Les adresses d'un média (`video`, `audio`, `iframe`) : le sien, puis celles de ses `<source>`. */
function mediaAddresses(media: Element, base: string): string[] {
  const values: Array<string | null> = [media.getAttribute('src')];
  for (const source of Array.from(media.querySelectorAll('source'))) values.push(source.getAttribute('src'));
  return values.map((value) => absolute(value, base)).filter((value): value is string => !!value);
}

function unitOf(el: Element, base: string, lenient: boolean, excluded = false): Unit {
  const images: string[][] = [];
  const tag = el.tagName.toLowerCase();
  const leaf = !el.firstElementChild;
  const imgs = tag === 'img' ? [el] : leaf ? [] : Array.from(el.querySelectorAll('img')) as Element[];
  for (const img of imgs) {
    if (isIcon(img)) continue;
    const addresses = imageAddresses(img, base, lenient);
    if (addresses.length) images.push(addresses);
  }
  const media = MEDIA_UNITS.has(tag) ? [el] : leaf ? [] : Array.from(el.querySelectorAll(MEDIA_TAGS)) as Element[];
  for (const one of media) {
    if (!isMedia(one) || (lenient && one.tagName.toLowerCase() === 'video' && isDecorativeVideo(one))) continue;
    const addresses = mediaAddresses(one, base);
    if (addresses.length) images.push(addresses);
  }
  return new Unit(el, blocksOf(el), images, excluded);
}

/**
 * Un élément qui porte lui-même du texte et aucun bloc : un paragraphe écrit
 * sans `<p>` (`<div><span>texte</span></div>`), que Readability changera en
 * paragraphe.
 */
function looseText(el: Element): boolean {
  let text = false;
  for (let node = el.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 3) text ||= !!(node.textContent || '').trim();
    else if (node.nodeType === 1 && BLOCKS.has((node as Element).tagName.toLowerCase())) return false;
  }
  return text;
}

/** `el.matches(BYLINE_SIGNALS)`, lu sur les attributs : un sélecteur par élément coûte sa compilation. */
function isByline(el: Element): boolean {
  if (/(?:^|\s)author(?:\s|$)/i.test(el.getAttribute('rel') || '')) return true;
  if ((el.getAttribute('itemprop') || '').includes('author')) return true;
  const name = el.getAttribute('class') || '';
  const id = el.getAttribute('id') || '';
  return ['byline', 'author', 'dateline', 'writtenby'].some((word) => name.includes(word)) || ['byline', 'author'].some((word) => id.includes(word));
}

/** Mots d'une classe ou d'un id qui désignent les commentaires (jamais remis). */
const COMMENT_TOKENS = new Set(['comment', 'comments', 'commentaire', 'commentaires', 'disqus', 'respond']);

/**
 * L'id d'un intertitre qui reprend son texte (« Comment obtenir un numéro
 * virtuel ? », `h-comment-obtenir-son-numero-virtuel`) : plus de la moitié de
 * ses mots s'y lisent, « comment » compris, et il ne finit pas par lui
 * (`leave-a-comment`). Frandroid, Les Numériques et LinuxFr y perdaient leurs
 * intertitres, pris pour des commentaires (campagne 1.12.0-r3).
 */
function namesItself(heading: Element): boolean {
  const words = (text: string) => text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const id = words(heading.getAttribute('id') || '');
  if (!id.includes('comment') || id[id.length - 1] === 'comment') return false;
  const own = new Set(words(heading.textContent || ''));
  return own.has('comment') && id.filter((word) => own.has(word)).length * 2 > id.length;
}

/** Les commentaires d'un billet, ou leur compteur : par leur nom, ou par schema.org. */
function isComments(el: Element): boolean {
  const named = (name: string) => name.toLowerCase().split(/[^a-z0-9]+/).some((token) => COMMENT_TOKENS.has(token));
  if (named(el.getAttribute('class') || '')) return true;
  if (named(el.getAttribute('id') || '') && !(/^h[1-6]$/i.test(el.tagName) && namesItself(el))) return true;
  return /comment/i.test(el.getAttribute('itemtype') || '') || /(?:^|\s)comments?(?:\s|$)/i.test(el.getAttribute('itemprop') || '');
}

/**
 * La page soustrait-elle ce bloc aux extraits des moteurs (`data-nosnippet`) :
 * un encart, un appel à s'abonner ? L'attribut ne parle que de texte. Posé sur
 * une photo il ne dit rien d'elle : OpenAI le met sur toutes les siennes, et
 * celles d'un carrousel que Readability retire ne revenaient pas (1.12.1).
 */
function keptFromSnippets(el: Element): boolean {
  return el.hasAttribute('data-nosnippet') && !/^(?:img|picture)$/i.test(el.tagName);
}

/**
 * Les blocs de `root`, dans l'ordre. `lenient` (la page) : une image se
 * reconnaît à toutes ses adresses, et ni un voile (V2-02), ni ce que la page
 * masque (REG-225) n'est un bloc ; la signature de l'auteur, les
 * commentaires et les panneaux de réglages (`controlPanels`) sont marqués
 * (`excluded`).
 */
function unitsOf(root: Element, base: string, lenient = false): Unit[] {
  const units: Unit[] = [];
  const panels = lenient ? controlPanels(root) : new Set<Element>();
  const stack: Array<[Element, boolean]> = [[root, false]];
  while (stack.length) {
    const [el, inExcluded] = stack.pop()!;
    if (lenient && (el.hasAttribute(VEIL_ATTR) || (el !== root && hiddenOnPage(el) && !shownProse(el)))) continue;
    const tag = el.tagName.toLowerCase();
    // Ni un contrôle, ni le libellé d'un contrôle : ce n'est pas du texte d'article.
    if (el !== root && ((UNREAD.has(tag) && !(MEDIA_UNITS.has(tag) && isMedia(el))) || (lenient && tag === 'label'))) continue;
    // Ni une vidéo de fond (lecture automatique en boucle, sans contrôles) : un décor (REG-242).
    if (lenient && el !== root && tag === 'video' && isDecorativeVideo(el)) continue;
    const excluded = inExcluded || (lenient && el !== root && (panels.has(el) || isByline(el) || isComments(el) || keptFromSnippets(el)));
    if (el !== root && (UNIT_TAGS.has(tag) || looseText(el))) {
      const unit = unitOf(el, base, lenient, excluded);
      if (unit.norm.trim() || unit.images.length) units.push(unit);
      continue;
    }
    for (let child = el.lastElementChild; child; child = child.previousElementSibling) stack.push([child, excluded]);
  }
  return units;
}

/** Un champ de saisie ou une liste de choix (pas un champ caché). */
const CONTROL_TAGS = new Set(['select', 'textarea', 'input']);
/** Un bloc qui porte un contrôle et moins de texte que ceci est un panneau de réglages. */
const PANEL_TEXT_MAX = 300;

/**
 * Les panneaux de réglages sous `root` : un bloc qui porte un champ ou une
 * liste de choix, et peu de texte (le réglage du texte d'Ars Technica, « Story
 * text », « * Subscribers only »). Ce n'est pas de l'article : la garde ne
 * le remet jamais. Une passe, des enfants vers les parents.
 */
function controlPanels(root: Element): Set<Element> {
  const order: Element[] = [];
  const stack: Element[] = [root];
  while (stack.length) {
    const el = stack.pop()!;
    order.push(el);
    for (let child = el.firstElementChild; child; child = child.nextElementSibling) stack.push(child);
  }
  const below = new Map<Element, { control: boolean; text: number }>();
  const panels = new Set<Element>();
  for (let i = order.length - 1; i >= 0; i--) {
    const el = order[i];
    const tag = el.tagName.toLowerCase();
    let control = CONTROL_TAGS.has(tag) && !(tag === 'input' && (el.getAttribute('type') || '').trim().toLowerCase() === 'hidden');
    let text = 0;
    for (let node = el.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === 3) {
        if (!UNREAD.has(tag)) text += (node.textContent || '').replace(/\s+/g, ' ').trim().length;
        continue;
      }
      const child = node.nodeType === 1 ? below.get(node as Element) : undefined;
      if (!child) continue;
      below.delete(node as Element);
      control ||= child.control;
      if (!UNREAD.has(tag)) text += child.text;
    }
    below.set(el, { control, text });
    if (control && text < PANEL_TEXT_MAX && el !== root) panels.add(el);
  }
  return panels;
}

// ── Le conteneur que la page désigne ─────────────────────────────────

/** Un `[itemprop=articleBody]` plus court n'est pas un corps. */
const ITEMPROP_MIN = 200;
/** Un `<article>` qui porte moins de cette part du texte de la page n'est pas l'article. */
const ARTICLE_MIN_SHARE = 0.35;
/** Des `<article>` qui portent ensemble cette part du `<main>` en font une page de liste. */
const LIST_SHARE = 0.5;
/** Le conteneur retenu porte au moins ce multiple du texte du suivant. */
const DOMINANCE = 2;
/** Remonté jusqu'au titre seulement si l'ancêtre porte au plus 1,25 fois le texte, plus 1 500 caractères. */
const CLIMB_GROWTH = 1.25;
const CLIMB_SLACK = 1500;

/** Longueur du texte lisible de `root` : ni script, ni style, ni ce que la page masque. */
function readableLength(root: Element): number {
  let length = 0;
  const stack: Node[] = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.nodeType === 3) {
      length += (node.textContent || '').replace(/\s+/g, ' ').trim().length;
      continue;
    }
    if (node.nodeType !== 1) continue;
    const el = node as Element;
    if (INVISIBLE.has(el.tagName.toLowerCase()) || (el !== root && hiddenOnPage(el))) continue;
    for (let child = el.firstChild; child; child = child.nextSibling) stack.push(child);
  }
  return length;
}

/** Les éléments de `found` qui ne sont dans aucun autre de même sélecteur. */
function outermost(found: Element[], selector: string): Element[] {
  return found.filter((el) => !el.parentElement?.closest(selector));
}

/** Les éléments de `found`, du plus long texte au plus court. */
function byLength(found: Element[]): Array<{ el: Element; length: number }> {
  return found.map((el) => ({ el, length: readableLength(el) })).sort((a, b) => b.length - a.length);
}

/**
 * Le conteneur de l'article : un `[itemprop=articleBody]` dominant, sinon un
 * `<article>` de premier niveau qui porte au moins 35 % du texte de la page
 * et deux fois le suivant, sinon un `<main>` ou un `[role=main]` unique.
 * `null` sur une page de liste — plusieurs `<article>` sans dominant, qui
 * portent ensemble au moins la moitié du texte du `<main>` : elle ne désigne
 * aucun article. Quelques cartes « à lire aussi » en `<article>` sous le
 * corps (DeepMind) ne font pas une page de liste.
 */
function articleContainer(doc: ParsedDocument): Element | null {
  const root = doc.documentElement as unknown as Element | null;
  if (!root) return null;
  const itemprop = '[itemprop~="articleBody"]';
  const bodies = byLength(outermost(Array.from(root.querySelectorAll(itemprop)) as Element[], itemprop)).filter((body) => body.length >= ITEMPROP_MIN);
  if (bodies.length) return bodies[0].length >= DOMINANCE * (bodies[1]?.length ?? 0) ? bodies[0].el : null;
  const articles = byLength(outermost(Array.from(root.querySelectorAll('article')) as Element[], 'article'));
  if (articles.length) {
    const [first, second] = articles;
    if (first.length > 0 && first.length >= ARTICLE_MIN_SHARE * readableLength(root) && first.length >= DOMINANCE * (second?.length ?? 0)) return first.el;
  }
  let main: Element | null = null;
  for (const selector of ['main', '[role="main"]']) {
    const found = root.querySelectorAll(selector);
    if (found.length === 1) { main = found[0] as Element; break; }
  }
  if (!main || articles.length < 2) return main;
  let listed = 0;
  for (const article of articles) listed += article.length;
  return listed < LIST_SHARE * readableLength(main) ? main : null;
}

/**
 * Une copie du conteneur, remontée jusqu'au titre de l'article (le premier
 * `<h1>` que la page montre) quand il ne le contient pas et que l'ancêtre
 * commun grossit peu : c'est là que vivent le chapeau et l'image d'en-tête.
 */
function withItsTitle(doc: ParsedDocument, container: Element): Element {
  const own = () => container.cloneNode(true) as Element;
  const memo = new Map<Element, boolean>();
  // Le titre que la page se donne (`og:title`, sinon `<title>`) : seul un
  // `<h1>` qui le porte est celui de l'article — pas le logo du site (RC-08).
  const named = ((doc.querySelector('meta[property="og:title"]') as unknown as Element | null)?.getAttribute('content') || doc.title || '');
  const pageTitle = ` ${normalized(named)} `;
  const titles = (Array.from(doc.querySelectorAll('h1')) as unknown as Element[])
    .filter((h1) => (h1.textContent || '').trim() && !insideHidden(h1, memo, hiddenOnPage));
  if (titles.some((h1) => container.contains(h1))) return own();
  const title = titles.find((h1) => titleLike(normalized(h1.textContent || ''), pageTitle));
  if (!title) return own();
  let up = container.parentElement;
  while (up && !up.contains(title)) up = up.parentElement;
  if (!up || ['body', 'html'].includes(up.tagName.toLowerCase())) return own();
  // L'ancêtre commun, sans ce qui suit le conteneur : l'en-tête est AVANT le
  // corps, et ce qui le suit dans l'ancêtre (les commentaires de Clubic, des
  // vidéos, une lettre) n'est pas de l'article.
  const path: number[] = [];
  for (let el: Element = container; el !== up; el = el.parentElement!) path.push(Array.from(el.parentElement!.childNodes).indexOf(el));
  const copy = up.cloneNode(true) as Element;
  let node: Node = copy;
  for (let k = path.length - 1; k >= 0; k--) {
    const child = node.childNodes[path[k]];
    while (child.nextSibling) child.nextSibling.remove();
    node = child;
  }
  return readableLength(copy) <= CLIMB_GROWTH * readableLength(container) + CLIMB_SLACK ? copy : own();
}

/**
 * Le conteneur de l'article, lu dans la page avant Readability (qui modifie le
 * document) : une copie, ses blocs, et les phrases que la page certifie.
 * `null` sans conteneur, ou s'il est masqué.
 */
function frameOf(doc: ParsedDocument, base: string, notes = notesOf(doc, base), products = productNamesOf(doc, base)): Frame | null {
  const found = articleContainer(doc);
  if (!found || insideHidden(found, new Map(), hiddenOnPage)) return null;
  const root = withItsTitle(doc, found);
  const units = unitsOf(root, base, true);
  if (!units.length) return null;
  return { root, units, evidence: evidenceOf(doc), notes, products };
}

// ── Les notes de bas de page (campagne 1.12.0-r3) ────────────────────
// Le texte garde l'appel « 1 », la note est hors du gabarit du corps : le blog
// de Google (`uni-footnotes`) et OpenAI (un `<ol>` après l'auteur) la
// perdaient. L'appel dit ce qu'est sa cible : elle revient, à la fin, quand le
// résultat (ou le titre de la page) porte l'appel et pas la note.

/** Un bloc de notes de la page (une copie), et ses notes dans l'ordre : ancre, numéro, si le titre l'appelle. */
interface Note { el: Element; marks: NoteMark[]; /** Une seule note, dont l'ancre est le bloc lui-même. */ own: boolean }
interface NoteMark { id: string; label: string; titled: boolean }

/** Le texte d'un appel : « 1 », « [12] », « (3) », « * », « † ». */
const NOTE_CALL = /^[[(]?(?:\d{1,3}|[*†‡]{1,3})[\])]?$/;
/** Un nom d'ancre de note (`fn1`, `footnote-1`, `citation-bottom-1`, `cite_note-3`). */
const NOTE_NAME = /(?:^|[^a-z])(?:fn|foot|(?:foot|end|side)?notes?|refs?|cite|citation)(?![a-z])/i;
/** Au-delà, la cible d'un appel est une section, pas une note. */
const NOTE_MAX = 3000;

/** L'id que vise un lien dans la page `base` ; `null` s'il mène ailleurs. */
function idInPage(link: Element, base: string): string | null {
  const href = (link.getAttribute('href') || '').trim();
  const at = href.indexOf('#');
  if (at < 0 || at === href.length - 1) return null;
  if (at > 0) {
    try {
      const [target, page] = [new URL(href, base), new URL(base)];
      if (target.origin !== page.origin || target.pathname !== page.pathname || target.search !== page.search) return null;
    } catch {
      return null;
    }
  }
  try {
    return decodeURIComponent(href.slice(at + 1));
  } catch {
    return href.slice(at + 1);
  }
}

/**
 * Un lien court appelle-t-il une note ? Oui si l'ancre porte un nom de note ;
 * sinon, en exposant, si elle porte son numéro (`_ftn1`), ou s'il est un
 * astérisque. « 12 » vers `#kommentare` est un compteur (relecture).
 */
function callsNote(link: Element, id: string, label: string): boolean {
  if (id.toLowerCase().split(/[^a-z0-9]+/).some((token) => COMMENT_TOKENS.has(token))) return false;
  if (NOTE_NAME.test(id)) return true;
  if (!link.closest('sup') && !link.querySelector('sup')) return false;
  const number = label.replace(/\D/g, '');
  return !number || id.split(/\D+/).some((part) => part !== '' && Number(part) === Number(number));
}

/**
 * Les notes que la page appelle, dans son ordre : ni un commentaire, ni un bloc
 * masqué, ni une section. Des notes peuvent partager un bloc (une ancre vide
 * devant chacune) ou tenir l'une dans l'autre : ce bloc ne se prend et ne se
 * lit qu'une fois, avec toutes leurs ancres.
 */
function notesOf(doc: ParsedDocument, base: string): Note[] {
  const calls = new Map<string, { label: string; titled: boolean; links: Element[] }>();
  // Le rang de chaque lien et de chaque ancre dans la page.
  const rank = new Map<Element, number>();
  const anchors = Array.from(doc.querySelectorAll('a[href*="#"], [id], a[name]')) as unknown as Element[];
  for (const link of anchors) {
    rank.set(link, rank.size);
    const label = link.hasAttribute('href') ? (link.textContent || '').trim() : '';
    if (!NOTE_CALL.test(label)) continue;
    const id = idInPage(link, base);
    if (!id || !callsNote(link, id, label)) continue;
    const titled = !!link.closest('h1');
    const known = calls.get(id);
    if (!known) calls.set(id, { label: label.replace(/[[\]()]/g, ''), titled, links: [link] });
    else { known.links.push(link); if (titled) known.titled = true; }
  }
  if (!calls.size) return [];
  // Le bloc de chaque note. Une ancre vide, ou un simple numéro, marque celui qui la porte.
  const blocks = new Map<Element, Array<NoteMark & { target: Element; links: Element[] }>>();
  for (const target of anchors) {
    const id = [target.getAttribute('id'), target.getAttribute('name')].find((name) => name && calls.has(name));
    if (!id || target.closest('sup, h1, h2, h3, h4, h5, h6')) continue;
    let el = BLOCKS.has(target.tagName.toLowerCase()) ? target : target.closest('p, li, dt, dd, div, aside');
    // « 1 » en terme, la note en définition.
    if (el?.tagName.toLowerCase() === 'dt' && el.nextElementSibling?.tagName.toLowerCase() === 'dd') el = el.nextElementSibling;
    if (!el) continue;
    const mark = { id, target, ...calls.get(id)! };
    const marks = blocks.get(el);
    if (marks) marks.push(mark);
    else blocks.set(el, [mark]);
  }
  const hidden = new Map<Element, boolean>();
  const taken = new Map<Element, NoteMark[]>();
  const found = new Set<string>();
  for (const [el, all] of blocks) {
    const marks = all.filter(({ id }) => !found.has(id));
    if (!marks.length) continue;
    const room = NOTE_MAX * marks.length;
    if (visibleTextLength(el, room + 1) > room || !(el.textContent || '').trim()) continue;
    // Un bloc qui porte ses propres appels est du texte ; le renvoi d'une note à une autre, non.
    const first = rank.get(marks[0].target)!;
    let outside = false;
    let text = false;
    for (const { target, links } of marks) for (const link of links) {
      if (!el.contains(link)) outside = true;
      else if (target === el || rank.get(link)! < first) text = true;
    }
    if (text || !outside) continue;
    if (!marks.some(({ id }) => NOTE_NAME.test(id)) && el.querySelector('h1, h2, h3, h4, h5, h6')) continue;
    let up: Element | null = el;
    while (up && !isComments(up)) up = up.parentElement;
    if (up || insideHidden(el, hidden, hiddenOnPage)) continue;
    for (const { id } of marks) found.add(id);
    taken.set(el, marks);
  }
  // Une note dans une autre revient avec elle.
  const notes = new Map<Element, NoteMark[]>();
  for (const [el, marks] of taken) {
    let outer = el;
    for (let up = el.parentElement; up; up = up.parentElement) if (taken.has(up)) outer = up;
    const known = notes.get(outer);
    if (known) known.push(...marks);
    else notes.set(outer, [...marks]);
  }
  return Array.from(notes, ([el, marks]) => ({
    el: el.cloneNode(true) as Element,
    marks: marks.map(({ id, label, titled }) => ({ id, label, titled })),
    own: marks.length === 1 && blocks.get(el)![0].target === el,
  }));
}

/**
 * Un appel de note en exposant garde sa place : Readability l'écarte quand son
 * id porte un de ses mots (`cite_ref-socialmobility_564-0`, « social »), et le
 * paragraphe de Wikipédia, que la garde ne reconnaissait plus, s'affichait deux
 * fois. Une classe qu'il épargne, et qu'il retire ensuite (campagne 1.12.0-r3).
 */
function keepNoteCalls(root: Element): void {
  for (const sup of Array.from(root.querySelectorAll('sup')) as Element[]) {
    if (!NOTE_CALL.test((sup.textContent || '').trim())) continue;
    const id = (sup.querySelector('a[href*="#"]')?.getAttribute('href') || '').split('#').pop()!;
    if (!NOTE_NAME.test(id)) continue;
    sup.setAttribute('class', `${sup.getAttribute('class') || ''} content`.trim());
  }
}

/** L'article, avec à sa fin les notes qu'il appelle et ne porte pas. */
function withNotes(article: ExtractedArticle, notes: Note[], parse: (html: string) => Element, base: string): ExtractedArticle {
  if (!notes.length) return article;
  const root = parse(article.content);
  const called = new Set((Array.from(root.querySelectorAll('a[href*="#"]')) as Element[]).map((link) => idInPage(link, base)));
  const ids = new Set((Array.from(root.querySelectorAll('[id], a[name]')) as Element[]).flatMap((el) => [el.getAttribute('id'), el.getAttribute('name')]));
  const missing = notes.filter(({ marks }) => marks.some(({ id, titled }) => (titled || called.has(id)) && !ids.has(id)));
  if (!missing.length) return article;
  const kept = keptOf(root, base);
  const scan: Scan = { left: SCAN_FACTOR * normalizedLength(root.textContent || '') + SCAN_FLOOR };
  const page = resultPage(root);
  const make = (tag: string) => root.ownerDocument!.createElement(tag);
  /** La liste en cours, et le numéro de sa prochaine note. */
  let list: { el: Element; next: number } | null = null;
  let added = false;
  const read = (unit: Unit) => (unit.tracked.length ? unit.tracked.every((s) => kept.sentences.has(s)) : unit.parts.every((part) => kept.blocks.has(part)));
  for (const { el, marks, own: itself } of missing) {
    const copy = remittable(el, base);
    // Un bloc commun peut porter un paragraphe de l'article, ou une note déjà lue : il revient sans eux.
    if (!itself) withoutWhatIsRead(copy, base, read, kept.images);
    const unit = unitOf(copy, base, false);
    const own = unit.norm.trim();
    // Rien à lire, ou déjà lue ailleurs, son numéro mis à part (une note en marge).
    const [{ id, label }] = marks;
    const bare = (s: string) => (s.startsWith(`${label} `) ? s.slice(label.length + 1) : s);
    if (!/\p{L}/u.test(own) || (unit.tracked.length ? unit.tracked.every((s) => holds(kept, bare(s), scan)) : kept.blocks.has(bare(own)))) continue;
    // Une entrée d'une liste numérotée garde son numéro, sauf si son texte le porte.
    const number = Number(label);
    const entry = el.tagName.toLowerCase() === 'li' && number > 0 && !own.startsWith(`${label} `) && !new RegExp(`^\\s*${label}\\D`).test(copy.textContent || '');
    const note = make(entry ? 'li' : 'div');
    // Seule, la note porte l'ancre ; à plusieurs, chaque ancre reste à sa place.
    const lone = marks.length === 1 ? id : copy.getAttribute('id');
    if (lone && !ids.has(lone)) note.setAttribute('id', lone);
    for (const twin of Array.from(copy.querySelectorAll('[id], a[name]')) as Element[]) {
      for (const name of ['id', 'name']) {
        const value = twin.getAttribute(name);
        if (value && (value === lone || ids.has(value))) twin.removeAttribute(name);
      }
    }
    spacePrices(copy);
    // Une ligne de tableau revient en texte : ses cases ne se collent pas.
    if (copy.tagName.toLowerCase() === 'tr') for (const cell of Array.from(copy.children)) {
      while (cell.firstChild) copy.insertBefore(cell.firstChild, cell);
      copy.replaceChild(root.ownerDocument!.createTextNode(' '), cell);
    }
    while (copy.firstChild) note.appendChild(copy.firstChild);
    if (!entry) list = null;
    else if (!list || list.next !== number) {
      list = { el: make('ol'), next: number };
      if (number !== 1) list.el.setAttribute('start', String(number));
      page.appendChild(list.el);
    }
    (list?.el ?? page).appendChild(note);
    if (list) list.next = number + 1;
    added = true;
  }
  return added ? { ...article, content: root.innerHTML, length: (root.textContent || '').length } : article;
}

// ── Le nom d'un produit, écrit en lien dans sa fiche (1.12.0) ─────────
// Zoomit range chaque téléphone dans une fiche : sa photo en lien, son nom en
// lien, ses caractéristiques. Frandroid, une phrase d'intertitre (« Le
// dumbphone iconique »), la photo, le nom en lien, les offres. Readability ôte
// le nom (un bloc fait de liens) et garde la photo ou l'intertitre : 38 photos
// et leurs caractéristiques, sans un nom.
//
// Un lien seul ressemble à tous les autres (« Découvrir l'offre », le titre
// d'un « à lire aussi ») : c'est la FICHE qui dit que celui-ci est le nom.
// Il faut tout ceci à la fois :
// - il mène à une page de produit (`/product/…`, `/produits/…`), et la fiche ne
//   mène qu'à ce produit-là, ou n'a que lui en intertitre (« Il n'y a pas
//   d'offres, découvrez : » suivi de trois autres produits, Frandroid) ;
// - la photo de la fiche porte ce nom : le même texte, ou, quand elle mène au
//   même produit, un texte qui en contient tous les mots ;
// - il ne sert de texte qu'à ce produit dans la page (un appel à l'action se
//   répète d'une fiche à l'autre) ;
// - rien ne se lit entre eux qu'une note ou un prix : la photo d'en-tête, ou
//   l'intertitre d'un paragraphe, ne sont pas ceux d'une fiche plus bas ;
// - le résultat montre déjà la fiche — cette photo, ou l'intertitre qui
//   précède le nom — et pas son nom.
// Seul le nom revient, juste après ce que le résultat montre.
//
// Même règle des deux côtés (serveur, repli du navigateur).

/** Le nom d'un produit de la page, et ce qui le précède dans sa fiche. */
interface ProductName { name: string; href: string; /** 0 : la page l'écrit hors d'un intertitre. */ level: number; photo: { address: string; alt: string }; heading: string | null }

/** Une page de produit : un segment d'adresse, pas une rubrique (`/produits-android/`). */
const PRODUCT_PATH = /\/(?:products?|produits?)\/[^?#]*[a-z0-9]/i;
/** Un nom de produit est court. */
const PRODUCT_NAME_MAX = 100;
/** Le texte de sa photo un peu moins (« … noir, vue de face ») ; au-delà, c'est une description. */
const PRODUCT_ALT_MAX = 300;
/** Une fiche tient dans ces quelques étages. */
const PRODUCT_CARD_DEPTH = 8;
/** Entre la photo, ou l'intertitre, et le nom : une note, un prix, pas une phrase. */
const PRODUCT_GAP_MAX = 40;
/** Nœuds lus au plus, dans toute la page, pour ces voisinages. */
const PRODUCT_WALK_MAX = 200_000;

const spaced = (value: string | null | undefined) => (value || '').replace(/\s+/g, ' ').trim();
const wordsOf = (value: string) => value.toLowerCase().split(/[^\p{L}\p{M}\p{N}+]+/u).filter(Boolean);

/** La page de produit où mène un lien, sans sa requête ; `null` pour tout autre lien. */
function productOf(link: Element | null, base: string): string | null {
  const href = (link?.getAttribute('href') || '').trim();
  if (!PRODUCT_PATH.test(href)) return null;
  try {
    const target = new URL(href, base);
    const page = new URL(base);
    if (!/^https?:$/.test(target.protocol) || !PRODUCT_PATH.test(target.pathname)) return null;
    return target.host + target.pathname === page.host + page.pathname ? null : target.host + target.pathname;
  } catch {
    return null;
  }
}

/** Rien, ou presque, ne se lit entre `from` et `to`, qui le suit dans la page (les liens n'y comptent pas). */
function sideBySide(from: Element, to: Element, budget: Budget): boolean {
  let left = PRODUCT_GAP_MAX;
  let node = nextOutside(from);
  while (node && node !== to) {
    if (--budget.left < 0) return false;
    if (node.nodeType === 3) {
      const text = node.textContent || '';
      budget.left -= text.length >> 5;
      left -= spaced(text).length;
      if (left < 0) return false;
    } else if (node.nodeType === 1 && node.firstChild) {
      const tag = (node as Element).tagName.toLowerCase();
      if (node.contains(to) || (tag !== 'a' && !UNREAD.has(tag))) { node = node.firstChild; continue; }
    }
    node = nextOutside(node);
  }
  return node === to;
}

/** Les noms de produits de la page, relevés avant le nettoyage et Readability. */
function productNamesOf(doc: ParsedDocument, base: string): ProductName[] {
  /** Le seul produit où mènent ses liens, et ceux de ses intertitres : `''` aucun, `null` plusieurs. */
  interface Card { product: string | null; titled: string | null; photos: Photo[]; headings: Title[] }
  /** Une photo, son texte et ses mots lus une fois : une page peut avoir mille liens vers le même produit. */
  interface Photo { img: Element; address: string; alt: string; words: Set<string>; product: string | null }
  /** Un intertitre court, et le produit où il mène s'il porte un lien. */
  interface Title { text: string; words: string[]; product: string | null }
  const cards = new Map<Element, Card>();
  const climb = (el: Element, note: (card: Card) => void) => {
    for (let up = el.parentElement, depth = 0; up && depth < PRODUCT_CARD_DEPTH; up = up.parentElement, depth++) {
      let card = cards.get(up);
      if (!card) cards.set(up, card = { product: '', titled: '', photos: [], headings: [] });
      note(card);
    }
  };
  const names: Array<{ link: Element; product: string; name: string }> = [];
  const said = new Map<string, Set<string>>();
  for (const link of Array.from(doc.querySelectorAll('a[href]')) as unknown as Element[]) {
    const product = productOf(link, base);
    if (!product) continue;
    const only = (known: string | null) => (known === '' || known === product ? product : null);
    const titles = !!(link.closest(HEADING) ?? link.querySelector(HEADING));
    climb(link, (card) => {
      card.product = only(card.product);
      if (titles) card.titled = only(card.titled);
    });
    const name = spaced(link.textContent);
    if (name.length < 2 || name.length > PRODUCT_NAME_MAX || !/\p{L}/u.test(name) || link.querySelector('img, picture, video')) continue;
    names.push({ link, product, name });
    const products = said.get(name);
    if (products) products.add(product);
    else said.set(name, new Set([product]));
  }
  if (!names.length) return [];
  for (const img of Array.from(doc.querySelectorAll('img[alt]')) as unknown as Element[]) {
    const alt = spaced(img.getAttribute('alt'));
    if (!alt || alt.length > PRODUCT_ALT_MAX) continue;
    const address = absolute(img.getAttribute('src'), base);
    if (!address) continue;
    const photo: Photo = { img, address: sameImage(address), alt, words: new Set(wordsOf(alt)), product: productOf(img.closest('a[href]'), base) };
    climb(img, (card) => { if (card.product !== '' && card.photos.length < 4) card.photos.push(photo); });
  }
  for (const el of Array.from(doc.querySelectorAll(HEADING)) as unknown as Element[]) {
    const text = spaced(el.textContent);
    if (!text || text.length > PRODUCT_NAME_MAX) continue;
    const title: Title = { text, words: wordsOf(text), product: productOf(el.closest('a[href]') ?? el.querySelector('a[href]'), base) };
    climb(el, (card) => { if (card.product !== '' && card.headings.length < 4) card.headings.push(title); });
  }
  const found = new Map<Element, ProductName>();
  const named = new Map<Element, string>();
  const hidden = new Map<Element, boolean>();
  const done = new Set<Element>();
  const budget: Budget = { left: PRODUCT_WALK_MAX };
  // Le nom le plus complet d'abord : une couleur, ou la marque seule, mène au même produit.
  for (const { link, product, name } of [...names].sort((a, b) => b.name.length - a.name.length)) {
    if (said.get(name)!.size > 1) continue;
    const words = wordsOf(name);
    if (!words.length) continue;
    const own = link.closest(HEADING) ?? link.querySelector(HEADING);
    let photo: Photo | undefined;
    let whole: Element | null = null;
    for (let up = link.parentElement, depth = 0; up && depth < PRODUCT_CARD_DEPTH; up = up.parentElement, depth++) {
      const card = cards.get(up)!;
      if (card.product !== product && !(own && photo && card.titled === product)) break;
      whole = up;
      photo ??= card.photos.find(({ img, alt, words: known, product: to }) => {
        if (alt !== name && !(to === product && words.every((word) => known.has(word)))) return false;
        return sideBySide(img, link, budget) || sideBySide(link, img, budget);
      });
    }
    if (!photo || !whole || done.has(whole) || insideHidden(link, hidden, hiddenOnPage)) continue;
    if (!named.has(whole)) named.set(whole, name);
    if (named.get(whole) !== name || link.closest('p, li, td, nav, footer')) continue;
    // Un intertitre de la fiche, ou de la boîte autour, nomme déjà le produit de la photo : ce lien est une couleur, une version.
    const { alt, words: shown } = photo;
    const titles = [whole, whole.parentElement].flatMap((box) => (box && cards.get(box)?.headings) || []);
    if (!own && alt !== name && titles.some((title) => title.text !== name && (title.product ?? product) === product && title.words.length && title.words.every((word) => shown.has(word)))) continue;
    const href = absolute(link.getAttribute('href'), base);
    if (!href) continue;
    done.add(whole);
    // L'intertitre de la fiche qui précède le nom, hors de tout lien, sans autre produit entre les deux.
    let heading: Element | null = null;
    for (const el of Array.from(whole.querySelectorAll(`${HEADING}, a[href]`)) as Element[]) {
      if (el === link || el === own) break;
      if (el.matches(HEADING)) { if (!el.closest('a') && !el.querySelector('a') && spaced(el.textContent)) heading = el; }
      else if ((productOf(el, base) ?? product) !== product) heading = null;
    }
    if (heading && !sideBySide(heading, link, budget)) heading = null;
    found.set(link, { name, href, level: own ? Number(own.tagName[1]) : 0, photo: { address: photo.address, alt: photo.alt }, heading: heading && spaced(heading.textContent) });
  }
  // Dans l'ordre de la page.
  return names.flatMap(({ link }) => found.get(link) ?? []);
}

/** Ce que lisent les voisins qui suivent `el`, jusqu'à l'intertitre suivant : assez pour y trouver un nom. */
function readAfter(el: Element): { text: string; links: string[] } {
  let text = '';
  const links: string[] = [];
  for (let next = el.nextSibling, seen = 0, steps = 0; next && seen < 3 && steps < 20; next = next.nextSibling, steps++) {
    if (next.nodeType === 1 && (next as Element).matches('h1, h2')) break;
    // Un grand bloc est le texte de l'article, pas la fiche.
    if (next.nodeType === 1 && visibleTextLength(next as Element, CARD_TEXT_MAX + 1) > CARD_TEXT_MAX) break;
    const own = spaced(next.textContent);
    if (!own) continue;
    seen++;
    text += `${own} `;
    if (next.nodeType === 1) for (const link of [next as Element, ...Array.from((next as Element).querySelectorAll('a'))]) links.push(spaced(link.textContent));
  }
  return { text, links };
}

/** Un titre ou un paragraphe ne s'écrit pas là-dedans. */
const NO_BLOCK_INSIDE = 'a, p, picture, figure, button, span, h1, h2, h3, h4, h5, h6';

/** Où écrire le nom d'une photo que le résultat montre : après elle et ce qui n'enveloppe qu'elle ; `null` s'il y est déjà. */
function placeAfterPhoto(photo: Element, root: Element, name: string): Element | null {
  // Rien ne s'écrit entre deux cellules ni entre deux puces.
  if (photo.closest('td, th, li, dt, dd')) return null;
  let after = photo;
  for (let up = photo.parentElement; up && up !== root; up = up.parentElement) {
    const alone = up.childElementCount === 1 && !Array.from(up.childNodes).some((node) => node.nodeType === 3 && spaced(node.textContent));
    if (!alone && !up.closest(NO_BLOCK_INSIDE)) break;
    after = up;
  }
  // La photo d'un paragraphe ou d'une figure légendée n'est pas celle d'une fiche.
  if (visibleTextLength(after, PRODUCT_GAP_MAX + 1) > PRODUCT_GAP_MAX) return null;
  const card = after.parentElement!;
  if (`${spaced(after.textContent)} ${readAfter(after).text}`.includes(name)) return null;
  return visibleTextLength(card, CARD_TEXT_MAX + 1) <= CARD_TEXT_MAX && spaced(card.textContent).includes(name) ? null : after;
}

/** L'intertitre après lequel écrire le nom ; `null` s'il le dit, ou si la fiche le dit déjà juste après. */
function placeAfterHeading(heading: Element | undefined, name: string): Element | null {
  if (!heading || heading.parentElement!.closest(NO_BLOCK_INSIDE) || spaced(heading.textContent).includes(name)) return null;
  const { text, links } = readAfter(heading);
  return text.startsWith(name) || links.includes(name) ? null : heading;
}

/** L'article, chaque fiche de produit suivie du nom qu'elle a perdu. */
function withProductNames(article: ExtractedArticle, names: ProductName[], parse: (html: string) => Element, base: string): ExtractedArticle {
  if (!names.length) return article;
  const root = parse(article.content);
  const photos = new Map<string, Element[]>();
  for (const img of Array.from(root.querySelectorAll('img[alt]')) as Element[]) {
    const address = absolute(img.getAttribute('src'), base);
    if (!address) continue;
    const key = `${sameImage(address)} ${spaced(img.getAttribute('alt'))}`;
    const same = photos.get(key);
    if (same) same.push(img);
    else photos.set(key, [img]);
  }
  const headings = new Map<string, Element[]>();
  for (const el of Array.from(root.querySelectorAll(HEADING)) as Element[]) {
    const text = spaced(el.textContent);
    const same = headings.get(text);
    if (same) same.push(el);
    else headings.set(text, [el]);
  }
  const titled = new Map<string, { name: string | null; cards: number }>();
  for (const { heading, name } of names) {
    if (!heading) continue;
    const known = titled.get(heading);
    if (!known) titled.set(heading, { name, cards: 1 });
    else { known.cards++; if (known.name !== name) known.name = null; }
  }
  const done = new Set<Element>();
  let added = false;
  for (const { name, href, level, photo, heading } of names) {
    // Une photo ou un intertitre que le résultat montre ailleurs ne dit pas laquelle est la fiche ;
    // la fiche courte et la fiche complète d'un même produit portent le même intertitre.
    const shown = photos.get(`${photo.address} ${photo.alt}`) ?? [];
    const title = heading ? titled.get(heading)! : null;
    const above = title?.name ? headings.get(heading!) ?? [] : [];
    if (headings.has(name)) continue;
    const place = (shown.length === 1 && placeAfterPhoto(shown[0], root, name))
      || (title && above.length <= title.cards && placeAfterHeading(above.find((el) => !done.has(el)), name));
    if (!place || done.has(place)) continue;
    done.add(place);
    const line = root.ownerDocument!.createElement(level ? `h${level}` : 'p');
    const link = root.ownerDocument!.createElement('a');
    link.setAttribute('href', href);
    link.textContent = name;
    line.appendChild(link);
    place.parentNode!.insertBefore(line, place.nextSibling);
    added = true;
  }
  return added ? { ...article, content: root.innerHTML, length: (root.textContent || '').length } : article;
}

// ── Les preuves : ce que la page certifie être l'article ─────────────

/** Un objet schema.org de ce type porte l'article. */
const ARTICLE_TYPE = /article|posting|report/i;
/** Au-delà, une preuve n'est plus lue (une page faite pour coûter). */
const EVIDENCE_MAX = 200_000;
/** Profondeur d'un objet JSON-LD au-delà de laquelle il n'est plus lu. */
const EVIDENCE_DEPTH = 6;
/** Les `<meta>` qui résument l'article. */
const SUMMARY_META = new Set(['og:description', 'description', 'twitter:description']);

/** Les textes d'un objet JSON-LD de type article : `articleBody`, `description`. */
function ldTexts(data: unknown, out: string[], depth = 0): void {
  if (!data || typeof data !== 'object' || depth > EVIDENCE_DEPTH) return;
  if (Array.isArray(data)) {
    for (const item of data) ldTexts(item, out, depth + 1);
    return;
  }
  const o = data as Record<string, unknown>;
  const types = ([] as unknown[]).concat(o['@type'] ?? []).map(String);
  if (types.some((type) => ARTICLE_TYPE.test(type)) || typeof o.articleBody === 'string') {
    for (const key of ['articleBody', 'description']) if (typeof o[key] === 'string') out.push(o[key] as string);
  }
  // Pas `itemListElement` : la liste d'autres billets d'une page n'est pas l'article.
  for (const key of ['@graph', 'mainEntity', 'mainEntityOfPage']) ldTexts(o[key], out, depth + 1);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Les phrases d'un texte brut : retours à la ligne, balises, « fin.Début » collés. */
function plainSentences(text: string): string[] {
  const decoded = text
    .replace(/<[^>]*>/g, '\n')
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/gi, (whole, dec, hex, name) => {
      const code = dec ? parseInt(dec, 10) : hex ? parseInt(hex, 16) : -1;
      if (code >= 0) return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      return ENTITIES[name.toLowerCase()] ?? whole;
    });
  return decoded
    .split(/\r?\n+/)
    .flatMap((line) => line.replace(/([.!?…:»”"])(?=[\p{Lu}«“])/gu, '$1\n').split('\n'))
    .flatMap(sentencesOf)
    .filter(isTracked);
}

/** Les phrases que la page certifie être l'article (JSON-LD, `<meta>` de résumé), sans doublon. */
function evidenceOf(doc: ParsedDocument): string[] {
  const texts: string[] = [];
  for (const script of Array.from(doc.querySelectorAll('script')) as unknown as Element[]) {
    if ((script.getAttribute('type') || '').trim().toLowerCase() !== 'application/ld+json') continue;
    const raw = (script.textContent || '').trim().replace(/^<!\[CDATA\[|\]\]>$/g, '');
    // Texte étranger : trop imbriqué, il vaut un JSON-LD illisible (au serveur seulement).
    if (!raw || raw.length > EVIDENCE_MAX || jsonTooDeep(raw)) continue;
    try { ldTexts(JSON.parse(raw), texts); } catch { /* un JSON-LD illisible ne prouve rien */ }
  }
  for (const meta of Array.from(doc.querySelectorAll('meta')) as unknown as Element[]) {
    const name = (meta.getAttribute('property') || meta.getAttribute('name') || '').trim().toLowerCase();
    const content = meta.getAttribute('content');
    if (SUMMARY_META.has(name) && content) texts.push(content);
  }
  let left = EVIDENCE_MAX;
  const sentences = new Set<string>();
  for (const text of texts) {
    if (left <= 0) break;
    const part = text.slice(0, left);
    left -= part.length;
    for (const sentence of plainSentences(part)) sentences.add(sentence);
  }
  return [...sentences];
}

// ── La remise ────────────────────────────────────────────────────────

/**
 * Ce que garde un résultat : ses phrases, ses blocs, son texte normalisé
 * (`text`), ses images et médias — par leur identité à la taille près
 * (`imageIdentity`, REG-225) : la photo que le résultat montre en 1200 × 675
 * n'est pas absente parce que la page la lit en 2400.
 */
interface Kept { sentences: Set<string>; blocks: Set<string>; text: KeptText; images: Set<string> }

/**
 * Le texte normalisé d'un résultat, et où s'y lit chaque mot et chaque paire
 * de mots, relevé à la demande. Il est fait de MORCEAUX — le résultat, puis
 * chaque bloc remis —, chacun relevé une fois et jamais recollé aux autres :
 * mille blocs remis ne font pas relire mille fois un texte qui grossit (RC-01,
 * relecture de REG-229 : une page de 1,7 Mo dépassait le délai du worker).
 * Chercher un texte ne relit que les occurrences de l'un de ses mots :
 * - quatre mots ou plus : par la plus rare de ses paires de mots intérieurs,
 *   des mots entiers du résultat (le premier et le dernier peuvent y être
 *   collés à un voisin) — mille phrases qui commencent pareil ne se relisent
 *   pas l'une l'autre ;
 * - moins de quatre : par son premier mot, en mots ENTIERS, dans le texte
 *   coupé à chaque bord d'élément (`splitText`) — « écran » ne se lit pas dans
 *   « écrans », « 2 gb » pas dans « 2 gbps » (RC-02), mais deux `<span>` collés
 *   (« Foire aux questions » puis « Contenu… ») se lisent chacun.
 */
class KeptText {
  /** Morceaux du texte entier (mots collés compris), et du texte coupé aux bords d'éléments. */
  private whole: string[] = [];
  private split: string[] = [];
  private wholeDone = 0;
  private splitDone = 0;
  private pairs = new Map<string, number[]>();
  private words = new Map<string, number[]>();
  /** Où commence chaque bloc du premier morceau (le résultat) : un morceau ajouté est un seul bloc. */
  private starts: number[] = [];
  /** `blocks` : les blocs du résultat, normalisés ; `split` : son texte coupé aux bords d'éléments. */
  constructor(blocks: string[], split: string) {
    let at = 1;
    for (const block of blocks) { this.starts.push(at); at += block.length + 1; }
    this.append(blocks.join(' '), split);
  }
  /** Ajoute un morceau (normalisé, sans espaces au bord). */
  append(whole: string, split: string): void {
    this.whole.push(` ${whole} `);
    this.split.push(` ${split} `);
  }
  /** Le rang du bloc du résultat qui porte la position `at` du premier morceau. */
  private blockAt(at: number): number {
    let lo = 0;
    let hi = this.starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.starts[mid] <= at) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }
  /** Le texte normalisé `needle` se lit-il dans le résultat ? */
  find(needle: string, scan: Scan): boolean {
    const words = needle.split(' ');
    if (words.length < 4) {
      this.indexSplit(scan);
      for (const position of this.words.get(words[0]) ?? []) {
        if (scan.left <= 0) return true;
        scan.left -= needle.length;
        const [chunk, offset] = decode(position);
        if (this.split[chunk].startsWith(`${needle} `, offset)) return true;
      }
      return false;
    }
    return this.findWhole(needle, words, scan, (chunk, start) => this.whole[chunk].startsWith(needle, start));
  }
  /**
   * `head` puis `tail` se lisent-ils dans un même bloc du résultat, dans cet
   * ordre, à moins de `span` caractères l'un de l'autre (RC-05) ?
   */
  near(head: string, tail: string, span: number, scan: Scan): boolean {
    const words = head.split(' ');
    if (words.length < 4) return false;
    return this.findWhole(head, words, scan, (chunk, start) => {
      if (!this.whole[chunk].startsWith(head, start)) return false;
      scan.left -= span;
      const found = this.whole[chunk].slice(start + head.length, start + span).indexOf(tail);
      if (found < 0) return false;
      // Dans le même bloc : le début et la fin d'un même paragraphe.
      return chunk > 0 || this.blockAt(start) === this.blockAt(start + head.length + found + tail.length - 1);
    });
  }
  private findWhole(needle: string, words: string[], scan: Scan, test: (chunk: number, start: number) => boolean): boolean {
    this.indexWhole(scan);
    // La plus rare de ses paires de mots entiers (ni le premier ni le dernier).
    let before = words[0].length + 1;
    let at: number[] = [];
    let offset = 0;
    for (let k = 1; k + 1 < words.length - 1; k++) {
      const here = this.pairs.get(`${words[k]} ${words[k + 1]}`) ?? [];
      if (k === 1 || here.length < at.length) { at = here; offset = before; }
      if (!here.length) break;
      before += words[k].length + 1;
    }
    for (const position of at) {
      // Budget épuisé : lu — la garde n'y touche plus, et s'abstiendra.
      if (scan.left <= 0) return true;
      scan.left -= needle.length;
      const [chunk, start] = decode(position);
      if (start - offset >= 0 && test(chunk, start - offset)) return true;
    }
    return false;
  }
  private indexWhole(scan: Scan): void {
    for (; this.wholeDone < this.whole.length; this.wholeDone++) {
      const chunk = this.whole[this.wholeDone];
      scan.left -= chunk.length;
      let previous = -1;
      let previousWord = '';
      for (let i = 0; i < chunk.length - 1;) {
        const end = chunk.indexOf(' ', i + 1);
        if (end < 0) break;
        const word = chunk.slice(i + 1, end);
        if (previous >= 0) note(this.pairs, `${previousWord} ${word}`, encode(this.wholeDone, previous));
        previous = i + 1;
        previousWord = word;
        i = end;
      }
    }
  }
  private indexSplit(scan: Scan): void {
    for (; this.splitDone < this.split.length; this.splitDone++) {
      const chunk = this.split[this.splitDone];
      scan.left -= chunk.length;
      for (let i = 0; i < chunk.length - 1;) {
        const end = chunk.indexOf(' ', i + 1);
        if (end < 0) break;
        note(this.words, chunk.slice(i + 1, end), encode(this.splitDone, i + 1));
        i = end;
      }
    }
  }
}

/** Une position : le morceau et le rang dans le morceau, en un nombre. */
const CHUNK_SPAN = 2 ** 24;
const encode = (chunk: number, offset: number) => chunk * CHUNK_SPAN + offset;
const decode = (position: number): [number, number] => [Math.floor(position / CHUNK_SPAN), position % CHUNK_SPAN];

function note(map: Map<string, number[]>, key: string, position: number): void {
  const at = map.get(key);
  if (at) at.push(position);
  else map.set(key, [position]);
}

/**
 * Le texte de `el` coupé à chaque bord d'élément, normalisé : deux `<span>`
 * collés y sont deux mots (textes de repli et contrôles exclus).
 */
function splitText(el: Element): string {
  const parts: string[] = [];
  // `null` : la fin d'un élément.
  const stack: Array<Node | null> = [el];
  while (stack.length) {
    const node = stack.pop();
    if (node === null || node === undefined) { parts.push(' '); continue; }
    if (node.nodeType === 3) { parts.push(node.textContent || ''); continue; }
    if (node.nodeType !== 1 || UNREAD.has((node as Element).tagName.toLowerCase())) continue;
    parts.push(' ');
    stack.push(null);
    for (let child = node.lastChild; child; child = child.previousSibling) stack.push(child);
  }
  return normalized(parts.join(''));
}
/** L'identité d'une adresse absolue (`imageIdentity`), ou l'adresse elle-même. */
const sameImage = (address: string) => imageIdentity(address) ?? address;

function keptOf(root: Element, base: string): Kept {
  const images = new Set<string>();
  for (const img of Array.from(root.querySelectorAll('img')) as Element[]) {
    for (const address of imageAddresses(img, base, false)) images.add(sameImage(address));
  }
  for (const media of Array.from(root.querySelectorAll(MEDIA_TAGS)) as Element[]) {
    for (const address of mediaAddresses(media, base)) images.add(sameImage(address));
  }
  const blocks = blocksOf(root);
  return {
    sentences: new Set(blocks.flatMap(sentencesOf)),
    blocks: new Set(blocks.map(normalized)),
    text: new KeptText(blocks.map(normalized).filter(Boolean), splitText(root)),
    images,
  };
}

/**
 * Caractères que la garde peut encore relire en cherchant une phrase dans un
 * texte (`holds`, `placeIn`). Une phrase se trouve d'abord entière, dans un
 * index ; la recherche dans le texte ne sert qu'aux phrases découpées
 * autrement. Sur une page faite pour cela — des milliers de phrases absentes,
 * chacune cherchée dans 2 Mo —, ce budget épuisé, la garde s'abstient :
 * le résultat reste celui de Readability.
 */
interface Scan { left: number }
/** Le budget : ce multiple du texte lu (conteneur et résultat), plus une part fixe pour les petites pages. */
const SCAN_FACTOR = 32;
const SCAN_FLOOR = 8_000_000;

/**
 * `needle` se lit-il dans `haystack`, en décomptant du budget ce que la
 * recherche a parcouru ? Sans exiger des mots entiers : deux `<span>` collés
 * (« Foire aux questions » puis « Contenu… ») se lisent d'un seul tenant dans
 * le résultat, et un bloc qu'on y croirait absent serait remis en double.
 */
function scanned(haystack: string, needle: string, scan: Scan): boolean {
  const found = haystack.indexOf(needle);
  scan.left -= found < 0 ? haystack.length : found + needle.length;
  return found >= 0;
}

/** Le résultat lit-il ce texte normalisé ? Budget épuisé : oui — la garde n'y touche plus. */
function readsWithin(kept: Kept, text: string, scan: Scan): boolean {
  if (kept.blocks.has(text)) return true;
  if (scan.left <= 0) return true;
  return kept.text.find(text, scan);
}

/** Le résultat lit-il cette phrase ? */
function holds(kept: Kept, sentence: string, scan: Scan): boolean {
  return kept.sentences.has(sentence) || readsWithin(kept, sentence, scan);
}

/** Longueur du texte brut du conteneur — pour le budget, sans normaliser. */
function frameLength(units: Unit[]): number {
  let length = 0;
  for (const unit of units) length += unit.size;
  return length;
}

/**
 * Où se lisent, dans le conteneur, chaque phrase, chaque bloc court (son
 * texte entier) et chaque image, relevé une fois. `placeable` ne compte pas
 * les blocs exclus (signature, commentaires), que la garde ne remet jamais ;
 * `all`, `allBlocks` et `images` les comptent (pour situer le résultat).
 */
interface FrameIndex {
  placeable: Map<string, number[]>;
  all: Map<string, number[]>;
  allBlocks: Map<string, number[]>;
  images: Map<string, number[]>;
}

function indexOf(units: Unit[]): FrameIndex {
  const placeable = new Map<string, number[]>();
  const all = new Map<string, number[]>();
  const allBlocks = new Map<string, number[]>();
  const images = new Map<string, number[]>();
  const note = (map: Map<string, number[]>, key: string, i: number) => {
    const at = map.get(key);
    if (!at) map.set(key, [i]);
    else if (at[at.length - 1] !== i) at.push(i);
  };
  units.forEach((unit, i) => {
    for (const s of unit.tracked) {
      note(all, s, i);
      if (!unit.excluded) note(placeable, s, i);
    }
    if (!unit.tracked.length) {
      const text = unit.norm.trim();
      if (text) note(allBlocks, text, i);
    }
    for (const variants of unit.images) for (const address of variants) note(images, sameImage(address), i);
  });
  return { placeable, all, allBlocks, images };
}

/** Le premier bloc du conteneur, hors des blocs exclus, qui lit la phrase `needle` ; -1 si aucun. */
function placeIn(units: Unit[], index: FrameIndex, needle: string, scan: Scan): number {
  const known = index.placeable.get(needle)?.[0];
  if (known !== undefined) return known;
  for (let i = 0; i < units.length; i++) {
    if (scan.left <= 0) return -1;
    if (!units[i].excluded && scanned(units[i].norm, needle, scan)) return i;
  }
  return -1;
}

/** Au-delà de cette part de texte en liens, un bloc n'est remis que sur preuve. */
const LINK_SHARE_MAX = 0.5;

/**
 * Une image seule dans un lien d'agrandissement — le lien mène au fichier de
 * l'image, ou se dit visionneuse (`lightbox`, `pswp`, `zoom`…) : l'image
 * d'en-tête d'Ars Technica et de Numerama (REG-244). Ce n'est pas un bloc
 * « de liens » : elle revient (sans le lien, `remittable` ne copie que
 * l'image). Une vignette liée vers une autre page reste un lien.
 */
function zoomedImage(el: Element, link: Element): boolean {
  if ((el.textContent || '').trim() || !(el.tagName.toLowerCase() === 'img' || el.querySelector('img'))) return false;
  const href = (link.getAttribute('href') || '').trim();
  if (IMAGE_FILE.test(href)) return true;
  const hints = `${link.getAttribute('class') || ''} ${link.getAttribute('rel') || ''} ${Array.from(link.attributes).map((a) => a.name).join(' ')}`;
  return /lightbox|pswp|fancybox|zoom/i.test(hints);
}

/** Une adresse écrite : hôte (sans `www.`), puis chemin facultatif — `https://www.docker.com/partners/register/`, `example.org/guide`. */
const SPELLED_ADDRESS = /^(?:https?:\/\/)?(?:www\.)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:[/?#]\S*)?$/i;

/**
 * Le lien écrit-il sa propre adresse en toutes lettres (même hôte) ? Elle se
 * lit, c'est du texte : « Not yet a partner? Start at https://www.docker.com/
 * partners/register/. », paragraphe du billet de Docker que la garde tenait
 * pour un bloc « de liens » (#6). Un fil d'Ariane, une vitrine, une liste de
 * billets liés portent des titres ; une adresse écrite qui mène à un autre
 * hôte (lien raccourci) reste un lien.
 */
function spellsItsAddress(link: Element, base: string): boolean {
  const written = (link.textContent || '').trim().match(SPELLED_ADDRESS);
  if (!written) return false;
  try {
    // Lu contre l'adresse de la page : un lien interne est souvent relatif
    // (`/partners/register/`, `//www.docker.com/…`) — relecture, M4.
    return new URL(link.getAttribute('href') || '', base).hostname.toLowerCase().replace(/^www\./, '') === written[1].toLowerCase();
  } catch {
    return false;
  }
}

/**
 * Le lien mène-t-il à lui-même : une ancre `#id` vers lui ou vers un bloc
 * qui le porte, jusqu'à `within` (`<h3 id="x"><a href="#x">texte</a></h3>`,
 * `<h2><a id="x" href="#x">`) ? C'est l'ancre d'un intertitre (Next.js,
 * Hugo, Docusaurus), son texte est celui du titre : du texte, pas un lien.
 * Sur le blog de Node.js, un tel intertitre que Readability écartait (un mot
 * « improbable » dans son id, `…-headers-…`) ne revenait pas, tenu pour un
 * bloc de liens — la seule mention d'un CVE et de sa gravité (campagne
 * 1.11.5-r3). Un sommaire, un « retour en haut », un lien d'évitement mènent
 * ailleurs dans la page : ils restent des liens.
 */
function anchorsItself(link: Element, within: Element): boolean {
  const href = (link.getAttribute('href') || '').trim();
  if (href.length < 2 || href[0] !== '#') return false;
  let id = href.slice(1);
  try {
    id = decodeURIComponent(id);
  } catch {
    // Une ancre mal codée se compare telle quelle.
  }
  for (let up: Element | null = link; up; up = up.parentElement) {
    if (up.getAttribute('id') === id || (up === link && up.getAttribute('name') === id)) return true;
    if (up === within) break;
  }
  return false;
}

/**
 * Le bloc est-il fait à plus de moitié de liens (ou dans un lien) ? Une
 * adresse écrite n'en est pas un (`spellsItsAddress`), ni l'ancre qui mène
 * au bloc lui-même (`anchorsItself`). Seul compte le texte que la page
 * montre (`notShown`) : chez OpenAI, le « (opens in a new window) » réservé
 * aux lecteurs d'écran d'un lien portait la part des liens d'une phrase à
 * 51,6 %, et elle ne revenait pas (campagne 1.12.0).
 */
function mostlyLinks(el: Element, base: string): boolean {
  const link = el.closest('a');
  if (link) return !zoomedImage(el, link);
  // Le texte montré, puis celui que la page ne montre pas (`hidden*`).
  let all = 0;
  let linked = 0;
  let hiddenAll = 0;
  let hiddenLinked = 0;
  const stack: Array<[Node, boolean, boolean]> = [[el, false, false]];
  while (stack.length) {
    const [node, inLink, hidden] = stack.pop()!;
    if (node.nodeType === 3) {
      const length = (node.textContent || '').replace(/\s+/g, ' ').trim().length;
      if (hidden) {
        hiddenAll += length;
        if (inLink) hiddenLinked += length;
      } else {
        all += length;
        if (inLink) linked += length;
      }
      continue;
    }
    if (node.nodeType !== 1 || UNREAD.has((node as Element).tagName.toLowerCase())) continue;
    const unseen = hidden || (node !== el && notShown(node as Element));
    const link = inLink || ((node as Element).tagName.toLowerCase() === 'a' && !spellsItsAddress(node as Element, base) && !anchorsItself(node as Element, el));
    for (let child = node.firstChild; child; child = child.nextSibling) stack.push([child, link, unseen]);
  }
  if (all > 0) return linked > LINK_SHARE_MAX * all;
  // Rien de montré : tout le texte compte, comme avant (relecture, campagne
  // 1.12.0-r2) — une liste d'icônes sociales dont chaque nom est réservé aux
  // lecteurs d'écran reste une liste de liens.
  return hiddenAll > 0 && hiddenLinked > LINK_SHARE_MAX * hiddenAll;
}

/**
 * Une carte de lien de Ghost (`figure.kg-bookmark-card`) : l'auteur la pose
 * dans son billet, et tout son texte — titre, description, source — est dans
 * le lien. Ce texte est du contenu : les rubriques « Newswire » et « Security
 * Bulletin » de selfh.st arrivaient vides (campagne 1.11.5-r2). Seule sa
 * classe la désigne : un fil d'Ariane, des billets liés (`post-card` des
 * thèmes Ghost), des étiquettes ou une vitrine restent des blocs de liens.
 */
function bookmarkCard(el: Element): boolean {
  return !!el.closest('.kg-bookmark-card');
}

/** La SUITE du corps a le gabarit de l'un de ses derniers blocs lus. */
const SUITE_BOUNDS = 3;

/** Une carte : au plus ce texte, à au plus tant de niveaux au-dessus du bloc. */
const CARD_TEXT_MAX = 600;
/** Entre l'intertitre d'une fiche et son prix : une photo, un nom, un libellé. */
const PRICED_REACH = 8;
const CARD_DEPTH = 3;
const CARD_NODES = 400;
/** Le titre d'une carte : un intertitre qui mène ailleurs. */
const CARD_HEADING = 'h2 a[href], h3 a[href], h4 a[href], a[href] h2, a[href] h3, a[href] h4';

/**
 * Le bloc est-il dans une carte — un court ensemble que titre un intertitre
 * menant à une autre page (RC-07) ? Une ancre vers la page même (`#…`) n'en
 * fait pas une.
 */
function inCard(el: Element, root: Element, memo: Map<Element, boolean>): boolean {
  let depth = 0;
  for (let up = el.parentElement; up && up !== root && depth < CARD_DEPTH; up = up.parentElement, depth++) {
    let known = memo.get(up);
    if (known === undefined) {
      // Court d'abord (au plus `CARD_NODES` nœuds lus) : un grand bloc n'est pas une carte.
      known = shortBlock(up) && (Array.from(up.querySelectorAll(CARD_HEADING)) as Element[])
        .some((found) => !((found.closest('a') ?? found.querySelector('a'))?.getAttribute('href') || '').trim().startsWith('#'));
      memo.set(up, known);
    }
    if (known) return true;
  }
  return false;
}

/** Le bloc porte-t-il au plus `CARD_TEXT_MAX` caractères, lus en au plus `CARD_NODES` nœuds ? */
function shortBlock(root: Element): boolean {
  let length = 0;
  let nodes = 0;
  const stack: Node[] = [root];
  while (stack.length) {
    if (++nodes > CARD_NODES) return false;
    const node = stack.pop()!;
    if (node.nodeType === 3) {
      length += (node.textContent || '').replace(/\s+/g, ' ').trim().length;
      if (length > CARD_TEXT_MAX) return false;
      continue;
    }
    if (node.nodeType !== 1 || INVISIBLE.has((node as Element).tagName.toLowerCase())) continue;
    for (let child = node.firstChild; child; child = child.nextSibling) stack.push(child);
  }
  return true;
}

/** Le texte hors lien qu'une entrée doit porter pour qu'une liste soit du corps (RC-03). */
const ENTRY_TEXT_MIN = 5;

/** Chaque entrée de la liste porte-t-elle du texte hors de ses liens ? */
function entriesCarryText(list: Element): boolean {
  const entries = Array.from(list.children).filter((child) => child.tagName.toLowerCase() === 'li');
  return entries.length > 0 && entries.every((entry) => {
    let own = 0;
    const stack: Node[] = [entry];
    while (stack.length) {
      const node = stack.pop()!;
      if (node.nodeType === 3) own += (node.textContent || '').replace(/\s+/g, '').length;
      else if (node.nodeType === 1 && !['a', ...UNREAD].includes((node as Element).tagName.toLowerCase())) {
        for (let child = node.firstChild; child; child = child.nextSibling) stack.push(child);
      }
    }
    return own >= ENTRY_TEXT_MIN;
  });
}

/** Ce que Readability retire d'un bloc, et que la copie remise ne porte donc pas non plus. */
const NOT_REMITTED_TAGS = new Set(['script', 'style', 'noscript', 'template', 'button', 'input', 'select', 'textarea', 'label', 'link', 'meta', 'dialog', 'form', 'object', 'embed']);
/** Attributs de présentation que Readability retire (`_cleanStyles`), et la classe (`_cleanClasses`). */
const PRESENTATION = ['class', 'style', 'align', 'background', 'bgcolor', 'border', 'cellpadding', 'cellspacing', 'frame', 'hspace', 'rules', 'valign', 'vspace'];

/**
 * Un `srcset` aux adresses absolues, lu comme Readability lit le sien
 * (`REGEXPS.srcsetUrl`) : une adresse va jusqu'à l'espace, pas jusqu'à la
 * virgule — une image `data:` ou une adresse Cloudinary (`w_400,h_300`) en
 * portent, et un découpage aux virgules les coupait (REG-343).
 */
function absoluteSrcset(srcset: string, base: string): string {
  return srcset.replace(/(\S+)(\s+[\d.]+[xw])?(\s*(?:,|$))/g, (_, address: string, size: string | undefined, end: string) =>
    (absolute(address, base) ?? address) + (size || '') + end);
}

/** Un `src` d'image qui ne montre rien : absent, cadre `data:` non base64, ou petit `data:` base64. */
function placeholderImage(src: string | null): boolean {
  return isPlaceholderSource(src) || (/^\s*data:/i.test(src!) && src!.length < 200);
}

/**
 * Un texte écrit deux fois : l'un visible, `aria-hidden`, l'autre, `el`, à
 * côté, réservé aux lecteurs d'écran (« 949 € » puis « 949,00 € », les prix de
 * Frandroid). Readability retire le premier et garde le second ; la copie
 * remise fait de même — elle ôtait les deux : le prix disparaissait, et un
 * paragraphe déjà rendu revenait une seconde fois, troué (campagne 1.12.0-r3).
 * Seulement en ligne, et à côté d'un texte que la page montre : ni une flèche,
 * ni un élément masqué autrement.
 */
function readAloudInstead(el: Element): boolean {
  return shownBeside(el).length > 0;
}

/** Les voisins `aria-hidden` que la page montre à la place de `el` (`readAloudInstead`). */
function shownBeside(el: Element): Element[] {
  if (BLOCKS.has(el.tagName.toLowerCase()) || !readerOnly(el) || hiddenForReadability(el)) return [];
  return [el.previousElementSibling, el.nextElementSibling].filter((near): near is Element =>
    near?.getAttribute('aria-hidden') === 'true' && !notShown(near) && /[\p{L}\p{N}★☆⭐]/u.test(near.textContent || ''));
}

/** Les prix qu'une copie remise garde dans leur version réservée (`readAloudInstead`). */
const remittedPrices = new WeakMap<Element, Element[]>();
const CURRENCY = /\p{Sc}|(?:^|\P{L})(?:EUR|USD|GBP|CHF|CAD|AUD|euros?|dollars?|francs?|kr|zł|Kč|руб|درهم|ريال|جنيه|دينار|تومان)(?!\p{L})/iu;
/** « 949,00 € », « Ancien prix 499,00 € » : un court texte qui porte un montant et sa monnaie. */
function isPrice(el: Element): boolean {
  const text = (el.textContent || '').trim();
  return text.length <= 60 && /\p{N}/u.test(text) && CURRENCY.test(text);
}

/** Une balise qui sépare déjà deux textes : un bloc, un saut de ligne, une image. */
const separates = (el: Element) => UNIT_TAGS.has(el.tagName.toLowerCase()) || BLOCK_ENDS.has(el.tagName.toLowerCase());

/** Le texte collé à `el` dans `root`, d'un côté ; `null` si rien, ou si une balise les sépare. */
function gluedText(el: Element, root: Element, side: 'previousSibling' | 'nextSibling'): Node | null {
  const inner = side === 'previousSibling' ? 'lastChild' : 'firstChild';
  let at: Node = el;
  let down = false;
  for (;;) {
    const next: Node | null = (down ? at[inner] : null) ?? at[side];
    if (!next) {
      const parent = at.parentElement;
      if (!parent || parent === root || separates(parent)) return null;
      at = parent;
      down = false;
      continue;
    }
    if (next.nodeType === 3 && next.textContent) return next;
    down = next.nodeType === 1;
    // Un dessin ne se lit pas, et le lecteur ne le garde pas toujours.
    if (down && separates(next as Element)) return null;
    if (down && (next as Element).tagName.toLowerCase() === 'svg') down = false;
    at = next;
  }
}

/**
 * Un prix remis ne se colle pas à son voisin : la page sépare « O2Feel JIM »
 * de « 1 699,00 € » par sa mise en page, que le lecteur n'a pas, et
 * « O2Feel JIM1 699,00 € » se lisait comme un autre prix (Frandroid). Une
 * espace, hors du lien, entre un mot et le prix, et entre le prix et un mot ;
 * ni dans un nombre, ni devant une ponctuation ou un appel de note, ni à côté
 * d'un blanc ou d'un bloc. Une fois la copie jugée : la garde compare le texte
 * de la page tel qu'il est écrit (1.12.0).
 */
function spacePrices(copy: Element): void {
  for (const el of remittedPrices.get(copy) ?? []) {
    if (!copy.contains(el)) continue;
    const data = el.closest('data');
    const price = data && data !== copy && copy.contains(data) ? data : el;
    const text = (el.textContent || '').trim();
    const before = gluedText(price, copy, 'previousSibling')?.textContent || '';
    const following = gluedText(price, copy, 'nextSibling');
    const after = following?.parentElement?.closest('sup') ? '' : following?.textContent || '';
    const inNumber = /^\s*\p{N}{1,3}$/u.test(before) && /^\p{N}{3}(?!\p{N})/u.test(text);
    const dollar = /^\p{Sc}/u.test(text) && /(?:^|[^\p{L}])(?:US|CA|AU|NZ|HK|NT|[ACRS])$/u.test(before);
    if (/[\p{L}\p{M}\p{N}\p{Sc}%:)\]»”]$/u.test(before) && !inNumber && !dollar) addSpace(price, copy, 'previousSibling');
    // « $83M » : l'unité du montant.
    const unit = /\p{N}$/u.test(text) && /^(?:\p{N}|\p{L}{1,2}(?!\p{L}))/u.test(after);
    if (/^(?:[\p{L}\p{N}«“([]|[-–−]\s?\p{N}+\s?%)/u.test(after) && !unit) addSpace(price, copy, 'nextSibling');
  }
}

/** Une espace à côté de `el`, hors des balises en ligne qui ne portent que lui de ce côté. */
function addSpace(el: Element, root: Element, side: 'previousSibling' | 'nextSibling'): void {
  let at = el;
  while (!at[side] && at.parentElement && at.parentElement !== root && !separates(at.parentElement)) at = at.parentElement;
  at.parentNode!.insertBefore(el.ownerDocument!.createTextNode(' '), side === 'previousSibling' ? at : at.nextSibling);
}

/**
 * La copie d'un bloc de la page, nettoyée comme Readability nettoie le sien :
 * sans script, contrôle ni voile, sans ce que la page masque, sans classe ni
 * style (une classe de masquage de la page masquerait le texte dans le
 * lecteur), adresses absolues, image paresseuse résolue (`_fixLazyImages`).
 */
function remittable(el: Element, base: string): Element {
  const copy = el.cloneNode(true) as Element;
  // Un paragraphe `aria-hidden` que la page montre revient lisible par un lecteur d'écran (relecture, campagne 1.12.0).
  if (shownProse(el)) copy.removeAttribute('aria-hidden');
  const inside = copy.firstElementChild ? Array.from(copy.querySelectorAll('*')) as Element[] : [];
  // Jugés d'abord, retirés ensuite : `readAloudInstead` regarde les voisins.
  const gone = inside.filter((inner) =>
    // Ni un contrôle, un script, un voile ; ni ce que la page masque, ni un
    // compteur de commentaires glissé dans le bloc, ni ce que la page soustrait
    // aux extraits des moteurs (RC-10).
    NOT_REMITTED_TAGS.has(inner.tagName.toLowerCase()) || inner.hasAttribute(VEIL_ATTR)
      || (hiddenOnPage(inner) && !readAloudInstead(inner)) || isComments(inner) || keptFromSnippets(inner));
  for (const inner of gone) inner.remove();
  const prices = inside.filter((inner) => readerOnly(inner) && copy.contains(inner) && isPrice(inner));
  if (prices.length) remittedPrices.set(copy, prices);
  for (const node of [copy, ...inside.filter((inner) => copy.contains(inner))]) {
    // Le repli d'un média ne se montre pas (« CodePen Embed Fallback », « Your
    // browser does not support the audio element ») : seules ses sources restent.
    if (MEDIA_UNITS.has(node.tagName.toLowerCase())) {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType !== 1 || !MEDIA_PARTS.has((child as Element).tagName.toLowerCase())) child.remove();
      }
    }
    for (const name of PRESENTATION) node.removeAttribute(name);
    for (const name of ['href', 'src', 'poster']) {
      const value = node.getAttribute(name);
      const resolved = value && !/^\s*#/.test(value) ? absolute(value, base) : null;
      if (resolved) node.setAttribute(name, resolved);
    }
    const srcset = node.getAttribute('srcset');
    if (srcset) node.setAttribute('srcset', absoluteSrcset(srcset, base));
    if (node.tagName.toLowerCase() === 'img' && placeholderImage(node.getAttribute('src'))) {
      for (const attr of Array.from(node.attributes)) {
        if (!attr.name.startsWith('data-')) continue;
        const candidates = srcsetAddresses(attr.value);
        if (!candidates.length || !IMAGE_FILE.test(candidates[0])) continue;
        const resolved = absolute(candidates[0], base);
        if (!resolved) continue;
        node.setAttribute('src', resolved);
        break;
      }
    }
  }
  return copy;
}

/** Blocs de texte terminaux : ceux qu'un bloc remis perd quand le résultat les lit déjà. */
const LEAF_BLOCKS = 'p, li, figcaption, h1, h2, h3, h4, h5, h6, blockquote, dt, dd, td, th, caption, div';

/** Un bloc enfant qui porte encore quelque chose à lire (un bloc vidé ne compte plus). */
function readableBlock(child: Element): boolean {
  return BLOCKS.has(child.tagName.toLowerCase()) && (!!(child.textContent || '').trim() || !!child.querySelector('img, ' + MEDIA_TAGS));
}

/**
 * Retire de `el` (jamais `el` lui-même) chaque bloc terminal que le résultat
 * lit déjà (RG-02 : la légende d'une image perdue, une entrée de liste déjà
 * lue), des plus profonds aux englobants — une entrée dont les sous-entrées
 * sont lues est jugée sur son propre texte (une bibliographie de Wikipédia) —,
 * puis chaque image que le résultat montre déjà (la figure remise pour sa
 * légende n'en double pas la photo). Un paragraphe qui mêle une phrase lue et
 * une phrase perdue reste entier : un doublon plutôt qu'une perte.
 */
function withoutWhatIsRead(el: Element, base: string, alreadyRead: (unit: Unit) => boolean, images: Set<string>): void {
  // `alreadyRead` : lue TELLE QUELLE — ses phrases comme phrases du résultat,
  // ou son texte comme un bloc du résultat (RC-02 : « 4 GB » lu dans « 4 GB of
  // RAM », l'entrée d'un avis lue dans son résumé, sortaient de la copie).
  if (!el.firstElementChild) return;
  const leaves = Array.from(el.querySelectorAll(LEAF_BLOCKS)) as Element[];
  for (let i = leaves.length - 1; i >= 0; i--) {
    const leaf = leaves[i];
    if (!el.contains(leaf)) continue;
    // Une case COURTE (une étiquette, une valeur sans phrase) ne sort jamais
    // seule : l'avis AVI-1751 du CERT-FR perdait l'étiquette « Référence »,
    // lue en tête de son tableau « Exploitation ». Sa ligne sort entière si
    // chaque case est lue, sinon elle reste (campagne 1.12.0-r2). Une case qui
    // porte une phrase, et les blocs dans une case (un tableau de mise en
    // page), suivent la règle commune : une phrase déjà lue n'y est jamais
    // doublée (relecture).
    const row = leaf.parentElement;
    if (row && row !== el && row.tagName.toLowerCase() === 'tr' && /^t[dh]$/i.test(leaf.tagName) && !Array.from(leaf.children).some(readableBlock)) {
      const cell = unitOf(leaf, base, false);
      if (!cell.tracked.length) {
        if (Array.from(row.children).every((other) => alreadyRead(unitOf(other, base, false)))) row.remove();
        continue;
      }
    }
    if (!Array.from(leaf.children).some(readableBlock)) {
      if (alreadyRead(unitOf(leaf, base, false))) leaf.remove();
      continue;
    }
    // Un bloc mêlé (« Les alliés : » puis la légende en paragraphes) : son
    // propre texte, hors de ses blocs, sort s'il est déjà lu.
    const own = Array.from(leaf.childNodes).filter((node) => node.nodeType === 3
      || (node.nodeType === 1 && !BLOCKS.has((node as Element).tagName.toLowerCase()) && !(node as Element).matches('img, ' + MEDIA_TAGS) && !(node as Element).querySelector('img, ' + MEDIA_TAGS)));
    const text = own.map((node) => node.textContent || '').join('').replace(/\s+/g, ' ').trim();
    if (text && alreadyRead(new Unit(leaf, [text], []))) for (const node of own) node.parentNode?.removeChild(node);
  }
  for (const img of Array.from(el.querySelectorAll('img')) as Element[]) {
    if (!imageAddresses(img, base, false).some((address) => images.has(sameImage(address)))) continue;
    const holder = img.parentElement?.tagName.toLowerCase() === 'picture' && img.parentElement !== el ? img.parentElement : img;
    if (holder !== el) holder.remove();
  }
}

/** Phrases d'un bloc du résultat, et occurrences de chacune, qui votent pour sa place. */
const PLACE_SENTENCES = 8;
const PLACE_CANDIDATES = 16;

/** Un bloc du résultat et le bloc du conteneur où il se situe (-1 : introuvable). */
interface Placed { el: Element; place: number }

/** Une boîte repliée, ou un sommaire : ce qu'elle porte ne se lit pas avec ce qui l'entoure. */
const BOXES = 'details, nav';

/** Le bloc qui porte le résultat de Readability (`div.page`), ou la racine. */
const resultPage = (root: Element) => (root.children.length === 1 ? root.firstElementChild! : root);

/**
 * Readability n'a gardé que des cartes : toutes les phrases du résultat sont
 * dans un lien (blog de Docker). Rien de ce résultat n'est l'article, même un
 * extrait qui en reprend le début : le premier paragraphe de « My 2026 in
 * Agents », lu dans la carte de l'article lui-même, manquait en tête (1.12.1).
 */
function onlyLinkedCards(root: Element, base: string): boolean {
  const said = unitsOf(resultPage(root), base).filter((unit) => unit.tracked.length > 0);
  return said.length > 0 && said.every((unit) => unit.el.closest('a[href]'));
}

/** Chaque bloc du résultat, dans son ordre, et sa place dans le conteneur. */
function locate(root: Element, index: FrameIndex, base: string): Placed[] {
  const placed: Placed[] = [];
  let previous = -1;
  for (const unit of unitsOf(resultPage(root), base)) {
    // Le bloc du conteneur qui porte le plus de ses phrases ; à égalité, le
    // premier après le bloc précédent (RC-06 : une phrase reprise dans un
    // encadré « Key points » plus haut ne déplace pas le paragraphe).
    const votes = new Map<number, number>();
    for (const s of unit.tracked.slice(0, PLACE_SENTENCES)) {
      for (const at of (index.all.get(s) ?? []).slice(0, PLACE_CANDIDATES)) votes.set(at, (votes.get(at) ?? 0) + 1);
    }
    let place = -1;
    let best = 0;
    for (const [at, count] of [...votes].sort((a, b) => a[0] - b[0])) {
      const better = count > best || (count === best && place <= previous && at > previous);
      if (better) { place = at; best = count; }
    }
    if (place < 0 && !unit.tracked.length) {
      const at = index.allBlocks.get(unit.norm.trim()) ?? [];
      place = at.find((i) => i > previous) ?? at[0] ?? -1;
    }
    if (place < 0) {
      for (const addresses of unit.images) {
        const at = addresses.map((address) => index.images.get(sameImage(address))?.[0]).find((i) => i !== undefined);
        if (at !== undefined) { place = at; break; }
      }
    }
    placed.push({ el: unit.el, place });
    if (place >= 0) previous = place;
  }
  return placed;
}

/** Un intertitre d'une section (`h2` à `h6` ; `<h1>`, le titre, n'en ouvre pas). */
const SECTION_HEADING = /^h[2-6]$/i;
/**
 * Le titre lié d'un produit classé : hors de son lien, seulement son rang
 * (« 1/ <a>La centrale vapeur … à 299 €</a> », Les Numériques, campagne
 * 1.12.0-r3). Un titre lié sans rang est celui d'une carte.
 */
function rankedTitle(el: Element): boolean {
  let beside = '';
  const visit = (node: Node) => {
    if (node.nodeType === 3) beside += node.textContent || '';
    else if (node.nodeType === 1 && (node as Element).tagName.toLowerCase() !== 'a') node.childNodes.forEach(visit);
  };
  visit(el);
  return /^h[2-4]$/i.test(el.tagName) && !!el.querySelector('a[href]') && /^(?:n[°º]\s*|#\s*)?\d{1,3}\s*[/.):–—-]$/i.test(beside.trim());
}
/** Un lien vers une autre page posé dans un intertitre : une carte, ou une liste de cartes. */
function leadsElsewhere(el: Element): boolean {
  return (Array.from(el.querySelectorAll(CARD_HEADING)) as Element[])
    .some((found) => !((found.closest('a') ?? found.querySelector('a'))?.getAttribute('href') || '').trim().startsWith('#'));
}

/**
 * Les SECTIONS de l'article qui suivent le corps lu (campagne 1.11.5-r3) :
 * un intertitre du GABARIT des intertitres du corps — même balise, même
 * classe non vide qu'un intertitre du corps lu, ou qu'un intertitre placé
 * avant lui (lu, ou de l'en-tête de l'article) qui titre du texte
 * (« Résumé », « Risques » du CERT-FR) —, et ce qu'il titre, jusqu'à un
 * intertitre d'un autre gabarit de même niveau ou plus haut. Un intertitre
 * d'en-tête qui ne titre que des liens ne compte pas : l'encart « Quick
 * links » de Google Research, en tête, a la même classe que sa copie après
 * le corps, suivie d'une visionneuse d'images. Une alerte du CERT-FR range « Documentation » (les références
 * et les CVE) et « Gestion détaillée du document » (l'historique des mises à
 * jour) sous des `h2.fr-h2` comme « Résumé » et « Risques », mais hors du
 * parent de « Solutions », où Readability s'arrête : 5 alertes sur 8 les
 * perdaient. Seulement une section qui porte du texte : un bloc qui n'est
 * ni fait de liens, ni une carte, ni une liste de cartes (une seule ligne
 * « 09 décembre 2026 · Version initiale » suffit) — un
 * « More posts » du gabarit du corps qui ne titre que des cartes ne revient
 * pas, son intertitre non plus. Des intertitres sans classe ne disent rien :
 * ce qui suit le corps sous un `<h2>` nu reste dehors, comme avant.
 */
function sectionsAfter(units: Unit[], first: number, last: number, kept: (i: number) => boolean, card: (i: number) => boolean, base: string, sectionOf: Map<number, number>): Set<number> {
  const out = new Set<number>();
  if (first < 0) return out;
  const shapeOf = (el: Element) => {
    const name = (el.getAttribute('class') || '').trim();
    return name ? `${el.tagName.toLowerCase()}.${name}` : null;
  };
  // Un intertitre d'en-tête ne compte que s'il titre du texte : l'encart
  // « Quick links » de Google Research, en tête, ne titre que des liens.
  const headsText = (i: number) => {
    const next = units[i + 1];
    return !!next && !SECTION_HEADING.test(next.el.tagName) && !next.excluded && !card(i + 1) && !!next.norm.trim() && !mostlyLinks(next.el, base);
  };
  const shapes = new Set<string>();
  for (let i = 0; i <= last; i++) {
    const unit = units[i];
    if (!SECTION_HEADING.test(unit.el.tagName) || unit.excluded || card(i) || (i < first && !(kept(i) && headsText(i)))) continue;
    const own = shapeOf(unit.el);
    if (own) shapes.add(own);
  }
  if (!shapes.size) return out;
  let level = 0;
  let container: Element | null = null;
  let section: number[] = [];
  let carries = false;
  const close = () => {
    if (carries) for (const i of section) { out.add(i); sectionOf.set(i, section[0]); }
    section = [];
    carries = false;
  };
  for (let i = last + 1; i < units.length; i++) {
    const unit = units[i];
    // Un `<h1>` (un article suivant) referme la section, et la sortie du
    // bloc de son intertitre aussi (relecture M-1 : un encart « Become a
    // member » placé après elle revenait).
    if (unit.el.tagName.toLowerCase() === 'h1' || (level && !container!.contains(unit.el))) {
      close();
      level = 0;
      if (unit.el.tagName.toLowerCase() === 'h1') continue;
    }
    if (SECTION_HEADING.test(unit.el.tagName)) {
      const own = shapeOf(unit.el);
      const depth = Number(unit.el.tagName[1]);
      if (own && shapes.has(own) && !unit.excluded && !card(i)) {
        close();
        level = depth;
        container = unit.el.parentElement;
        section.push(i);
        continue;
      }
      if (!level || depth <= level) {
        close();
        level = 0;
        continue;
      }
    }
    // Rien de fait de liens dans une section, sauf juste sous un de ses
    // intertitres (« Quels sont les e-commerçants participants ? » puis la
    // liste des enseignes en liens, Frandroid) : une liste « Tous les
    // derniers bons plans » (vignettes et titres liés) revenait après la FAQ.
    // Une liste de références dont chaque entrée porte son libellé
    // (« Documentation » du CERT-FR) n'est pas faite de liens.
    const underHeading = section.length > 0 && section[section.length - 1] === i - 1 && SECTION_HEADING.test(units[i - 1].el.tagName);
    if (!level || unit.excluded || card(i) || leadsElsewhere(unit.el) || (!underHeading && mostlyLinks(unit.el, base))) continue;
    section.push(i);
    carries ||= !!unit.norm.trim() && !mostlyLinks(unit.el, base);
  }
  close();
  return out;
}

/**
 * Les sections (`starts`, leur premier bloc) écrites deux fois de suite, pour
 * deux mises en page (mobile, bureau) : une seule revient. Même texte, et rien
 * entre les deux qui ne soit écrit deux fois aussi — le « Prix : 49 euros » de
 * deux téléphones, chacun sous le sien, n'est pas une copie (campagne
 * 1.12.0-r3).
 */
function sectionsWrittenTwice(units: Unit[], starts: number[], sectionOf: Map<number, number>): Set<number> {
  const blocks = new Map<number, string[]>(starts.map((start) => [start, []]));
  for (const [i, start] of sectionOf) blocks.get(start)!.push(`${units[i].norm.trim()}\u0000${units[i].images.map((variants) => variants[0]).join(' ')}`);
  const keys = starts.map((start) => blocks.get(start)!.join('\u0001'));
  const count = new Map<string, number>();
  for (const key of keys) count.set(key, (count.get(key) ?? 0) + 1);
  const twice = new Set<number>();
  const seen = new Map<string, number>();
  /** Combien de sections écrites une seule fois avant celle-ci. */
  let once = 0;
  keys.forEach((key, n) => {
    if (count.get(key) === 1) { once++; return; }
    if (seen.get(key) === once) twice.add(starts[n]);
    seen.set(key, once);
  });
  return twice;
}

/** Une marge à droite (`mr-2`, `mx-3`, `me-2`, `pr-1`), à gauche (`ml-3`, `ms-2`), un écart entre enfants (`gap-2`, `space-x-1`). */
const MARGIN_RIGHT = /^(?:[\w-]+:)*-?(?:mr|mx|me|pr|px|pe)-/;
const MARGIN_LEFT = /^(?:[\w-]+:)*-?(?:ml|mx|ms|pl|px|ps)-/;
const CHILD_GAP = /^(?:[\w-]+:)*(?:gap|gap-x|space-x|column-gap)-/;
/** Ce qui commence un nombre ou un prix : deux nombres voisins ne font jamais un seul nombre (« $1600 », « $1900 », « 16% off » de The Verge). */
const NUMBER_START = /^[\d$€£¥]/;
const classTokens = (el: Element | null) => (el?.getAttribute('class') || '').split(/\s+/).filter(Boolean);

/**
 * Deux éléments de la page que le lecteur voit séparés : pas voisins (un
 * blanc, un texte ou un autre élément entre eux), ou voisins avec une marge
 * ou un écart entre eux (Tailscale : `span.mx-3`, `span.ml-3`), ou deux
 * nombres voisins (le prix, l'ancien prix et la remise de The Verge, en
 * classes hachées : « $1600 », « $1900 », « 16% off »). « 12 » puis
 * « ,99 € », une lettrine, restent d'un seul tenant.
 */
function spacedApart(left: Element, right: Element): boolean {
  if (left.nextSibling !== right) return true;
  return classTokens(left).some((token) => MARGIN_RIGHT.test(token)) || classTokens(right).some((token) => MARGIN_LEFT.test(token))
    || classTokens(left.parentElement).some((token) => CHILD_GAP.test(token))
    || (/\d$/.test((left.textContent || '').trim()) && NUMBER_START.test((right.textContent || '').trim()));
}

/**
 * Verse les blocs remis dans le résultat, chacun à sa place dans l'ordre de
 * la page (RG-03) : avant le premier bloc du résultat qui le suit dans le
 * conteneur, sinon après le dernier qui le précède ; en tête du résultat
 * quand aucun bloc du résultat ne se lit dans le conteneur. Un bloc du
 * résultat qu'on ne retrouve pas dans le conteneur (une date, un texte que
 * Readability a retouché) suit le bloc qui le suit : rien ne s'insère entre
 * eux (la date d'une carte reste sur sa carte, Docker). Un bloc remis n'entre
 * pas dans une boîte (`BOXES`) où la page ne le met pas : le chapeau et la
 * photo de tech-wd tombaient dans son sommaire replié, la conclusion de Clubic
 * dans la dernière réponse de sa FAQ (campagne 1.12.0-r3).
 */
function placeInResult(root: Element, picked: Array<{ el: Element; place: number; source: Element }>, placed: Placed[], units: Unit[]): void {
  const page = resultPage(root);
  // Les blocs situés, chacun avec ce qui le précède et le suit d'introuvable :
  // on insère avant le premier, ou après le dernier.
  const own: Array<{ place: number; lead: Element; trail: Element }> = [];
  placed.forEach(({ place }, r) => {
    if (place < 0) return;
    let first = r;
    while (first > 0 && placed[first - 1].place < 0) first--;
    let last = r;
    while (last + 1 < placed.length && placed[last + 1].place < 0) last++;
    own.push({ place, lead: placed[first].el, trail: placed[last].el });
  });
  // Par place croissante : le premier du résultat (le plus petit rang) parmi
  // ceux qui suivent une place, le dernier parmi ceux qui la précèdent.
  const sorted = own.map((mine, rank) => ({ place: mine.place, rank })).sort((a, b) => a.place - b.place);
  const firstAfter = new Array<number>(sorted.length);
  const lastUpTo = new Array<number>(sorted.length);
  for (let k = sorted.length - 1; k >= 0; k--) firstAfter[k] = Math.min(sorted[k].rank, k + 1 < sorted.length ? firstAfter[k + 1] : Infinity);
  for (let k = 0; k < sorted.length; k++) lastUpTo[k] = Math.max(sorted[k].rank, k > 0 ? lastUpTo[k - 1] : -Infinity);
  /** Le rang du premier élément de `sorted` dont la place dépasse `place`. */
  const boundary = (place: number) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].place > place) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  /** `at`, un bloc du résultat situé à `place`, ou la plus grande boîte autour de lui où la page ne met pas `source`. */
  const outOfBox = (at: Element, place: number, source: Element): Element => {
    let ref = at;
    let twin = units[place].el.closest(BOXES);
    for (let box = at.closest(BOXES); box && page.contains(box); box = box.parentElement?.closest(BOXES) ?? null) {
      while (twin && twin.tagName !== box.tagName) twin = twin.parentElement?.closest(BOXES) ?? null;
      if (twin ? !twin.contains(source) : !source.closest(box.tagName.toLowerCase())) ref = box;
      twin = twin?.parentElement?.closest(BOXES) ?? null;
    }
    // Un lien non plus : tout le corps d'un article de Docker tombait dans celui
    // d'une carte « à lire aussi », dont l'extrait reprend l'article (1.12.1).
    const link = ref.parentElement?.closest('a');
    if (link && page.contains(link) && !units[place].el.closest('a')?.contains(source)) ref = link;
    return ref;
  };
  /** Le dernier bloc versé après un bloc du résultat (ou en tête) : le suivant va après lui. */
  let tail: { after: Element | null; inserted: Element } | null = null;
  // Un élément EN LIGNE remis (une date, une durée de lecture, un `<span>`)
  // est entouré d'espaces : la page le séparait de son voisin par un bloc ou
  // par une marge, et deux remis côte à côte se collaient (« November 6,
  // 202623 minute read », campagne 1.11.5-r3). Entre deux blocs, une espace
  // ne se voit pas. Pas entre deux remis VOISINS dans la page sans marge ni
  // écart entre eux : un prix ou un mot écrit en deux `<span>` (« 12 »
  // « ,99 € », une lettrine) reste d'un seul tenant (relecture M-2).
  const inline = (n: number) => !BLOCKS.has(picked[n].el.tagName.toLowerCase());
  const glued = (n: number) => n > 0 && inline(n - 1) && inline(n) && !spacedApart(picked[n - 1].source, picked[n].source);
  for (let n = 0; n < picked.length; n++) {
    const { el, place, source } = picked[n];
    const html = !inline(n) ? el.outerHTML : `${glued(n) ? '' : ' '}${el.outerHTML}${n + 1 < picked.length && glued(n + 1) ? '' : ' '}`;
    const k = boundary(place);
    const next = k < sorted.length ? own[firstAfter[k]] : null;
    const before = k > 0 ? own[lastUpTo[k - 1]] : null;
    const previous = before ? outOfBox(before.trail, before.place, source) : null;
    // La fin d'une boîte (une réponse de FAQ) suit ce qui la précède dans la
    // boîte, plutôt que de précéder ce qui la suit dehors.
    const box = source.closest(BOXES);
    const endsBox = !!box && !!before && !!next && box.contains(units[before.place].el) && !box.contains(units[next.place].el)
      && !!previous!.parentElement?.closest(box.tagName.toLowerCase());
    if (next && !endsBox) {
      outOfBox(next.lead, next.place, source).insertAdjacentHTML('beforebegin', html);
      continue;
    }
    const ref: Element | null = tail && tail.after === previous ? tail.inserted : previous;
    if (ref) {
      ref.insertAdjacentHTML('afterend', html);
      tail = { after: previous, inserted: ref.nextElementSibling! };
    } else {
      page.insertAdjacentHTML('afterbegin', html);
      tail = { after: null, inserted: page.firstElementChild! };
    }
  }
}

/** Les premiers et les derniers mots d'une phrase retouchée, que le résultat lit encore. */
const RETOUCH_WORDS = 5;
/** Ce que Readability peut ôter du milieu d'une phrase retouchée (un appel de note) ; au-delà, elle est perdue. */
const RETOUCH_SLACK = 40;

/** Nœuds sans texte admis avant un intertitre qui ouvre son bloc (coût). */
const ANCHOR_BLANKS = 12;

/** Les premiers mots du titre qui reconnaissent son `<h1>`. */
const TITLE_WORDS = 5;

/**
 * Le `<h1>` du titre, que le lecteur affiche à part : il commence par les
 * premiers mots du titre, son dernier mot mis à part — Readability coupe un
 * titre trop long (« … après avoir é... », Les Numériques).
 */
function isTitle(unit: Unit, title: string): boolean {
  return unit.el.tagName.toLowerCase() === 'h1' && titleLike(unit.norm.trim(), title);
}

/**
 * Le texte normalisé `own` est-il le titre `title` (normalisé, encadré
 * d'espaces) ? Il commence par ses premiers mots, ou le titre le contient en
 * entier — à partir de trois mots : un nom de site seul (« TechDaily ») que
 * `<title>` répète n'est pas le titre.
 */
function titleLike(own: string, title: string): boolean {
  const words = title.trim().split(' ').filter(Boolean);
  if (!own || !words.length) return false;
  const opening = words.slice(0, Math.max(1, Math.min(TITLE_WORDS, words.length - 1))).join(' ');
  return own.startsWith(opening) || (own.split(' ').length >= 3 && reads(title, own));
}

// ── Les médias de la suite du corps (REG-246) ───────────────────────
// Clubic range chaque photo d'un dossier entre deux blocs du corps, dans son
// propre gabarit (`div.image-content` > `<picture>` + `<figcaption>`), pas
// dans celui du texte (`div.slate-content`). Quand Readability ne garde que
// le début du dossier, la garde remet la SUITE du corps — les blocs qui ont le
// gabarit des derniers blocs lus — et les photos de cette suite restaient
// dehors : 5 photos sur 7, 4 légendes sur 8.
//
// Une suite de parties de figure (image, vidéo, figure, légende) comprise
// ENTRE deux blocs du corps lu — le dernier bloc lu ou un bloc de la suite
// avant, un bloc de la suite après — en fait partie, si l'une d'elles montre
// un média hors d'un lien vers une autre page. Ni une bannière liée vers un
// partenaire avec sa mention « Publicité », ni une carte « à lire aussi », ni
// ce qui suit la fin du corps (rien de la suite après) ne reviennent.
// Même règle dans le repli du navigateur (`src/utils/extractContent.ts`).

/** Les parties d'une figure : l'image, le média, la figure entière, sa légende. */
const FIGURE_PARTS = new Set(['picture', 'img', 'figure', 'video', 'audio', 'iframe', 'figcaption']);

function figurePart(unit: Unit): boolean {
  return FIGURE_PARTS.has(unit.el.tagName.toLowerCase()) || !!unit.el.closest('figcaption');
}

/** Le bloc montre-t-il un média hors d'un lien vers une autre page (ni icône) ? */
function ownMedia(unit: Unit): boolean {
  if (!unit.images.length) return false;
  const media = [unit.el, ...Array.from(unit.el.querySelectorAll('img, video, audio, iframe')) as Element[]]
    .filter((el) => /^(?:img|video|audio|iframe)$/i.test(el.tagName) && !(el.tagName.toLowerCase() === 'img' && isIcon(el)));
  return media.some((el) => {
    const link = el.closest('a');
    return !link || zoomedImage(el, link);
  });
}

/** `caption` est-il la légende (`<figcaption>`) de la photo `image`, dans le même conteneur ? */
function captionFor(caption: Unit, image: Unit): boolean {
  const el = caption.el.tagName.toLowerCase() === 'figcaption' ? caption.el : caption.el.closest('figcaption');
  if (!el || caption.images.length || !image.images.length || !figurePart(image)) return false;
  for (let up = el.parentElement, depth = 0; up && depth < 2; up = up.parentElement, depth++) if (up.contains(image.el)) return true;
  return false;
}

/** Les parties de figure comprises entre deux blocs du corps lu, après le dernier (`last`). */
function enclosedMedia(units: Unit[], first: number, last: number, suiteBlock: (i: number) => boolean, card: (i: number) => boolean): Set<number> {
  const out = new Set<number>();
  if (first < 0 || last < 0) return out;
  for (let i = last + 1; i < units.length; i++) {
    if (!figurePart(units[i])) continue;
    let end = i;
    while (end + 1 < units.length && figurePart(units[end + 1])) end++;
    const opened = i - 1 === last || suiteBlock(i - 1);
    const closed = end + 1 < units.length && suiteBlock(end + 1);
    if (opened && closed) {
      const run: number[] = [];
      for (let k = i; k <= end; k++) if (!units[k].excluded && !card(k)) run.push(k);
      if (run.some((k) => ownMedia(units[k]))) for (const k of run) out.add(k);
    }
    i = end;
  }
  return out;
}

/** Le résultat de Readability, sans perte de ce que le conteneur de la page porte (voir plus haut). */
/**
 * Les entités HTML d'un texte (`l&rsquo;iPhone`), lues : Readability rend le
 * `headline` JSON-LD tel que la page l'écrit, et Numerama y met des entités ;
 * la garde ne reconnaissait plus le `<h1>` du titre (campagne 1.12.0-r2).
 * Seules les entités sont lues, jamais un `<` du titre.
 */
function decodedEntities(text: string, parse: (html: string) => Element): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/gi, (entity) => parse(entity).textContent || entity);
}

function withoutLoss(pass: Pass, parse: (html: string) => Element, base: string): ExtractedArticle {
  const frame = pass.frame;
  if (!frame) return pass.article;
  const { units } = frame;
  const root = parse(pass.article.content);
  const onlyCards = onlyLinkedCards(root, base);
  const kept = keptOf(root, base);
  const title = ` ${normalized(decodedEntities(pass.article.title, parse))} `;
  const scan: Scan = { left: SCAN_FACTOR * (normalizedLength(pass.textContent) + frameLength(units)) + SCAN_FLOOR };
  const index = indexOf(units);
  // Ce que `reader` lit (le titre, que le lecteur affiche à part, compris).
  const sentenceRead = (reader: Kept, s: string) => reads(title, s) || holds(reader, s, scan);
  const textRead = (reader: Kept, unit: Unit) => {
    if (unit.tracked.length) {
      return unit.tracked.every((s) => sentenceRead(reader, s))
        && unit.shortLeaves.every((t) => reads(title, t) || readsWithin(reader, t, scan));
    }
    const text = unit.norm.trim();
    return !text || reads(title, text) || readsWithin(reader, text, scan);
  };
  const imagesRead = (reader: Kept, unit: Unit) => unit.images.every((variants) => variants.some((address) => reader.images.has(sameImage(address))));
  const fullyRead = (reader: Kept) => (unit: Unit) => textRead(reader, unit) && imagesRead(reader, unit);
  // Une entrée ne sort d'une copie remise que lue telle quelle (RC-02).
  const asIs = (unit: Unit) => {
    if (!imagesRead(kept, unit)) return false;
    if (unit.tracked.length) return unit.tracked.every((s) => kept.sentences.has(s) || reads(title, s));
    return unit.parts.every((part) => kept.blocks.has(part) || reads(title, part));
  };

  // Les blocs que le résultat lit : tout le texte, ou un paragraphe retouché
  // (plus bas) — un bloc d'au moins 25 caractères est une borne du corps lu.
  // Jugés à la demande : un bloc court n'est cherché que s'il est candidat
  // (coût).
  const textMemo: Array<boolean | undefined> = [];
  const text = (i: number) => textMemo[i] ??= textRead(kept, units[i]);
  // Retouché : un paragraphe (pas une liste, un tableau, une figure, dont les
  // entrées lues sont ôtées de la copie) dont le résultat lit au moins la
  // moitié des phrases, et le début et la fin de chacune des autres — une
  // phrase que Readability a touchée en son milieu (un appel de note retiré).
  // Une phrase dont le début ou la fin ne se lit pas est perdue : le
  // paragraphe revient.
  // Le début et la fin se lisent dans un même passage du résultat, dans
  // l'ordre, à moins de la longueur de la phrase plus `RETOUCH_SLACK` (RC-05 :
  // lus n'importe où, « passera de 3 à 5 % » se perdait).
  const nearlyRead = (s: string) => {
    const words = s.split(' ');
    return words.length > 2 * RETOUCH_WORDS
      && kept.text.near(words.slice(0, RETOUCH_WORDS).join(' '), words.slice(-RETOUCH_WORDS).join(' '), s.length + RETOUCH_SLACK, scan);
  };
  const retouched = (i: number) => {
    const unit = units[i];
    if (unit.tracked.length < 2 || text(i) || unit.el.querySelector(LEAF_BLOCKS)) return false;
    const unread = unit.tracked.filter((s) => !sentenceRead(kept, s));
    return unread.length * 2 <= unit.tracked.length && unread.every(nearlyRead);
  };
  // Les bornes du corps lu sont les blocs du conteneur où se situe un bloc du
  // résultat (`locate`), d'au moins 25 caractères et pas faits de liens —
  // pas un bloc dont le résultat lit le texte ailleurs (RC-07 : sur le blog de
  // GitHub, l'extrait d'une carte « liés » qui reprend le chapeau faisait du
  // titre à la carte un seul trou, « Tags: » et « Table of Contents » compris).
  const placedInResult = locate(root, index, base);
  const located = new Set(placedInResult.map((mine) => mine.place).filter((place) => place >= 0));
  // Une carte (« liés », « More on Git ») que Readability a gardée n'est une
  // borne que si le résultat n'a rien d'autre, et un bloc fait de liens que
  // s'il n'a que cela : chez Docker, il n'a que les cartes (une liste de
  // liens), et c'est ce qui les précède qui est l'article.
  // Ni un `<h1>` (le titre de la page, qu'une carte reprend : Docker), ni le texte du titre.
  const headline = (i: number) => units[i].el.tagName.toLowerCase() === 'h1' || titleLike(units[i].norm.trim(), title);
  const body = (i: number) => located.has(i) && units[i].norm.trim().length >= TRACKED_MIN && !mostlyLinks(units[i].el, base) && !headline(i);
  const cards = new Map<number, boolean>();
  const cardHolders = new Map<Element, boolean>();
  const card = (i: number) => {
    let known = cards.get(i);
    if (known === undefined) cards.set(i, known = inCard(units[i].el, frame.root, cardHolders));
    return known;
  };
  const plain = units.some((_, i) => body(i) && !card(i));
  const anyBody = units.some((_, i) => body(i));
  const loose = (i: number) => located.has(i) && units[i].norm.trim().length >= TRACKED_MIN && !headline(i);
  const bound = (i: number) => (anyBody ? body(i) && !(plain && card(i)) : loose(i));
  const first = units.findIndex((_, i) => bound(i));
  let last = -1;
  for (let i = units.length - 1; i >= 0 && last < 0; i--) if (bound(i)) last = i;

  // Le gabarit du corps lu : les parents de ses blocs, leur balise et leur classe.
  const shape = (el: Element | null) => {
    const name = (el?.getAttribute('class') || '').trim();
    return el && name ? `${el.tagName.toLowerCase()}.${name}` : null;
  };
  // Celui des DERNIERS blocs lus : le chapeau de GitHub a la classe des
  // extraits de ses cartes « liés », qui ne sont pas la suite du corps (RC-07).
  const parents = new Set<Element | null>();
  const shapes = new Set<string>();
  for (let i = last, n = 0; i >= first && first >= 0 && n < SUITE_BOUNDS; i--) {
    if (!bound(i)) continue;
    n++;
    parents.add(units[i].el.parentElement);
    const own = shape(units[i].el.parentElement);
    if (own) shapes.add(own);
  }
  const short = normalizedLength(pass.textContent) < READABILITY_CHAR_THRESHOLD;
  // La suite du corps : après le dernier bloc lu, ce qui a son gabarit.
  const inSuite = (i: number) => {
    const parent = units[i].el.parentElement;
    return i > last && (short || parents.has(parent) || shapes.has(shape(parent) ?? '')) && !card(i);
  };
  const enclosed = enclosedMedia(units, first, last, (i) => inSuite(i) && !mostlyLinks(units[i].el, base), card);

  // Les blocs que la page certifie (PREUVE).
  const proven = new Set<number>();
  for (const s of frame.evidence) {
    if (sentenceRead(kept, s)) continue;
    const at = placeIn(units, index, s, scan);
    if (at >= 0) proven.add(at);
  }

  // L'en-tête de l'article (RC-08) : ce qui précède son titre n'en est que
  // dans le même habillage que lui — l'ancêtre le plus large du `<h1>` qui ne
  // contient pas le corps lu (le surtitre d'Ars, le crédit de l'image de
  // TechCrunch) ; un bandeau « tendances » placé avant, dans le `<main>`, non.
  const heading = first < 0 ? -1 : units.findIndex((unit, i) => i < first && isTitle(unit, title));
  let header: Element | null = null;
  if (heading >= 0) {
    header = units[heading].el;
    while (header.parentElement && header.parentElement !== frame.root && !header.parentElement.contains(units[first].el)) header = header.parentElement;
  }
  const inHeader = (i: number) => heading < 0 || i > heading || header!.contains(units[i].el);
  const sectionOf = new Map<number, number>();
  const sections = sectionsAfter(units, first, last, (i) => located.has(i) || (i < first && inHeader(i)), card, base, sectionOf);
  // Une section que le résultat porte déjà toute, telle quelle — intertitre,
  // phrases, entrées, images —, est une copie de mise en page (mobile,
  // bureau) dont Readability a gardé l'autre exemplaire : elle ne revient pas
  // (relecture, campagne 1.12.0-r2). Il suffit qu'un bloc manque, ou ne se
  // lise qu'ailleurs dans un autre bloc (« cf. section Documentation » du
  // CERT-FR), pour qu'elle revienne entière.
  const copyRead = (unit: Unit) => imagesRead(kept, unit) && unit.tracked.every((s) => kept.sentences.has(s)) && unit.parts.every((part) => kept.blocks.has(part) || reads(title, part));
  const copiedSections = new Set<number>(sectionOf.values());
  for (const [i, start] of sectionOf) if (!copyRead(units[i])) copiedSections.delete(start);
  // Une section égale à une autre par hasard n'est pas une copie : celle qui la
  // précède revient, elle aussi (« Téléphone B », puis son « Prix » égal à
  // celui du A, campagne 1.12.0-r3). Une mise en page copie de suite.
  const starts = [...new Set(sectionOf.values())].sort((a, b) => a - b);
  starts.forEach((start, n) => { if (n > 0 && !copiedSections.has(starts[n - 1])) copiedSections.delete(start); });
  const writtenTwice = sectionsWrittenTwice(units, starts, sectionOf);
  // Une liste du corps (trou ou suite) dont chaque entrée porte du texte hors
  // lien (« au lieu de 149 € »), ou qui suit un intertitre remis, est du corps
  // même faite de liens (RC-03 : les vingt offres d'un bon plan de Clubic).
  const LIST = /^(?:ul|ol)$/i;
  const HEADING_TAG = /^h[1-6]$/i;
  const bodyList = (i: number) => first < i && LIST.test(units[i].el.tagName)
    && ((wanted[wanted.length - 1] === i - 1 && HEADING_TAG.test(units[i - 1].el.tagName)) || entriesCarryText(units[i].el));
  const wanted: number[] = [];
  /** Les blocs remis entiers, sans en ôter ce que le résultat lit déjà. */
  const whole = new Set<number>();
  /** Parmi eux, les légendes : entières seulement juste après leur photo. */
  const captions = new Set<number>();
  /** Les intertitres du résultat, puis ceux que la garde y remet. */
  const shownHeadings = new Set((Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6')) as Element[]).map((heading) => normalized(blocksOf(heading).join(' '))));
  /**
   * Un intertitre que le résultat ne porte ni à sa place ni comme intertitre
   * ailleurs — le sommaire qui le cite n'en est pas un (« Proxy header
   * risks », CSS-Tricks, campagne 1.12.0-r3) —, et qui titre un bloc de phrases que le résultat a, lui, à sa place : le
   * libellé d'une vidéo (« Watch the film », blog de Google Research), le nom
   * d'un produit suivi de son prix en lien, non.
   */
  const lostHeading = (i: number) => {
    const own = units[i].norm.trim();
    const next = units[i + 1];
    return SECTION_HEADING.test(units[i].el.tagName) && !!own && !located.has(i) && !shownHeadings.has(own) && !reads(title, own)
      && !!next && located.has(i + 1) && next.tracked.length > 0 && !SECTION_HEADING.test(next.el.tagName) && !mostlyLinks(next.el, base);
  };
  // Un intertitre n'est lu que comme intertitre : « Conclusion » dans une
  // phrase ne titre rien (blog de Docker, campagne 1.12.0-r3).
  const titles = (unit: Unit) => SECTION_HEADING.test(unit.el.tagName) && !!unit.norm.trim() && !mostlyLinks(unit.el, base);
  /** Le dernier intertitre laissé parce que ses mots se lisent ailleurs. */
  let untitled = -2;
  /**
   * Le bloc `i`, remis, est dans la même fiche courte que cet intertitre, et
   * elle porte un prix : « Meilleur prix 57,02 € » revenait seul, sans « Le
   * moins cher » ni le nom du produit, qui s'accroche à lui (Frandroid, 1.12.0).
   */
  const pricedUnder = (at: number, i: number) => {
    if (at < 0 || i - at > PRICED_REACH) return false;
    for (let j = at + 1; j < i; j++) if (located.has(j)) return false;
    let box = units[at].el.parentElement;
    for (let depth = 0; box && box !== frame.root && depth < CARD_DEPTH && !box.contains(units[i].el); depth++) box = box.parentElement;
    if (!box || box === frame.root || !box.contains(units[i].el) || !shortBlock(box)) return false;
    for (let j = i; j < units.length && box.contains(units[j].el) && !SECTION_HEADING.test(units[j].el.tagName); j++) if (isPrice(units[j].el)) return true;
    return false;
  };
  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    if (unit.excluded || isTitle(unit, title)) continue;
    if (!proven.has(i)) {
      if (first < 0) continue;
      const suite = inSuite(i) || enclosed.has(i) || sections.has(i);
      const placed = (i < first ? inHeader(i) : i <= last) || suite;
      if (!placed || (mostlyLinks(unit.el, base) && !bodyList(i) && !bookmarkCard(unit.el) && !(first < i && i < last && !card(i) && rankedTitle(unit.el) && lostHeading(i)))) continue;
    }
    // La légende d'une photo remise revient avec elle, entière, même un
    // crédit que le résultat lit déjà ailleurs ou qu'une légende remise
    // avant elle porte aussi (« ©Carrefour » sous trois photos d'un dossier
    // de Clubic, REG-246).
    if (wanted[wanted.length - 1] === i - 1 && !located.has(i) && captionFor(unit, units[i - 1])) { wanted.push(i); whole.add(i); captions.add(i); continue; }
    // Un bloc d'une section qui suit le corps (`sectionsAfter`) revient
    // entier, même ce que le résultat lit ailleurs, sauf s'il est déjà à sa
    // place : la page le montre deux fois. Les alertes du CERT-FR perdaient
    // l'intertitre « Documentation » (le mot se lit dans « cf. section
    // Documentation »), la référence que « Source(s) » reprend, et la case
    // de l'historique que le résumé reprend (campagne 1.12.0).
    if (sections.has(i) && (copiedSections.has(sectionOf.get(i)!) || writtenTwice.has(sectionOf.get(i)!))) continue;
    if (sections.has(i) && !located.has(i)) { wanted.push(i); whole.add(i); continue; }
    // Un intertitre du corps lu (dans le trou) que le résultat n'a pas à sa
    // place, ni nulle part tel quel, revient entier, même si ses mots se
    // lisent dans un paragraphe : Tailscale cite « the “Slack Signals RSS”
    // skill » sous l'intertitre « Slack Signals “RSS” », que Readability
    // écarte (« rss » dans son id) et que la garde tenait pour lu (campagne
    // 1.12.0-r2). Avant le corps et après lui, la règle commune.
    if (first < i && i < last && lostHeading(i)) { wanted.push(i); whole.add(i); continue; }
    // Un paragraphe que seule une carte cite n'est pas lu : il revient entier.
    const quoted = onlyCards && unit.tracked.length > 0 && !HEADING_TAG.test(unit.el.tagName) && !unit.el.closest('a') && (text(i) || retouched(i));
    if (quoted) whole.add(i);
    else if ((text(i) && imagesRead(kept, unit)) || retouched(i)) {
      // Un intertitre remis ne reste pas orphelin : le bloc qui le suit, que
      // le résultat lit ailleurs sans l'avoir à cette place (un encadré « Key
      // points » qui reprend une phrase du corps), revient avec lui, entier —
      // la page le montre deux fois.
      const heading = wanted[wanted.length - 1] === i - 1 && HEADING_TAG.test(units[i - 1].el.tagName);
      if (heading && !located.has(i) && !HEADING_TAG.test(unit.el.tagName)) { wanted.push(i); whole.add(i); }
      else if (titles(unit) && !located.has(i) && !shownHeadings.has(unit.norm.trim()) && !reads(title, unit.norm.trim())) untitled = i;
      continue;
    }
    // Et des phrases remises reviennent avec leur intertitre, dont le résultat
    // ne lit les mots que dans une phrase (« Docker Scout », « Conclusion »,
    // blog de Docker, campagne 1.12.0-r3).
    if (untitled === i - 1 && unit.tracked.length && !SECTION_HEADING.test(unit.el.tagName) && !mostlyLinks(unit.el, base)) wanted.push(i - 1);
    else if (!SECTION_HEADING.test(unit.el.tagName) && pricedUnder(untitled, i)) wanted.push(untitled);
    untitled = -2;
    wanted.push(i);
  }
  // Un intertitre d'en-tête qui ne titre, dans son bloc, que des liens que le
  // résultat n'a pas (ni remis, ni à leur place) ne revient pas : l'encart
  // « Email Newsletter » de Smashing Magazine, dont le formulaire sort,
  // laissait son intertitre seul avant le chapeau (campagne 1.12.0-r2). Un
  // intertitre qui porte une phrase suivie est un chapeau : il reste, même
  // suivi seulement de l'auteur ou d'une rubrique en lien (campagne 1.12.0-r3).
  const titled = new Set(wanted);
  const titlesOnlyLinks = (i: number) => {
    const holder = units[i].el.parentElement;
    let any = false;
    for (let j = i + 1; j < units.length && holder && holder.contains(units[j].el) && !SECTION_HEADING.test(units[j].el.tagName); j++) {
      // Des liens vers d'autres pages : « Play visual tour » (`#visual-tour`) d'OpenAI ouvre une section de l'article.
      const away = [units[j].el, ...Array.from(units[j].el.querySelectorAll('a[href]'))].some((a) => a.tagName.toLowerCase() === 'a' && !(a.getAttribute('href') || '').trim().startsWith('#'));
      if (titled.has(j) || located.has(j) || !away || !(mostlyLinks(units[j].el, base) || card(j))) return false;
      any = true;
    }
    return any;
  };
  for (let k = wanted.length - 1; k >= 0; k--) {
    const i = wanted[k];
    if (i < first && SECTION_HEADING.test(units[i].el.tagName) && !proven.has(i) && !units[i].tracked.length && titlesOnlyLinks(i)) wanted.splice(k, 1);
  }
  // La question d'un `<details>` (son `<summary>`) va avec sa réponse, et
  // seulement avec elle (REG-239) : remise quand un bloc de la réponse est
  // remis ou lu, jamais seule — la FAQ de Clubic perdait ses questions (elles
  // n'ont pas le gabarit du corps, leurs réponses si) ; le titre d'un menu
  // replié revenait seul, sans ses liens.
  const questionOf = (i: number) => {
    const summary = units[i].el.closest('summary');
    const details = summary?.parentElement;
    return details && details.tagName.toLowerCase() === 'details' && frame.root.contains(details) ? details : null;
  };
  const answerOf = (i: number) => {
    const details = units[i].el.closest('details');
    return details && !units[i].el.closest('summary') && frame.root.contains(details) ? details : null;
  };
  const questions = new Set<number>();
  for (let k = wanted.length - 1; k >= 0; k--) {
    if (!proven.has(wanted[k]) && questionOf(wanted[k])) { questions.add(wanted[k]); wanted.splice(k, 1); }
  }
  const answered = new Set<Element>();
  for (const i of [...wanted, ...located]) {
    const details = answerOf(i);
    if (details) answered.add(details);
  }
  for (let i = 0; i < units.length; i++) {
    const details = questionOf(i);
    if (!details || !answered.has(details) || units[i].excluded || isTitle(units[i], title)) continue;
    // Déjà lue (et pas mise de côté plus haut) : rien à remettre.
    if (!questions.has(i) && text(i) && imagesRead(kept, units[i])) continue;
    if (!wanted.includes(i)) wanted.push(i);
  }
  wanted.sort((a, b) => a - b);
  // Budget épuisé en chemin : la garde s'abstient en entier plutôt qu'à moitié.
  if (!wanted.length || scan.left <= 0) return pass.article;

  const picked: Array<{ el: Element; place: number; source: Element }> = [];
  /** Les ancres que visent des liens de l'article et que le résultat n'a pas ; relevées au premier intertitre remis. */
  let wantedIds: Set<string> | null = null;
  // Un intertitre remis porte l'ancre du bloc qu'il ouvre (`<div id="41-…">`
  // autour de son `<h4>`, OpenAI) : 36 liens sur 37 d'un article quittaient le
  // lecteur pour la page du site (campagne 1.12.0-r3).
  const carryAnchors = (copy: Element, source: Element) => {
    if (!wantedIds) {
      wantedIds = new Set((Array.from(frame.root.querySelectorAll('a[href*="#"]')) as Element[]).map((link) => idInPage(link, base) ?? ''));
      for (const el of Array.from(root.querySelectorAll('[id]')) as Element[]) wantedIds.delete(el.getAttribute('id')!);
    }
    for (let el = source; el !== frame.root && el.parentElement; el = el.parentElement) {
      const id = el.getAttribute('id');
      if (id && copy.getAttribute('id') !== id && wantedIds.has(id)) {
        if (!copy.hasAttribute('id')) {
          copy.setAttribute('id', id);
        } else {
          const mark = copy.ownerDocument!.createElement('span');
          mark.setAttribute('id', id);
          copy.insertBefore(mark, copy.firstChild);
        }
        wantedIds.delete(id);
      }
      // Le bloc du dessus ne s'ouvre sur lui que si rien ne se lit avant.
      let before = el.previousSibling;
      for (let n = 0; before && n < ANCHOR_BLANKS && !(before.textContent || '').trim(); n++) before = before.previousSibling;
      if (before) return;
    }
  };
  const readAnywhere = fullyRead(kept);
  const read = (unit: Unit) => (titles(unit) ? (shownHeadings.has(unit.norm.trim()) || reads(title, unit.norm.trim())) && imagesRead(kept, unit) : readAnywhere(unit));
  for (const i of wanted) {
    // Une légende n'est entière que remise juste après sa photo ; sinon,
    // la règle commune (une photo déjà lue garde la légende qui la suit).
    const entire = whole.has(i) && (!captions.has(i) || picked[picked.length - 1]?.place === i - 1);
    // Un bloc remis est lu : son double plus loin (un chapeau écrit pour deux mises en page) ne revient pas.
    if (!entire && read(units[i])) continue;
    const copy = remittable(units[i].el, base);
    if (!entire) withoutWhatIsRead(copy, base, asIs, kept.images);
    const left = unitOf(copy, base, false);
    if ((!left.norm.trim() && !left.images.length) || (!entire && read(left))) continue;
    if (SECTION_HEADING.test(copy.tagName)) carryAnchors(copy, units[i].el);
    for (const s of left.tracked) kept.sentences.add(s);
    kept.blocks.add(left.norm.trim());
    if (SECTION_HEADING.test(left.el.tagName)) shownHeadings.add(left.norm.trim());
    for (const addresses of left.images) for (const address of addresses) kept.images.add(sameImage(address));
    kept.text.append(left.norm.trim(), splitText(copy));
    picked.push({ el: copy, place: i, source: units[i].el });
  }
  if (!picked.length || scan.left <= 0) return pass.article;
  for (const { el } of picked) spacePrices(el);
  placeInResult(root, picked, placedInResult, units);
  return { ...pass.article, content: root.innerHTML, length: (root.textContent || '').length };
}

// ── Doublons (1.9.0, REG-225, REG-226) ──────────────────────────────
// Une page porte parfois deux exemplaires d'un même bloc, dont sa feuille de
// style n'en montre qu'un : The Verge écrit le chapeau et la photo d'en-tête
// une fois par mise en page (mobile, bureau), Ars Technica chaque légende dans
// la visionneuse (`div.pswp-caption-content`, masquée) puis dans le
// `<figcaption>`. Les classes sont hachées ou la règle est dans une feuille
// externe : le HTML ne dit pas lequel est masqué. Depuis que le nettoyage
// garde l'en-tête de ces pages, l'article complet les montrait tous les deux
// (Ars le faisait déjà en 1.8.0 pour les figures qu'elle gardait).
//
// Règle du propriétaire : rien de l'article ne doit manquer, un doublon vaut
// mieux qu'une perte. Une répétition voulue — refrain, anaphore, réplique —
// se lit dans le corps ; une copie de mise en page, dans l'en-tête ou dans
// une figure. Le texte ne se retire donc que là (relecture, RD-01) :
// - EN-TÊTE : avant le premier paragraphe du corps (un `<p>` hors figure
//   d'au moins `BODY_MIN` caractères ou de deux phrases suivies), et parmi
//   les `HEADER_MAX_LEAVES` premiers blocs de texte. Deux blocs au même texte
//   EXACT (casse et ponctuation comprises, blancs réduits — « ce soir ? »
//   n'est pas « ce soir ! »), qui se suivent sans rien de lisible entre eux
//   et ne sont pas frères (une copie de mise en page vit dans un autre
//   conteneur ; deux paragraphes frères identiques sont une répétition
//   écrite) : le second sort, sauf si lui seul porte un lien (alors c'est le
//   premier) ;
// - FIGURE : dans une même `<figure>`, un bloc que son `<figcaption>` reprend
//   en entier (même texte, ou le même suivi d'un crédit) sort, où qu'il soit
//   dans la figure ; la légende reste.
// Jamais un intertitre (`h1`–`h6`), une citation, ni un bloc qui est,
// contient ou se trouve dans une liste, un tableau, du code
// (`REPEAT_EXEMPT`, RD-04 : un avis du CERT-FR enveloppé dans un `<div>`),
// ni un bloc qui porte un média (`REPEAT_MEDIA`).
//
// Une IMAGE suivie, sans rien de lisible entre elles, d'une image identique
// sort, où qu'elle soit : même photo à la taille près (`imageIdentity`), même
// `srcset` et même adresse paresseuse (RD-03 : un même repli peut porter deux
// photos), même texte de remplacement (RD-02 : `alt=""` face à un `alt` n'est
// pas une copie). N copies en laissent une (RD-05). Une seule passe sur
// l'arbre, chaque retrait remontant au plus la profondeur (RD-07 : relire
// les enfants du parent à chaque retrait coûtait 4,5 s pour 20 000 images).
//
// Même règle dans le repli du navigateur (`src/utils/extractContent.ts`) ;
// toute modification de l'une va avec l'autre, et avec `EXTRACT_VERSION`.

/** Un bloc qui est, contient ou se trouve dans l'un d'eux n'est jamais retiré pour son texte. */
const REPEAT_EXEMPT = 'li, td, th, dt, dd, caption, table, ul, ol, dl, pre, code, h1, h2, h3, h4, h5, h6, blockquote, q';
/** Un média : un bloc qui en porte un n'est jamais retiré pour son texte. */
const REPEAT_MEDIA = 'img, picture, video, audio, iframe, object, embed, svg, canvas';
/** Un paragraphe de cette longueur ouvre le corps de l'article. */
const BODY_MIN = 200;
/** L'en-tête : au plus ces premiers blocs de texte. */
const HEADER_MAX_LEAVES = 4;
/** Blocs de texte comptés pour situer l'en-tête. */
const TEXT_LEAVES = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, figcaption, dt, dd, td, th';

/** Travail de `withoutRepeats`, compté pour les tests (RD-07). */
export interface RepeatStats { visits: number }

/** Copie de `src/lib/imageIdentity.ts`, qui dit les règles : la même photo à la taille près. */
const SIZE_SUFFIX = /-\d{2,5}x\d{2,5}(?=\.[a-z0-9]+$)/i;
const SIZE_PARAMS = new Set(['w', 'h', 'width', 'height', 'resize', 'fit', 'quality', 'q', 'dpr']);
const SIGNATURES = new Set(['key', 'sig', 'signature']);

export function imageIdentity(address: string | null | undefined, base?: string): string | null {
  const raw = (address || '').trim();
  if (!raw || /^data:/i.test(raw)) return null;
  let url: URL;
  try { url = base ? new URL(raw, base) : new URL(raw); } catch { return null; }
  const params = [...url.searchParams];
  const sized = params.some(([key]) => SIZE_PARAMS.has(key.toLowerCase()));
  const kept = params.filter(([key]) => !SIZE_PARAMS.has(key.toLowerCase()) && !(sized && SIGNATURES.has(key.toLowerCase())));
  const query = kept.length ? `?${new URLSearchParams(kept).toString()}` : '';
  return `${url.host.toLowerCase()}${url.pathname.replace(SIZE_SUFFIX, '')}${query}`;
}

/** Le texte exact de `el` (blancs réduits seulement), et s'il porte une phrase suivie. */
function exactText(el: Element): { text: string; tracked: boolean } {
  const blocks = blocksOf(el);
  return { text: blocks.join(' '), tracked: blocks.some((block) => sentencesOf(block).some(isTracked)) };
}

/** Le premier nœud lisible après `node` (son sous-arbre exclu) et dans `root`, ou `null`. */
function nextReadable(node: Node, root: Element): Node | null {
  for (let next = nextOutside(node); next && root.contains(next); next = nextOutside(next)) {
    if (isReadable(next)) return next;
  }
  return null;
}

/** Le premier enfant lisible de `el`, ou `null`. */
function firstReadableChild(el: Element): Node | null {
  for (let child = el.firstChild; child; child = child.nextSibling) if (isReadable(child)) return child;
  return null;
}

/** Un bloc qui peut perdre son texte : ni média, ni exempté, ni dans un exempté, n'en contenant pas. */
function textCandidate(el: Element): boolean {
  return !el.matches(REPEAT_MEDIA) && !el.querySelector(REPEAT_MEDIA) && !el.closest(REPEAT_EXEMPT) && !el.querySelector(REPEAT_EXEMPT);
}

/** Ce qui identifie une image face à sa voisine (RD-02, RD-03) ; `null` sans adresse. */
function imageKey(img: Element, base: string): string | null {
  const identity = imageIdentity(img.getAttribute('src'), base);
  if (!identity) return null;
  const set = (value: string | null) => (value || '').split(',').map((c) => imageIdentity(c.trim().split(/\s+/)[0], base)).filter(Boolean).sort().join(' ');
  const alt = img.getAttribute('alt');
  return [identity, set(img.getAttribute('srcset')), set(img.getAttribute('data-srcset')),
    imageIdentity(img.getAttribute('data-lazy-src') ?? img.getAttribute('data-src'), base) ?? '',
    alt === null ? '\u0000' : alt.replace(/\s+/g, ' ').trim()].join('\u0001');
}

/** Retire de `root` ses copies d'en-tête, de figure, et ses images répétées (voir plus haut). Vrai si quelque chose a changé. */
export function withoutRepeats(root: Element, base: string, stats: RepeatStats = { visits: 0 }): boolean {
  let changed = false;

  // Une seule passe : ce qui se lit sous chaque nœud, l'ordre des éléments
  // (entrée, sortie), et les images qui répètent leur voisine.
  const readable = new Map<Node, number>();
  const order = new Map<Element, [number, number]>();
  const twins: Element[] = [];
  let index = 0;
  let previous: string | null = null;
  const leaf = (el: Element, count: number) => { readable.set(el, count); order.set(el, [index, index]); index++; };
  const stack: Array<[Node, boolean]> = [[root, false]];
  while (stack.length) {
    const [node, exiting] = stack.pop()!;
    stats.visits++;
    if (node.nodeType === 3) {
      const text = (node.textContent || '').trim() ? 1 : 0;
      readable.set(node, text);
      if (text) previous = null;
      continue;
    }
    if (node.nodeType !== 1) { readable.set(node, 0); continue; }
    const el = node as Element;
    if (exiting) {
      let sum = 0;
      for (let child = el.firstChild; child; child = child.nextSibling) { sum += readable.get(child) ?? 0; stats.visits++; }
      readable.set(el, sum);
      order.get(el)![1] = index++;
      continue;
    }
    const tag = el.tagName.toLowerCase();
    if (INVISIBLE.has(tag)) { leaf(el, 0); continue; }
    if (tag === 'img') {
      leaf(el, 1);
      const key = imageKey(el, base);
      if (key && key === previous) twins.push(el);
      else previous = key;
      continue;
    }
    if (el.matches(REPEAT_MEDIA)) { leaf(el, 1); previous = null; continue; }
    order.set(el, [index++, -1]);
    stack.push([el, true]);
    for (let child = el.lastChild; child; child = child.previousSibling) stack.push([child, false]);
  }
  const remove = (gone: Element) => {
    const count = readable.get(gone) ?? 0;
    for (let up = gone.parentElement; up && up !== root; up = up.parentElement) { readable.set(up, (readable.get(up) ?? 0) - count); stats.visits++; }
    gone.remove();
    changed = true;
  };
  for (const img of twins) {
    // Ce qui n'enveloppait que la copie sort avec elle (un `<picture>`, un lien).
    let gone = img;
    while (gone.parentElement && gone.parentElement !== root && (readable.get(gone.parentElement) ?? 0) === (readable.get(gone) ?? 0)) { gone = gone.parentElement; stats.visits++; }
    remove(gone);
  }

  // L'en-tête : ce qui précède le premier paragraphe du corps, au plus les
  // premiers blocs de texte.
  let headerEnd = Infinity;
  let leaves = 0;
  for (const block of Array.from(root.querySelectorAll(TEXT_LEAVES)) as Element[]) {
    stats.visits++;
    if (!block.isConnected || block.closest('figure')) continue;
    const blocks = blocksOf(block);
    const text = blocks.join(' ');
    if (!text) continue;
    const opensBody = block.tagName.toLowerCase() === 'p' && (text.length >= BODY_MIN || blocks.flatMap(sentencesOf).filter(isTracked).length >= 2);
    if (opensBody || ++leaves > HEADER_MAX_LEAVES) { headerEnd = order.get(block)?.[0] ?? -1; break; }
  }
  const inHeader = (el: Element) => (order.get(el)?.[1] ?? Infinity) < headerEnd && !el.closest('figure');
  const linked = (el: Element) => el.matches('a[href]') || !!el.querySelector('a[href]');
  if (headerEnd > 0) {
    for (const first of Array.from(root.querySelectorAll('*')) as Element[]) {
      if ((order.get(first)?.[0] ?? Infinity) >= headerEnd) break;
      stats.visits++;
      if (!first.isConnected || !inHeader(first) || !textCandidate(first)) continue;
      const own = exactText(first);
      if (!own.tracked) continue;
      // Chaque copie qui suit, l'une après l'autre (RD-05 : trois en laissent une).
      for (let search = true; search && first.isConnected;) {
        search = false;
        for (let next = nextReadable(first, root); next && next.nodeType === 1; next = firstReadableChild(next as Element)) {
          const el = next as Element;
          stats.visits++;
          if (!inHeader(el) || el.parentElement === first.parentElement || !textCandidate(el) || exactText(el).text !== own.text) continue;
          if (linked(el) && !linked(first)) remove(first);
          else { remove(el); search = true; }
          break;
        }
      }
    }
  }

  // La figure : un bloc que son `<figcaption>` reprend en entier.
  for (const figure of Array.from(root.querySelectorAll('figure')) as Element[]) {
    const captions = (Array.from(figure.querySelectorAll('figcaption')) as Element[]).map((caption) => exactText(caption).text).filter(Boolean);
    if (!captions.length) continue;
    for (const block of Array.from(figure.querySelectorAll('*')) as Element[]) {
      stats.visits++;
      if (!block.isConnected || block.closest('figcaption') || block.querySelector('figcaption') || !textCandidate(block)) continue;
      const own = exactText(block);
      if (own.tracked && captions.some((caption) => caption === own.text || caption.startsWith(`${own.text} `))) remove(block);
    }
  }
  return changed;
}

// ── Conteneur principal explicite (A-1) ──────────────────────────────
// Readability choisit UN candidat, puis lui adjoint ses frères assez bien
// notés. Sur un avis du CERT-FR, l'`<article>` est fait de trois `<section>` :
// la première (un tableau de métadonnées) gagne, la deuxième (le corps, en
// listes courtes suivies d'une longue liste de références en liens) est
// écartée pour sa densité de liens. Le fragment dépasse 500 caractères, donc le
// seuil (L-04) ne le rattrape pas : 545 caractères rendus sur 2 454.
//
// Règle générale, pas propre au CERT-FR : quand la page désigne elle-même son
// contenu — un `<article>` unique, sinon un `[role=main]` ou un `<main>`
// unique — et que Readability en garde moins de la moitié du texte, une seconde
// passe est faite sur CE conteneur seul, en tolérant davantage de liens. Elle
// ne ramasse rien hors du conteneur, et n'est retenue que si elle rend
// nettement plus de texte (voir plus bas). ⚠️ Le conteneur n'est pas que l'article : pied, rail, formulaire et
// blocs « Related » y vivent souvent — d'où le nettoyage qui précède toute
// passe (M-04, plus bas). Le titre, l'auteur et le chapeau restent
// ceux de la passe normale, qui voit toute la page.
//
// ⚠️ La part de moitié ne prouve pas qu'il manque quelque chose : le conteneur
// porte souvent bien plus que le corps. Sur Numerama, l'`<article>` réunit
// en-tête, résumé, barre latérale, pied et scripts (dont `textContent` compte
// le texte) ; la première passe y a déjà tout l'article et n'en garde pourtant
// que 36 à 49 %. La seconde passe se déclenche, et sa tolérance de liens
// réadmet ce que la première écartait à raison : un encart produit, des
// lignes promotionnelles faites d'un lien (N-1, vérification 1.9.0). Elle
// n'est donc retenue que si elle rend NETTEMENT plus de texte
// (`MAIN_CONTAINER_MIN_GAIN`) — ce qu'elle fait quand elle retrouve un corps
// écarté (CERT-FR : 3,1 et 3,7 fois plus), pas quand elle ne fait que
// réadmettre quelques blocs de liens (Numerama : 1,03 à 1,04).
//
// Même règle dans le repli du navigateur (`src/utils/extractContent.ts`) ;
// toute modification de l'une va avec l'autre, et avec `EXTRACT_VERSION`.

/** Sous cette part du texte du conteneur, le résultat est jugé fragmentaire. */
export const MAIN_CONTAINER_MIN_SHARE = 0.5;

/**
 * Tolérance de liens de la seconde passe. Readability écarte un bloc dont la
 * densité de liens dépasse 0,2 (0,5 s'il est bien noté) ; le modificateur
 * s'y ajoute. 0,2 suffisait sur les trois avis relevés, 0,5 laisse de la marge
 * pour une liste de références — tolérable parce que la passe est confinée au
 * conteneur que la page désigne.
 */
export const MAIN_CONTAINER_LINK_DENSITY_MODIFIER = 0.5;

/**
 * Gain minimal pour retenir la seconde passe : son texte doit valoir au moins
 * 1,5 fois celui de la première. Mesuré sur les 79 pages des corpus de la
 * campagne (2026-11-06) : la seconde passe ne se déclenche que sur 18 d’entre
 * elles ; le CERT-FR y gagne ×3,1 et ×3,7 (le corps retrouvé), Numerama ×1,03 à
 * ×1,04 (des blocs de liens réadmis), toutes les autres ×1,00. Le seuil laisse
 * une large marge des deux côtés.
 */
export const MAIN_CONTAINER_MIN_GAIN = 1.5;

// `linkDensityModifier` existe dans Readability 0.6.0 (constructeur) mais pas
// dans ses déclarations de types : un objet non littéral échappe au contrôle
// des propriétés en trop.
const MAIN_CONTAINER_OPTIONS = {
  charThreshold: READABILITY_CHAR_THRESHOLD,
  linkDensityModifier: MAIN_CONTAINER_LINK_DENSITY_MODIFIER,
};

const normalizedLength = (text: string) => text.replace(/\s+/g, ' ').trim().length;

function findMainContainer(doc: ParsedDocument): Element | null {
  for (const selector of ['article', '[role="main"]', 'main']) {
    const found = doc.querySelectorAll(selector);
    if (found.length === 1) return found[0] as Element;
    // Plusieurs `<article>` : une page de liste, pas un article. On ne
    // descend pas aux sélecteurs suivants pour autant — un `<main>` qui
    // contient dix articles n'en désigne aucun.
    if (found.length > 1 && selector === 'article') return null;
  }
  return null;
}

function mainContainerTextLength(doc: ParsedDocument): number | null {
  const container = findMainContainer(doc);
  if (!container) return null;
  const length = normalizedLength(container.textContent || '');
  return length >= READABILITY_CHAR_THRESHOLD ? length : null;
}

function keptTooLittle(kept: string, mainLength: number): boolean {
  return normalizedLength(kept) < mainLength * MAIN_CONTAINER_MIN_SHARE;
}

/** La seconde passe a-t-elle retrouvé un corps, et pas seulement quelques blocs ? */
function recoveredMore(second: string, first: string): boolean {
  return normalizedLength(second) >= normalizedLength(first) * MAIN_CONTAINER_MIN_GAIN;
}

/** Vide `<body>` de tout sauf le conteneur principal. `false` s'il n'y en a pas. */
function keepOnlyMainContainer(doc: ParsedDocument): boolean {
  const container = findMainContainer(doc);
  if (!container || !doc.body) return false;
  doc.body.replaceChildren(container);
  return true;
}

// ── Une liste n'est pas un article (A4-02, quatrième round) ──────────
// Un gros avis du CERT-FR (SUSE, Ubuntu, IBM) porte des centaines de
// références, chacune un `<li>` qui contient un `<p>` : chaque paragraphe
// nourrit le score de sa liste, qui l'emporte de loin sur tout le reste (499
// contre 176 pour la colonne qui la contient). Readability ne rendait qu'elle
// — 100 000 caractères de références —, et Risques, Systèmes affectés,
// Résumé, Solutions et la gestion du document disparaissaient. La seconde
// passe (A-1) ne voyait rien : la liste fait 94 % du texte de l'`<article>`.
// Défaut présent depuis la 1.8.0.
//
// Règle générale : quand le résultat n'est qu'une liste (au moins
// `ONLY_A_LIST_SHARE` de son texte, `ONLY_A_LIST_MIN_ITEMS` entrées), la page
// est relue avec, à la place de cette liste, un paragraphe repère. Si
// Readability garde ce repère, la liste y est remise, à sa place ; sinon le
// premier résultat reste. Rien n'est donc jamais perdu : le résultat contient
// toujours la liste entière.
//
// Même règle dans le repli du navigateur (`src/utils/extractContent.ts`).

/** Part du texte du résultat au-delà de laquelle il n'est qu'une liste. */
const ONLY_A_LIST_SHARE = 0.9;
/** Une liste plus courte n'écrase le score de rien. */
const ONLY_A_LIST_MIN_ITEMS = 10;

/** La liste qui fait tout le résultat de Readability : son HTML, son texte, sa première entrée. */
interface OnlyList { html: string; text: string; first: string; items: number }

const squeezed = (text: string | null) => (text || '').replace(/\s+/g, '');

function onlyAList(content: string): OnlyList | null {
  const { document } = parsePage(`<!doctype html><html><head></head><body>${content}</body></html>`);
  const total = normalizedLength(document.body.textContent || '');
  let best: Element | null = null;
  let bestLength = 0;
  for (const list of Array.from(document.body.querySelectorAll('ul, ol')) as Element[]) {
    const length = normalizedLength(list.textContent || '');
    if (length > bestLength) { best = list; bestLength = length; }
  }
  if (!best || !total || bestLength < total * ONLY_A_LIST_SHARE) return null;
  const items = Array.from(best.children).filter((child) => child.tagName === 'LI');
  if (items.length < ONLY_A_LIST_MIN_ITEMS) return null;
  return { html: best.outerHTML, text: best.textContent || '', first: squeezed(items[0].textContent), items: items.length };
}

/** Un paragraphe de cette longueur est du texte, pas une date ou une rubrique au-dessus du titre. */
const TITLE_PASSED_MIN = 80;
/** Une lettre hors de l'alphabet latin. */
const OTHER_SCRIPT = /[^\P{L}\p{Script=Latin}]/u;

/**
 * Readability retire l'intertitre qui répète le titre, mais découpe les mots
 * avec `/\W+/` : hors de l'alphabet latin il n'en trouve aucun, et l'article
 * s'ouvrait sur son titre. Même règle, avec les vraies lettres, pour ces
 * intertitres seulement, en tête du texte, et dans les deux sens :
 * l'intertitre doit dire presque tout le titre (90 %). Un extrait du titre
 * titre une partie de l'article (campagne 1.12.0-r3).
 */
class ArticleReader extends Readability {
  /** Un intertitre au texte du titre suivait un paragraphe : les suivants aussi. */
  private titlePassed = false;

  _headerDuplicatesTitle(node: Element): boolean {
    const reader = this as unknown as { _articleTitle: string };
    const heading = (node.textContent || '').trim();
    if (!OTHER_SCRIPT.test(heading)) {
      return (Readability.prototype as unknown as { _headerDuplicatesTitle(this: unknown, node: Element): boolean })._headerDuplicatesTitle.call(this, node);
    }
    if (!/^h[12]$/i.test(node.tagName)) return false;
    const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
    const full = (reader._articleTitle || '').trim();
    // Sans espace entre les mots, Readability laisse le nom du site au bout du titre.
    const alone = full.replace(/\s[|\-–—\\/>»]\s[^|\-–—\\/>»]*$/, '');
    const own = words(heading);
    const missing = (from: string[], others: string[]) => {
      const there = new Set(others);
      return from.filter((word) => !there.has(word)).join(' ').length > from.join(' ').length * 0.1;
    };
    const titles = [full, alone.length * 2 >= full.length ? alone : full].map(words);
    if (!titles.some((title) => title.length && !missing(title, own) && !missing(own, title))) return false;
    // Après un paragraphe, l'intertitre titre une partie, même au texte du titre.
    if (this.titlePassed) return false;
    for (let at: Element | null = node; at; at = at.parentElement) {
      for (let near = at.previousElementSibling; near; near = near.previousElementSibling) {
        const paragraphs = near.tagName.toLowerCase() === 'p' ? [near] : Array.from(near.querySelectorAll('p')) as Element[];
        if (paragraphs.some((p) => normalizedLength(p.textContent || '') >= TITLE_PASSED_MIN)) return !(this.titlePassed = true);
      }
    }
    return true;
  }
}

/** Relit `doc` sans la liste, puis l'y remet : le nouveau résultat, ou `null`. */
export function aroundTheList(doc: ParsedDocument, list: OnlyList): { content: string; length: number; textContent: string } | null {
  const source = (Array.from(doc.querySelectorAll('ul, ol')) as unknown as Element[]).find((candidate) => {
    const items = Array.from(candidate.children).filter((child) => child.tagName === 'LI');
    return items.length >= list.items && squeezed(items[0].textContent) === list.first;
  });
  if (!source) return null;
  const token = `frirss-list-${Math.random().toString(36).slice(2)}`;
  const marker = doc.createElement('p');
  marker.textContent = token;
  source.replaceWith(marker as unknown as Element);
  const again = new ArticleReader(doc as never, { charThreshold: READABILITY_CHAR_THRESHOLD }).parse();
  const placed = new RegExp(`<p[^>]*>\\s*${token}\\s*</p>`);
  if (!again?.content || !placed.test(again.content)) return null;
  // Une fonction, pas une chaîne : `$'`, `$&`… d'une liste ne sont pas des motifs (RX-05).
  const textContent = (again.textContent || '').replace(token, () => list.text);
  return {
    content: again.content.replace(placed, () => list.html),
    length: (again.length || 0) - token.length + list.text.length,
    textContent,
  };
}

// ── Images paresseuses (A1) ──────────────────────────────────────────
// Beaucoup de pages ne chargent leurs images qu'au défilement, par script :
// l'`<img>` porte un cadre vide (pas de `src`, ou un `data:` non base64 —
// Numerama : `data:image/svg+xml;utf8,<svg width height/>`) et la vraie
// adresse dans `data-src` / `data-srcset`, parfois dans une `<picture>` dont la
// `<source>` porte elle aussi `data-srcset`, avec l'image réelle dans un
// `<noscript>` qui suit. Readability ne résout que le `data:` base64 et le
// `<noscript>` qui suit une image SEULE (pas une `<picture>` à deux enfants),
// et le client retire ensuite tous les attributs `data-*`
// (`ALLOW_DATA_ATTR: false`) : l'article perdait ses images derrière des
// cadres blancs. Zoomit enveloppe chaque image dans un `<button>`
// d'agrandissement, que Readability retire avec ce qu'il contient.
//
// Résolu ici, avant toute passe :
// - une image sans adresse réelle (aucun `src`, ou un `data:` non base64)
//   prend `data-src` et `data-srcset` quand ce sont des adresses web ;
// - sinon, le `<noscript>` qui la suit (elle ou sa `<picture>`) et ne porte
//   qu'une image la remplace ;
// - une `<source>` sans `srcset` prend son `data-srcset` ;
// - un `<button>` d'agrandissement sans texte qui n'enveloppe qu'une image
//   (pas une icône) est déballé (`isZoomButton`, plus bas) ;
// - et les MÉDIAS (REG-240 à REG-243, `resolveLazyMedia` plus bas) : une
//   `<picture>` sans `<img>` prend celle de son `<noscript>`, un aperçu flou
//   prend la plus grande variante de son `data-srcset`, une vidéo intégrée
//   derrière un voile de consentement prend son `data-src`, un élément
//   personnalisé qui porte une vidéo ou une citation dans ses attributs les
//   montre.
// Un `data:` base64 est une vraie image en ligne : Readability juge lui-même
// les plus petites (ses « pixels » de remplacement) et n'est pas devancé ici.
//
// Même règle dans le repli du navigateur (`src/utils/extractContent.ts`).

/** Pas d'adresse réelle : absente, vide, ou un `data:` non base64 (un cadre). */
function isPlaceholderSource(value: string | null): boolean {
  if (!value || !value.trim()) return true;
  return /^\s*data:/i.test(value) && !/^\s*data:[^,]*;base64,/i.test(value);
}

/** Une adresse web (absolue, ou relative à la page) — rien d'autre n'est repris. */
function webAddress(value: string | null): string | null {
  // Le navigateur ôte les tabulations et retours de ligne d'une adresse avant
  // d'en lire le schéma : `java&#9;script:` est `javascript:` (RC-09).
  const v = value?.replace(/[\t\n\r]/g, '').trim();
  if (!v) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(v)?.[1].toLowerCase();
  return !scheme || scheme === 'http' || scheme === 'https' ? v : null;
}

/** L'unique image d'un élément sans texte, ou `null`. */
function onlyImage(el: Element): Element | null {
  if ((el.textContent || '').trim()) return null;
  const images = el.querySelectorAll('img');
  return images.length === 1 ? images[0] as Element : null;
}

/** Résout, sous `root`, les images paresseuses et les boutons d'agrandissement (A1). */
export function resolveLazyImages(root: Element): void {
  for (const img of Array.from(root.querySelectorAll('img')) as Element[]) {
    if (!isPlaceholderSource(img.getAttribute('src'))) continue;
    const src = webAddress(img.getAttribute('data-src'));
    const srcset = webAddress(img.getAttribute('data-srcset'));
    if (src) img.setAttribute('src', src);
    if (srcset && isPlaceholderSource(img.getAttribute('srcset'))) img.setAttribute('srcset', srcset);
    if (src || srcset) continue;
    const holder = img.parentElement?.tagName.toLowerCase() === 'picture' ? img.parentElement : img;
    const next = holder.nextElementSibling;
    const real = next?.tagName.toLowerCase() === 'noscript' ? onlyImage(next) : null;
    if (real && webAddress(real.getAttribute('src'))) {
      holder.replaceWith(real);
      next!.remove();
    }
  }
  for (const source of Array.from(root.querySelectorAll('source[data-srcset]')) as Element[]) {
    const srcset = webAddress(source.getAttribute('data-srcset'));
    if (srcset && isPlaceholderSource(source.getAttribute('srcset'))) source.setAttribute('srcset', srcset);
  }
  // Une vidéo paresseuse (REG-233) : sa `<source>` (ou elle-même) ne porte
  // l'adresse que dans `data-src`, son affiche dans `data-poster`.
  for (const media of Array.from(root.querySelectorAll('video[data-src], audio[data-src], source[data-src]')) as Element[]) {
    const src = webAddress(media.getAttribute('data-src'));
    if (src && isPlaceholderSource(media.getAttribute('src'))) media.setAttribute('src', src);
  }
  for (const video of Array.from(root.querySelectorAll('video[data-poster]')) as Element[]) {
    const poster = webAddress(video.getAttribute('data-poster'));
    if (poster && isPlaceholderSource(video.getAttribute('poster'))) video.setAttribute('poster', poster);
  }
  for (const button of Array.from(root.querySelectorAll('button')) as Element[]) {
    if (isZoomButton(button)) button.replaceWith(takeChildren(button));
  }
  resolveLazyMedia(root);
}

// ── Médias de l'article (1.9.0, REG-240 à REG-243) ─────────────────────
// Mesurés par `scripts/corpus/media.ts` sur l'image a90032f : ces médias
// étaient dans le conteneur de l'article, et ni Readability ni la garde ne
// pouvaient les voir.
// - Une `<picture>` paresseuse SANS `<img>` (Clubic : `<picture data-lazy>`,
//   un cercle de chargement, et l'image réelle seulement dans un `<noscript>`
//   enfant) : l'image du `<noscript>` prend sa place dans la `<picture>`. Les
//   photos d'un dossier ne laissaient que leurs légendes (REG-240).
// - Un aperçu flou (`src` en `width-200` et la photo dans `data-srcset`,
//   blog de Google) : l'image prend le `srcset` et sa plus grande variante
//   jusqu'à `PREVIEW_MAX_WIDTH` pour `src` — le volet retire les `data-*`,
//   l'en-tête restait floue (REG-243).
// - Une vidéo intégrée derrière un voile de consentement (Numerama :
//   `<iframe data-src="…youtube.com/embed/…">` sans `src`) prend son
//   `data-src`, une vidéo chargée au clic (WP Rocket, Journal du Geek)
//   l'iframe de son `<noscript>` — seulement une vidéo (`VIDEO_FRAME`) : une
//   publicité reste sans adresse, et le lecteur la retire (REG-241).
// - Un élément personnalisé (une balise à tiret) qui porte une vidéo dans un
//   attribut (`or-mp4-video-url` du blog de Google) reçoit une `<video>` à
//   contrôles, avec l'affiche qu'il porte ; une citation (`quote`, et
//   `author-name` / `author-title`), une `<blockquote>`. Le texte est posé
//   en texte, jamais en HTML. Une vidéo de fond (lecture automatique en
//   boucle sans contrôles) n'est jamais montée (REG-242).

/** Plus grande variante prise pour l'adresse d'un aperçu (au-delà, la plus petite qui la dépasse). */
const PREVIEW_MAX_WIDTH = 1600;
/** Un fichier vidéo, tel qu'un attribut le donne. */
const VIDEO_FILE = /\.(?:mp4|webm|m4v|mov|ogv)(?:[?#]|$)/i;
/** Un fichier d'image d'affiche. */
const POSTER_FILE = /\.(?:jpe?g|png|gif|webp|avif)(?:[?#]|$)/i;
/** Au moins ce texte pour qu'un attribut `quote` soit une citation. */
const QUOTE_ATTR_MIN = 25;
/** Un identifiant de vidéo YouTube : onze caractères. */
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/** Le candidat d'un `srcset` à largeurs (`450w`) retenu pour `src`, ou `null`. */
function largestUpTo(srcset: string): string | null {
  const candidates = srcset.split(',').map((c) => c.trim().split(/\s+/)).filter((parts) => parts[0]);
  const widths = candidates.map(([address, size]) => ({ address, width: /^(\d+)w$/i.exec(size || '')?.[1] }));
  if (!widths.length || widths.some((c) => !c.width)) return null;
  const sized = widths.map((c) => ({ address: c.address, width: Number(c.width) })).sort((a, b) => a.width - b.width);
  const within = sized.filter((c) => c.width <= PREVIEW_MAX_WIDTH);
  return webAddress((within.length ? within[within.length - 1] : sized[0]).address);
}

/** Une vidéo de fond : lecture automatique en boucle, sans contrôles. */
function isDecorativeVideo(el: Element): boolean {
  return el.hasAttribute('autoplay') && el.hasAttribute('loop') && !el.hasAttribute('controls');
}

/** Un ancêtre à tiret porte-t-il la même valeur dans un attribut (éléments imbriqués qui se la passent, RM-04) ? */
function carriedAbove(el: Element, value: string): boolean {
  const wanted = value.trim();
  for (let up = el.parentElement; up; up = up.parentElement) {
    if (!up.tagName.includes('-')) continue;
    if (Array.from(up.attributes).some((attr) => attr.value.trim() === wanted || webAddress(attr.value) === wanted)) return true;
  }
  return false;
}

/** Les identités (à la taille près) des adresses d'une image, `data-*` compris. */
function lazyIdentities(img: Element): string[] {
  const out: string[] = [];
  const values = [img.getAttribute('src'), img.getAttribute('data-src'), ...srcsetAddresses(img.getAttribute('srcset')), ...srcsetAddresses(img.getAttribute('data-srcset'))];
  for (const value of values) {
    const address = webAddress(value);
    const id = address ? imageIdentity(address, 'https://frirss.invalid/') : null;
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

export function resolveLazyMedia(root: Element): void {
  const doc = root.ownerDocument!;
  // Une `<picture>` sans `<img>` : celle de son `<noscript>` — sauf si une
  // image voisine (même parent) montre déjà la même photo, à la taille près
  // (RM-05 : une `<img data-src>` sœur, lazysizes). Les photos voisines sont
  // relevées une fois par parent.
  const shownNear = new Map<Element, Set<string>>();
  const near = (parent: Element) => {
    let known = shownNear.get(parent);
    if (!known) {
      known = new Set<string>();
      for (const img of Array.from(parent.querySelectorAll('img')) as Element[]) {
        if (!img.closest('noscript')) for (const id of lazyIdentities(img)) known.add(id);
      }
      shownNear.set(parent, known);
    }
    return known;
  };
  for (const picture of Array.from(root.querySelectorAll('picture')) as Element[]) {
    if ((Array.from(picture.querySelectorAll('img')) as Element[]).some((img) => !img.closest('noscript'))) continue;
    const noscript = Array.from(picture.children).find((child) => child.tagName.toLowerCase() === 'noscript') as Element | undefined;
    const real = noscript ? onlyImage(noscript) : null;
    if (!real || !webAddress(real.getAttribute('src'))) continue;
    const ids = lazyIdentities(real);
    const around = picture.parentElement ? near(picture.parentElement) : new Set<string>();
    if (ids.some((id) => around.has(id))) continue;
    noscript!.replaceWith(real);
    for (const id of ids) around.add(id);
  }
  // Un aperçu flou : la photo est dans `data-srcset`.
  for (const img of Array.from(root.querySelectorAll('img[data-srcset]')) as Element[]) {
    if (!isPlaceholderSource(img.getAttribute('srcset'))) continue;
    const srcset = webAddress(img.getAttribute('data-srcset'));
    if (!srcset) continue;
    img.setAttribute('srcset', srcset);
    const sizes = img.getAttribute('data-sizes');
    if (sizes && !img.hasAttribute('sizes')) img.setAttribute('sizes', sizes);
    const best = largestUpTo(srcset);
    if (best) img.setAttribute('src', best);
  }
  // Une vidéo intégrée derrière un voile : son `data-src`.
  for (const frame of Array.from(root.querySelectorAll('iframe[data-src], iframe[data-lazy-src]')) as Element[]) {
    const current = frame.getAttribute('src');
    if (current && !isPlaceholderSource(current) && !/^\s*about:blank\s*$/i.test(current)) continue;
    const src = webAddress(frame.getAttribute('data-src') || frame.getAttribute('data-lazy-src'));
    if (src && VIDEO_FRAME.test(src)) frame.setAttribute('src', src);
  }
  // Une vidéo chargée au clic (WP Rocket : `div.rll-youtube-player[data-src]`,
  // le lecteur réel dans un `<noscript>` voisin) : l'iframe du `<noscript>`,
  // quand c'est une vidéo et que rien à côté n'en montre une.
  // « Rien à côté » est relevé une fois par parent (RM-02 : relire le parent
  // pour chacun de 15 000 `<noscript>` dépassait le délai du worker).
  const showsFrame = new Map<Element, boolean>();
  for (const noscript of Array.from(root.querySelectorAll('noscript')) as Element[]) {
    const frames = Array.from(noscript.querySelectorAll('iframe')) as Element[];
    if (frames.length !== 1 || noscript.children.length !== 1 || (noscript.textContent || '').trim()) continue;
    const src = webAddress(frames[0].getAttribute('src'));
    const parent = noscript.parentElement;
    if (!src || !VIDEO_FRAME.test(src) || !parent) continue;
    let shown = showsFrame.get(parent);
    if (shown === undefined) showsFrame.set(parent, shown = (Array.from(parent.querySelectorAll('iframe')) as Element[]).some((frame) => !frame.closest('noscript')));
    if (shown) continue;
    noscript.replaceWith(frames[0]);
    showsFrame.set(parent, true);
  }
  // Un élément personnalisé qui porte une vidéo ou une citation.
  for (const el of Array.from(root.querySelectorAll('*')) as Element[]) {
    const tag = el.tagName.toLowerCase();
    if (!tag.includes('-') || el.closest('video, audio')) continue;
    // `<lite-youtube videoid="…">` (Simon Willison), un lecteur YouTube
    // personnalisé `video-id="…"` (`<uni-youtube-player-article>` du blog de
    // Google, vide jusqu'au script du site) : ni `<iframe>`, ni lien — la
    // vidéo devient l'`<iframe>` YouTube que le volet montre (#17, campagne
    // 1.11.5-r3). Seulement un élément qui se dit YouTube : `video-id` est
    // aussi l'attribut de Brightcove ou de Vimeo. Ni deux fois (un parent à
    // tiret qui porte le même identifiant).
    if (tag === 'lite-youtube' || (tag.includes('youtube') && el.hasAttribute('video-id'))) {
      const id = (el.getAttribute(tag === 'lite-youtube' ? 'videoid' : 'video-id') || '').trim();
      if (YOUTUBE_ID.test(id) && !el.querySelector('iframe') && (tag === 'lite-youtube' || !carriedAbove(el, id))) {
        const frame = doc.createElement('iframe');
        frame.setAttribute('src', `https://www.youtube.com/embed/${id}`);
        frame.setAttribute('allowfullscreen', '');
        el.insertBefore(frame, el.firstChild);
      }
      continue;
    }
    let video: string | null = null;
    let poster: string | null = null;
    for (const attr of Array.from(el.attributes)) {
      const value = webAddress(attr.value);
      if (!value || !/^(?:https?:)?\/\//i.test(value)) continue;
      if (!video && VIDEO_FILE.test(value)) video = value;
      else if (!poster && /poster/i.test(attr.name) && POSTER_FILE.test(value)) poster = value;
    }
    if (video && !isDecorativeVideo(el) && !el.querySelector('video') && !carriedAbove(el, video)) {
      const player = doc.createElement('video');
      player.setAttribute('controls', '');
      player.setAttribute('preload', 'metadata');
      player.setAttribute('src', video);
      if (poster) player.setAttribute('poster', poster);
      el.insertBefore(player, el.firstChild);
    }
    const quote = (el.getAttribute('quote') || '').replace(/\s+/g, ' ').trim();
    // Ni deux fois (un parent à tiret la porte aussi), ni sur un texte que
    // l'élément montre déjà (RM-04).
    if (quote.length >= QUOTE_ATTR_MIN && !el.querySelector('blockquote') && !carriedAbove(el, el.getAttribute('quote') || '')
      && !normalized(el.textContent || '').includes(normalized(quote))) {
      const block = doc.createElement('blockquote');
      const said = doc.createElement('p');
      said.textContent = quote;
      block.appendChild(said);
      const who = ['author-name', 'author-title'].map((name) => (el.getAttribute(name) || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
      if (who.length) {
        const by = doc.createElement('p');
        by.textContent = `— ${who.join(', ')}`;
        block.appendChild(by);
      }
      el.appendChild(block);
    }
  }
  // Une vidéo d'article que la page ne donne que dans un `<noscript>`, son
  // lecteur venant d'un script (OpenAI, 1.12.1) : avec des commandes et sans
  // lecture automatique (une vidéo de fond n'en a pas), seule dans son
  // `<noscript>`, ni à côté d'une autre vidéo, ni déjà dans la page — après les
  // éléments personnalisés, dont nous venons de montrer la vidéo. Sans
  // `crossorigin` : l'hôte peut n'autoriser que son propre site.
  const filesOf = (video: Element) => [video, ...Array.from(video.querySelectorAll('source')) as Element[]]
    .flatMap((el) => [webAddress(el.getAttribute('src')), webAddress(el.getAttribute('data-src'))])
    // Le même fichier, quel que soit son paramètre (`film.mp4?v=1`).
    .flatMap((src) => (src ? [VIDEO_FILE.test(src) ? src.replace(/[?#].*$/, '') : src] : []));
  const films = (Array.from(root.querySelectorAll('noscript')) as Element[]).filter((noscript) => {
    const video = noscript.firstElementChild;
    return !!video && noscript.children.length === 1 && video.tagName.toLowerCase() === 'video'
      && video.hasAttribute('controls') && !video.hasAttribute('autoplay')
      && !(noscript.textContent || '').trim()
      && [video, ...Array.from(video.querySelectorAll('source')) as Element[]].some((el) => !!webAddress(el.getAttribute('src')));
  });
  if (films.length) {
    const shownFiles = new Set<string>();
    /** Le parent d'une vidéo, et sa boîte : le `<noscript>` peut suivre l'un ou l'autre. */
    const besideMedia = new Set<Element>();
    for (const media of Array.from(root.querySelectorAll('video, iframe')) as Element[]) {
      if (media.closest('noscript')) continue;
      const box = media.parentElement;
      if (box) besideMedia.add(box);
      if (box?.parentElement && box.children.length === 1) besideMedia.add(box.parentElement);
      for (const file of filesOf(media)) shownFiles.add(file);
    }
    for (const noscript of films) {
      const video = noscript.firstElementChild!;
      const files = filesOf(video);
      if ((noscript.parentElement && besideMedia.has(noscript.parentElement)) || files.some((file) => shownFiles.has(file))) continue;
      for (const file of files) shownFiles.add(file);
      video.removeAttribute('crossorigin');
      noscript.replaceWith(video);
    }
  }
}

/**
 * Les enfants de `node`, dans l'ordre, déplacés un à un dans un fragment.
 * Jamais en arguments (`append(...nœuds)`, `replaceWith(...nœuds)`) :
 * quelques centaines de milliers de nœuds dépassent la pile (RW-03, comme
 * RZ-06).
 */
function takeChildren(node: Node): DocumentFragment {
  const fragment = node.ownerDocument!.createDocumentFragment();
  while (node.firstChild) fragment.appendChild(node.firstChild);
  return fragment;
}

// Seuls les boutons d'AGRANDISSEMENT sont déballés (relecture du troisième
// round) : déballer tout bouton à image unique faisait entrer dans l'article
// les icônes de « Copier » ou les flèches d'un carrousel. Un bouton
// d'agrandissement se reconnaît à un indice dans son libellé, sa classe ou son
// titre (`ZOOM_HINT`, dans les langues de FriRSS et celle de Zoomit), ou à un
// libellé qui reprend le texte de remplacement de son image (« Agrandir
// l'image : <alt> », la forme de Zoomit). Son image n'est jamais une icône :
// ni `.svg`, ni de taille déclarée sous `ICON_MAX_SIZE`.

/** Agrandir, en anglais, français, allemand, néerlandais, espagnol, portugais, italien, polonais, ukrainien, chinois, persan. */
const ZOOM_HINT = /zoom|lightbox|enlarge|expand|fullscreen|full-screen|agrandi|plein écran|vergr[öo]ß|vergroot|ampliar|ingrand|powi[eę]ksz|збільш|放大|بزرگ/i;
/** Une image déclarée plus petite que ceci (largeur ou hauteur) est une icône. */
const ICON_MAX_SIZE = 64;

function isIcon(img: Element): boolean {
  const src = (img.getAttribute('src') || '').trim();
  if (/^data:image\/svg/i.test(src) || /\.svg(?:[?#]|$)/i.test(src)) return true;
  return ['width', 'height'].some((name) => {
    const size = parseInt(img.getAttribute(name) || '', 10);
    return Number.isFinite(size) && size < ICON_MAX_SIZE;
  });
}

function isZoomButton(button: Element): boolean {
  const img = onlyImage(button);
  if (!img || isIcon(img)) return false;
  const label = button.getAttribute('aria-label') || '';
  const hints = `${label} ${button.getAttribute('class') || ''} ${button.getAttribute('title') || ''}`;
  if (ZOOM_HINT.test(hints)) return true;
  const alt = (img.getAttribute('alt') || '').trim();
  return alt.length > 0 && label.includes(alt);
}

// ── Contrôles posés dans du code (REG-219) ───────────────────────────
// Readability retire tout `button`, `select`, `textarea` et `input` de
// l'article, avec ce qu'ils contiennent. Dans du code, ce sont des morceaux du
// code : Twoslash (Shiki) enveloppe un identifiant dans un
// `<button class="twoslash-hover">` qui porte son infobulle de type — sur le
// blog de Node.js, `new Intl.Locale(…)` devenait `new Intl.(…)` dès la 1.8.0.
// Un tel contrôle est remplacé par son texte, avant toute passe :
// - `button`, `textarea` : leur texte ;
// - `select` : le texte de l'option choisie, sinon de la première ;
// - `input` : sa valeur.
// Un contrôle sans texte (une icône) reste, et Readability le retire comme
// avant. « Dans du code » : dans un `<code>`, ou dans un `<pre>` qui n'en porte
// aucun. Un bouton posé dans le `<pre>` À CÔTÉ de son `<code>` est la barre
// d'outils du bloc (le « Copy » du greffon de highlight.js) : il n'est pas du
// code, Readability le retire comme avant.
//
// Même règle dans le repli du navigateur (`src/utils/extractContent.ts`).

const CODE_CONTROLS = 'button, select, textarea, input';

/** Le texte que montre un contrôle : son contenu, son option choisie, sa valeur. */
function controlText(control: Element): string {
  const tag = control.tagName.toLowerCase();
  if (tag === 'input') return control.getAttribute('value') || '';
  if (tag === 'select') {
    const option = control.querySelector('option[selected]') || control.querySelector('option');
    return option?.textContent || '';
  }
  return control.textContent || '';
}

/** Le contrôle est-il dans du code : un `<code>`, ou un `<pre>` sans `<code>` ? */
function insideCode(control: Element): boolean {
  if (control.closest('code')) return true;
  const pre = control.closest('pre');
  return !!pre && !pre.querySelector('code');
}

/**
 * Remplace, sous `root`, chaque contrôle posé dans du code par son texte
 * (REG-219), et retire du code les infobulles que Twoslash ne montre qu'au
 * survol (`span.twoslash-hover > span.twoslash-popup-container`,
 * colinhacks.com) : gardées, elles entraient dans le code (« import function
 * postgres(url: string): postgres.Sqlpostgres from… », campagne 1.11.5-r3).
 * Ce que Twoslash montre en permanence reste : une requête (`// ^?`, ligne
 * `twoslash-query-line`), une bulle épinglée (`twoslash-query-persisted`),
 * une erreur.
 */
export function keepCodeControlsAsText(root: Element): void {
  for (const popup of Array.from(root.querySelectorAll('.twoslash-popup-container')) as Element[]) {
    const hover = popup.parentElement;
    const kind = (hover?.getAttribute('class') || '').split(/\s+/);
    if (!popup.isConnected || !hover || !kind.includes('twoslash-hover') || kind.includes('twoslash-query-persisted') || !hover.closest('pre, code')) continue;
    popup.remove();
  }
  for (const control of Array.from(root.querySelectorAll(CODE_CONTROLS)) as Element[]) {
    // Un contrôle dans un contrôle déjà remplacé n'est plus dans le document.
    if (!control.isConnected || !insideCode(control)) continue;
    const text = controlText(control);
    if (text) control.replaceWith(control.ownerDocument.createTextNode(text));
  }
}

// ── Un mot de la phrase écrit dans un bouton (1.12.1) ─────────────────
// Une page interactive met un terme de sa phrase dans un `<button>` qui agit
// sur un schéma : « …from empty ones and <button>tombstones</button> left
// behind… » (consurgent.net). Readability retire tout bouton avec son texte, et
// la phrase perdait un mot. Un tel bouton devient son texte, avant toute passe,
// seulement si la phrase passe par lui (`sentenceRunsThrough`) : dans un
// paragraphe, un point de liste, une définition ou une citation, du texte avant
// lui sur la même ligne, et après lui la suite de la phrase ou sa ponctuation.
//
// Tout le reste sort comme avant : un bouton en début ou en fin de paragraphe
// (« Copier », « Écouter »), un libellé d'outil même au milieu d'une phrase
// (`TOOL_LABELS`), deux boutons côte à côte (un questionnaire), un onglet, une
// bascule, une icône, un appel de note. Dans le doute la page se lit comme
// avant : un bouton en tête de paragraphe ou dans un `<div>` n'est pas jugé.
//
// Même règle dans le repli du navigateur (`src/utils/extractContent.ts`).

/** Ce que dit, en entier, un bouton d'outil : il n'est pas un mot de la phrase, même posé en son milieu. */
const TOOL_LABELS = new RegExp(`^(?:${[
  'cop(?:y|ied)(?: (?:link|code|to clipboard))?|copy ?copied|show \\d+ more(?: \\p{L}+)?|add to (?:cart|basket|bag)|share|tweet|subscribe|sign up|follow|listen|play|pause|save|print|like|reply|close|dismiss|expand|collapse|enlarge|zoom|show|hide|(?:show|read|see|view|load|learn) (?:more|less|all)|continue reading',
  'copi(?:er|é)(?: le (?:lien|code))?|copier ?copié|(?:voir|afficher) \\d+ (?:\\p{L}+ )?de plus|ajouter au panier|partager|s.abonner|suivre|écouter|enregistrer|imprimer|fermer|agrandir|déplier|replier|développer|réduire|afficher|masquer|lire la suite|en savoir plus|(?:voir|lire|afficher) (?:plus|moins|tout)',
  'kopieren|teilen|abonnieren|folgen|anhören|schließen|weiterlesen|mehr (?:an)?(?:zeigen|lesen)|kopiëren|delen|volgen|lees (?:meer|verder)',
  'copiar|compartir|compartilhar|suscribirse|seguir|escuchar|cerrar|(?:leer|ver|ler) (?:más|mais)|copia|condividi|iscriviti|segui|ascolta|chiudi|leggi (?:tutto|di più)|mostra altro',
].join('|')})$`, 'iu');
/** Un outil et son objet. Avec sa majuscule seulement : « copy command » ou « play button » peuvent être les mots de la phrase. */
const TOOL_PHRASES = new RegExp(`^(?:${[
  'Copy (?:the )?(?:command|URL|address|snippet|text|prompt|page|all)|(?:Play|Pause) (?:the )?(?:audio|video|clip|episode)|Listen to (?:the |this )?(?:article|story|episode|pronunciation)|Follow (?:author|us)|Share (?:this|article)',
  'Copier (?:la commande|l.adresse|l.URL|le texte)|(?:Lire|Écouter) (?:l.audio|la vidéo|l.article|la prononciation)|Suivre l.auteur|Partager (?:l.|cet )article',
].join('|')})$`, 'u');
/** Un libellé d'outil est court ; au-delà, c'est du texte, et les motifs ci-dessus ne le lisent pas. */
const TOOL_LABEL_MAX = 60;
/** La bulle d'un terme, à sa classe : `tooltip`, `tooltiptext`, `term__popover-content`. */
const BUBBLE_CLASS = /^(?:.*[-_])?(?:tooltip|popover|hovercard)(?:[-_]*(?:text|content|body|inner|box|bubble|panel))?$/i;
/** Un bouton qui règle, choisit ou envoie : jamais un mot. */
const TOOL_BUTTON = '[aria-pressed], [data-clipboard-text], [data-clipboard-target], [type="submit"], [type="reset"], [role="tab"], [role="switch"], [role="radio"], [role="checkbox"], [role="option"], [role^="menuitem"]';
const TOOL_AREA = 'nav, sup, [role="toolbar"], [role="tablist"], [role="radiogroup"], [role="menu"], [role="listbox"]';
/** Les blocs où s'écrivent les phrases. */
const PROSE_BLOCKS = new Set(['p', 'li', 'dd', 'blockquote']);
/** Une fin de phrase, guillemets et parenthèses fermants compris. */
const SENTENCE_END = /[.!?:。！？：]["'»”’)\]]*$/u;
/** Assez de la fin d'un texte pour y lire son dernier mot et sa ponctuation. */
const TAIL = 40;

/** Le texte que montre `el`, sans ses icônes, ce qui est caché, ni le texte réservé aux lecteurs d'écran ; `null` s'il porte une image ou un bloc. */
function buttonLabel(el: Element): string | null {
  if (el.querySelector('img, picture, video, canvas, input, select, textarea')) return null;
  let text = '';
  let worded = false;
  const stack: Node[] = [el];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.nodeType === 3) {
      const piece = node.textContent || '';
      text += piece;
      worded ||= /\S/.test(piece);
      continue;
    }
    if (node.nodeType !== 1) continue;
    const at = node as Element;
    const tag = at.tagName.toLowerCase();
    if (at !== el && BLOCKS.has(tag)) return null;
    if (tag === 'svg' || at.getAttribute('role') === 'tooltip' || readerOnly(at) || hiddenForReadability(at)) continue;
    // Une bulle suit son mot ; la même classe peut aussi porter le mot lui-même.
    if (worded && classTokens(at).some((token) => BUBBLE_CLASS.test(token))) continue;
    for (let child = at.lastChild; child; child = child.previousSibling) stack.push(child);
  }
  return text.replace(/\s+/g, ' ').trim();
}

/** `label` est-il, en entier, celui d'un outil ? */
function isToolLabel(label: string): boolean {
  // La longueur d'abord : sur une longue suite de signes, le retrait qui suit
  // relit la fin depuis chacun d'eux.
  if (label.length > TOOL_LABEL_MAX) return false;
  const said = label.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  return TOOL_LABELS.test(said) || TOOL_PHRASES.test(said);
}

/** Le bloc de texte où `button` est posé au fil du texte, ou `null`. */
function proseBlockOf(button: Element): Element | null {
  for (let up = button.parentElement; up; up = up.parentElement) {
    const tag = up.tagName.toLowerCase();
    if (PROSE_BLOCKS.has(tag)) return up;
    if (BLOCKS.has(tag) || tag === 'button' || tag === 'form') return null;
  }
  return null;
}

/** La phrase passe-t-elle par le bouton : `before` et `after`, ce qui se lit juste avant et juste après lui ? */
function sentenceRunsThrough(label: string, before: string, after: string): boolean {
  const said = before.trimEnd();
  if (/(?:…|\.\.\.)$/.test(said)) return false;
  // « [Alpha]? », « [mot], » : une ponctuation collée au bouton est celle de sa phrase.
  if (/^[,;.:!?…)»”。，、；：！？]/u.test(after)) return true;
  const next = after.trimStart();
  if (/^\p{Ll}/u.test(next)) return true;
  if (!next || SENTENCE_END.test(said)) return false;
  if (/^[,;.:!?…)»”]/u.test(next) || /^\p{Ll}/u.test(label)) return true;
  // Une écriture sans majuscules des deux côtés du mot.
  if (/^\p{Lo}/u.test(label) && /^\p{Lo}/u.test(next)) return true;
  // « dans [Kubernetes] 1.30 », mais pas « Jeanne Exemple [Suivre] 3 min ».
  return /(?:^|[\s'’(])\p{Ll}+,?$/u.test(said) && /^[\p{N}(–—"“«]/u.test(next);
}

/** Remplace, sous `root`, chaque bouton posé au fil d'une phrase par son texte. */
export function keepProseButtons(root: Element): void {
  const judged = new Set<Element>();
  for (const button of Array.from(root.querySelectorAll('button')) as Element[]) {
    const block = proseBlockOf(button);
    if (!block || judged.has(block)) continue;
    judged.add(block);
    if (!block.closest(TOOL_AREA)) keepButtonsOf(block);
  }
}

/** `keepProseButtons` pour un bloc : une seule lecture, ligne par ligne (un `<br>` ou un bloc en finit une). */
function keepButtonsOf(block: Element): void {
  // Un texte, un bouton, ou `null` : un champ, qui n'est pas du texte.
  let line: Array<string | Element | null> = [];
  const judge = () => {
    let said = '';
    let letters = false;
    let beside = false; // le voisin d'avant est-il un contrôle ?
    for (let i = 0; i < line.length; i++) {
      const piece = line[i];
      if (typeof piece === 'string') {
        said = (said + piece).slice(-TAIL);
        letters ||= /\p{L}/u.test(piece);
        if (piece.trim()) beside = false;
        continue;
      }
      let after = '';
      let shown = false;
      // Le début suffit, et des milliers de blancs en valent un.
      for (let next = i + 1; !shown && next < line.length && typeof line[next] === 'string'; next++) {
        const whole = line[next] as string;
        const rest = whole.trimStart();
        if (rest.length < whole.length) after = ' ';
        if (rest) { after += rest.slice(0, TAIL); shown = true; }
      }
      const alone = !shown || beside;
      beside = true;
      if (!piece || alone || !letters || piece.matches(TOOL_BUTTON) || piece.closest(TOOL_AREA)) continue;
      const label = buttonLabel(piece);
      // Une lettre seule est une icône ou un appel de note ; un chiffre aussi.
      if (!label || !/\p{L}/u.test(label) || label.length < 2 || isToolLabel(label)) continue;
      if (!sentenceRunsThrough(label, said, after)) continue;
      piece.replaceWith(piece.ownerDocument.createTextNode(label));
      said = (said + label).slice(-TAIL);
    }
    line = [];
  };
  const stack: Node[] = [];
  const open = (el: Element) => { for (let child = el.lastChild; child; child = child.previousSibling) stack.push(child); };
  open(block);
  while (stack.length) {
    const node = stack.pop()!;
    if (node.nodeType === 3) { line.push(node.textContent || ''); continue; }
    if (node.nodeType !== 1) continue;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === 'br' || BLOCKS.has(tag)) { judge(); continue; }
    if (hiddenForReadability(el)) continue;
    if (tag === 'button') line.push(el);
    else if (tag === 'input' || tag === 'select' || tag === 'textarea') line.push(null);
    else if (!UNREAD.has(tag)) open(el);
  }
  judge();
}

// ── Adresses e-mail protégées par Cloudflare (campagne 1.11.5-r3) ─────
// Cloudflare remplace chaque adresse d'une page par
// `<span class="__cf_email__" data-cfemail="…">[email protected]</span>` et un
// script la rétablit dans le navigateur. Ce script ne tourne pas dans
// l'extrait : « please contact us at [email protected] » (servo.org). Le
// codage est public et trivial — le premier octet est la clé, chaque octet
// suivant l'adresse en UTF-8 XOR la clé, en hexadécimal. L'adresse décodée
// remplace l'élément en TEXTE, jamais en HTML, et seulement si elle a la
// forme d'une adresse (ni blanc, ni balise, ni caractère de contrôle) ;
// sinon rien ne change. Le lien qui l'entoure garde son adresse
// (`/cdn-cgi/l/email-protection#…`, une page du site qui la décode).
//
// Même règle dans le repli du navigateur (`src/utils/extractContent.ts`).

/** Le codage de Cloudflare : la clé et au moins un octet, en hexadécimal. */
const CF_EMAIL_DATA = /^(?:[0-9a-f]{2}){2,}$/i;
/** Une adresse : pas de blanc, de chevron, de guillemet ni de caractère de contrôle ; un `@`, un point après. */
const EMAIL_SHAPE = /^[^\s@<>"'\p{Cc}]+@[^\s@<>"'\p{Cc}]+\.[^\s@<>"'\p{Cc}]+$/u;

/** L'adresse que code `data` (`data-cfemail`), ou `null`. */
function cloudflareEmail(data: string): string | null {
  if (!CF_EMAIL_DATA.test(data)) return null;
  const key = parseInt(data.slice(0, 2), 16);
  const bytes = new Uint8Array(data.length / 2 - 1);
  for (let i = 2; i < data.length; i += 2) bytes[i / 2 - 1] = parseInt(data.slice(i, i + 2), 16) ^ key;
  let address: string;
  try {
    address = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  return EMAIL_SHAPE.test(address) ? address : null;
}

/** Remplace, sous `root`, chaque adresse protégée par Cloudflare par son texte en clair. */
export function decodeProtectedEmails(root: Element): void {
  for (const el of Array.from(root.querySelectorAll('[data-cfemail]')) as Element[]) {
    if (!(el.getAttribute('class') || '').split(/\s+/).includes('__cf_email__')) continue;
    const address = cloudflareEmail((el.getAttribute('data-cfemail') || '').trim());
    if (address) el.replaceWith(el.ownerDocument.createTextNode(address));
  }
}

/** Classes du texte réservé aux lecteurs d'écran. */
const SCREEN_READER_ONLY = ['sr-only', 'visually-hidden', 'screen-reader-text'];
/** Un texte réservé aux lecteurs d'écran, qu'aucune taille d'écran ne re-montre. */
function readerOnly(el: Element): boolean {
  const tokens = classTokens(el);
  return tokens.some((token) => SCREEN_READER_ONLY.includes(token)) && !tokens.some((token) => SHOWN_AT_SOME_SIZE.test(token));
}
/** Une classe Tailwind qui ne montre l'élément qu'au survol de son groupe : `group-hover:visible`, `group-hover/heading:visible`. */
const SHOWN_ON_HOVER = /^group-hover(?:\/[\w-]+)?:visible$/;

/**
 * Retire de `root`, avant toute passe, deux textes que la page ne montre pas
 * et que l'article complet montrait, Readability retirant les classes qui
 * les cachaient (campagne 1.12.0-r2) :
 * - le texte réservé aux lecteurs d'écran DANS un lien qui montre aussi son
 *   propre texte — « (opens in a new window) » dix fois chez OpenAI. Seul
 *   dans son lien (une icône et son nom), hors d'un lien, re-montré à une
 *   taille d'écran (`md:not-sr-only`, `focus:not-sr-only`) ou dans du code,
 *   il reste ;
 * - à côté d'un intertitre, ce qui ne se montre qu'au survol
 *   (`group-hover:visible`) et ne porte pas de phrase : l'infobulle « کپی
 *   لینک » (« Copier le lien ») de Zoomit, avant chaque intertitre.
 */
function dropUnshownTexts(root: Element): void {
  // Ce que Readability retirera, ou qui ne s'affiche pas, n'est pas un texte que
  // le lien montre : sa version réservée est alors la seule qui se lira
  // (campagne 1.12.0-r3).
  const goesUnread = (el: Element) => hiddenForReadability(el) || /^(?:title|desc)$/i.test(el.tagName);
  // Chaque lien jugé une fois (son texte montré lu une fois), et chaque parent
  // une fois : un lien de milliers de textes réservés, ou des milliers
  // d'infobulles sœurs, coûtaient le carré (relecture, campagne 1.12.0-r2).
  // `null` : le lien ne montre aucun texte ; sinon, les nombres qu'il montre.
  const shownNumbers = new Map<Element, Set<string> | null>();
  // Jugés d'abord, retirés ensuite : `shownBeside` regarde les voisins, et un
  // long voisin serait relu pour chacun des textes qui se succèdent à côté de lui.
  const gone: Element[] = [];
  for (const el of Array.from(root.querySelectorAll(SCREEN_READER_ONLY.map((name) => `a .${name}`).join(', '))) as Element[]) {
    if (!readerOnly(el) || el.closest('pre, code')) continue;
    const link = el.closest('a');
    if (!link) continue;
    let numbers = shownNumbers.get(link);
    if (numbers === undefined) {
      let text = '';
      const stack: Node[] = [link];
      while (stack.length) {
        const node = stack.pop()!;
        if (node.nodeType === 3) { text += node.textContent || ''; continue; }
        if (node.nodeType !== 1 || (node !== link && (readerOnly(node as Element) || goesUnread(node as Element)))) continue;
        for (let child = node.lastChild; child; child = child.previousSibling) stack.push(child);
      }
      shownNumbers.set(link, numbers = /[\p{L}\p{N}]/u.test(text) ? new Set(text.match(/\p{N}+/gu)) : null);
    }
    if (numbers && !onlyReadingOf(el, link, numbers)) gone.push(el);
  }
  for (const el of gone) el.remove();
  const besideHeading = new Map<Element, boolean>();
  for (const el of Array.from(root.querySelectorAll('[class*="group-hover"]')) as Element[]) {
    if (!classTokens(el).some((token) => SHOWN_ON_HOVER.test(token)) || el.closest('pre, code')) continue;
    const parent = el.parentElement;
    if (!parent) continue;
    let heading = besideHeading.get(parent);
    if (heading === undefined) besideHeading.set(parent, heading = Array.from(parent.children).some((near) => /^h[1-6]$/i.test(near.tagName)));
    if (!heading) continue;
    if (blocksOf(el).some((block) => sentencesOf(block).some(isTracked))) continue;
    el.remove();
  }
}

/**
 * Dans un lien qui montre un autre texte, `el`, réservé aux lecteurs d'écran,
 * est-il tout ce qui se lira d'un prix ou d'une note ? « chez Untel à » puis
 * « 349 € » `aria-hidden` et « 349,00 € » réservé : Readability retire le
 * premier, et le prix disparaissait des deux côtés (1.12.0). Oui si le voisin
 * que la page montre (`shownBeside`) porte un nombre ou des étoiles, ou si `el`
 * porte un nombre que le lien ne montre pas (« 4 sur 5 » à côté d'icônes). Un
 * mot sans nombre reste dehors : rien ne le distingue de « nouvelle fenêtre »
 * à côté d'une icône écrite en ligature, ni de « Lire la suite de… » à côté du
 * titre. Le numéro final de « opens in a new window (2) » n'est pas un montant.
 * Jamais dans un élément que Readability retirera, ni dans un autre texte
 * réservé, lu avec lui : chaque texte n'est ainsi lu que deux fois au plus.
 */
function onlyReadingOf(el: Element, link: Element, shownByLink: Set<string>): boolean {
  for (let up = el.parentElement; up && up !== link; up = up.parentElement) {
    if (readerOnly(up) || hiddenForReadability(up)) return false;
  }
  const beside = shownBeside(el);
  if (!beside.length) return false;
  if (beside.some((near) => !/^svg$/i.test(near.tagName) && /[\p{N}★☆⭐]/u.test(near.textContent || ''))) return true;
  let own = el.textContent || '';
  const count = /\(\p{N}{1,2}\)\s*$/u.exec(own);
  if (count && /\p{L}/u.test(own.slice(0, count.index))) own = own.slice(0, count.index);
  return (own.match(/\p{N}+/gu) ?? []).some((number) => !shownByLink.has(number));
}

/** Les liens `aria-hidden` d'un intertitre. */
const HEADING_HIDDEN_LINKS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((tag) => `${tag} a[aria-hidden="true"]`).join(', ');

/**
 * Sous `root`, rend aux intertitres le texte écrit dans l'ancre `aria-hidden`
 * qui mène à eux. JFrog Research écrit `<h2 id="key-points"><a
 * href="#key-points" aria-hidden="true" tabindex="-1">Key points</a></h2>` ;
 * Readability, qui tient `aria-hidden` pour « invisible », retirait le lien,
 * et les 38 intertitres d'un billet arrivaient vides (campagne 1.12.0). La
 * page, elle, montre ce texte. Seulement une ancre vers l'intertitre même
 * (`anchorsItself`) qui en porte TOUT le texte, et au moins une lettre ou un
 * chiffre : l'icône d'ancre posée avant le texte (GitHub), le « # » ou le
 * « ¶ » après lui, un lien vers une autre page restent `aria-hidden`.
 */
function showHeadingAnchors(root: Element): void {
  // Le texte de chaque intertitre, lu une fois : relu pour chacune de ses
  // ancres, un intertitre piégé de milliers d'ancres coûtait le carré
  // (16 000 ancres : 20 s, campagne 1.12.0-r2).
  const texts = new Map<Element, string>();
  for (const link of Array.from(root.querySelectorAll(HEADING_HIDDEN_LINKS)) as Element[]) {
    const heading = link.closest('h1, h2, h3, h4, h5, h6');
    const own = (link.textContent || '').replace(/\s+/g, ' ').trim();
    if (!heading || !/[\p{L}\p{N}]/u.test(own)) continue;
    let whole = texts.get(heading);
    if (whole === undefined) texts.set(heading, whole = (heading.textContent || '').replace(/\s+/g, ' ').trim());
    if (own !== whole || !anchorsItself(link, heading)) continue;
    link.removeAttribute('aria-hidden');
  }
}

// ── Blocs étrangers retirés avant toute passe (M-04) ─────────────────
// Sur The Verge, la seconde passe (A-1) ramassait dans le conteneur principal
// les mentions légales du formulaire de lettre d'information (en fin
// d'article) et un bloc « Related » (au milieu du texte) : le `<main>` porte
// aussi le rail, et la tolérance de liens y est relevée à 0,5. Sur Schneier,
// c'est la PREMIÈRE passe : l'article est court (412 caractères), sous le
// seuil de 500 (L-04), donc Readability refait ses passes en écartant moins et
// garde la plus longue — fil d'Ariane, « Comments », « Powered by WordPress »
// compris. Readability écarte bien ces blocs à sa première tentative (classes
// « improbables »), mais les reprend aux suivantes. Retirés du document avant
// toute passe, ils ne reviennent plus (campagne 1.9.0, second round).
//
// Ce qui est retiré, sous la racine donnée (jamais la racine elle-même) :
// - les éléments `footer`, `nav`, `form`, et les rôles `navigation`,
//   `contentinfo` — sauf le sommaire de l'article, une navigation dont chaque
//   lien mène à un titre de la page (REG-222, `isTableOfContents`) ;
// - un `aside` ou un rôle `complementary` HORS d'un `<article>` : la barre
//   latérale d'une page (Schneier). Dans un `<article>`, c'est une incise de
//   l'article — The Verge y range des fenêtres « Follow » au milieu de son
//   chapeau : les retirer changeait le poids du chapeau, et Readability
//   perdait l'image d'en-tête. Readability écarte lui-même ces `aside` du
//   corps, après en avoir pesé le bloc ;
// - un bloc dont la classe ou l'id contient l'un des mots de
//   `BOILERPLATE_TOKENS` (découpés sur tout ce qui n'est pas lettre ou
//   chiffre : `duet--cta--newsletter`, `comment-respond`) — jamais un titre ni
//   un élément de texte (`<h2 id="related-work">` est un titre d'article).
//   Pour `share`, `sharing` et `newsletter` (`SHORT_BLOCK_TOKENS`), seulement
//   si le bloc est court (moins de `READABILITY_CHAR_THRESHOLD` caractères
//   lisibles) : c'est la règle de Readability lui-même pour les blocs
//   « share ». Sans elle, un `<table class="share-table">` (parts de marché)
//   ou une `div.share-of-voice-analysis` sortaient de l'article alors que
//   Readability les gardait (relecture 1.9.0). Boutons de partage et encarts
//   d'abonnement, eux, sont courts. Même règle (troisième round, A3) pour les
//   publicités (`ad`, `ads`, `advert`, `advertisement`, `sponsor`,
//   `sponsored` : `div.google-ad` de The Register et son « REG AD », le
//   bandeau `#sponsored-banner` d'un blog), les mentions d'affiliation et
//   avertissements (`affiliate`, `disclaimer` : TechCrunch, 01net) et
//   l'invitation à installer l'application (`pwa` : Numerama) ;
// - un bloc `newsletter` qui porte un champ de saisie, quelle que soit sa
//   longueur : c'est un formulaire d'abonnement, que sa FAQ allonge au-delà
//   de la règle des blocs courts (Frandroid, A3) — sauf s'il porte la moitié
//   du texte de son billet : c'est alors le corps d'une lettre publiée comme
//   billet, et seul le conteneur du formulaire, en lui, est visé ;
// - un voile de consentement (`consent`) sans citation ni média, un encart
//   dont tous les liens sont payants, un bouton « retour en haut » nommé en
//   entier (A4-03, resserrés en RX-02 à RX-04 : voir leurs constantes) ;
// - les classes de taxonomie (`tag-*`, `category-*`) ne comptent pas : WordPress
//   y range les SUJETS d'un billet, sur son `<article>` (`tag-pwa`,
//   `category-ads`) ; et ni `<article>` ni le conteneur principal (`<main>`,
//   `[role=main]`) ne sont jamais jugés « courts » ni « formulaire » — un
//   billet court entier sortait (relecture du troisième round) ;
// - le texte de repli d'une démo CodePen (`[data-slug-hash]`) quand une
//   légende la suit : le script de CodePen ne tourne jamais dans l'extrait, et
//   le repli répète la légende (Smashing Magazine, A3). Sans légende, le
//   repli reste : c'est le seul lien vers la démo ;
// - hors d'un `<article>`, la colonne `#secondary` (id exact), barre latérale
//   des thèmes WordPress écrite en `div` (Simon Willison, A2) ;
// - un court bloc qui commence par « Powered by ».
// Rien n'est jugé dans un `<pre>` ni dans un `<code>`, ni eux-mêmes (REG-219) :
// c'est du code, et ses noms de classe sont ceux du surligneur — Shiki pose
// `no-footer` sur le `<pre>` d'un exemple sans pied (blog de Node.js : un
// exemple entier perdu), Prism `token comment` sur ses jetons. Un `<pre>` dans
// un bloc retiré pour une autre raison (`<nav>`, `<footer>`, « Related ») sort
// toujours avec lui : seul le bloc de code lui-même est épargné.
// Trois gardes :
// - un bloc qui porte la moitié du texte de la racine ou plus n'est jamais
//   retiré — c'est le corps, quel que soit son nom (une page entière
//   enveloppée dans un `<form>`, un `div.comments-enabled`) ;
// - un bloc qui porte l'auteur non plus (`carriesByline`) : Readability lit
//   l'auteur dans le document AVANT d'écarter lui-même `aside` et `footer`
//   du corps ; le retirer plus tôt effaçait l'auteur (un `footer.entry-meta`
//   de blog, un `aside.author` de Le Monde Informatique hors règle d'article) ;
// - le code, plus haut.
//
// Mesuré sur les 38 pages réelles de la campagne et deux pages Wikipédia
// (2026-11-06) : seules quatre pages changent — Schneier (fil d'Ariane,
// « Comments », crédits) et trois articles de The Verge (lettre
// d'information et mentions légales) ; aucune autre ne perd ni ne gagne un
// caractère, aucune image, aucun auteur ni titre ne bouge, le CERT-FR garde son
// corps complet (A-1).
// Troisième round (A3), sur 126 pages (corpus et pages fraîches des sites
// cités) : 39 pages changent, chacune par le retrait des seuls blocs visés ;
// aucun titre ni auteur ne bouge, aucune image d'article n'est perdue (seules
// les deux icônes de la carte d'installation de Numerama sortent avec elle).

const BOILERPLATE_TAGS = new Set(['footer', 'nav', 'form']);
const BOILERPLATE_ROLES = new Set(['navigation', 'contentinfo']);
const BOILERPLATE_TOKENS = new Set([
  'related', 'comment', 'comments', 'breadcrumb', 'breadcrumbs', 'footer',
  // The Register : l'encart « READ MORE », des articles de la même rubrique.
  'articlesbytag',
]);
/**
 * Le voile de consentement d'un contenu intégré (A4-03 : Numerama) porte le
 * mot `consent` ; il est retiré, quelle que soit sa longueur, s'il n'est pas
 * le billet et ne porte ni citation ni média. Un gestionnaire qui enveloppe
 * l'intégration ET son voile garde la citation du message (RX-03).
 * ⚠️ Retiré APRÈS Readability, pas avant (V2-02) : il est souvent le frère du
 * message intégré, et son long texte presque sans lien est ce qui gardait le
 * conteneur du message sous le seuil de densité de liens de Readability.
 * Retiré avant, le conteneur n'était plus que le message — un texte court fait
 * de liens (mot-dièse, image, date) — et Readability l'écartait, message
 * compris : les deux tweets intégrés d'un article de Numerama disparaissaient.
 * Le voile est donc seulement marqué (`VEIL_ATTR`, sur lui et chacun de ses
 * descendants : Readability remplace parfois un bloc par son seul enfant, sans
 * ses attributs) ; `withoutVeils` le retire du résultat.
 * Son texte nu est enveloppé d'un `<span>` marqué (RW-01) : Readability range
 * le texte d'un `<div>` dans un `<p>` neuf, qui ne porte pas la marque, puis
 * remplace le `<div>` par ce `<p>` — le texte survivait au retrait.
 * La marque est à FriRSS : `stripBoilerplate` efface d'abord celle qu'une page
 * porterait déjà, qui ferait retirer son texte (RW-02).
 */
const CONSENT_TOKEN = 'consent';
const VEIL = 'veil';
const VEIL_ATTR = 'data-frirss-veil';
/** Ni texte brut, ni contenu étranger : un `<span>` n'y a pas sa place. */
const VEIL_TEXT_UNWRAPPED = 'script, style, textarea, title, noscript, template, svg, math';

function markVeil(el: Element): void {
  const all = [el];
  for (const inner of Array.from(el.querySelectorAll('*'))) all.push(inner);
  for (const holder of all) {
    holder.setAttribute(VEIL_ATTR, '');
    if (holder.closest(VEIL_TEXT_UNWRAPPED)) continue;
    for (const node of Array.from(holder.childNodes)) {
      if (node.nodeType !== 3 || !(node.textContent || '').trim()) continue;
      const span = holder.ownerDocument.createElement('span');
      span.setAttribute(VEIL_ATTR, '');
      holder.insertBefore(span, node);
      span.appendChild(node);
    }
  }
}

/** Le résultat de Readability sans les voiles marqués ; tel quel s'il n'en porte aucun. */
function withoutVeils<T extends { content: string; length: number; textContent?: string }>(result: T): T {
  if (!result.content.includes(VEIL_ATTR)) return result;
  const { document } = parsePage(`<!doctype html><html><head></head><body>${result.content}</body></html>`);
  for (const veil of Array.from(document.body.querySelectorAll(`[${VEIL_ATTR}]`))) veil.remove();
  const textContent = document.body.textContent || '';
  return { ...result, content: document.body.innerHTML, length: textContent.length, textContent };
}
const EMBEDDED_CONTENT = 'blockquote, img, picture, video, audio, iframe, figure';
/**
 * Le bouton « retour en haut » : un nom ENTIER de classe ou d'id
 * (`go-to-top`, `back-to-top-link`, `scrolltop`, `top`), jamais un
 * morceau découpé — les utilitaires Tailwind `top-px`, `-top-1`, `md:top-0`
 * sont sur des liens d'article (RX-02).
 */
const BACK_TO_TOP_NAME = /^(?:top|(?:back|go|scroll)?-?to-?top|scroll-?top|back-?top)(?:-(?:button|btn|link|anchor|arrow|icon))?$/;
/** Un lien payant : la campagne qui l'a acheté le dit dans son adresse (A4-03). */
const PAID_LINK = /[?&]utm_medium=paid/i;
/** Mots qui ne désignent un bloc étranger que s'il est court (règle « share » de Readability). */
const SHORT_BLOCK_TOKENS = new Set([
  'share', 'sharing', 'newsletter',
  'ad', 'ads', 'advert', 'advertisement', 'sponsor', 'sponsored', 'affiliate', 'disclaimer', 'pwa',
]);
/** Un champ de saisie : un bloc `newsletter` qui en porte un est un formulaire. */
const FORM_CONTROLS = 'input, select, textarea';
/** Jamais jugés sur leur nom : titres et éléments de texte. */
const NAMED_EXEMPT = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'span', 'b', 'i', 'em', 'strong', 'code', 'small', 'sup', 'sub',
  'time', 'abbr', 'label', 'img', 'figcaption',
]);
/** Du code : rien n'y est jugé, ni lui-même (REG-219). */
const CODE = new Set(['pre', 'code']);
const POWERED_BY = /^powered by\b/i;
/** Un crédit est court : au-delà, c'est une phrase d'article. */
const POWERED_BY_MAX_LENGTH = 120;

/** Texte lisible d'un billet, mesuré une fois par nettoyage (voir `stripBoilerplate`). */
type PostLength = (post: Element) => number;

/**
 * L'appel « S'abonner à Numerama+ » (`div.premium-promo-alert`), au pied des
 * articles. Ses versions courtes sortent sur leur classe `optid-no-ads` ; la
 * longue dépasse la règle des blocs courts. Readability l'écarte sur son nom
 * (« promo »), mais plus quand il refait ses passes sans lire les noms (un
 * récapitulatif fait de listes) : l'appel fermait alors l'article. Il faut la
 * classe ENTIÈRE et que la page le soustraie elle-même aux moteurs
 * (`data-nosnippet`) : ce second signe ne suffit jamais seul, des journaux le
 * posent sur du vrai texte. Marqué comme un voile, donc retiré APRÈS
 * Readability : son texte compte encore, et le bloc choisi ne change sur aucune
 * page (campagne 1.12.0-r5).
 */
const SUBSCRIBE_CALL = 'premium-promo-alert';

function isSubscribeCall(el: Element): boolean {
  return el.hasAttribute('data-nosnippet') && classTokens(el).includes(SUBSCRIBE_CALL) && !el.querySelector(EMBEDDED_CONTENT);
}

function isBoilerplate(el: Element, insideArticle: boolean, postLength: PostLength, paid: Map<Node, LinkCounts>, headingIds: () => Set<string>, inFlow: (el: Element) => boolean): boolean | typeof VEIL {
  const tag = el.tagName.toLowerCase();
  const role = (el.getAttribute('role') || '').toLowerCase();
  if ((BOILERPLATE_TAGS.has(tag) || BOILERPLATE_ROLES.has(role)) && !isTableOfContents(el, headingIds)) return true;
  if (!insideArticle && (el.getAttribute('id') || '').toLowerCase() === 'secondary') return true;
  if (!insideArticle && (tag === 'aside' || role === 'complementary') && !inFlow(el)) return true;
  if (el.hasAttribute('data-slug-hash') && hasCaptionSibling(el)) return true;
  const tokens = `${withoutTaxonomy(el.getAttribute('class'))} ${el.getAttribute('id') || ''}`.toLowerCase().split(/[^a-z0-9]+/);
  // Le bouton « retour en haut » : un lien vers la page même
  // (A4-03 : tech-wd, dont seul le libellé pour lecteur d'écran se lisait).
  if (tag === 'a' && (el.getAttribute('href') || '').startsWith('#') && isBackToTop(el)) return true;
  if (!NAMED_EXEMPT.has(tag)) {
    if (tokens.some((token) => BOILERPLATE_TOKENS.has(token))) return true;
    // Ni le billet ni le conteneur principal ne sont jugés « courts »,
    // « formulaire » ou « voile » : ce sont eux qu'on extrait.
    if (!isPostContainer(tag, role)) {
      if (tokens.includes(CONSENT_TOKEN) && !el.querySelector(EMBEDDED_CONTENT)) return VEIL;
      if (tokens.includes('newsletter') && el.querySelector(FORM_CONTROLS) && !carriesMostOfItsPost(el, postLength)) return true;
      if (tokens.some((token) => SHORT_BLOCK_TOKENS.has(token))
        && visibleTextLength(el, READABILITY_CHAR_THRESHOLD) < READABILITY_CHAR_THRESHOLD) return true;
      // Après les blocs courts, qui sortent avant Readability : un voile y compte encore.
      if (isSubscribeCall(el)) return VEIL;
      const counts = paid.get(el);
      if (counts && isPaidPromotion(counts) && !carriesMostOfItsPost(el, postLength, counts.text)) return true;
    }
  }
  // Seulement sur un bloc presque feuille : lire `textContent` de chaque
  // élément d'un arbre profond coûterait le carré de sa taille.
  if (el.childElementCount <= 3 && Array.from(el.children).every((child) => child.childElementCount === 0)) {
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text.length <= POWERED_BY_MAX_LENGTH && POWERED_BY.test(text)) return true;
  }
  return false;
}

/** Une entrée de sommaire mène à un titre de la page : le titre lui-même, ou un repère posé dedans. */
const HEADING = 'h1, h2, h3, h4, h5, h6';
/** Un sommaire a au moins deux entrées : un lien seul (« Aller au contenu ») n'en est pas un. */
const TOC_MIN_LINKS = 2;

/**
 * Le sommaire de l'article (REG-222) : une navigation dont CHAQUE lien mène,
 * par une ancre de la page, à l'un de ses titres. Il reste : c'est le seul
 * endroit où se lit un intertitre dont l'id porte un mot que Readability juge
 * « improbable » — `<h2 id="recap-the-forwarded-header">`, retiré par
 * Readability lui-même depuis toujours ; la 1.8.0 en gardait le texte par le
 * sommaire. Un menu de site mène à d'autres pages, un « Aller au contenu » à
 * un conteneur : ni l'un ni l'autre n'est un sommaire.
 */
function isTableOfContents(el: Element, headingIds: () => Set<string>): boolean {
  if (el.tagName.toLowerCase() !== 'nav' && (el.getAttribute('role') || '').toLowerCase() !== 'navigation') return false;
  const links = Array.from(el.querySelectorAll('a[href]')) as Element[];
  if (links.length < TOC_MIN_LINKS) return false;
  return links.every((link) => {
    const href = (link.getAttribute('href') || '').trim();
    if (!href.startsWith('#') || href.length < 2) return false;
    let id = href.slice(1);
    try { id = decodeURIComponent(id); } catch { /* une ancre mal encodée se lit telle quelle */ }
    return headingIds().has(id);
  });
}

/** Les ids portés par un titre ou par un élément d'un titre, lus une fois par nettoyage. */
function headingIdsUnder(root: Element): () => Set<string> {
  let ids: Set<string> | undefined;
  return () => {
    if (!ids) {
      ids = new Set();
      for (const heading of Array.from(root.querySelectorAll(HEADING)) as Element[]) {
        if (heading.id) ids.add(heading.id);
        for (const inner of Array.from(heading.querySelectorAll('[id]')) as Element[]) ids.add(inner.id);
      }
    }
    return ids;
  };
}

/**
 * La classe sans ses termes de taxonomie. `post_class()` de WordPress met
 * les étiquettes et catégories du billet sur son `<article>` (`tag-pwa`,
 * `category-ads`, `tag-sponsored`, `tag-newsletter`) : ce sont les SUJETS du
 * billet, pas la nature du bloc. Lus comme des mots de bloc étranger, ils
 * faisaient sortir un billet court entier (relecture du troisième round).
 */
function withoutTaxonomy(className: string | null): string {
  return (className || '').split(/\s+/).filter((name) => !/^(tag|category)-/i.test(name)).join(' ');
}

/** Une classe ou l'id du lien est-il, en entier, un nom de bouton « retour en haut » (RX-02) ? */
function isBackToTop(el: Element): boolean {
  const names = `${el.getAttribute('class') || ''} ${el.getAttribute('id') || ''}`.toLowerCase().replace(/_/g, '-').split(/\s+/);
  return names.some((name) => BACK_TO_TOP_NAME.test(name));
}

/**
 * Un encart publicitaire (A4-03 : BleepingComputer, `div.article-callout`,
 * nom que portent aussi de vrais encadrés) : un court bloc dont TOUS les liens
 * sont payants (`PAID_LINK`) et dont l'un enveloppe une image — le visuel de
 * la réclame. Un paragraphe d'article qui cite un lien payant n'a pas
 * d'image en lien : il reste. Un bloc qui porte la moitié de son billet non
 * plus (`carriesMostOfItsPost`) : c'est le corps d'un court billet dont la
 * photo mène à un lien payant, que la colonne d'archives emportait.
 */
function isPaidPromotion(counts: LinkCounts): boolean {
  return counts.text < READABILITY_CHAR_THRESHOLD && counts.links === counts.paidLinks && counts.paidImageLinks > 0;
}

/** Sous un élément : texte lisible (comme `visibleTextLength`), liens, liens payants, liens payants sur une image. */
interface LinkCounts { text: number; links: number; paidLinks: number; paidImageLinks: number; image: boolean }

/**
 * Les ancêtres d'un lien payant (seuls candidats à l'encart), chacun avec ses
 * comptes (`LinkCounts`), faits de bas en haut en UNE passe sur `root`.
 * Relire le sous-arbre à chaque ancêtre coûtait sa profondeur fois sa taille
 * (RX-04 : 240 niveaux au-dessus de 55 000 éléments, 1,5 s au lieu de 0,5).
 * Les comptes restent justes au moment du jugement : un ancêtre est jugé avant
 * tout ce qu'il contient, et rien de son sous-arbre n'a encore été retiré.
 */
function paidLinkAncestors(root: Element): Map<Node, LinkCounts> {
  const candidates = new Map<Node, LinkCounts | null>();
  for (const link of Array.from(root.querySelectorAll('a[href*="utm_medium"]')) as Element[]) {
    if (!PAID_LINK.test(link.getAttribute('href') || '')) continue;
    for (let up: Node | null = link; up && up !== root && !candidates.has(up); up = up.parentNode) candidates.set(up, null);
  }
  const found = new Map<Node, LinkCounts>();
  if (!candidates.size) return found;
  const order: Element[] = [];
  const stack: Element[] = [root];
  while (stack.length) {
    const el = stack.pop()!;
    order.push(el);
    for (let child = el.firstElementChild; child; child = child.nextElementSibling) stack.push(child);
  }
  // Les enfants avant leur parent ; un compte sert une fois, puis s'oublie.
  const counts = new Map<Element, LinkCounts>();
  for (let i = order.length - 1; i >= 0; i--) {
    const el = order[i];
    const invisible = INVISIBLE.has(el.tagName.toLowerCase());
    const mine: LinkCounts = { text: 0, links: 0, paidLinks: 0, paidImageLinks: 0, image: false };
    for (let node = el.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === 3) {
        if (!invisible) mine.text += (node.textContent || '').replace(/\s+/g, ' ').length;
        continue;
      }
      const below = node.nodeType === 1 ? counts.get(node as Element) : undefined;
      if (!below) continue;
      const child = node as Element;
      counts.delete(child);
      const tag = child.tagName.toLowerCase();
      if (!invisible) mine.text += below.text;
      mine.links += below.links;
      mine.paidLinks += below.paidLinks;
      mine.paidImageLinks += below.paidImageLinks;
      mine.image ||= below.image || tag === 'img';
      if (tag === 'a' && child.hasAttribute('href')) {
        mine.links++;
        if (PAID_LINK.test(child.getAttribute('href') || '')) {
          mine.paidLinks++;
          if (below.image) mine.paidImageLinks++;
        }
      }
    }
    counts.set(el, mine);
    if (candidates.has(el)) found.set(el, mine);
  }
  return found;
}

/** Le billet lui-même ou le conteneur principal de la page. */
function isPostContainer(tag: string, role: string): boolean {
  return tag === 'article' || tag === 'main' || role === 'main';
}

/**
 * Le bloc porte-t-il la moitié du texte de son billet (ou du conteneur
 * principal) ? Alors c'est le corps — une lettre d'information publiée comme
 * billet, dont le formulaire d'abonnement n'est qu'une partie — et la règle
 * « newsletter + champ » ne vise que le conteneur du formulaire.
 *
 * Le texte du billet n'est PAS relu à chaque bloc (B-02, quatrième round) :
 * 4 000 formulaires au pied d'un billet de 1 Mo coûtaient 11,4 s, chacun
 * relisant le billet entier. `postLength` le mesure une fois ; celui du bloc
 * s'arrête à la moitié du billet, seule question posée — ou vient de
 * `length`, déjà connu pour un encart payant (RX-04).
 *
 * Même garde pour l'encart payant : un court billet dont la seule image mène
 * à un lien payant n'est pas une réclame.
 */
function carriesMostOfItsPost(el: Element, postLength: PostLength, length?: number): boolean {
  const post = el.parentElement?.closest('article, main, [role="main"]');
  if (!post) return false;
  const half = postLength(post) * MAIN_CONTAINER_MIN_SHARE;
  return (length ?? visibleTextLength(el, half)) >= half;
}

/** Un paragraphe frère de cette longueur dit qu'un encadré est dans le fil du texte. */
const TEXT_FLOW_MIN = 80;

/**
 * Un encadré (`<aside>`) DANS le fil du texte : un frère est un paragraphe
 * d'au moins `TEXT_FLOW_MIN` caractères (REG-232). Le blog de GitHub, qui
 * n'a pas d'`<article>`, y range ses définitions et la liste des
 * intervenants ; une colonne de côté, elle, voisine des gabarits.
 */
function inTextFlow(el: Element): boolean {
  for (let sibling = el.parentElement?.firstElementChild; sibling; sibling = sibling.nextElementSibling) {
    if (sibling.tagName.toLowerCase() === 'p' && visibleTextLength(sibling, TEXT_FLOW_MIN) >= TEXT_FLOW_MIN) return true;
  }
  return false;
}

/** Une `<figcaption>` voisine : la légende qui dit déjà ce que dit le repli. */
function hasCaptionSibling(el: Element): boolean {
  for (let sibling = el.parentElement?.firstElementChild; sibling; sibling = sibling.nextElementSibling) {
    if (sibling !== el && sibling.tagName.toLowerCase() === 'figcaption') return true;
  }
  return false;
}

/**
 * Signaux d'auteur, ceux que Readability lit (`_checkByline`) : un bloc qui en
 * porte un n'est pas retiré, même s'il est un `<footer>` ou un `<aside>`.
 * Readability en tire l'auteur, puis écarte lui-même ce bloc du corps.
 */
const BYLINE_SIGNALS = '[rel~="author"], [itemprop*="author"], [class*="byline"], [id*="byline"], [class*="author"], [id*="author"], [class*="dateline"], [class*="writtenby"]';

function carriesByline(el: Element): boolean {
  return el.matches(BYLINE_SIGNALS) || !!el.querySelector(BYLINE_SIGNALS);
}

/** Éléments dont le texte n'est pas lu : le JSON embarqué d'une page (`__NEXT_DATA__`
 *  de The Verge, ~100 Ko) fausserait la garde de la moitié du texte. */
const INVISIBLE = new Set(['script', 'style', 'template', 'noscript']);

/** Longueur du texte lisible de `root`, blancs réduits — sans script ni style.
 *  Arrêtée dès qu'elle atteint `stopAt` : la question est alors « assez court ? ». */
function visibleTextLength(root: Element, stopAt = Infinity): number {
  let length = 0;
  const stack: Node[] = [root];
  while (stack.length && length < stopAt) {
    const node = stack.pop()!;
    if (node.nodeType === 3) {
      length += (node.textContent || '').replace(/\s+/g, ' ').length;
    } else if (node.nodeType === 1 && !INVISIBLE.has((node as Element).tagName.toLowerCase())) {
      for (let child = node.firstChild; child; child = child.nextSibling) stack.push(child);
    }
  }
  return length;
}

/**
 * Le bouton « Ajoutez-nous à vos favoris Google » (REG-247) : un lien vers
 * `google.com/preferences/source`, écrit en `<a href>` ou en
 * `<span data-a-link>` (Les Numériques, dans l'en-tête de l'article). Son
 * logo est un `.svg` sans taille, que le volet affichait sur toute sa largeur.
 * Seule l'image sort : le texte du bouton reste (en cas de doute, on garde le
 * texte), et aucune autre image liée à Google n'est touchée.
 */
const PREFERRED_SOURCE = /^(?:https?:)?\/\/(?:www\.)?google\.[a-z.]+\/preferences\/(?:source|favorites)(?:[/?#]|$)/i;
const LINK_ATTRS = ['href', 'data-a-link', 'data-href', 'data-url', 'data-link'];

/**
 * Le libellé d'un emplacement publicitaire des Numériques, que l'article
 * gardait au milieu du texte. Seul un élément dont c'est TOUT le texte sort :
 * la phrase citée dans un paragraphe, une citation, une légende, un intertitre,
 * une liste, un tableau ou du code reste. L'étiquette « Publicité » qui ferme
 * le même emplacement sort avec lui. Sur le résultat, après Readability et la
 * garde : ôté de la page, il changeait le bloc choisi (campagne 1.12.0-r3).
 */
const AD_NOTICE = 'Publicité, votre contenu continue ci-dessous';
const QUOTES_NOTICE = 'pre, code, h1, h2, h3, h4, h5, h6, figcaption, caption, blockquote, q, li, dt, dd, td, th, summary';

function dropAdNotices(root: Element): boolean {
  const said = (el: Element) => (el.textContent || '').replace(/\s+/g, ' ').trim();
  // Chaque englobant se juge une fois : des centaines d'emplacements relisaient le même.
  const wholes = new Map<Element, boolean>();
  const whole = (el: Element) => {
    let known = wholes.get(el);
    if (known === undefined) wholes.set(el, known = [AD_NOTICE, `${AD_NOTICE} Publicité`, `${AD_NOTICE}Publicité`].includes(said(el)) && !el.querySelector('img, picture, video, audio, iframe'));
    return known;
  };
  const loose = new Map<Element, boolean>();
  const besideText = (parent: Element) => {
    let known = loose.get(parent);
    if (known === undefined) loose.set(parent, known = Array.from(parent.childNodes).some((node) => node.nodeType === 3 && !!(node.textContent || '').trim()));
    return known;
  };
  let dropped = false;
  for (const el of Array.from(root.querySelectorAll('span, div, p')) as Element[]) {
    if (el.firstElementChild || said(el) !== AD_NOTICE || el.closest(QUOTES_NOTICE)) continue;
    // L'emplacement entier : le libellé, son étiquette, et rien d'autre.
    let slot = el;
    for (let up = el.parentElement; up && up !== root && whole(up); up = up.parentElement) slot = up;
    // Un `<span>` au fil d'une phrase appartient à la phrase.
    if (slot.tagName.toLowerCase() === 'span' && slot.closest('p')) continue;
    if (slot.parentElement && besideText(slot.parentElement)) continue;
    slot.remove();
    dropped = true;
  }
  return dropped;
}

/** Au-delà de ce texte, un bloc de liens sponsorisés n'est plus un encart. */
const SPONSORED_BOX_MAX = 1000;

/**
 * L'encart « Livres blancs » du Monde Informatique : un intertitre et des liens
 * `a.title.sponsor`, rien d'autre, dans le corps. Il sort avec son intertitre,
 * sauf si ces encarts font la moitié de l'article ou plus : ce serait
 * l'article (campagne 1.12.0-r3).
 */
function dropSponsoredBoxes(root: Element): void {
  const judged = new Set<Element>();
  // Jugés sur la page intacte, retirés à la fin : chaque bloc et chaque article ne se lit qu'une fois.
  const titled = new Map<Element, boolean>();
  const carriesTitle = (el: Element) => {
    let known = titled.get(el);
    if (known === undefined) titled.set(el, known = !!el.querySelector('h2, h3, h4, h5, h6'));
    return known;
  };
  const posts = new Map<Element, { length: number; boxes: number }>();
  const gone: Element[] = [];
  for (const link of Array.from(root.querySelectorAll('a.title.sponsor')) as Element[]) {
    let box = link.parentElement;
    for (let depth = 0; box && box !== root && depth < 4 && !carriesTitle(box); depth++) box = box.parentElement;
    if (!box || box === root || judged.has(box) || !root.contains(box)) continue;
    judged.add(box);
    const length = visibleTextLength(box, SPONSORED_BOX_MAX + 1);
    if (length > SPONSORED_BOX_MAX) continue;
    const links = Array.from(box.querySelectorAll('a')) as Element[];
    if (links.length < 2 || box.querySelector('img, picture, video, audio, iframe') || !links.every((one) => ['title', 'sponsor'].every((name) => classTokens(one).includes(name)))) continue;
    const letters = (one: Element) => (one.textContent || '').replace(/\s+/g, '').length;
    const said = (els: Element[]) => els.reduce((sum, one) => sum + letters(one), 0);
    const titles = (Array.from(box.querySelectorAll('h2, h3, h4, h5, h6')) as Element[]).filter((title) => !title.querySelector('a') && !title.closest('a'));
    if (said(links) + said(titles) < letters(box)) continue;
    const post = box.closest('article, main, [role="main"]') ?? root;
    let known = posts.get(post);
    if (!known) posts.set(post, known = { length: visibleTextLength(post), boxes: 0 });
    if ((known.boxes + length) * 2 >= known.length) continue;
    known.boxes += length;
    gone.push(box);
  }
  for (const box of gone) box.remove();
}

// ── Les planches de notes (Les Numériques, 1.12.0) ───────────────────
// `<div class="ln__a-nt"><div class="… is--4-5"><img src="rating_ed_v2@x1.png"
// alt="Note de la rédaction: 4,5 sur 5"></div></div>` : un seul fichier porte
// toutes les notes, et la feuille de style du site n'en montre qu'une tranche,
// celle que dit la classe du cadre. Sans elle, le lecteur affichait la planche
// entière (318 x 1892 px), une fois par note. Le texte de remplacement donne la
// note : il prend la place de l'image. Lu avant toute passe : Readability et la
// garde tenaient les notes suivantes pour la même image, déjà lue.
//
// Une image ne sort que si TOUT dit la planche ; dans le doute, elle reste :
// - son fichier s'appelle « rating », sans numéro, et aucune autre adresse ne
//   l'accompagne (`srcset`, `data-*`) : un cadre
//   d'attente porte aussi le même fichier sous « 1/10 », « 2/10 » ;
// - son texte n'est qu'une note (ni « Map 3 of 5 », ni « Photo 3 sur 10 ») ;
// - elle est seule dans un cadre dont la classe dit la même note, lui-même seul
//   dans le sien : ni étoiles à cliquer, ni étoiles côte à côte ;
// - son voisin ne dit pas déjà cette note, et elle n'est pas dans le titre.
// Jamais sa hauteur, ni un cadre qui la coupe : une infographie, une bande
// dessinée, une longue capture sont hautes, et Wikipédia recadre de vraies photos.
//
// Même règle des deux côtés (serveur, repli du navigateur).

/** Un texte qui n'est qu'une note, avec ou sans son libellé : « Note de la rédaction: 4,5 sur 5 », « 4 out of 5 stars ». */
const GRADE = /^(?:(?:notes?|notation|rat(?:ing|ed)|score)(?![a-zà-ÿ])[^\d]{0,40})?((\d{1,2}(?:[.,]\d{1,2})?)\s*(?:sur|out of|of|\/)\s*(?:5|10|20|100)(?:\s*(?:stars?|étoiles?))?)$/i;
/** Le nom d'un fichier de notes, sans sa version ni sa densité. « notes.png », « score.png », « stars.png » sont aussi des photos. */
const GRADE_FILE = /^(?:[a-zé]+-)*ratings?(?:-[a-zé]+)*-?\.(?:png|svg|webp|gif|avif)$/i;

function gradesAsText(root: Element): void {
  // « rating_ed_v2@x1.png » : ni la version ni la densité ne sont un numéro.
  const fileOf = (address: string) => address.replace(/@\w+(?=\.\w+$)/, '').replace(/(?<![a-z])v\d+/gi, '').replace(/_+/g, '-');
  const said = (el: Element | null) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
  const alone = (box: Element | null): box is Element => !!box && /^(?:div|span)$/i.test(box.tagName) && box.childElementCount === 1 && !said(box);
  const texts: Array<[Element, string]> = [];
  for (const img of Array.from(root.querySelectorAll('img')) as Element[]) {
    const label = (img.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
    const grade = GRADE.exec(label);
    const src = (img.getAttribute('src') || '').trim();
    if (!grade || src.length > 500 || !GRADE_FILE.test(fileOf(src).split('/').pop()!)) continue;
    // Une autre adresse à côté du `src` : la vraie image est peut-être celle-là.
    const others = Array.from(img.attributes).filter((attr) => /srcset|^data-.*(?:src|original|lazy|image|url)/i.test(attr.name))
      .flatMap((attr) => (/srcset/i.test(attr.name) ? attr.value.split(/,\s+/).map((one) => one.trim().split(/\s+/)[0]) : [attr.value.trim()]));
    if (others.some((address) => address && fileOf(address) !== fileOf(src))) continue;
    const slice = img.parentElement;
    if (!alone(slice)) continue;
    const frame = slice.parentElement;
    const mark = grade[2].replace(/[.,]/, '[-_.,]');
    if (!alone(frame) || !new RegExp(`(?:^|\\D)${mark}(?![-_.,]?\\d)`).test(slice.getAttribute('class') || '') || frame.closest('h1')) continue;
    const before = frame.previousElementSibling;
    const beside = [before, frame.nextElementSibling];
    // Plusieurs notes côte à côte : un choix offert au lecteur, ou une étoile chacune.
    if (beside.some((el) => el && (said(el).includes(label) || (!said(el) && el.querySelector('img'))))) continue;
    // Un critère, ou « Note de la rédaction », écrit juste avant dit déjà ce qu'est la note ; un paragraphe, non.
    const caption = said(before);
    // Son propre libellé peut être une boîte plus haut (« Note de la rédaction », test du Duux Bora 12L).
    const higher = !before && alone(frame.parentElement) ? said(frame.parentElement.previousElementSibling) : '';
    texts.push([img, (caption && caption.length <= 100) || (higher && label.startsWith(higher)) ? grade[1] : label]);
  }
  for (const [img, text] of texts) img.replaceWith(img.ownerDocument!.createTextNode(` ${text} `));
}

/**
 * Le nombre seul au-dessus du chapeau des Numériques (« 5 » dans `ed__a-hg`) :
 * la page lui donne son sens par une icône, que l'article n'a pas.
 */
function dropBareCounters(root: Element): void {
  for (const el of Array.from(root.querySelectorAll('div.ed__a-hg')) as Element[]) {
    if (/^\d{1,5}$/.test((el.textContent || '').trim()) && !el.querySelector('img, picture, video, audio, iframe')) el.remove();
  }
}

/**
 * Une page de Hacker News : `table.fatitem` porte la question, un sondage ou une
 * réponse ouverte seule, `table.comment-tree` le fil. Le fil fait souvent plus
 * de la moitié de la page : il restait, puis chacune de ses réponses sortait
 * (`div.comment`). L'article n'était qu'une suite d'auteurs sans leur texte, et
 * une question courte n'y était pas. Le fil sort donc en entier, comme les
 * commentaires de tout autre site, SAUF une réponse qui fait à elle seule la
 * moitié du texte de la page : c'est souvent là que l'auteur d'un « Show HN »
 * présente son projet. Elle vient après la question, avec le nom de son auteur.
 * Mesuré avant tout retrait, comme la garde de `stripBoilerplate`, qui la
 * gardait. Dans la question, la classe `comment` est ôtée : elle faisait sortir
 * la réponse ouverte seule et les choix d'un sondage. Le menu et le pied du
 * site, autres lignes de la table qui porte `tr#bigbox`, sortent aussi. Sans
 * `table.fatitem`, rien ne bouge (campagne 1.12.0-r5).
 */
function keepHackerNewsItem(root: Element): void {
  const item = root.querySelector('table.fatitem');
  if (!item) return;
  let tree = item.nextElementSibling;
  while (tree && !tree.matches('table.comment-tree')) tree = tree.nextElementSibling;
  const half = tree ? visibleTextLength(root) * MAIN_CONTAINER_MIN_SHARE : 0;
  const long = (Array.from(tree?.querySelectorAll('div.comment') ?? []) as Element[]).find((text) => visibleTextLength(text, half) >= half);
  if (long) {
    // Dans le bloc de la réponse, en tête : Readability n'en choisit qu'un.
    const body = long.querySelector('.commtext') ?? long;
    const start = body.firstChild;
    const author = long.parentElement?.querySelector('.comhead');
    for (const part of [...Array.from(item.querySelectorAll('.titleline, .subline, .toptext, .commtext, td.comment, td.default .comhead')), ...(author ? [author] : [])] as Element[]) {
      let line: Element | null = null;
      for (const node of Array.from(part.childNodes)) {
        if (/^(?:p|pre|div)$/i.test(node.nodeName)) {
          body.insertBefore(node, start);
          line = null;
        } else {
          line ??= body.insertBefore(item.ownerDocument!.createElement('p'), start) as Element;
          line.appendChild(node);
        }
      }
    }
    long.removeAttribute('class');
    tree!.before(long);
  }
  for (const text of Array.from(item.querySelectorAll('.comment')) as Element[]) text.removeAttribute('class');
  const row = item.closest('tr#bigbox');
  for (const other of Array.from(row?.parentElement?.children ?? [])) if (other !== row) other.remove();
  tree?.remove();
}

/**
 * La dernière phrase d'un article du blog de GitHub, dans un `div.ghd-cta`
 * (« Ready to try it? Download the GitHub Copilot app and build sort-docs, then
 * change one rule… ») : le flux la donne, la page la montre dans le corps.
 * Readability retire un bloc dont un cinquième du texte est en lien, jamais un
 * paragraphe : l'enveloppe part, ses paragraphes restent. Seulement ce nom et
 * des paragraphes seuls (campagne 1.12.1).
 */
function unwrapClosingCall(root: Element): void {
  for (const call of Array.from(root.querySelectorAll('div.ghd-cta')) as Element[]) {
    const parts = Array.from(call.children) as Element[];
    if (parts.length && parts.every((part) => /^p$/i.test(part.tagName) && !part.querySelector('img, form, input, button'))) call.replaceWith(...(Array.from(call.childNodes) as Node[]));
  }
}

/**
 * Des accolades vides juste avant le titre de la page : l'emplacement que son
 * script remplit (conflagrate.software : `<div><span>{}</span></div>`, puis le
 * `<h1>`). Seulement le premier texte de la page, seul dans un `<div>` posé sous
 * `<body>` et suivi du `<h1>`. Dans l'article, « {} » est du texte, même en
 * tête : du code sans `<code>`, le sujet de la phrase qui suit. Marqué comme un
 * voile, donc retiré APRÈS Readability, dont le choix ne change pas (campagne
 * 1.12.0-r5).
 */
const EMPTY_BRACES = /^\{\s*\}$/;

function veilOpeningBraces(root: Element): void {
  const title = root.querySelector('h1');
  const block = title?.previousElementSibling;
  if (!block || !/^div$/i.test(block.tagName) || !/^body$/i.test(block.parentElement?.tagName ?? '')) return;
  if (!EMPTY_BRACES.test((block.textContent || '').trim()) || block.querySelector('img, picture, video, audio, iframe, svg, canvas, pre, code')) return;
  for (let before = block.previousSibling; before; before = before.previousSibling) {
    if (before.nodeType === 3 ? (before.textContent || '').trim() : before.nodeType === 1 && visibleTextLength(before as Element, 1)) return;
  }
  for (let between = block.nextSibling; between && between !== title; between = between.nextSibling) {
    if (between.nodeType === 3 && (between.textContent || '').trim()) return;
  }
  markVeil(block);
}

function dropPreferredSourceLogos(root: Element): void {
  for (const img of Array.from(root.querySelectorAll('img')) as Element[]) {
    for (let up = img.parentElement, depth = 0; up && up !== root && depth < 4; up = up.parentElement, depth++) {
      if (LINK_ATTRS.some((name) => PREFERRED_SOURCE.test((up!.getAttribute(name) || '').trim()))) {
        img.remove();
        break;
      }
    }
  }
}

/** Retire de `root` (jamais `root` lui-même) les blocs étrangers à l'article. */
export function stripBoilerplate(root: Element): void {
  // La marque du voile est à FriRSS (RW-02).
  root.removeAttribute(VEIL_ATTR);
  for (const el of Array.from(root.querySelectorAll(`[${VEIL_ATTR}]`)) as Element[]) el.removeAttribute(VEIL_ATTR);
  dropPreferredSourceLogos(root);
  dropBareCounters(root);
  keepHackerNewsItem(root);
  unwrapClosingCall(root);
  veilOpeningBraces(root);
  dropSponsoredBoxes(root);
  const total = visibleTextLength(root);
  // Texte des billets déjà mesurés (B-02), tenu à jour à chaque retrait :
  // un billet se mesure tel qu'il reste, comme quand chaque bloc le relisait.
  const posts = new Map<Element, number>();
  const postLength: PostLength = (post) => {
    let length = posts.get(post);
    if (length === undefined) posts.set(post, length = visibleTextLength(post));
    return length;
  };
  // Seuls les ancêtres d'un lien payant peuvent être un encart publicitaire
  // (A4-03) : sans cela, chaque élément relirait tous ses liens.
  const paid = paidLinkAncestors(root);
  // Les cibles d'un sommaire (REG-222), relevées au premier `<nav>` rencontré.
  const headingIds = headingIdsUnder(root);
  // Le fil du texte d'un parent, jugé une fois : mille encadrés frères ne relisent pas mille fois leurs voisins.
  const flows = new Map<Element | null, boolean>();
  const inFlow = (el: Element) => {
    let known = flows.get(el.parentElement);
    if (known === undefined) flows.set(el.parentElement, known = inTextFlow(el));
    return known;
  };
  const stack: Array<[Element, boolean]> = Array.from(root.children, (child) => [child, false]);
  while (stack.length) {
    const [el, insideArticle] = stack.pop()!;
    if (CODE.has(el.tagName.toLowerCase())) continue;
    const verdict = isBoilerplate(el, insideArticle, postLength, paid, headingIds, inFlow);
    if (verdict) {
      const length = visibleTextLength(el);
      if (length < total * MAIN_CONTAINER_MIN_SHARE && !carriesByline(el)) {
        // Un voile reste jusqu'après Readability (V2-02) : son texte compte
        // encore, comme pour Readability.
        if (verdict === VEIL) {
          markVeil(el);
          continue;
        }
        if (posts.size) forgetText(posts, el, length);
        el.remove();
        continue;
      }
    }
    const inArticle = insideArticle || el.tagName.toLowerCase() === 'article';
    for (let child = el.firstElementChild; child; child = child.nextElementSibling) stack.push([child, inArticle]);
  }
}

/**
 * `el`, de texte lisible `length`, va être retiré : les billets mesurés qui le
 * contiennent perdent ce texte — sauf au-dessus d'un élément dont le texte
 * n'est pas lu (`INVISIBLE`), où il n'avait jamais compté.
 */
function forgetText(posts: Map<Element, number>, el: Element, length: number): void {
  let unread = false;
  for (let ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (INVISIBLE.has(ancestor.tagName.toLowerCase())) unread = true;
    const measured = posts.get(ancestor);
    if (measured !== undefined && !unread) posts.set(ancestor, measured - length);
  }
}

// ── Corps réparti en plusieurs blocs (troisième round) ───────────────
// Ars Technica coupe le corps d'un article en plusieurs `div.post-content`,
// chacun dans sa propre grille (le texte, une colonne de publicité vide), les
// grilles séparées par un emplacement publicitaire. Les blocs sont des
// COUSINS : Readability choisit le mieux noté et ne lui adjoint que ses
// FRÈRES. Il ne gardait donc qu'un bloc — le chapeau disparaissait sur quatre
// pages sur cinq, parfois la moitié du texte. Quand il en gardait moins de la
// moitié, la seconde passe (A-1, faite sur l'`<article>` entier) retrouvait le
// corps, mais ramassait avec lui ce que contient la grille du dernier bloc :
// la notice de l'auteur et « 48 Comments ».
//
// Règle générale : deux blocs qui portent exactement la même classe, un nom
// que Readability juge lui-même favorable (`POSITIVE_NAME`, sans
// `NEGATIVE_NAME` — ses propres expressions), qui contiennent un paragraphe,
// dans le même `<article>` (ou hors de tout `<article>`), et entre lesquels
// RIEN NE SE LIT (ni texte ni média : des gabarits et des emplacements
// publicitaires vides) sont un seul corps : le second est versé dans le
// premier avant toute passe. Readability voit alors un bloc, entier ; le reste
// des gabarits (colonne vide, notice, compteur) reste où il était.
//
// L'ORDRE DU TEXTE NE CHANGE JAMAIS, puisque rien de lisible ne les sépare.
// C'est aussi ce qui protège les entrées d'un direct (l'heure et le titre de
// chaque entrée les séparent) et les cartes d'une liste (leurs titres). Des
// blocs déjà frères sont laissés à Readability, qui les réunit lui-même
// (bonus des frères de même classe : The Verge). Deux `<article>` différents
// ne sont jamais réunis.
//
// TOUT OU RIEN (vérification du troisième round, R3V-01) : les blocs d'un
// même groupe dans un même `<article>` sont réunis tous en un seul, ou aucun.
// Clubic coupe son corps en `div.slate-content` cousins, avec des images
// légendées et des intertitres entre certains d'entre eux ; ne réunir que les
// blocs que rien ne séparait faisait d'un morceau du milieu, ainsi grossi, le
// seul candidat de Readability — chapeau, moitié du texte et images perdus
// (1 970 caractères sur 4 907). Laissés tels quels, ils reviennent à ce que
// Readability en faisait avant cette règle. Une réunion ne rend donc jamais
// moins de texte que sans elle : le bloc réuni contient tout le groupe.
// (Verser aussi ce qui se lit entre les blocs dans le corps a été mesuré :
// cela ramassait les encarts « À découvrir » et les offres glissés entre les
// blocs, et coupait des pages Numerama.)
//
// LES INTERCALAIRES DU CORPS NE LE COUPENT PAS (A4-01, quatrième round) :
// chez Clubic, presque chaque article a ses intertitres seuls dans leur bloc
// (sans paragraphe, donc hors du groupe), une image légendée ou un message
// intégré entre deux blocs. « Tout ou rien » refusait alors toute réunion, et
// Readability ne gardait que le dernier bloc : 1 835 caractères sur ~4 900,
// 840 sur ~2 000. Un intercalaire fait de cela seulement — un autre bloc du
// groupe, une image et sa légende, une citation ou un message intégré
// (`partOfBody`) — est versé avec les blocs, à sa place ; l'ordre de ce qui
// se lit ne change donc pas. Tout autre texte coupe encore (l'heure d'une
// entrée de direct), et un lien qui se lit aussi : encart « À découvrir »,
// offre, bannière.
//
// UN BLOC INVISIBLE POUR READABILITY N'EST PAS UN CORPS (B-01, quatrième
// round) : Readability écarte, avec tout ce qu'ils contiennent, les
// `noscript`, les éléments `[hidden]`, `aria-hidden="true"` (sauf
// `fallback-image`), en `display:none` ou `visibility:hidden`, et les
// dialogues modaux. Versé dans une accroche cachée qui le précédait, le corps
// disparaissait avec elle (extrait vide) ; un doublon caché du corps (sa copie
// en `noscript`) versé dans le corps doublait l'article. Un tel bloc — lui-même
// ou par un ancêtre — sort donc du groupe : `hiddenForReadability`.
//
// Même règle dans le repli du navigateur (`src/utils/extractContent.ts`) ;
// toute modification de l'une va avec l'autre, et avec `EXTRACT_VERSION`.

/** `REGEXPS.positive` de Readability 0.6.0 : un nom qui annonce du contenu. */
const POSITIVE_NAME = /article|body|content|entry|hentry|h-entry|main|page|pagination|post|text|blog|story/i;
/** `REGEXPS.negative` de Readability 0.6.0 : un nom qui annonce autre chose. */
const NEGATIVE_NAME = /-ad-|hidden|^hid$| hid$| hid |^hid |banner|combx|comment|com-|contact|footer|gdpr|masthead|media|meta|outbrain|promo|related|scroll|share|shoutbox|sidebar|skyscraper|sponsor|shopping|tags|widget/i;
/** Un média se lit aussi : dans un lien (une bannière), il coupe le corps ; hors lien, légendé ou non, il en fait partie. */
const MEDIA = 'img, picture, video, audio, iframe, object, embed';
/**
 * Le cadre d'un bloc : seuls les blocs d'un même cadre sont réunis. Deux
 * `<article>` sont deux billets ; deux cellules d'un tableau sont deux cases,
 * que rien de lisible ne sépare pourtant — leurs blocs étaient tous versés
 * dans la première (tableau comparatif de Docker, mesure de R3V-01). Les
 * entrées de liste (`li`) ne sont pas des cadres : mesuré, cela ne changeait
 * que des listes de billets liés (Docker), dont la réunion laisse justement
 * l'article l'emporter sur elles.
 */
const SCOPE = 'article, td, th';

/** Un nœud qui se lit : du texte hors script et style, ou un média. */
function isReadable(node: Node): boolean {
  const stack: Node[] = [node];
  while (stack.length) {
    const current = stack.pop()!;
    if (current.nodeType === 3) {
      if ((current.textContent || '').trim()) return true;
    } else if (current.nodeType === 1) {
      const el = current as Element;
      if (INVISIBLE.has(el.tagName.toLowerCase())) continue;
      if (el.matches(MEDIA)) return true;
      for (let child = el.firstChild; child; child = child.nextSibling) stack.push(child);
    }
  }
  return false;
}

/**
 * Readability écarte-t-il cet élément, et tout ce qu'il contient ? Son
 * `_isProbablyVisible`, son retrait des dialogues modaux, et les éléments
 * jamais rendus (`noscript`, qu'il retire avant toute passe, `template`).
 */
function hiddenForReadability(el: Element): boolean {
  if (el.getAttribute('aria-hidden') === 'true' && !(el.getAttribute('class') || '').includes('fallback-image')) return true;
  return hiddenFromSight(el);
}

/**
 * `hiddenForReadability` sans `aria-hidden`, qui ne retire l'élément qu'aux
 * lecteurs d'écran : jamais rendu, `hidden`, dialogue modal, `display: none`
 * ou `visibility: hidden` écrits sur lui.
 */
function hiddenFromSight(el: Element): boolean {
  if (INVISIBLE.has(el.tagName.toLowerCase()) || el.hasAttribute('hidden')) return true;
  if (el.getAttribute('aria-modal') === 'true' && el.getAttribute('role') === 'dialog') return true;
  if (!el.hasAttribute('style')) return false;
  return inlineHides(el.getAttribute('style') || '');
}

/**
 * Le style en ligne masque-t-il l'élément (`display: none`, `visibility:
 * hidden`) ? Lu dans l'attribut, comme le ferait le navigateur : casse
 * ignorée, commentaires retirés, la dernière déclaration gagne, sauf une
 * déclaration `!important` plus haut (relecture, campagne 1.12.0-r2 : linkedom
 * rendait `none !important` tel quel et ignorait `DISPLAY`, le navigateur
 * jugeait autrement `display:none; display:block`). Serveur et navigateur
 * partagent cette lecture.
 */
function inlineHides(style: string): boolean {
  if (!style) return false;
  const found: Record<string, { value: string; important: boolean }> = {};
  for (const declaration of style.replace(/\/\*[\s\S]*?\*\//g, '').split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const name = declaration.slice(0, colon).trim().toLowerCase();
    if (name !== 'display' && name !== 'visibility') continue;
    let value = declaration.slice(colon + 1).trim().toLowerCase();
    const important = /!\s*important$/.test(value);
    if (important) value = value.replace(/!\s*important$/, '').trim();
    if (!value) continue;
    if (found[name]?.important && !important) continue;
    found[name] = { value, important };
  }
  return found.display?.value === 'none' || found.visibility?.value === 'hidden';
}

/**
 * Classes de masquage des bibliothèques courantes (Tailwind, Bootstrap,
 * Bulma, WordPress) : `display: none`, ou un texte réservé aux lecteurs
 * d'écran. Une classe qui ne fait qu'en contenir le mot (`hidden-title`) n'en
 * est pas une.
 */
const HIDING_CLASSES = new Set(['hidden', 'invisible', 'd-none', 'is-hidden', 'sr-only', 'visually-hidden', 'screen-reader-text']);
/** Une classe qui RE-montre l'élément à une taille d'écran : `md:block`, `d-lg-flex`. */
const SHOWN_AT_SOME_SIZE = /^(?:[a-z0-9-]+:)+(?:block|flex|grid|inline|inline-block|inline-flex|inline-grid|table|table-cell|table-row|contents|flow-root|list-item|visible|not-sr-only)$|^d-(?:sm|md|lg|xl|xxl)-(?:block|flex|grid|inline|inline-block|inline-flex|table|table-cell|table-row)$/;

/**
 * La page masque-t-elle cet élément, et tout ce qu'il contient (REG-225) ?
 * Ce que Readability écarte (`hiddenForReadability`), et une classe de
 * masquage (`HIDING_CLASSES`) que rien ne re-montre à une autre taille
 * d'écran : un chapeau `hidden md:block` se lit en bureau, il est de
 * l'article. La garde de non-perte ne remet jamais un tel élément. Une
 * feuille de style externe, elle, ne se lit pas : ses classes hachées ne
 * disent rien (voir `withoutRepeats`).
 */
function hiddenOnPage(el: Element): boolean {
  return hiddenForReadability(el) || hiddenByClass(el);
}

/** Une classe de masquage que rien ne re-montre, ou la variante « petit écran » de Bulma. */
function hiddenByClass(el: Element): boolean {
  const tokens = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean);
  return (tokens.some((token) => HIDING_CLASSES.has(token)) && !tokens.some((token) => SHOWN_AT_SOME_SIZE.test(token))) || smallScreenTwin(el, tokens);
}

/**
 * La page ne montre pas cet élément : `hiddenOnPage` sans `aria-hidden`, qui
 * ne le retire qu'aux lecteurs d'écran. Un texte « (opens in a new window) »
 * réservé aux lecteurs d'écran ne se montre pas ; un paragraphe `aria-hidden`
 * se montre.
 */
function notShown(el: Element): boolean {
  return hiddenFromSight(el) || hiddenByClass(el);
}

/**
 * Un paragraphe `aria-hidden` que la page montre, et qui porte une phrase
 * suivie : du texte d'article. Tom's Hardware marque ainsi chaque paragraphe
 * après le troisième (`p.kiosq-b`, le compteur de son mur payant), et
 * Readability, qui tient `aria-hidden` pour « invisible », les retire :
 * l'article complet s'arrêtait après trois paragraphes (campagne 1.12.0). La
 * garde les remet. Seulement le paragraphe lui-même : un bloc `aria-hidden`
 * qui en porte (copie d'un carrousel, fenêtre fermée) reste masqué, comme un
 * court texte sans phrase (une icône). Une citation (`blockquote`) marquée
 * comme un tel paragraphe, son frère, en est aussi : Tom's Hardware marque
 * de même la publication Bluesky qu'il cite (campagne 1.12.0-r2) ; une
 * diapositive `aria-hidden` d'un carrousel de témoignages, sans paragraphe
 * montré à côté, reste masquée.
 */
function shownProse(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if ((tag !== 'p' && tag !== 'blockquote') || el.getAttribute('aria-hidden') !== 'true') return false;
  let own = shownProseMemo.get(el);
  if (own === undefined) shownProseMemo.set(el, own = !notShown(el) && blocksOf(el).some((block) => sentencesOf(block).some(isTracked)));
  if (!own || tag === 'p') return own;
  // Le frère, jugé une fois par parent : des milliers de paires citation /
  // paragraphe coûtaient le carré (relecture, campagne 1.12.0-r2).
  const parent = el.parentElement;
  if (!parent) return false;
  let near = proseParents.get(parent);
  if (near === undefined) proseParents.set(parent, near = Array.from(parent.children).some((child) => child.tagName.toLowerCase() === 'p' && shownProse(child)));
  return near;
}
/** `shownProse` d'un élément, sans son frère ; et, par parent, s'il porte un paragraphe `shownProse`. */
const shownProseMemo = new WeakMap<Element, boolean>();
const proseParents = new WeakMap<Element, boolean>();

/**
 * Bulma : la variante « petit écran » d'un couple (`is-hidden-tablet` à côté
 * de sa jumelle `is-hidden-mobile`, `is-hidden-desktop` à côté de
 * `is-hidden-touch`). À chaque taille, la page montre l'une OU l'autre :
 * Frandroid écrit sa date « 07 novembre 2026 » puis « 07/11/2026 », et
 * l'article complet montrait « 07 novembre 202607/11/2026 » (campagne
 * 1.11.5-r3). La variante du bureau reste. Seule, sans sa jumelle à côté,
 * une variante « petit écran » est un contenu propre : elle reste.
 */
const SMALL_SCREEN_TWIN: Record<string, string> = { 'is-hidden-tablet': 'is-hidden-mobile', 'is-hidden-desktop': 'is-hidden-touch' };
function smallScreenTwin(el: Element, tokens: string[]): boolean {
  for (const token of tokens) {
    const twin = Object.hasOwn(SMALL_SCREEN_TWIN, token) ? SMALL_SCREEN_TWIN[token] : null;
    if (!twin) continue;
    for (const near of [el.previousElementSibling, el.nextElementSibling]) {
      if (near && (near.getAttribute('class') || '').split(/\s+/).includes(twin)) return true;
    }
  }
  return false;
}

/**
 * `el` ou l'un de ses ancêtres est-il invisible (pour Readability, par
 * défaut, ou selon `hidden`) ? Mémorisé dans `memo` : les blocs d'une page
 * partagent leurs ancêtres.
 */
function insideHidden(el: Element, memo: Map<Element, boolean>, hiddenTest: (el: Element) => boolean = hiddenForReadability): boolean {
  const path: Element[] = [];
  let hidden = false;
  for (let current: Element | null = el; current; current = current.parentElement) {
    const known = memo.get(current);
    if (known !== undefined) { hidden = known; break; }
    path.push(current);
    if (hiddenTest(current)) { hidden = true; break; }
  }
  for (const node of path) memo.set(node, hidden);
  return hidden;
}

/** Le nœud qui suit `node` dans l'ordre du document, sous-arbre de `node` exclu. */
function nextOutside(node: Node): Node | null {
  for (let current: Node | null = node; current; current = current.parentNode) {
    if (current.nextSibling) return current.nextSibling;
  }
  return null;
}

/** Nœuds que les parcours d'une réunion peuvent encore visiter (voir `joinSplitBody`). */
interface Budget { left: number }

/**
 * Ce qui se lit entre la fin de `a` et le début de `b`, qui le suit, dans
 * l'ordre — ou `null` si l'un de ces nœuds n'est pas du corps (`partOfBody`) :
 * il coupe le groupe. `null` aussi quand le budget est épuisé.
 */
function readableBetween(a: Element, b: Element, members: Set<Element>, budget: Budget): Node[] | null {
  const found: Node[] = [];
  let node = nextOutside(a);
  while (node && node !== b) {
    if (--budget.left < 0) return null;
    if (node.contains(b)) {
      // Un ancêtre de `b` : seul ce qui précède `b` en lui compte.
      node = node.firstChild;
      continue;
    }
    if (isReadable(node)) {
      if (!partOfBody(node, members, budget)) return null;
      found.push(node);
    }
    node = nextOutside(node);
  }
  return found;
}

/**
 * Ce qui, entre deux blocs, appartient au corps qu'ils coupent (A4-01) : un
 * autre bloc du groupe (un intertitre seul dans son bloc, sans paragraphe),
 * une image et sa légende, une citation ou un message intégré
 * (`blockquote`). Tout autre texte le coupe — l'heure et le titre des
 * entrées d'un direct —, de même qu'un lien qui se lit : un encart
 * « À découvrir », une offre, une bannière.
 */
function partOfBody(node: Node, members: Set<Element>, budget: Budget): boolean {
  const stack: Node[] = [node];
  while (stack.length) {
    if (--budget.left < 0) return false;
    const current = stack.pop()!;
    if (current.nodeType === 3) {
      if ((current.textContent || '').trim()) return false;
      continue;
    }
    if (current.nodeType !== 1) continue;
    const el = current as Element;
    const tag = el.tagName.toLowerCase();
    if (INVISIBLE.has(tag) || members.has(el) || tag === 'figcaption' || tag === 'blockquote') continue;
    if (tag === 'a') {
      if (isReadable(el)) return false;
      continue;
    }
    if (el.matches(MEDIA)) continue;
    for (let child = el.firstChild; child; child = child.nextSibling) stack.push(child);
  }
  return true;
}

/**
 * Verse dans `body` ce qu'un intercalaire du corps porte de lisible, dans
 * l'ordre. Un bloc du groupe y est versé comme les autres : son contenu, sans
 * ses gabarits — Readability écarte un `<div>` qui n'enveloppe qu'un
 * intertitre (« No useful content »), et l'intertitre avec lui. Une image
 * légendée ou un message intégré y entre entier.
 */
function pourGap(node: Node, body: Element, members: Set<Element>, holders: Set<Node>): void {
  if (members.has(node as Element)) {
    body.append(takeChildren(node));
  } else if (holders.has(node)) {
    for (const child of Array.from(node.childNodes)) pourGap(child, body, members, holders);
  } else if (isReadable(node)) {
    body.append(node);
  }
}

/** Réunit, sous `root`, les blocs d'un corps réparti dans des gabarits parallèles. */
export function joinSplitBody(root: Element): void {
  const groups = new Map<string, Element[]>();
  for (const el of Array.from(root.querySelectorAll('[class]')) as Element[]) {
    const name = (el.getAttribute('class') || '').replace(/\s+/g, ' ').trim();
    if (!name || !POSITIVE_NAME.test(name) || NEGATIVE_NAME.test(name)) continue;
    const group = groups.get(name);
    if (group) group.push(el);
    else groups.set(name, [el]);
  }
  const hidden = new Map<Element, boolean>();
  // Depuis A4-01, un parcours franchit les intercalaires du corps au lieu de
  // s'arrêter au premier : sur une page faite pour cela, les parcours de
  // groupes différents pourraient franchir le même long intercalaire. Leur
  // total est donc borné ; épuisé, il ne réunit plus rien.
  const budget: Budget = { left: 8 * root.getElementsByTagName('*').length + 10_000 };
  for (const group of groups.values()) {
    // Dans l'ordre du document. Un bloc imbriqué dans un autre du groupe
    // voyage avec lui : seuls les plus extérieurs comptent.
    const blocks: Element[] = [];
    for (const el of group) {
      const last = blocks[blocks.length - 1];
      if (!last || !last.contains(el)) blocks.push(el);
    }
    const members = new Set(blocks.filter((block) => !insideHidden(block, hidden)));
    // Les ancêtres des blocs : un intercalaire qui en contient un est
    // déballé jusqu'à lui (voir `pourGap`).
    const holders = new Set<Node>();
    for (const member of members) {
      for (let up = member.parentNode; up && up !== root && !holders.has(up); up = up.parentNode) holders.add(up);
    }
    // Par `<article>` (ou hors de tout `<article>`), dans l'ordre. Une cellule
    // de tableau est son propre cadre : ses blocs ne sont jamais versés dans
    // ceux d'une autre (`SCOPE`).
    const runs = new Map<Element | null, Element[]>();
    for (const block of blocks) {
      // Un bloc sans texte n'est pas un corps. C'est aussi ce qui borne le
      // coût : un bloc qui se lit arrête tout parcours qui le croise, donc les
      // intervalles parcourus d'un groupe à l'autre ne se recouvrent pas — sans
      // cette règle, 1 000 groupes de blocs vides encadrant 50 000 `<div>`
      // coûtaient 54 s. Un bloc que Readability écartera non plus (B-01).
      if (!block.querySelector('p') || !isReadable(block) || insideHidden(block, hidden)) continue;
      const scope = block.closest(SCOPE);
      const run = runs.get(scope);
      if (run) run.push(block);
      else runs.set(scope, [block]);
    }
    for (const run of runs.values()) {
      // Tout ou rien : une seule coupure, et aucun bloc n'est réuni. Ce qui
      // se lit entre deux blocs sans les couper (A4-01) est versé avec eux, à
      // sa place.
      const gaps: Node[][] = [];
      for (let i = 1; i < run.length; i++) {
        const gap = readableBetween(run[i - 1], run[i], members, budget);
        if (!gap) break;
        gaps.push(gap);
      }
      if (gaps.length < run.length - 1) continue;
      let body = run[0];
      run.slice(1).forEach((block, i) => {
        if (block.parentElement === body.parentElement) {
          body = block;
          return;
        }
        for (const node of gaps[i]) pourGap(node, body, members, holders);
        body.append(takeChildren(block));
        block.remove();
      });
    }
  }
}
