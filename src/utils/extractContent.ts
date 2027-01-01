import { Readability } from '@mozilla/readability';
import { useAuthStore } from '../stores/authStore';
import { dropNonVideoIframes } from '../lib/youtube';
import { absolutizeUrls, resolveSrcset } from './absolutizeUrls';
import { mathAsHtml } from '../lib/mathText';
import { purifyToString, releaseDocument } from '../lib/parsedDocument';
import { markupTooComplex } from '../lib/markupBounds';
import { imageIdentity } from '../lib/imageIdentity';
import { languageTag } from '../lib/languageTag';
import { proxyReadUrl } from '../lib/proxyAddress';
import { isHtmlPage, PortalPageError } from '../lib/outerAuth';
import { cameFromOutside } from '../lib/upstreamMark';
import {
  extractFailedBefore, extractFailureCause, forgetExtractFailure, isExtractableUrl, isPageRefusal, rememberExtractFailure,
} from '../lib/extractFailures';

export interface ExtractedContent {
  title: string;
  content: string;
  excerpt: string;
  byline: string;
  siteName: string;
  length: number;
  /**
   * La langue que la page déclare (`<html lang>`), étiquette BCP 47 vérifiée
   * (`languageTag`) — absente quand elle est inconnue ou mal formée, et sur
   * les extraits gardés avant qu'elle existe. Le volet la pose sur le corps de
   * l'article complet, et la revérifie (elle vient d'IndexedDB).
   */
  lang?: string;
}

/**
 * Assainit le HTML d'un article extrait.
 *
 * Plus permissif que `sanitizeHtml()` sur un seul point, et ce point est
 * obligatoire : les <iframe> doivent survivre, sans quoi une vidéo intégrée à
 * un article extrait disparaîtrait avant qu'`injectVideoFacades` (appelé au
 * rendu, dans `ReadingPane`) puisse la transformer en façade.
 *
 * Cette permission est refermée aussitôt sur les seules vidéos que la façade
 * sait lire. Ce qu'elle laissait passer avant n'atteignait pas l'écran —
 * `ReadingPane` repasse tout par `sanitizeHtml`, qui supprime les iframes —
 * mais le résultat est ARCHIVÉ tel quel dans IndexedDB (`putExtract`), donc
 * l'innocuité ne tenait qu'au fait que chaque consommateur pense à réassainir.
 * Un stockage qui correspond au contrat d'affichage ne dépend de personne.
 */
export function sanitizeExtracted(html: string): string {
  return dropNonVideoIframes(purifyToString(mathAsHtml(html), {
    ADD_TAGS: ['iframe'],
    ADD_ATTR: ['allow', 'allowfullscreen'],
    ALLOW_DATA_ATTR: false,
  }));
}

/**
 * Délai au-delà duquel la route serveur est abandonnée au profit du repli.
 *
 * Sans minuteur, un serveur qui accepte la connexion et ne répond jamais tient
 * l'extraction indéfiniment. Six appelants, dont quatre sont des files
 * strictement séquentielles — `warmRunner`, `warmOfflineCache` et
 * `prepareOffline` (`src/stores/feedStore.ts`) et le préchargement N+1…N+10 du
 * volet de lecture (`ReadingPane.tsx`) — où un seul article bloqué bloque tout
 * ce qui le suit. Les deux autres sont des appels uniques :
 * `revalidateIfStale` (`src/lib/extractCache.ts`), lancé sans être attendu, et
 * `handleExtract` (`ReadingPane`), celui du bouton — où le blocage ne coûte
 * rien à une file, mais laisse « Article complet » sur « Extraction… » sans
 * erreur ni sortie.
 *
 * **Le chiffre est celui de la patience d'un lecteur, pas celui d'un budget
 * serveur.** Une version antérieure affirmait que 25 s se posait « juste
 * au-dessus du plafond de corps du serveur (20 s) », donc qu'une page en cours
 * de lecture n'était jamais abandonnée : c'était faux. Le budget réel du
 * serveur additionne la résolution pré-cache (≤ 5 s, `LOOKUP_TIMEOUT_MS`), les
 * en-têtes (≤ 30 s par saut, `TIMEOUT_MS`, et 45 s redirections comprises,
 * `EXTRACT_FETCH_TIMEOUT_MS`) et le corps (≤ 20 s, `BODY_TIMEOUT_MS`) — de
 * 55 s sans redirection à ~75 s au pire. Une page dont les
 * en-têtes arrivent à 8 s et dont le corps se déroule 18 s aboutissait côté
 * serveur vers 26 s, après que le client l'eut abandonnée. Aucun délai client
 * tenable ne couvre ce budget : le placer au-dessus reviendrait à laisser un
 * lecteur devant « Extraction… » pendant une minute.
 *
 * Ce que ce chiffre achète, donc : au bout de 20 s la personne a déjà tourné
 * la page, et il vaut mieux lui rendre le texte que son propre navigateur sait
 * extraire. Ce qu'il coûte, assumé : sur une page vraiment lente, le repli
 * repart chercher la MÊME origine, soit deux requêtes chez elle pour cet
 * article-là — c'est déjà le coût connu d'un repli sur un 502 sans statut
 * d'amont (ni un 415, ni un 413, ni un refus de l'extracteur ne se replient).
 * L'extraction serveur, elle, va au bout et remplit le cache : le prochain
 * appareil, lui, sera servi tout de suite.
 *
 * `AbortController` explicite plutôt qu'`AbortSignal.timeout()` : c'est ce qui
 * rend le délai pilotable par les faux minuteurs, donc testable sans faire
 * attendre la suite de tests vingt secondes.
 */
export const SERVER_EXTRACT_TIMEOUT_MS = 20_000;

/**
 * Délai du repli — la page récupérée par `/api/proxy` puis lue par le
 * navigateur.
 *
 * Cette jambe-là n'avait AUCUN minuteur, et c'est ce qui vidait le précédent
 * de son sens : la panne qu'il vise (un backend qui accepte la connexion et ne
 * répond jamais) frappe `/api/proxy` exactement comme `/api/extract`. Le blocage
 * ne disparaissait donc pas, il se décalait d'une route — la file séquentielle
 * restait bloquée pour toujours, juste une ligne plus bas.
 *
 * Même valeur que la jambe serveur, pour la même raison (la patience du
 * lecteur). Ce que cela borne, mesuré et non estimé : **~40 s** quand les deux
 * jambes se taisent, et **~100 s** au vrai pire cas — l'attente honorée après
 * un 429 (60 s au plafond, `RATE_LIMIT_MAX_WAIT_MS`) s'ajoute alors aux deux
 * budgets. C'est ce qu'un seul article peut coûter à la file avant qu'elle
 * passe au suivant ; un test à faux minuteurs fixe le chiffre.
 *
 * Le signal couvre AUSSI la lecture du corps : un amont qui distille sa page
 * octet par octet passerait sinon entre les mailles, le minuteur ayant été
 * désarmé à l'arrivée des en-têtes.
 */
export const FALLBACK_EXTRACT_TIMEOUT_MS = 20_000;

/**
 * Attente maximale honorée après un 429 du backend.
 *
 * Le seau de cadence (`FRIRSS_PROXY_RATE_LIMIT`, 600/min par compte) est
 * PARTAGÉ par `/api/extract`, `/api/proxy` et le préchargement d'images. Depuis
 * que la route serveur répond à la vitesse de Redis, un second appareil peut
 * balayer `prepareOffline` bien plus vite qu'au temps où chaque article coûtait
 * une extraction complète, et atteindre le plafond. Sans ce qui suit, l'article
 * était simplement absent du jeu hors ligne, en silence (`feedStore` avale
 * l'échec) — le genre de défaut qui ne se découvre que dans l'avion.
 *
 * On honore donc `Retry-After` une fois plutôt que d'abandonner l'article, ce
 * qui cadence le balayage au lieu de le trouer. Le plafond d'une minute est
 * celui de la fenêtre du seau : au-delà, ce n'est plus une attente, c'est une
 * panne.
 *
 * ⚠️ **Ce que cela ne couvre PAS, et il faut le dire exactement.** L'attente
 * n'a lieu que si la réponse annonce un délai exploitable. Sans en-tête
 * `Retry-After`, avec un en-tête illisible, ou au-delà du plafond,
 * `retryAfterMs` rend `null` : il n'y a alors ni attente ni repli, et
 * `extractFullContent` lève `RateLimitedError` — que `feedStore` avale, donc
 * l'article est bel et bien absent du passage, en silence. Idem si le second
 * essai revient en 429. En pratique la fenêtre du seau est d'une minute et
 * `express-rate-limit` émet toujours un `Retry-After` inférieur ou égal à 60,
 * donc le cas courant est couvert — mais « on ne perd pas l'article » reste
 * faux comme énoncé général : c'est « on ne le perd pas quand le serveur dit
 * quand revenir », et le passage suivant le reprendra puisque rien n'a été mis
 * en cache.
 *
 * Et sur un 429 on ne se replie PAS sur `/api/proxy` : c'est le même seau, donc
 * un échec certain et un jeton gaspillé. Le refus tient même si la seconde
 * tentative échoue — voir le drapeau `rateLimited` plus bas.
 */
export const RATE_LIMIT_MAX_WAIT_MS = 60_000;

/** Le backend a refusé la cadence, et l'attente n'a pas suffi. */
export class RateLimitedError extends Error {
  constructor() { super('RATE_LIMITED'); this.name = 'RateLimitedError'; }
}

/**
 * Plafond du corps lu par le repli local : celui de la route serveur
 * (`MAX_HTML_BYTES`, 2 Mo). Le repli lisait la réponse ENTIÈRE en texte : un
 * article dont l'adresse est une vidéo `.mp4` y passait en entier, et Android
 * tuait l'onglet au même article à chaque préparation hors ligne.
 */
export const FALLBACK_MAX_HTML_BYTES = 2_000_000;

/** Bornes de forme du repli : celles de la route serveur (`EXTRACT_MAX_DEPTH`,
 *  `EXTRACT_MAX_ELEMENTS`, `server/extract.ts`, qui dit leur calibrage). */
export const FALLBACK_MARKUP_LIMITS = { maxDepth: 256, maxElements: 60_000 } as const;

/** Les types qu'on lit comme une page — ceux de la route serveur. */
const HTML_TYPES = /^(text\/html|application\/xhtml\+xml)\b/i;

/** La cible n'est pas une page (vidéo, PDF, image…) : rien
 *  à extraire, et aucun repli. */
export class NotAPageError extends Error {
  constructor() { super('NOT_A_PAGE'); this.name = 'NotAPageError'; }
}

/**
 * Rien n'est demandé au réseau : une vidéo YouTube (aucun article à
 * extraire), ou une page dont l'extraction a déjà échoué pendant la session
 * — voir `src/lib/extractFailures.ts` (L-03).
 */
export class NotExtractableError extends Error {
  /** `cause` : l'échec retenu plus tôt dans la session, quand il est connu. */
  constructor(readonly cause?: unknown) { super('NOT_EXTRACTABLE'); this.name = 'NotExtractableError'; }
}

/**
 * Le SITE a refusé la page au serveur (502 portant `upstreamStatus`) : pas de
 * repli, `/api/proxy` irait se faire refuser par le même site, depuis la même
 * adresse — une requête perdue et un jeton du seau de cadence.
 */
export class UpstreamRefusedError extends Error {
  constructor(readonly status: number) { super(`UPSTREAM_${status}`); this.name = 'UpstreamRefusedError'; }
}

/**
 * La page est refusée pour sa COMPLEXITÉ (M-01) : imbrication ou nombre
 * d'éléments au-delà des seuils, ou mémoire du worker du serveur épuisée — une
 * page piégée. Refusée par le serveur, ou par le repli lui-même avant toute
 * analyse (`markupTooComplex`). Échec définitif : pas de repli (l'onglet
 * relirait la même page), et la page est retenue pour la session.
 */
export class PageTooComplexError extends Error {
  constructor() { super('PAGE_TOO_COMPLEX'); this.name = 'PageTooComplexError'; }
}

/**
 * L'analyse du serveur a dépassé son délai (504 portant `timedOut`). Pas une
 * page piégée (relecture 1.9.0) : un serveur chargé peut dépasser le délai sur
 * une page ordinaire. Échec ordinaire — pas retenu, « Réessayer » possible —,
 * mais sans repli : l'onglet paierait la même analyse.
 */
export class ExtractTimeoutError extends Error {
  constructor() { super('EXTRACT_TIMEOUT'); this.name = 'ExtractTimeoutError'; }
}

/**
 * La file d'analyse du serveur est pleine (503 portant `busy`). Échec
 * PASSAGER : pas retenu, « Réessayer » possible, le passage suivant reprend
 * l'article — la préparation hors ligne le redemande même dans son propre
 * passage (`src/lib/prepBusyRetry.ts`). Sans repli : l'onglet referait l'analyse que le serveur refuse,
 * sans borne de durée — 14 s de gel mesurées sur une page lente (N-2,
 * vérification 1.9.0).
 */
export class ExtractorBusyError extends Error {
  constructor() { super('EXTRACTOR_BUSY'); this.name = 'ExtractorBusyError'; }
}

/**
 * Le worker d'analyse du serveur est mort sans répondre (502 portant
 * `crashed`). Échec PASSAGER, comme une file pleine : pas retenu,
 * « Réessayer » possible, le passage suivant reprend l'article. Sans repli :
 * rendu en 502 nu jusqu'ici, il renvoyait l'onglet sur son propre extracteur,
 * qui refaisait l'analyse sans borne de durée.
 */
export class ExtractorCrashedError extends Error {
  constructor() { super('EXTRACTOR_CRASHED'); this.name = 'ExtractorCrashedError'; }
}

/** Le repli a reçu une réponse en erreur de `/api/proxy`. */
class FallbackHttpError extends Error {
  constructor(readonly status: number) { super(`HTTP ${status}`); this.name = 'FallbackHttpError'; }
}

/** Readability n'a rien trouvé de lisible : au serveur (422 sans
 *  `tooComplex`, pas de repli depuis N-2), ou ici, dans le repli. */
class NoContentError extends Error {
  constructor() { super('NO_CONTENT'); this.name = 'NoContentError'; }
}

/** La page dépasse 2 Mo, au serveur (413, aucun repli) ou dans le repli. */
class PageTooLargeError extends Error {
  constructor() { super('Page too large'); this.name = 'PageTooLargeError'; }
}

/**
 * L'échec tient-il à la PAGE ? Seul celui-là est retenu pour la session : une
 * cadence dépassée (429), un délai, une panne réseau, un 5xx du site ou du
 * proxy ne disent rien d'elle, et le passage suivant peut réussir. Un refus
 * du site n'est retenu que s'il est propre à la page (`isPageRefusal`) : un
 * 503 passager excluait sinon la page de l'automatique jusqu'au
 * rechargement. Un 401/403 de `/api/proxy` peut être celui de FriRSS (session
 * expirée) : jamais retenu.
 */
function isPageFailure(err: unknown): boolean {
  if (err instanceof NotAPageError || err instanceof NoContentError || err instanceof PageTooLargeError) return true;
  if (err instanceof PageTooComplexError) return true;
  if (err instanceof UpstreamRefusedError) return isPageRefusal(err.status, 'site');
  if (err instanceof FallbackHttpError) return isPageRefusal(err.status, 'proxy');
  return false;
}

export { forgetExtractFailures } from '../lib/extractFailures';

/**
 * Lit au plus `maxBytes` du corps d'une page. Un type annoncé qui n'est pas du
 * HTML est refusé sans lire un octet ; un type absent est lu, borné.
 */
async function readPageText(response: Response, maxBytes: number): Promise<string> {
  const ctype = response.headers.get('content-type');
  if (ctype && !HTML_TYPES.test(ctype)) {
    await response.body?.cancel().catch(() => {});
    throw new NotAPageError();
  }
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let seen = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    seen += value.byteLength;
    if (seen > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new PageTooLargeError();
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** Exécute `run` sous un signal d'abandon armé pour `timeoutMs`. */
async function withTimeout<T>(timeoutMs: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Délai d'attente annoncé par un 429, en millisecondes, ou `null` si la
 * réponse n'en annonce aucun exploitable.
 *
 * `Retry-After` en secondes (ce qu'émet `express-rate-limit`) ou en date HTTP.
 * Une valeur négative devient zéro, une valeur au-delà du plafond est refusée
 * plutôt que tronquée : attendre moins que demandé, c'est retomber sur un 429.
 */
export function retryAfterMs(headers: Headers, now = Date.now()): number | null {
  const raw = headers.get('retry-after');
  if (!raw) return null;
  const seconds = Number(raw.trim());
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - now;
  if (!Number.isFinite(ms)) return null;
  if (ms > RATE_LIMIT_MAX_WAIT_MS) return null;
  return Math.max(0, ms);
}

/** Extractions en cours, par URL : une page demandée par deux files à la fois
 *  (réchauffage de la vue, préchargement, ouverture) ne part qu'une fois. */
const inFlight = new Map<string, Promise<ExtractedContent>>();

/**
 * Fetch the full article content from its original URL,
 * parse it with Mozilla Readability, and sanitize with DOMPurify.
 *
 * Returns { title, content, excerpt, byline, siteName, length } or throws.
 *
 * L-03 : une vidéo YouTube n'est jamais envoyée (`NotExtractableError`, sans
 * réseau) ; une page dont l'extraction a échoué POUR ELLE-MÊME n'est pas
 * redemandée de la session, sauf `retry` — la demande explicite du lecteur ;
 * deux demandes simultanées de la même page partagent la même requête.
 */
export function extractFullContent(url: string, opts: { retry?: boolean } = {}): Promise<ExtractedContent> {
  if (!isExtractableUrl(url)) return Promise.reject(new NotExtractableError());
  if (!opts.retry && extractFailedBefore(url)) return Promise.reject(new NotExtractableError(extractFailureCause(url)));
  const shared = inFlight.get(url);
  if (shared) return shared;
  const run = (async () => {
    try {
      const result = await extractOnce(url);
      forgetExtractFailure(url);
      return result;
    } catch (err) {
      if (isPageFailure(err)) rememberExtractFailure(url, err);
      throw err;
    } finally {
      inFlight.delete(url);
    }
  })();
  inFlight.set(url, run);
  return run;
}

// ── Conteneur principal explicite (A-1) ──────────────────────────────
// Copie de la règle de `server/extract.ts` (le serveur et le navigateur ne
// partagent pas de code) : constantes et sélecteurs identiques, le pourquoi
// est écrit là-bas. Toute modification de l'une va avec l'autre, et avec
// `EXTRACT_VERSION`.
const MAIN_CONTAINER_MIN_SHARE = 0.5;
/** Seconde passe retenue seulement si elle rend 1,5 fois plus de texte (N-1). */
const MAIN_CONTAINER_MIN_GAIN = 1.5;
// `linkDensityModifier` existe dans Readability 0.6.0 mais pas dans ses types.
const MAIN_CONTAINER_OPTIONS = { charThreshold: 500, linkDensityModifier: 0.5 };

const normalizedLength = (text: string) => text.replace(/\s+/g, ' ').trim().length;

function findMainContainer(doc: Document): Element | null {
  for (const selector of ['article', '[role="main"]', 'main']) {
    const found = doc.querySelectorAll(selector);
    if (found.length === 1) return found[0];
    if (found.length > 1 && selector === 'article') return null;
  }
  return null;
}

function mainContainerTextLength(doc: Document): number | null {
  const container = findMainContainer(doc);
  if (!container) return null;
  const length = normalizedLength(container.textContent || '');
  return length >= 500 ? length : null;
}

function keptTooLittle(kept: string, mainLength: number): boolean {
  return normalizedLength(kept) < mainLength * MAIN_CONTAINER_MIN_SHARE;
}

function recoveredMore(second: string, first: string): boolean {
  return normalizedLength(second) >= normalizedLength(first) * MAIN_CONTAINER_MIN_GAIN;
}

function keepOnlyMainContainer(doc: Document): boolean {
  const container = findMainContainer(doc);
  if (!container || !doc.body) return false;
  doc.body.replaceChildren(container);
  return true;
}

// ── Une liste n'est pas un article (A4-02) ───────────────────────────
// Copie de `onlyAList` / `aroundTheList` (`server/extract.ts`, qui dit
// pourquoi : un gros avis du CERT-FR réduit à sa liste de références).
const ONLY_A_LIST_SHARE = 0.9;
const ONLY_A_LIST_MIN_ITEMS = 10;

interface OnlyList { html: string; text: string; first: string; items: number }

const squeezed = (text: string | null) => (text || '').replace(/\s+/g, '');

function onlyAList(content: string): OnlyList | null {
  const doc = new DOMParser().parseFromString(content, 'text/html');
  try {
    const total = normalizedLength(doc.body.textContent || '');
    let best: Element | null = null;
    let bestLength = 0;
    for (const list of Array.from(doc.body.querySelectorAll('ul, ol'))) {
      const length = normalizedLength(list.textContent || '');
      if (length > bestLength) { best = list; bestLength = length; }
    }
    if (!best || !total || bestLength < total * ONLY_A_LIST_SHARE) return null;
    const items = Array.from(best.children).filter((child) => child.tagName === 'LI');
    if (items.length < ONLY_A_LIST_MIN_ITEMS) return null;
    return { html: best.outerHTML, text: best.textContent || '', first: squeezed(items[0].textContent), items: items.length };
  } finally {
    releaseDocument(doc);
  }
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

export function aroundTheList(doc: Document, list: OnlyList): { content: string; length: number; textContent: string } | null {
  const source = Array.from(doc.querySelectorAll('ul, ol')).find((candidate) => {
    const items = Array.from(candidate.children).filter((child) => child.tagName === 'LI');
    return items.length >= list.items && squeezed(items[0].textContent) === list.first;
  });
  if (!source) return null;
  const token = `frirss-list-${Math.random().toString(36).slice(2)}`;
  const marker = doc.createElement('p');
  marker.textContent = token;
  source.replaceWith(marker);
  const again = new ArticleReader(doc, { charThreshold: 500 }).parse();
  const placed = new RegExp(`<p[^>]*>\\s*${token}\\s*</p>`);
  if (!again?.content || !placed.test(again.content)) return null;
  return {
    content: again.content.replace(placed, () => list.html),
    length: (again.length || 0) - token.length + list.text.length,
    textContent: (again.textContent || '').replace(token, () => list.text), // fonction : RX-05, voir le serveur
  };
}

// ── Images paresseuses (A1) ──────────────────────────────────────────
// Copie de `resolveLazyImages` (`server/extract.ts`, qui dit pourquoi : cadres
// blancs de Numerama, boutons d'agrandissement de Zoomit). Ici elle compte
// double : `sanitizeExtracted` retire ensuite tous les attributs `data-*`.
// Appelée AVANT `absolutizeUrls`, pour qu'une adresse `data-src` relative soit
// résolue contre l'article comme les autres.
function isPlaceholderSource(value: string | null): boolean {
  if (!value || !value.trim()) return true;
  return /^\s*data:/i.test(value) && !/^\s*data:[^,]*;base64,/i.test(value);
}

function webAddress(value: string | null): string | null {
  // Le navigateur ôte les tabulations et retours de ligne d'une adresse avant
  // d'en lire le schéma : `java&#9;script:` est `javascript:` (RC-09).
  const v = value?.replace(/[\t\n\r]/g, '').trim();
  if (!v) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(v)?.[1].toLowerCase();
  return !scheme || scheme === 'http' || scheme === 'https' ? v : null;
}

function onlyImage(el: Element): Element | null {
  if ((el.textContent || '').trim()) return null;
  const images = el.querySelectorAll('img');
  return images.length === 1 ? images[0] : null;
}

export function resolveLazyImages(root: Element): void {
  for (const img of Array.from(root.querySelectorAll('img'))) {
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
  for (const source of Array.from(root.querySelectorAll('source[data-srcset]'))) {
    const srcset = webAddress(source.getAttribute('data-srcset'));
    if (srcset && isPlaceholderSource(source.getAttribute('srcset'))) source.setAttribute('srcset', srcset);
  }
  // Une vidéo paresseuse (REG-233, voir le serveur).
  for (const media of Array.from(root.querySelectorAll('video[data-src], audio[data-src], source[data-src]'))) {
    const src = webAddress(media.getAttribute('data-src'));
    if (src && isPlaceholderSource(media.getAttribute('src'))) media.setAttribute('src', src);
  }
  for (const video of Array.from(root.querySelectorAll('video[data-poster]'))) {
    const poster = webAddress(video.getAttribute('data-poster'));
    if (poster && isPlaceholderSource(video.getAttribute('poster'))) video.setAttribute('poster', poster);
  }
  for (const button of Array.from(root.querySelectorAll('button'))) {
    if (isZoomButton(button)) button.replaceWith(takeChildren(button));
  }
  resolveLazyMedia(root);
}

// ── Médias de l'article (1.9.0, REG-240 à REG-243) ─────────────────────
// Copie de `resolveLazyMedia` (`server/extract.ts`, qui dit pourquoi :
// `<picture>` sans `<img>` de Clubic, aperçu flou et éléments personnalisés
// du blog de Google, vidéo intégrée derrière un voile chez Numerama).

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
    // `<lite-youtube videoid="…">` (Simon Willison) : ni `<iframe>`, ni lien —
    // la vidéo devient l'`<iframe>` YouTube que le volet montre (#17).
    // Un lecteur YouTube personnalisé `video-id="…"` aussi (blog de Google),
    // seulement s'il se dit YouTube, et pas deux fois (campagne 1.11.5-r3).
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
 * Les enfants de `node`, dans l'ordre, déplacés un à un dans un fragment :
 * jamais en arguments, la pile déborde (RW-03, voir le serveur).
 */
function takeChildren(node: Node): DocumentFragment {
  const fragment = node.ownerDocument!.createDocumentFragment();
  while (node.firstChild) fragment.appendChild(node.firstChild);
  return fragment;
}

// Seuls les boutons d'agrandissement sont déballés, jamais une icône (copie
// de `isZoomButton`, `server/extract.ts`, qui dit pourquoi).
const ZOOM_HINT = /zoom|lightbox|enlarge|expand|fullscreen|full-screen|agrandi|plein écran|vergr[öo]ß|vergroot|ampliar|ingrand|powi[eę]ksz|збільш|放大|بزرگ/i;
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
// Copie de `keepCodeControlsAsText` (`server/extract.ts`, qui dit pourquoi :
// Readability retire tout `button`, `select`, `textarea`, `input`, et le
// bouton Twoslash du blog de Node.js emportait un identifiant du code).
const CODE_CONTROLS = 'button, select, textarea, input';

function controlText(control: Element): string {
  const tag = control.tagName.toLowerCase();
  if (tag === 'input') return control.getAttribute('value') || '';
  if (tag === 'select') {
    const option = control.querySelector('option[selected]') || control.querySelector('option');
    return option?.textContent || '';
  }
  return control.textContent || '';
}

function insideCode(control: Element): boolean {
  if (control.closest('code')) return true;
  const pre = control.closest('pre');
  return !!pre && !pre.querySelector('code');
}

export function keepCodeControlsAsText(root: Element): void {
  // Les infobulles que Twoslash ne montre qu'au survol sortent du code (voir le serveur, campagne 1.11.5-r3).
  for (const popup of Array.from(root.querySelectorAll('.twoslash-popup-container'))) {
    const hover = popup.parentElement;
    const kind = (hover?.getAttribute('class') || '').split(/\s+/);
    if (!popup.isConnected || !hover || !kind.includes('twoslash-hover') || kind.includes('twoslash-query-persisted') || !hover.closest('pre, code')) continue;
    popup.remove();
  }
  for (const control of Array.from(root.querySelectorAll(CODE_CONTROLS))) {
    if (!control.isConnected || !insideCode(control)) continue;
    const text = controlText(control);
    if (text) control.replaceWith(control.ownerDocument.createTextNode(text));
  }
}

// ── Un mot de la phrase écrit dans un bouton (1.12.1) ─────────────────
// Copie de `keepProseButtons` (`server/extract.ts`, qui dit pourquoi :
// Readability retire tout bouton avec son texte, et « …and
// <button>tombstones</button> left behind… » perdait un mot).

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
// Copie de `decodeProtectedEmails` (`server/extract.ts`, qui dit pourquoi :
// « [email protected] » chez servo.org, le script de Cloudflare ne tourne pas).
const CF_EMAIL_DATA = /^(?:[0-9a-f]{2}){2,}$/i;
const EMAIL_SHAPE = /^[^\s@<>"'\p{Cc}]+@[^\s@<>"'\p{Cc}]+\.[^\s@<>"'\p{Cc}]+$/u;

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

export function decodeProtectedEmails(root: Element): void {
  for (const el of Array.from(root.querySelectorAll('[data-cfemail]'))) {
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
 * Retire, avant toute passe, le texte réservé aux lecteurs d'écran d'un lien
 * qui montre le sien, et l'infobulle d'intertitre montrée au survol (voir le
 * serveur : OpenAI, Zoomit, campagne 1.12.0-r2).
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
  for (const el of Array.from(root.querySelectorAll(SCREEN_READER_ONLY.map((name) => `a .${name}`).join(', ')))) {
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
  for (const el of Array.from(root.querySelectorAll('[class*="group-hover"]'))) {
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
 * est-il tout ce qui se lira d'un prix ou d'une note (voir le serveur : « chez
 * Untel à », puis « 349 € » `aria-hidden` et « 349,00 € » réservé, 1.12.0) ?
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

/** Rend aux intertitres le texte écrit dans l'ancre `aria-hidden` qui mène à eux (voir le serveur, JFrog Research, campagne 1.12.0). */
function showHeadingAnchors(root: Element): void {
  // Le texte de chaque intertitre, lu une fois : relu pour chacune de ses
  // ancres, un intertitre piégé de milliers d'ancres coûtait le carré
  // (16 000 ancres : 20 s, campagne 1.12.0-r2).
  const texts = new Map<Element, string>();
  for (const link of Array.from(root.querySelectorAll(HEADING_HIDDEN_LINKS))) {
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
// Copie de `stripBoilerplate` (`server/extract.ts`, qui dit pourquoi : mentions
// légales de The Verge ramassées par la seconde passe, fil d'Ariane et
// crédits de Schneier par la première ; publicités, affiliation, formulaire
// de lettre d'information, repli CodePen et colonne `#secondary` en A3).
// Règles, mots et gardes identiques — rien n'est jugé dans un `<pre>` ni un
// `<code>` (REG-219), et le sommaire de l'article reste (REG-222).
const BOILERPLATE_TAGS = new Set(['footer', 'nav', 'form']);
const BOILERPLATE_ROLES = new Set(['navigation', 'contentinfo']);
const BOILERPLATE_TOKENS = new Set([
  'related', 'comment', 'comments', 'breadcrumb', 'breadcrumbs', 'footer',
  // The Register : l'encart « READ MORE », des articles de la même rubrique.
  'articlesbytag',
]);
/**
 * Voile de consentement d'un contenu intégré : sans citation ni média, hors
 * billet (A4-03, RX-03, voir le serveur). Seulement marqué, sur lui et ses
 * descendants, puis retiré APRÈS Readability (`withoutVeils`) : retiré avant,
 * le conteneur du message intégré, son frère, n'était plus que des liens et
 * Readability l'écartait (V2-02, voir le serveur). Son texte nu est enveloppé
 * d'un `<span>` marqué (RW-01), et la marque qu'une page porterait déjà est
 * effacée d'abord (RW-02) : voir le serveur.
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
      if (node.nodeType !== Node.TEXT_NODE || !(node.textContent || '').trim()) continue;
      const span = holder.ownerDocument.createElement('span');
      span.setAttribute(VEIL_ATTR, '');
      holder.insertBefore(span, node);
      span.appendChild(node);
    }
  }
}

/** Le HTML rendu par Readability sans les voiles marqués, la longueur et le texte. */
function withoutVeils(content: string, length: number, textContent: string): { content: string; length: number; textContent: string } {
  if (!content.includes(VEIL_ATTR)) return { content, length, textContent };
  const doc = new DOMParser().parseFromString(content, 'text/html');
  try {
    for (const veil of Array.from(doc.body.querySelectorAll(`[${VEIL_ATTR}]`))) veil.remove();
    const text = doc.body.textContent || '';
    return { content: doc.body.innerHTML, length: text.length, textContent: text };
  } finally {
    releaseDocument(doc);
  }
}
const EMBEDDED_CONTENT = 'blockquote, img, picture, video, audio, iframe, figure';
/** Bouton « retour en haut » : un nom entier de classe ou d'id, jamais un morceau découpé (RX-02, voir le serveur). */
const BACK_TO_TOP_NAME = /^(?:top|(?:back|go|scroll)?-?to-?top|scroll-?top|back-?top)(?:-(?:button|btn|link|anchor|arrow|icon))?$/;
/** Un lien payant (A4-03, voir le serveur). */
const PAID_LINK = /[?&]utm_medium=paid/i;
/** Seulement sur un bloc court : la règle « share » de Readability (relecture 1.9.0), étendue en A3. */
const SHORT_BLOCK_TOKENS = new Set([
  'share', 'sharing', 'newsletter',
  'ad', 'ads', 'advert', 'advertisement', 'sponsor', 'sponsored', 'affiliate', 'disclaimer', 'pwa',
]);
/** Un bloc `newsletter` qui porte un champ de saisie est un formulaire, quelle que soit sa longueur (A3). */
const FORM_CONTROLS = 'input, select, textarea';
const SHORT_BLOCK_MAX = 500;
const NAMED_EXEMPT = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'span', 'b', 'i', 'em', 'strong', 'code', 'small', 'sup', 'sub',
  'time', 'abbr', 'label', 'img', 'figcaption',
]);
/** Du code : rien n'y est jugé, ni lui-même (REG-219, voir le serveur). */
const CODE = new Set(['pre', 'code']);
const POWERED_BY = /^powered by\b/i;
const POWERED_BY_MAX_LENGTH = 120;
const BYLINE_SIGNALS = '[rel~="author"], [itemprop*="author"], [class*="byline"], [id*="byline"], [class*="author"], [id*="author"], [class*="dateline"], [class*="writtenby"]';
const INVISIBLE = new Set(['script', 'style', 'template', 'noscript']);

/** Texte lisible d'un billet, mesuré une fois par nettoyage (B-02, voir le serveur). */
type PostLength = (post: Element) => number;

/** L'appel « S'abonner à Numerama+ », marqué comme un voile et retiré après Readability (campagne 1.12.0-r5, voir le serveur). */
const SUBSCRIBE_CALL = 'premium-promo-alert';

function isSubscribeCall(el: Element): boolean {
  return el.hasAttribute('data-nosnippet') && classTokens(el).includes(SUBSCRIBE_CALL) && !el.querySelector(EMBEDDED_CONTENT);
}

function isBoilerplate(el: Element, insideArticle: boolean, postLength: PostLength, paid: Map<Node, LinkCounts>, headingIds: () => Set<string>, inFlow: (el: Element) => boolean): boolean | typeof VEIL {
  const tag = el.tagName.toLowerCase();
  const role = (el.getAttribute('role') || '').toLowerCase();
  if ((BOILERPLATE_TAGS.has(tag) || BOILERPLATE_ROLES.has(role)) && !isTableOfContents(el, headingIds)) return true;
  if (!insideArticle && (el.getAttribute('id') || '').toLowerCase() === 'secondary') return true;
  // Un encadré dans le fil du texte reste (REG-232, voir le serveur).
  if (!insideArticle && (tag === 'aside' || role === 'complementary') && !inFlow(el)) return true;
  if (el.hasAttribute('data-slug-hash') && hasCaptionSibling(el)) return true;
  const tokens = `${withoutTaxonomy(el.getAttribute('class'))} ${el.getAttribute('id') || ''}`.toLowerCase().split(/[^a-z0-9]+/);
  // Bouton « retour en haut » (A4-03, RX-02, voir le serveur).
  if (tag === 'a' && (el.getAttribute('href') || '').startsWith('#') && isBackToTop(el)) return true;
  if (!NAMED_EXEMPT.has(tag)) {
    if (tokens.some((token) => BOILERPLATE_TOKENS.has(token))) return true;
    if (!isPostContainer(tag, role)) {
      if (tokens.includes(CONSENT_TOKEN) && !el.querySelector(EMBEDDED_CONTENT)) return VEIL;
      if (tokens.includes('newsletter') && el.querySelector(FORM_CONTROLS) && !carriesMostOfItsPost(el, postLength)) return true;
      if (tokens.some((token) => SHORT_BLOCK_TOKENS.has(token))
        && visibleTextLength(el, SHORT_BLOCK_MAX) < SHORT_BLOCK_MAX) return true;
      // Après les blocs courts, qui sortent avant Readability : un voile y compte encore.
      if (isSubscribeCall(el)) return VEIL;
      const counts = paid.get(el);
      if (counts && isPaidPromotion(counts) && !carriesMostOfItsPost(el, postLength, counts.text)) return true;
    }
  }
  if (el.childElementCount <= 3 && Array.from(el.children).every((child) => child.childElementCount === 0)) {
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text.length <= POWERED_BY_MAX_LENGTH && POWERED_BY.test(text)) return true;
  }
  return false;
}

/** Un nom entier de classe ou d'id de bouton « retour en haut » (RX-02, voir le serveur). */
function isBackToTop(el: Element): boolean {
  const names = `${el.getAttribute('class') || ''} ${el.getAttribute('id') || ''}`.toLowerCase().replace(/_/g, '-').split(/\s+/);
  return names.some((name) => BACK_TO_TOP_NAME.test(name));
}

/** Encart publicitaire : court, tous ses liens payants, l'un sur une image, moins de la moitié de son billet (A4-03, voir le serveur). */
function isPaidPromotion(counts: LinkCounts): boolean {
  return counts.text < SHORT_BLOCK_MAX && counts.links === counts.paidLinks && counts.paidImageLinks > 0;
}

/** Sous un élément : texte lisible, liens, liens payants, liens payants sur une image (RX-04, voir le serveur). */
interface LinkCounts { text: number; links: number; paidLinks: number; paidImageLinks: number; image: boolean }

/** Les ancêtres d'un lien payant, avec leurs comptes faits de bas en haut en une passe (RX-04, voir le serveur). */
function paidLinkAncestors(root: Element): Map<Node, LinkCounts> {
  const candidates = new Map<Node, LinkCounts | null>();
  for (const link of Array.from(root.querySelectorAll('a[href*="utm_medium"]'))) {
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

/** Repli d'une démo CodePen : retiré seulement quand une légende le répète (A3). */
/** Termes de taxonomie de WordPress (`tag-pwa`, `category-ads`) : les sujets du billet, pas la nature du bloc. */
function withoutTaxonomy(className: string | null): string {
  return (className || '').split(/\s+/).filter((name) => !/^(tag|category)-/i.test(name)).join(' ');
}

/** Le billet ou le conteneur principal : jamais « court » ni « formulaire ». */
function isPostContainer(tag: string, role: string): boolean {
  return tag === 'article' || tag === 'main' || role === 'main';
}

/** Moitié du texte de son billet ou plus : le corps d'une lettre publiée comme billet.
 *  Le billet n'est pas relu à chaque bloc (B-02) : `postLength` le mesure une fois ; `length`, déjà connu pour un encart payant. */
function carriesMostOfItsPost(el: Element, postLength: PostLength, length?: number): boolean {
  const post = el.parentElement?.closest('article, main, [role="main"]');
  if (!post) return false;
  const half = postLength(post) * MAIN_CONTAINER_MIN_SHARE;
  return (length ?? visibleTextLength(el, half)) >= half;
}

/** Un paragraphe frère de cette longueur dit qu'un encadré est dans le fil du texte (REG-232). */
const TEXT_FLOW_MIN = 80;

/** Un encadré DANS le fil du texte : un frère est un paragraphe d'au moins `TEXT_FLOW_MIN` caractères (voir le serveur). */
function inTextFlow(el: Element): boolean {
  for (let sibling = el.parentElement?.firstElementChild; sibling; sibling = sibling.nextElementSibling) {
    if (sibling.tagName.toLowerCase() === 'p' && visibleTextLength(sibling, TEXT_FLOW_MIN) >= TEXT_FLOW_MIN) return true;
  }
  return false;
}

function hasCaptionSibling(el: Element): boolean {
  for (let sibling = el.parentElement?.firstElementChild; sibling; sibling = sibling.nextElementSibling) {
    if (sibling !== el && sibling.tagName.toLowerCase() === 'figcaption') return true;
  }
  return false;
}

function carriesByline(el: Element): boolean {
  return el.matches(BYLINE_SIGNALS) || !!el.querySelector(BYLINE_SIGNALS);
}

function visibleTextLength(root: Element, stopAt = Infinity): number {
  let length = 0;
  const stack: Node[] = [root];
  while (stack.length && length < stopAt) {
    const node = stack.pop()!;
    if (node.nodeType === Node.TEXT_NODE) {
      length += (node.textContent || '').replace(/\s+/g, ' ').length;
    } else if (node.nodeType === Node.ELEMENT_NODE && !INVISIBLE.has((node as Element).tagName.toLowerCase())) {
      for (let child = node.firstChild; child; child = child.nextSibling) stack.push(child);
    }
  }
  return length;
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
  const links = Array.from(el.querySelectorAll('a[href]'));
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
      for (const heading of Array.from(root.querySelectorAll(HEADING))) {
        if (heading.id) ids.add(heading.id);
        for (const inner of Array.from(heading.querySelectorAll('[id]'))) ids.add(inner.id);
      }
    }
    return ids;
  };
}

/**
 * Le bouton « Ajoutez-nous à vos favoris Google » (REG-247) : un lien vers
 * `google.com/preferences/source`, écrit en `<a href>` ou en
 * `<span data-a-link>` (Les Numériques, dans l'en-tête de l'article). Son
 * logo est un `.svg` sans taille, que le volet affichait sur toute sa largeur.
 * Copie de la règle du serveur. Seule l'image sort : le texte du bouton
 * reste (en cas de doute, on garde le texte), et aucune autre image liée à
 * Google n'est touchée.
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

/** Une page de Hacker News : la question entière, puis la réponse qui fait la moitié de la page s'il y en a une ; le reste du fil sort (campagne 1.12.0-r5, voir le serveur). */
function keepHackerNewsItem(root: Element): void {
  const item = root.querySelector('table.fatitem');
  if (!item) return;
  let tree = item.nextElementSibling;
  while (tree && !tree.matches('table.comment-tree')) tree = tree.nextElementSibling;
  const half = tree ? visibleTextLength(root) * MAIN_CONTAINER_MIN_SHARE : 0;
  const long = (Array.from(tree?.querySelectorAll('div.comment') ?? []) as Element[]).find((text) => visibleTextLength(text, half) >= half);
  if (long) {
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

/** La dernière phrase d'un article de GitHub (`div.ghd-cta`) reste : son enveloppe part, que Readability retirait avec elle (campagne 1.12.1, voir le serveur). */
function unwrapClosingCall(root: Element): void {
  for (const call of Array.from(root.querySelectorAll('div.ghd-cta')) as Element[]) {
    const parts = Array.from(call.children) as Element[];
    if (parts.length && parts.every((part) => /^p$/i.test(part.tagName) && !part.querySelector('img, form, input, button'))) call.replaceWith(...(Array.from(call.childNodes) as Node[]));
  }
}

/** Des accolades vides juste avant le titre de la page, marquées comme un voile (campagne 1.12.0-r5, voir le serveur). */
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
  // La marque du voile est à FriRSS (RW-02, voir le serveur).
  root.removeAttribute(VEIL_ATTR);
  for (const el of Array.from(root.querySelectorAll(`[${VEIL_ATTR}]`))) el.removeAttribute(VEIL_ATTR);
  dropPreferredSourceLogos(root);
  dropBareCounters(root);
  keepHackerNewsItem(root);
  unwrapClosingCall(root);
  veilOpeningBraces(root);
  dropSponsoredBoxes(root);
  const total = visibleTextLength(root);
  // Billets déjà mesurés, tenus à jour à chaque retrait (B-02, voir le serveur).
  const posts = new Map<Element, number>();
  const postLength: PostLength = (post) => {
    let length = posts.get(post);
    if (length === undefined) posts.set(post, length = visibleTextLength(post));
    return length;
  };
  // Seuls les ancêtres d'un lien payant peuvent être un encart publicitaire (A4-03).
  const paid = paidLinkAncestors(root);
  // Les cibles d'un sommaire (REG-222), relevées au premier `<nav>` rencontré.
  const headingIds = headingIdsUnder(root);
  // Le fil du texte d'un parent, jugé une fois (voir le serveur).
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
        // Un voile reste jusqu’après Readability (V2-02, voir le serveur).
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

/** Les billets mesurés qui contiennent `el` perdent son texte — sauf sous un élément dont le texte n'est pas lu. */
function forgetText(posts: Map<Element, number>, el: Element, length: number): void {
  let unread = false;
  for (let ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (INVISIBLE.has(ancestor.tagName.toLowerCase())) unread = true;
    const measured = posts.get(ancestor);
    if (measured !== undefined && !unread) posts.set(ancestor, measured - length);
  }
}

// ── Corps réparti en plusieurs blocs (troisième round) ───────────────
// Copie de `joinSplitBody` (`server/extract.ts`, qui dit pourquoi : le corps
// d'Ars Technica coupé en `div.post-content` cousins, dont Readability ne
// gardait qu'un — chapeau perdu — ou que la seconde passe rattrapait avec la
// notice de l'auteur). Règles et gardes identiques : même classe, nom
// favorable pour Readability, un paragraphe et du texte, même `<article>`,
// rien de lisible entre deux blocs ; l'ordre du texte ne change jamais. Tout
// ou rien : un groupe qu'une image ou un texte coupe n'est pas réuni du tout
// (Clubic, R3V-01) ; une cellule de tableau est son propre cadre, comme un
// `<article>`. Un bloc invisible pour Readability — lui-même ou par un
// ancêtre — n'est pas un corps (B-01).
const POSITIVE_NAME = /article|body|content|entry|hentry|h-entry|main|page|pagination|post|text|blog|story/i;
const NEGATIVE_NAME = /-ad-|hidden|^hid$| hid$| hid |^hid |banner|combx|comment|com-|contact|footer|gdpr|masthead|media|meta|outbrain|promo|related|scroll|share|shoutbox|sidebar|skyscraper|sponsor|shopping|tags|widget/i;
const MEDIA = 'img, picture, video, audio, iframe, object, embed';
const SCOPE = 'article, td, th';

function isReadable(node: Node): boolean {
  const stack: Node[] = [node];
  while (stack.length) {
    const current = stack.pop()!;
    if (current.nodeType === Node.TEXT_NODE) {
      if ((current.textContent || '').trim()) return true;
    } else if (current.nodeType === Node.ELEMENT_NODE) {
      const el = current as Element;
      if (INVISIBLE.has(el.tagName.toLowerCase())) continue;
      if (el.matches(MEDIA)) return true;
      for (let child = el.firstChild; child; child = child.nextSibling) stack.push(child);
    }
  }
  return false;
}

/** Écarté par Readability avec son contenu (voir le serveur, B-01). */
function hiddenForReadability(el: Element): boolean {
  if (el.getAttribute('aria-hidden') === 'true' && !(el.getAttribute('class') || '').includes('fallback-image')) return true;
  return hiddenFromSight(el);
}

/** `hiddenForReadability` sans `aria-hidden`, qui ne retire l'élément qu'aux lecteurs d'écran (voir le serveur). */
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
 * déclaration `!important` plus haut — la même lecture que le serveur (voir
 * lui, relecture 1.12.0-r2).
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

/** Classes de masquage des bibliothèques courantes (voir le serveur, REG-225). */
const HIDING_CLASSES = new Set(['hidden', 'invisible', 'd-none', 'is-hidden', 'sr-only', 'visually-hidden', 'screen-reader-text']);
/** Une classe qui RE-montre l'élément à une taille d'écran : `md:block`, `d-lg-flex`. */
const SHOWN_AT_SOME_SIZE = /^(?:[a-z0-9-]+:)+(?:block|flex|grid|inline|inline-block|inline-flex|inline-grid|table|table-cell|table-row|contents|flow-root|list-item|visible|not-sr-only)$|^d-(?:sm|md|lg|xl|xxl)-(?:block|flex|grid|inline|inline-block|inline-flex|table|table-cell|table-row)$/;

/** La page masque-t-elle cet élément (voir le serveur, REG-225) ? La garde ne le remet jamais. */
function hiddenOnPage(el: Element): boolean {
  return hiddenForReadability(el) || hiddenByClass(el);
}

/** Une classe de masquage que rien ne re-montre, ou la variante « petit écran » de Bulma. */
function hiddenByClass(el: Element): boolean {
  const tokens = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean);
  return (tokens.some((token) => HIDING_CLASSES.has(token)) && !tokens.some((token) => SHOWN_AT_SOME_SIZE.test(token))) || smallScreenTwin(el, tokens);
}

/** La page ne montre pas cet élément : `hiddenOnPage` sans `aria-hidden` (voir le serveur, OpenAI, campagne 1.12.0). */
function notShown(el: Element): boolean {
  return hiddenFromSight(el) || hiddenByClass(el);
}

/**
 * Un paragraphe `aria-hidden` que la page montre, qui porte une phrase suivie
 * (voir le serveur, Tom's Hardware, campagne 1.12.0) ; ou une citation marquée
 * comme un tel paragraphe, son frère (la publication Bluesky citée, 1.12.0-r2).
 */
function shownProse(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if ((tag !== 'p' && tag !== 'blockquote') || el.getAttribute('aria-hidden') !== 'true') return false;
  let own = shownProseMemo.get(el);
  if (own === undefined) shownProseMemo.set(el, own = !notShown(el) && blocksOf(el).some((block) => sentencesOf(block).some(isTracked)));
  if (!own || tag === 'p') return own;
  // Le frère, jugé une fois par parent (voir le serveur, relecture 1.12.0-r2).
  const parent = el.parentElement;
  if (!parent) return false;
  let near = proseParents.get(parent);
  if (near === undefined) proseParents.set(parent, near = Array.from(parent.children).some((child) => child.tagName.toLowerCase() === 'p' && shownProse(child)));
  return near;
}
const shownProseMemo = new WeakMap<Element, boolean>();
const proseParents = new WeakMap<Element, boolean>();

/** Bulma : la variante « petit écran » d'un couple de jumelles (voir le serveur, Frandroid, campagne 1.11.5-r3). */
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

/** `el` ou un ancêtre invisible (pour Readability, par défaut, ou selon `hiddenTest`) ; mémorisé dans `memo`. */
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

function nextOutside(node: Node): Node | null {
  for (let current: Node | null = node; current; current = current.parentNode) {
    if (current.nextSibling) return current.nextSibling;
  }
  return null;
}

interface Budget { left: number }

/** Ce qui se lit entre `a` et `b`, dans l'ordre, ou `null` si quelque chose coupe le corps (voir le serveur, A4-01). */
function readableBetween(a: Element, b: Element, members: Set<Element>, budget: Budget): Node[] | null {
  const found: Node[] = [];
  let node = nextOutside(a);
  while (node && node !== b) {
    if (--budget.left < 0) return null;
    if (node.contains(b)) {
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

/** Un autre bloc du groupe, une image légendée, une citation ou un message intégré : du corps (A4-01). */
function partOfBody(node: Node, members: Set<Element>, budget: Budget): boolean {
  const stack: Node[] = [node];
  while (stack.length) {
    if (--budget.left < 0) return false;
    const current = stack.pop()!;
    if (current.nodeType === Node.TEXT_NODE) {
      if ((current.textContent || '').trim()) return false;
      continue;
    }
    if (current.nodeType !== Node.ELEMENT_NODE) continue;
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

/** Verse un intercalaire dans le corps : le contenu d'un bloc du groupe, sans ses gabarits (voir le serveur). */
function pourGap(node: Node, body: Element, members: Set<Element>, holders: Set<Node>): void {
  if (members.has(node as Element)) {
    body.append(takeChildren(node));
  } else if (holders.has(node)) {
    for (const child of Array.from(node.childNodes)) pourGap(child, body, members, holders);
  } else if (isReadable(node)) {
    body.append(node);
  }
}

export function joinSplitBody(root: Element): void {
  const groups = new Map<string, Element[]>();
  for (const el of Array.from(root.querySelectorAll('[class]'))) {
    const name = (el.getAttribute('class') || '').replace(/\s+/g, ' ').trim();
    if (!name || !POSITIVE_NAME.test(name) || NEGATIVE_NAME.test(name)) continue;
    const group = groups.get(name);
    if (group) group.push(el);
    else groups.set(name, [el]);
  }
  const hidden = new Map<Element, boolean>();
  // Parcours bornés au total (A4-01, voir le serveur).
  const budget: Budget = { left: 8 * root.getElementsByTagName('*').length + 10_000 };
  for (const group of groups.values()) {
    const blocks: Element[] = [];
    for (const el of group) {
      const last = blocks[blocks.length - 1];
      if (!last || !last.contains(el)) blocks.push(el);
    }
    const members = new Set(blocks.filter((block) => !insideHidden(block, hidden)));
    const holders = new Set<Node>();
    for (const member of members) {
      for (let up = member.parentNode; up && up !== root && !holders.has(up); up = up.parentNode) holders.add(up);
    }
    const runs = new Map<Element | null, Element[]>();
    for (const block of blocks) {
      // Sans texte, pas un corps — et la borne du coût (voir le serveur). Ni
      // un bloc que Readability écartera (B-01).
      if (!block.querySelector('p') || !isReadable(block) || insideHidden(block, hidden)) continue;
      const scope = block.closest(SCOPE);
      const run = runs.get(scope);
      if (run) run.push(block);
      else runs.set(scope, [block]);
    }
    for (const run of runs.values()) {
      // Tout ou rien par cadre (R3V-01) ; les intercalaires du corps sont
      // versés avec les blocs, à leur place (A4-01, voir le serveur).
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

// ── Garde de non-perte : la page vérifie Readability (REG-229) ────────
// Copie de la garde de `server/extract.ts`, qui dit pourquoi : Readability
// choisit et nettoie, la page vérifie. Les blocs du conteneur de l'article
// (lu dans la page nettoyée, avant Readability) que le résultat ne lit pas
// sont remis à leur place sur preuve (JSON-LD, description), dans l'en-tête,
// dans un trou du corps, dans la suite de même gabarit, ou après un résultat
// court ; jamais ce qui est masqué, la signature, les commentaires, un panneau
// de réglages, ni ce que le résultat lit déjà. Règles, seuils et bornes
// identiques ; toute modification de l'une va avec l'autre, et avec
// `EXTRACT_VERSION`.
const READABILITY_CHAR_THRESHOLD = 500;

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
function articleContainer(doc: Document): Element | null {
  const root = doc.documentElement;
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
function withItsTitle(doc: Document, container: Element): Element {
  const own = () => container.cloneNode(true) as Element;
  const memo = new Map<Element, boolean>();
  // Le titre que la page se donne (`og:title`, sinon `<title>`) : seul un
  // `<h1>` qui le porte est celui de l'article — pas le logo du site (RC-08).
  const named = ((doc.querySelector('meta[property="og:title"]') as unknown as Element | null)?.getAttribute('content') || doc.title || '');
  const pageTitle = ` ${normalized(named)} `;
  const titles = Array.from(doc.querySelectorAll('h1'))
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
function frameOf(doc: Document, base: string, notes = notesOf(doc, base), products = productNamesOf(doc, base)): Frame | null {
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
function notesOf(doc: Document, base: string): Note[] {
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
function withNotes(article: ExtractedContent, notes: Note[], parse: (html: string) => Element, base: string): ExtractedContent {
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
function productNamesOf(doc: Document, base: string): ProductName[] {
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
function withProductNames(article: ExtractedContent, names: ProductName[], parse: (html: string) => Element, base: string): ExtractedContent {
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
function evidenceOf(doc: Document): string[] {
  const texts: string[] = [];
  for (const script of Array.from(doc.querySelectorAll('script'))) {
    if ((script.getAttribute('type') || '').trim().toLowerCase() !== 'application/ld+json') continue;
    const raw = (script.textContent || '').trim().replace(/^<!\[CDATA\[|\]\]>$/g, '');
    if (!raw || raw.length > EVIDENCE_MAX) continue;
    try { ldTexts(JSON.parse(raw), texts); } catch { /* un JSON-LD illisible ne prouve rien */ }
  }
  for (const meta of Array.from(doc.querySelectorAll('meta'))) {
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
 * lit, c'est du texte (#6, comme `server/extract.ts`).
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

/** Le lien mène-t-il à lui-même, ou à un bloc qui le porte jusqu'à `within` : l'ancre d'un intertitre (voir le serveur, campagne 1.11.5-r3) ? */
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
 * montre (`notShown`, voir le serveur : OpenAI, campagne 1.12.0).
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
    // Lu comme `absolutizeUrls` lit les autres : une image `data:` ou une
    // adresse Cloudinary (`w_400,h_300`) porte des virgules (REG-343).
    const srcset = node.getAttribute('srcset');
    if (srcset) node.setAttribute('srcset', resolveSrcset(srcset, base));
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

/**
 * Verse les blocs remis dans le résultat, chacun à sa place dans l'ordre de
 * la page (RG-03) : avant le premier bloc du résultat qui le suit dans le
 * conteneur, sinon après le dernier qui le précède ; en tête du résultat
 * quand aucun bloc du résultat ne se lit dans le conteneur. Un bloc du
 * résultat qu'on ne retrouve pas dans le conteneur (une date, un texte que
 * Readability a retouché) suit le bloc qui le suit : rien ne s'insère entre
 * eux (la date d'une carte reste sur sa carte, Docker).
 */
/** Marges et écarts entre deux éléments voisins (voir le serveur, relecture M-2). */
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

const MARGIN_RIGHT = /^(?:[\w-]+:)*-?(?:mr|mx|me|pr|px|pe)-/;
const MARGIN_LEFT = /^(?:[\w-]+:)*-?(?:ml|mx|ms|pl|px|ps)-/;
const CHILD_GAP = /^(?:[\w-]+:)*(?:gap|gap-x|space-x|column-gap)-/;
/** Ce qui commence un nombre ou un prix : deux nombres voisins ne font jamais un seul nombre (« $1600 », « $1900 », « 16% off » de The Verge). */
const NUMBER_START = /^[\d$€£¥]/;
const classTokens = (el: Element | null) => (el?.getAttribute('class') || '').split(/\s+/).filter(Boolean);

/** Deux éléments de la page que le lecteur voit séparés (voir le serveur). */
function spacedApart(left: Element, right: Element): boolean {
  if (left.nextSibling !== right) return true;
  return classTokens(left).some((token) => MARGIN_RIGHT.test(token)) || classTokens(right).some((token) => MARGIN_LEFT.test(token))
    || classTokens(left.parentElement).some((token) => CHILD_GAP.test(token))
    || (/\d$/.test((left.textContent || '').trim()) && NUMBER_START.test((right.textContent || '').trim()));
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
 * Les sections de l'article qui suivent le corps lu, sous un intertitre du
 * gabarit de ceux du corps (voir le serveur : « Documentation » et « Gestion
 * détaillée du document » du CERT-FR, campagne 1.11.5-r3).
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
 * Chaque bloc remis à sa place dans l'ordre de la page. Un bloc remis n'entre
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
  // Un élément en ligne remis est entouré d'espaces, sauf entre deux remis
  // voisins dans la page sans marge ni écart (voir le serveur, campagne 1.11.5-r3).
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
// Copie de la règle du serveur (`server/extract.ts`).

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
/** Les entités HTML d'un texte, lues (voir le serveur : Numerama, campagne 1.12.0-r2). */
function decodedEntities(text: string, parse: (html: string) => Element): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/gi, (entity) => parse(entity).textContent || entity);
}

function withoutLoss(pass: Pass, parse: (html: string) => Element, base: string): ExtractedContent {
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
  // Une section que le résultat porte déjà toute, telle quelle, est une
  // copie de mise en page : elle ne revient pas (voir le serveur, 1.12.0-r2).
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
    // Un bloc d'une section qui suit le corps revient entier, sauf s'il est
    // déjà à sa place (voir le serveur : CERT-FR, campagne 1.12.0).
    if (sections.has(i) && (copiedSections.has(sectionOf.get(i)!) || writtenTwice.has(sectionOf.get(i)!))) continue;
    if (sections.has(i) && !located.has(i)) { wanted.push(i); whole.add(i); continue; }
    // Un intertitre du corps lu (dans le trou) que le résultat n'a pas à sa
    // place, ni nulle part tel quel, revient entier (voir le serveur :
    // Tailscale, campagne 1.12.0-r2).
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
  // Un intertitre d'en-tête qui ne titre que des liens absents ne revient pas (voir le serveur :
  // Smashing Magazine, campagne 1.12.0-r2) ; un chapeau, qui porte une phrase, reste.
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
// Copie de la règle du serveur (`server/extract.ts`) ; toute modification de
// l'une va avec l'autre, et avec `EXTRACT_VERSION`.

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

/**
 * Les ancres de la page restent dans la page quand leur cible y est, sinon
 * elles mènent à la source (voir le serveur : JFrog Research, Home Assistant,
 * campagne 1.12.0-r2).
 */
function keepAnchorsInPage(root: Element, base: string): boolean {
  let page: URL;
  try {
    page = new URL(base);
  } catch {
    return false;
  }
  const links = Array.from(root.querySelectorAll('a[href*="#"]'));
  if (!links.length) return false;
  const ids = new Set<string>();
  for (const el of Array.from(root.querySelectorAll('[id], a[name]'))) {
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

/** Le résultat sans ses doublons (`withoutRepeats`), ancres internes gardées dans la page ; ce dernier tri ne fait jamais échouer une extraction. */
function onceEach(article: ExtractedContent, base: string): ExtractedContent {
  try {
    return withFragments((parse) => {
      const root = parse(article.content);
      const repeated = withoutRepeats(root, base);
      const noticed = dropAdNotices(root);
      if (!keepAnchorsInPage(root, base) && !repeated && !noticed) return article;
      return { ...article, content: root.innerHTML, length: (root.textContent || '').length };
    });
  } catch {
    return article;
  }
}

/** `withoutRepeats` sur un HTML donné (tests de ses règles), comme `withoutRepeatsForTests` du serveur. */
export function withoutRepeatsForTests(html: string, base = 'https://example.com/a', stats?: RepeatStats): string {
  return withFragments((parse) => {
    const root = parse(html);
    return withoutRepeats(root, base, stats) ? root.innerHTML : html;
  });
}

async function extractOnce(url: string): Promise<ExtractedContent> {
  const { backendToken } = useAuthStore.getState();

  // Le serveur fait autorité quand il répond : il extrait une fois pour toute
  // l'instance et, quand Redis est là, partage le résultat entre appareils et
  // entre comptes. L'extraction locale ci-dessous n'est qu'un filet pour les
  // cas où le serveur n'a PAS PU ESSAYER : route absente (serveur plus
  // ancien, 404, ou toute réponse inattendue), FriRSS injoignable ou muet
  // (erreur réseau, délai du client), page que le serveur n'a pas pu joindre
  // (502 sans statut d'amont ni `crashed`, 504 sans `timedOut`, 503 de son
  // résolveur).
  //
  // Quand le serveur a eu le HTML et l'a refusé, le repli relirait la même
  // page dans l'onglet, analyse comprise, sur le fil principal — décision de
  // la vérification 1.9.0 (N-2) : pas de repli. Ni sur un 415 (la cible n'est
  // pas une page) ou un 413 (plus de 2 Mo, le plafond du repli aussi) ; ni
  // sur un 422, `tooComplex` (page piégée, M-01) ou non (rien de lisible) ;
  // ni sur un 504 portant `timedOut` (l'analyse a dépassé son délai) ; ni sur
  // un 503 portant `busy` (file d'analyse pleine : 14 s de gel mesurées quand
  // l'onglet prenait le relais). Ni sur un 502 portant `upstreamStatus` (le
  // site a refusé la page, il la refuserait au proxy) ou `crashed` (le worker
  // d'analyse est mort sans répondre : passager, comme `busy`).
  //
  // Ce repli ne couvre PAS l'absence de Redis : sans cache, la route extrait
  // quand même et répond 200 — elle ne garde simplement rien, et le prochain
  // appareil repaiera l'extraction.
  //
  // Le HTML rendu par la route est BRUT, délibérément : `createDOMPurify` sur
  // `linkedom` ne filtre rien (pas de `NodeFilter`, donc DOMPurify bascule sans
  // bruit en mode « environnement non supporté » et rend l'entrée telle
  // quelle). C'est donc ICI qu'il est assaini, avant d'être rendu à l'appelant
  // et donc avant d'être archivé dans IndexedDB (`putExtract`) : sauter cette
  // étape publie une XSS stockée, atteignable depuis n'importe quel flux dont
  // la page d'origine porte un `onclick` ou un `onerror`.
  const auth: Record<string, string> = backendToken ? { Authorization: `Bearer ${backendToken}` } : {};

  // Une tentative, bornée : le contenu quand la route répond utilement, le
  // marqueur `RATE_LIMITED` sur un 429, `null` dans tous les autres cas (repli).
  const RATE_LIMITED = Symbol('rate-limited');
  const askServer = () => withTimeout(SERVER_EXTRACT_TIMEOUT_MS, async (signal) => {
    const served = await fetch(`/api/extract?url=${encodeURIComponent(url)}`, { headers: auth, signal });
    if (served.status === 429) return { limited: RATE_LIMITED, wait: retryAfterMs(served.headers) } as const;
    // 415 : le serveur a lu la cible, ce n'est pas une page. 413 : elle
    // dépasse 2 Mo, le plafond du repli aussi. Le repli relirait la même
    // réponse pour échouer — en entier, avant la 1.8.0.
    if (served.status === 415) throw new NotAPageError();
    if (served.status === 413) throw new PageTooLargeError();
    // 502 portant `upstreamStatus` : le serveur a joint le site, qui a
    // refusé la page. Le repli irait se faire refuser de même. Un 502 sans
    // lui (site injoignable depuis le serveur) garde le repli.
    // 422 portant `tooComplex` : page piégée, refusée par le serveur (M-01).
    // Un 422 sans lui : le serveur n'y a rien trouvé de lisible. Ni l'un ni
    // l'autre ne se replient (N-2) — l'onglet relirait le même HTML —, et les
    // deux sont retenus pour la session.
    if (served.status === 422) {
      const body = (await served.json().catch(() => null)) as { tooComplex?: unknown } | null;
      if (body?.tooComplex === true) throw new PageTooComplexError();
      throw new NoContentError();
    }
    // 503 portant `busy` : file d'analyse du serveur pleine (N-2). Passager,
    // pas retenu, sans repli. Un 503 sans lui (résolveur du serveur muet)
    // garde le repli : le serveur n'a pas essayé.
    if (served.status === 503) {
      const body = (await served.json().catch(() => null)) as { busy?: unknown } | null;
      if (body?.busy === true) throw new ExtractorBusyError();
      return null;
    }
    // 504 portant `timedOut` : l'analyse du serveur a dépassé son délai.
    // Pas de repli (l'onglet paierait la même analyse), pas de mémoire non
    // plus : un serveur chargé peut le dépasser sur une page ordinaire. Un
    // 504 sans lui (site trop lent pour le serveur) garde le repli.
    if (served.status === 504) {
      const body = (await served.json().catch(() => null)) as { timedOut?: unknown } | null;
      if (body?.timedOut === true) throw new ExtractTimeoutError();
      return null;
    }
    // 502 portant `crashed` : le worker d'analyse du serveur est mort sans
    // répondre. Passager, comme `busy` : pas retenu, sans repli — l'onglet
    // referait l'analyse sans borne de durée. Un 502 sans aucun des deux
    // drapeaux (site injoignable depuis le serveur) garde le repli.
    if (served.status === 502) {
      const body = (await served.json().catch(() => null)) as { upstreamStatus?: unknown; crashed?: unknown } | null;
      if (typeof body?.upstreamStatus === 'number') throw new UpstreamRefusedError(body.upstreamStatus);
      if (body?.crashed === true) throw new ExtractorCrashedError();
      return null;
    }
    if (!served.ok) return null;
    // Une page au lieu de nos données : la connexion d'un portail d'accès. Le
    // repli recevrait la même, et la lisait comme la page de l'article : elle
    // s'affichait à sa place, gardée ensuite pour le hors ligne.
    const body = await served.text();
    if (isHtmlPage(body)) throw new PortalPageError();
    const data = JSON.parse(body) as Partial<ExtractedContent>;
    // Champ par champ, exactement comme le chemin local plus bas. Un
    // `{ ...data }` recopierait dans IndexedDB (`putExtract`) toute clé que
    // la route viendrait à ajouter, et laisserait passer un `title` absent —
    // `ExtractRecord extends ExtractedContent` ne vaudrait alors que ce que
    // vaut le JSON reçu.
    if (data && typeof data.content === 'string' && data.content) {
      // La langue finit dans un attribut du DOM : revérifiée ici, la clé
      // absente quand elle ne passe pas.
      const lang = languageTag(data.lang);
      return {
        title: data.title || '',
        content: sanitizeExtracted(data.content),
        excerpt: data.excerpt || '',
        byline: data.byline || '',
        siteName: data.siteName || '',
        length: data.length || 0,
        ...(lang ? { lang } : {}),
      };
    }
    return null;
  });

  // Le drapeau est posé dès le PREMIER 429 et il survit à l'échec de la
  // seconde tentative : sans cela, une seconde tentative qui LÈVE — abandon au
  // bout de `SERVER_EXTRACT_TIMEOUT_MS`, panne réseau — était avalée par le
  // `catch` du repli, et `/api/proxy` recevait la requête que ce chemin existe
  // justement pour éviter. Seule une seconde réponse qui n'est PLUS un 429 le
  // lève : le seau a laissé passer, le navigateur peut retenter sa chance.
  let rateLimited = false;
  try {
    let served = await askServer();
    if (served && 'limited' in served) {
      rateLimited = true;
      // Cadence dépassée : on attend ce que le backend demande, une fois,
      // plutôt que de laisser tomber l'article — voir `RATE_LIMIT_MAX_WAIT_MS`.
      // Sans délai exploitable (`retryAfterMs` rend alors `null`), il n'y a
      // rien à attendre : l'article est abandonné pour ce passage.
      if (served.wait != null) {
        const wait = served.wait;
        await new Promise((resolve) => setTimeout(resolve, wait));
        served = await askServer();
        rateLimited = !!(served && 'limited' in served);
      }
    }
    if (served && !('limited' in served)) return served;
  } catch (err) {
    if (err instanceof NotAPageError || err instanceof PageTooLargeError || err instanceof UpstreamRefusedError || err instanceof PageTooComplexError
      || err instanceof ExtractTimeoutError || err instanceof ExtractorBusyError || err instanceof ExtractorCrashedError
      || err instanceof NoContentError || err instanceof PortalPageError) throw err;
    /* repli */
  }

  // Le seau est partagé avec `/api/proxy` : y aller après un 429 est un échec
  // certain, doublé d'un jeton gaspillé.
  if (rateLimited) throw new RateLimitedError();

  // Fetch through the same-origin backend proxy (avoids CORS; the target is
  // passed in a header, auth via the FriRSS JWT).
  //
  // Borné lui aussi (`FALLBACK_EXTRACT_TIMEOUT_MS`) : un backend coincé coince
  // cette route-ci exactement comme la précédente, et ne minuter que la
  // première ne faisait que déplacer le blocage d'une ligne.
  const html = await withTimeout(FALLBACK_EXTRACT_TIMEOUT_MS, async (signal) => {
    const response = await fetch(proxyReadUrl(), {
      headers: {
        'X-Proxy-Target': url,
        'X-Proxy-Accept': 'text/html',
        ...auth,
      },
      signal,
    });
    if (!response.ok) throw new FallbackHttpError(response.status);
    // Ici une page est attendue : seule la marque de FriRSS la départage.
    if (cameFromOutside(response)) throw new PortalPageError();
    // Le corps est lu SOUS le signal : sans cela le minuteur retomberait à
    // l'arrivée des en-têtes, et une page distillée octet par octet tiendrait
    // encore la file.
    return await readPageText(response, FALLBACK_MAX_HTML_BYTES);
  });

  // Page piégée : refusée sur son texte, avant toute analyse — les seuils du
  // serveur (`EXTRACT_MAX_DEPTH`, `EXTRACT_MAX_ELEMENTS`, `server/extract.ts`).
  // Readability coûte le cube de la profondeur : sans cette borne, une page
  // que le serveur n'a pas pu refuser (route absente, serveur injoignable)
  // gelait l'onglet (relecture 1.9.0). Retenue pour la session. Cette borne
  // est de FORME, pas de durée : une page lente sous les seuils coûte encore
  // son analyse à l'onglet — d'où l'absence de repli sur les refus du
  // serveur (N-2).
  if (markupTooComplex(html, FALLBACK_MARKUP_LIMITS)) throw new PageTooComplexError();

  // Parse into a DOM document that Readability can work with. Rendre les URLs
  // absolues AVANT Readability, qui résout sinon contre `doc.baseURI` —
  // l'origine de FriRSS pour un document de `DOMParser`. Un `<base>` injecté
  // ici ne sert à rien : la CSP (`base-uri 'self'`) le refuse, et l'échec
  // n'apparaît que dans la console. Voir `absolutizeUrls`.
  const article = extractFromPage(url, html);
  return { ...article, content: sanitizeExtracted(article.content) };
}

/**
 * L'extraction d'une page déjà lue, garde de non-perte comprise (`guard`,
 * vrai par défaut ; faux pour les tests qui vérifient qu'elle ne change rien).
 * Le contenu rendu n'est PAS assaini : `extractOnce` le fait.
 */
export function extractFromPage(url: string, html: string, guard = true): ExtractedContent {
  const strict = pagePass(url, html, { frame: guard });
  if (!strict) throw new NoContentError();
  // La garde de non-perte (REG-229, voir le serveur). Elle ne fait jamais
  // échouer une extraction (voir le serveur).
  let article: ExtractedContent;
  try {
    article = withFragments((parse) => {
      const noted = withNotes(withoutLoss(strict, parse, url), strict.frame?.notes ?? [], parse, url);
      return withProductNames(noted, strict.frame?.products ?? [], parse, url);
    });
  } catch {
    article = strict.article;
  } finally {
    // La copie du conteneur est vidée : une `<video>` la retiendrait en mémoire (`parsedDocument.ts`).
    strict.frame?.root.replaceChildren();
  }
  // Puis ses doublons qui se suivent (REG-225, REG-226).
  return onceEach(article, url);
}

/** Une passe d'extraction, et ce qu'elle a mesuré de la page avant Readability (voir le serveur). */
interface Pass { article: ExtractedContent; textContent: string; frame: Frame | null }

interface PassOptions {
  /** Mesurer le conteneur de l'article (`frameOf`), avant Readability. */
  frame?: boolean;
}

function pagePass(url: string, html: string, options: PassOptions): Pass | null {
  const load = () => {
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    // Images et médias paresseux d'abord : leurs adresses `data-src` relatives
    // sont ensuite résolues avec les autres (A1).
    resolveLazyImages(parsed.documentElement);
    gradesAsText(parsed.documentElement);
    // Les contrôles posés dans du code deviennent texte (REG-219).
    keepCodeControlsAsText(parsed.documentElement);
    // Un mot de la phrase écrit dans un bouton se lit.
    keepProseButtons(parsed.documentElement);
    // Les adresses e-mail protégées par Cloudflare se lisent en clair.
    decodeProtectedEmails(parsed.documentElement);
    // Le texte d’un intertitre écrit dans son ancre `aria-hidden` se lit (campagne 1.12.0).
    showHeadingAnchors(parsed.documentElement);
    dropUnshownTexts(parsed.documentElement);
    absolutizeUrls(parsed, url);
    return parsed;
  };
  const clean = (parsed: Document) => {
    // Les blocs étrangers à l'article sortent avant toute passe (M-04).
    stripBoilerplate(parsed.documentElement);
    // Puis le corps réparti en blocs cousins est réuni (troisième round).
    joinSplitBody(parsed.documentElement);
    keepNoteCalls(parsed.documentElement);
    return parsed;
  };

  // Extract readable content. Chaque document est vidé ensuite : Chrome le
  // garderait sinon en mémoire s'il porte une vidéo (`parsedDocument.ts`).
  let result: ReturnType<Readability['parse']>;
  const page = load();
  // Avant le nettoyage, qui retire un `<footer class="footnotes">`.
  const notes = options.frame ? notesOf(page, url) : [];
  const products = options.frame ? productNamesOf(page, url) : [];
  const doc = clean(page);
  let mainLength: number | null = null;
  let frame: Frame | null = null;
  try {
    // Mesurés AVANT Readability, qui modifie le document qu'il lit.
    mainLength = mainContainerTextLength(doc);
    frame = options.frame ? frameOf(doc, url, notes, products) : null;
    // 500, la valeur par défaut de Readability et celle de la route serveur
    // (`READABILITY_CHAR_THRESHOLD`, `server/extract.ts`, qui dit pourquoi) :
    // à 50, une courte section restée après la première passe passait pour
    // l'article entier (L-04).
    result = new ArticleReader(doc, { charThreshold: READABILITY_CHAR_THRESHOLD }).parse();
  } finally {
    releaseDocument(doc);
  }

  // A4-02 : une liste n'est pas un article. Si Readability n'a gardé qu'elle,
  // le conteneur principal est relu sans elle, puis elle y est remise à sa
  // place (voir le serveur).
  const list = result?.content ? onlyAList(result.content) : null;
  if (result && list) {
    const retry = clean(load());
    try {
      const around = keepOnlyMainContainer(retry) ? aroundTheList(retry, list) : null;
      if (around) result = { ...result, ...around };
    } finally {
      releaseDocument(retry);
    }
  }

  // A-1 : même seconde passe que la route serveur (`server/extract.ts`, qui
  // dit pourquoi) quand Readability n'a gardé qu'un fragment du conteneur que
  // la page désigne elle-même. Seul le corps est repris ; titre, auteur et
  // chapeau restent ceux de la passe normale.
  if (result?.content && mainLength != null && keptTooLittle(result.textContent || '', mainLength)) {
    const retry = clean(load());
    try {
      if (keepOnlyMainContainer(retry)) {
        const again = new ArticleReader(retry, MAIN_CONTAINER_OPTIONS).parse();
        if (again?.content && recoveredMore(again.textContent || '', result.textContent || '')) {
          result = { ...result, content: again.content, length: again.length, textContent: again.textContent };
        }
      }
    } finally {
      releaseDocument(retry);
    }
  }

  if (!result || !result.content) {
    frame?.root.replaceChildren();
    return null;
  }

  // Les voiles de consentement sortent ici, après toutes les passes (V2-02).
  const unveiled = withoutVeils(result.content, result.length || 0, result.textContent || '');
  // La langue de la page, comme le serveur : bien formée, ou pas de clé.
  const lang = languageTag(result.lang);
  return {
    article: {
      title: result.title || '',
      content: unveiled.content,
      excerpt: result.excerpt || '',
      byline: result.byline || '',
      siteName: result.siteName || '',
      length: unveiled.length,
      ...(lang ? { lang } : {}),
    },
    textContent: unveiled.textContent,
    frame,
  };
}

/**
 * `run` reçoit de quoi relire un HTML dans un document neuf (son `<body>`) ;
 * chacun de ces documents est vidé à la fin (`parsedDocument.ts`).
 */
function withFragments<T>(run: (parse: (html: string) => Element) => T): T {
  const docs: Document[] = [];
  try {
    return run((html) => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      docs.push(doc);
      return doc.body;
    });
  } finally {
    for (const doc of docs) releaseDocument(doc);
  }
}

/**
 * La garde appliquée à des morceaux donnés (tests de ses règles, sans
 * dépendre du choix de Readability), comme `guardForTests` du serveur.
 */
export function guardForTests(input: { page: string; result: string; title?: string; base?: string }): { content: string } {
  const base = input.base ?? 'https://example.com/a';
  return withFragments((parse) => {
    const page = new DOMParser().parseFromString(input.page, 'text/html');
    let frame: Frame | null = null;
    try {
      resolveLazyImages(page.documentElement);
      gradesAsText(page.documentElement);
      keepCodeControlsAsText(page.documentElement);
      keepProseButtons(page.documentElement);
      decodeProtectedEmails(page.documentElement);
      showHeadingAnchors(page.documentElement);
      dropUnshownTexts(page.documentElement);
      stripBoilerplate(page.documentElement);
      joinSplitBody(page.documentElement);
      frame = frameOf(page, base);
      const root = parse(input.result);
      const pass: Pass = {
        article: { title: input.title ?? '', content: input.result, excerpt: '', byline: '', siteName: '', length: (root.textContent || '').length },
        textContent: root.textContent || '',
        frame,
      };
      const noted = withNotes(withoutLoss(pass, parse, base), pass.frame?.notes ?? [], parse, base);
      return { content: withProductNames(noted, pass.frame?.products ?? [], parse, base).content };
    } finally {
      frame?.root.replaceChildren();
      releaseDocument(page);
    }
  });
}
