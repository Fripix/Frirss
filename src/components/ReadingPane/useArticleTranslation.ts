import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { requestAiTranslation, type AiTranslationResult } from '../../api/backend';
import { useAuthStore } from '../../stores/authStore';
import { segmentArticle, batchSegments, strikeToDel, type Segmented } from '../../lib/articleSegments';
import { aiErrorMessage, isAiDeadline, isAiMalformed, isUpstreamCut } from '../../lib/aiErrorKey';
import type { AiRouting } from '../../lib/aiRouting';
import type { AiLanguage } from '../../lib/aiLanguages';
import { rememberShown, forgetShown, recallShown } from '../../lib/aiShownTranslations';
import { sanitizeHtml, sanitizeTranslation } from '../../utils/sanitizeHtml';
import { releaseDocument } from '../../lib/parsedDocument';
import { sharedTranslationRequest, articleBatchKey } from './aiPending';

export interface ArticleTranslationInput {
  articleId: string | null;
  /** Titre affiché (texte brut) : segment 0. */
  title: string;
  /** Corps affiché AVANT la chaîne d'affichage (`displayedHtml`) : le HTML
   *  traduit repasse par `buildArticleBody` comme l'original. */
  bodyHtml: string;
  targetLang: AiLanguage;
  /** Les étages de routage, lus au moment de la demande (`aiRouting(…, { op: 'translate' })`). */
  routing: () => AiRouting;
  /** IA utilisable et en ligne : sinon `translate` ne fait rien. */
  enabled: boolean;
}

export type ArticleTranslationState = 'idle' | 'loading' | 'done' | 'error' | 'same';
export interface TranslateChoice { lang?: AiLanguage; providerId?: number }
export interface TranslateOptions {
  /** Demande partie seule (traduction automatique du flux ou de la catégorie) :
   *  un `same` n'affiche rien ; une erreur, si (une bascule payante doit se voir). */
  automatic?: boolean;
  /** « Retraduire » : jamais la traduction tenue, chaque lot part avec
   *  `regenerate` (le serveur ignore son cache et le remplace), dans une
   *  demande partagée à part (`articleBatchKey`). */
  regenerate?: boolean;
  /** Rejeu d'une traduction mémorisée (`aiShownTranslations`) : chaque lot ne
   *  lit que le cache serveur, jamais coupé en deux, jamais de notice — toute
   *  erreur, comme un `same`, laisse l'article en source et efface la mémoire. */
  cacheOnly?: boolean;
}

export interface ArticleTranslation {
  state: ArticleTranslationState;
  /** Corps traduit (à passer par `buildArticleBody`), `null` tant qu'il n'est pas entier. */
  html: string | null;
  /** Titre traduit, en texte brut. */
  title: string | null;
  /** Lots terminés sur le total, pendant l'attente seulement. */
  progress: { done: number; total: number } | null;
  /** Des segments trop lourds pour toute requête sont restés dans la source. */
  partial: boolean;
  /** Avec `partial` : lots traduits sur ceux qu'il aurait fallu (un par segment écarté). */
  partialOf: { translated: number; total: number } | null;
  /** Langue de la traduction affichée, ou celle déjà présente (`same`). */
  lang: AiLanguage | null;
  providerId?: number;
  providerName?: string;
  fellBackFrom?: string;
  error: string | null;
  /** Avec `error` : le fournisseur que le serveur dit avoir échoué ou refusé
   *  (502 `ai_failed`, 422 `ai_refused`), pour « Réessayer avec… ». */
  errorProvider?: number;
  /** Avec `error` : la langue demandée qui a échoué. « Réessayer avec… » la
   *  rejoue telle quelle — la traduction tenue peut être dans une autre. */
  errorLang?: AiLanguage;
  /** Faux quand le corps n'a aucun segment à traduire (« Rien à traduire dans cet article. »). */
  canTranslate: boolean;
  /** L'état affiché vient d'une demande automatique : un `same` ne se dit pas. */
  automatic: boolean;
  translate: (choice?: TranslateChoice, options?: TranslateOptions) => void;
  showSource: () => void;
  showing: 'source' | 'translation';
}

interface Snapshot {
  key: string;
  state: ArticleTranslationState;
  html: string | null;
  title: string | null;
  progress: { done: number; total: number } | null;
  partialOf: { translated: number; total: number } | null;
  lang: AiLanguage | null;
  providerId?: number;
  providerName?: string;
  fellBackFrom?: string;
  error: string | null;
  errorProvider?: number;
  errorLang?: AiLanguage;
  automatic: boolean;
  showing: 'source' | 'translation';
}

/** Identifiant du compte pour la mémoire par appareil, ou `null` sans compte. */
const accountKey = (): string | null => {
  const id = useAuthStore.getState().backendUser?.id;
  return id === undefined || id === null ? null : String(id);
};

const idle = (key: string): Snapshot => ({
  key, state: 'idle', html: null, title: null, progress: null, partialOf: null, lang: null, error: null, automatic: false, showing: 'source',
});

/** Une moitié de lot rejoué n'est plus attendue par personne : la suite ne part pas. */
class Abandoned extends Error {}

/**
 * Les deux moitiés d'un lot rejoué, recollées en une réponse du lot entier.
 * Une moitié déjà dans la langue (`same`) rend des chaînes vides : ses
 * segments restent ceux d'origine (`apply`). Fournisseur : celui de la
 * dernière moitié, comme pour les lots.
 */
function joinHalves(a: AiTranslationResult, aSize: number, b: AiTranslationResult, bSize: number): AiTranslationResult {
  if (a.same && b.same) return { ...b, segments: [] };
  const part = (r: AiTranslationResult, size: number) => (r.same ? new Array<string>(size).fill('') : r.segments);
  return {
    ...b, same: false, lang: b.lang ?? a.lang, fromCache: a.fromCache && b.fromCache,
    fellBackFrom: a.fellBackFrom ?? b.fellBackFrom,
    segments: [...part(a, aSize), ...part(b, bSize)],
  };
}

/** Durée d'une requête de lot, posée sur son erreur : `isUpstreamCut` en a besoin. */
const elapsedOf = (err: unknown): number | undefined => (err as { elapsedMs?: number } | null)?.elapsedMs;

/**
 * Le lot vaut d'être rejoué coupé en deux : le serveur l'a coupé faute de
 * temps (`detail: 'deadline'`), un reverse proxy en amont a coupé la requête
 * (`isUpstreamCut`), ou le fournisseur a rendu une réponse inexploitable
 * (`detail: 'segments'` : un Ollama au contexte trop court tronque un gros lot).
 */
function worthSplitting(err: unknown): boolean {
  const resp = axios.isAxiosError(err) ? err.response : undefined;
  const data = resp?.data as Parameters<typeof isAiDeadline>[1];
  return isAiDeadline(resp?.status, data) || isAiMalformed(resp?.status, data)
    || (axios.isAxiosError(err) && isUpstreamCut(resp?.status, resp?.data, elapsedOf(err) ?? 0));
}

/** Rejeu sans entrée de cache pour ce lot : 404 `not_cached`. */
function isNotCached(err: unknown): boolean {
  const resp = axios.isAxiosError(err) ? err.response : undefined;
  return resp?.status === 404 && (resp.data as { error?: string } | undefined)?.error === 'not_cached';
}

const HAS_LETTER = /\p{L}/u;
const hasLetter = (html: string) => HAS_LETTER.test(html.replace(/<[^<>]*>/g, ''));

const RAW_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template']);
const isAsciiLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isEntityChar = (c: number) => isAsciiLetter(c) || (c >= 48 && c <= 57) || c === 35; // lettre, chiffre, #
/** Plus longue entité nommée HTML (`&CounterClockwiseContourIntegral;`, 33). */
const MAX_ENTITY = 34;

/**
 * Estimation SANS analyse DOM : le corps porte-t-il du texte lisible ? Elle
 * tourne à chaque article ouvert, IA ou pas ; le vrai découpage n'a lieu qu'à
 * la demande (`translate`).
 *
 * Un seul passage, l'index ne recule jamais : aucune expression régulière sur
 * le corps entier. Celles d'avant étaient quadratiques sur du HTML malformé
 * (chaque `<` sans `>` relançait un balayage jusqu'à la fin : 100 Ko de `<`
 * prenaient 5 s) — et ce HTML vient des flux, donc de n'importe qui.
 *
 * - Une balise (`<` suivi d'une lettre, `/`, `!` ou `?`) est sautée jusqu'à
 *   son `>` ; sans `>`, tout le reste est dans la balise : pas de texte. Un
 *   `<` suivi d'autre chose est du texte, comme pour le navigateur.
 * - Le contenu de `script`, `style`, `noscript`, `template` est sauté jusqu'à
 *   sa balise fermante ; un commentaire jusqu'à `-->`.
 * - Une entité (`&nbsp;`, `&#233;`) ne compte pas comme lettre.
 * - Première lettre (`\p{L}`) dans le texte : vrai.
 *
 * Si le découpage ne trouve finalement rien (texte seulement dans un `<pre>`,
 * par exemple), `canTranslate` repasse à faux pour ce corps.
 */
export function hasReadableText(html: string): boolean {
  const n = html.length;
  // Balise fermante `</name` (casse indifférente) à partir de `from`, ou -1.
  // Pas de `toLowerCase()` du corps : certaines lettres changent de longueur
  // en minuscules (« İ »), et les index ne correspondraient plus.
  const closingTag = (name: string, from: number) => {
    let at = html.indexOf('</', from);
    while (at !== -1 && html.slice(at + 2, at + 2 + name.length).toLowerCase() !== name) at = html.indexOf('</', at + 2);
    return at;
  };
  let i = 0;
  while (i < n) {
    const c = html.charCodeAt(i);
    if (c === 60 /* < */) {
      const next = html.charCodeAt(i + 1);
      if (isAsciiLetter(next) || next === 47 /* / */ || next === 33 /* ! */ || next === 63 /* ? */) {
        if (html.startsWith('<!--', i)) {
          const close = html.indexOf('-->', i + 4);
          if (close === -1) return false;
          i = close + 3;
          continue;
        }
        const end = html.indexOf('>', i + 1);
        if (end === -1) return false;
        let nameEnd = i + 1;
        while (nameEnd < end && isAsciiLetter(html.charCodeAt(nameEnd))) nameEnd++;
        const name = html.slice(i + 1, nameEnd).toLowerCase();
        i = end + 1;
        if (RAW_TEXT_TAGS.has(name) && html.charCodeAt(end - 1) !== 47 /* / */) {
          const close = closingTag(name, i);
          if (close === -1) return false;
          const closeEnd = html.indexOf('>', close);
          if (closeEnd === -1) return false;
          i = closeEnd + 1;
        }
        continue;
      }
      i++;
      continue;
    }
    if (c === 38 /* & */) {
      let j = i + 1;
      const limit = Math.min(n, i + MAX_ENTITY);
      while (j < limit && isEntityChar(html.charCodeAt(j))) j++;
      if (j > i + 1 && html.charCodeAt(j) === 59 /* ; */) {
        i = j + 1;
        continue;
      }
      i++;
      continue;
    }
    if (c < 128) {
      if (isAsciiLetter(c)) return true;
      i++;
      continue;
    }
    const cp = html.codePointAt(i) ?? c;
    if (HAS_LETTER.test(String.fromCodePoint(cp))) return true;
    i += cp > 0xffff ? 2 : 1;
  }
  return false;
}

/** FNV-1a 32 bits : lie une traduction au corps qu'elle a traduit. */
function hashOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

const WRITTEN_TAG = /<\/?([a-z][a-z0-9-]*)(?=[\s/>])/gi;
/**
 * Les balises que le texte d'origine CITE (« Styling <audio> and <video> ») :
 * du texte, dans la traduction aussi. Lues comme du HTML, elles disparaissaient.
 */
function keepWrittenTags(html: string, source: string): string {
  const written = new Set(Array.from(source.matchAll(WRITTEN_TAG), (m) => m[1].toLowerCase()));
  if (!written.size) return html;
  return html.replace(WRITTEN_TAG, (tag, name: string) => (written.has(name.toLowerCase()) ? `&lt;${tag.slice(1)}` : tag));
}

/** Le modèle peut rendre du balisage ou des entités (les segments voyagent en
 *  HTML) : le titre et le résumé traduits s'affichent en texte. */
export function plainText(html: string, source = ''): string {
  const doc = new DOMParser().parseFromString(sanitizeHtml(keepWrittenTags(html, source)), 'text/html');
  try {
    return doc.body.textContent?.trim() ?? '';
  } finally {
    releaseDocument(doc); // voir `parsedDocument.ts`
  }
}

interface Prepared {
  segmented: Segmented;
  /** Ce qui part au fournisseur : le titre tel quel, chaque bloc passé au sanitiseur,
   *  le tout avec `<s>` réécrit en `<del>` (jamais de `</s>` vers le modèle). */
  send: string[];
  /** Indices (dans `send`) groupés par lot. */
  batches: number[][];
  /** Segments écartés parce qu'aucune requête ne peut les porter (> 200 Ko à eux seuls). */
  skipped: number;
  /** Au moins un segment du corps part. */
  hasBody: boolean;
}

/** Coûteux (DOMParser, DOMPurify par bloc) : seulement dans `translate()`. */
function prepare(title: string, bodyHtml: string): Prepared {
  const segmented = segmentArticle(title, bodyHtml);
  const send = segmented.segments.map((s, i) => strikeToDel(i === 0 ? s : sanitizeHtml(s)));
  // Un segment vide ou sans lettre ne part pas (un titre vide, un bloc que le
  // sanitiseur a vidé) : le fournisseur pourrait l'omettre et invalider le lot.
  const candidates = send.map((_, i) => i).filter((i) => (i === 0 ? HAS_LETTER.test(send[0]) : hasLetter(send[i])));
  const batches = batchSegments(candidates.map((i) => send[i])).map((b) => b.map((j) => candidates[j]));
  const sent = batches.reduce((n, b) => n + b.length, 0);
  return {
    segmented, send, batches,
    skipped: candidates.length - sent,
    hasBody: batches.some((b) => b.some((i) => i > 0)),
  };
}

/**
 * Traduction de l'article affiché (spec §17.1, §17.3).
 *
 * - Le corps est découpé en segments (`segmentArticle`, titre = segment 0),
 *   groupés en lots d'environ 1 200 mots et 120 segments au plus
 *   (`batchSegments`) ; les lots partent
 *   **en série**, une requête par lot. `progress` sert la notice ; le numéro
 *   de lot ne part pas au serveur.
 * - Un lot que le serveur a coupé faute de temps (502 `detail: 'deadline'`)
 *   et qui porte plus d'un segment est **rejoué une fois, coupé en deux**,
 *   moitiés en série, **dans la même demande partagée que le lot** : revenir
 *   sur l'article pendant une moitié s'y rattache au lieu de renvoyer le lot
 *   entier. La seconde moitié ne part que si un appelant attend encore
 *   (`wanted`). Une coupure par un reverse proxy en amont (`isUpstreamCut` :
 *   après au moins 30 s, 502/504 sans notre corps ou plus de réponse) est traitée de
 *   même ; une moitié — ou un lot d'un seul segment — coupée ainsi affiche
 *   `ai.errors.proxyTimeout`, qui dit quoi régler. Une réponse inexploitable
 *   (502 `detail: 'segments'`, que le serveur ne fait plus passer au
 *   fournisseur suivant) est traitée de même ; une moitié — ou un lot d'un
 *   seul segment — inexploitable affiche `ai.errors.segments`. Une moitié qui
 *   échoue à son tour échoue comme n'importe quel lot. `progress` garde le
 *   compte des lots d'origine. Un lot réussi ne repart jamais.
 * - Tant qu'un lot manque, rien n'est remplacé : une erreur à n'importe quel
 *   lot donne `error` sans corps traduit — ou, quand une traduction était déjà
 *   tenue (autre langue, autre fournisseur), la garde (`done`) et y ajoute
 *   `error` ; `same` au premier lot donne `same`
 *   (le texte est déjà dans la langue) sans autre requête.
 * - La traduction est liée au hash du titre et du corps : quand l'un change
 *   (extraction arrivée, « Article complet » basculé) ou que l'article change,
 *   l'état revient à `idle` et l'affichage à la source ; les lots encore en vol
 *   sont ignorés et la boucle s'arrête. Elle s'arrête aussi, sans rien écrire,
 *   quand le volet se démonte et quand le compte change (déconnexion).
 * - Chaque lot en vol est partagé (`sharedTranslationRequest`) : revenir sur
 *   l'article et relancer ne paie pas deux fois le lot déjà demandé.
 * - « Traduire avec X » (`providerId`) garde le réglage de repli ; si un lot
 *   bascule, `fellBackFrom` le dit et `providerName` nomme le dernier.
 * - Une demande automatique (`{ automatic: true }`) est marquée dans l'état
 *   (`automatic`) : le volet tait alors un `same`, mais montre une erreur.
 *   Sans rien à traduire, elle ne part pas, comme une demande à la main.
 * - Mémoire par appareil (`lib/aiShownTranslations`) : quand une traduction est
 *   affichée, langue, fournisseur et hash sont gardés ; au retour sur l'article
 *   (même hash), `translate(…, { cacheOnly: true })` la rejoue depuis le cache
 *   serveur seulement (gratuit par garantie du serveur), clé partagée à part,
 *   aucune notice. Un lot payé qui avait été coupé en deux n'est en cache que
 *   sous ses deux moitiés : sur un 404 `not_cached` d'un lot de 2 segments ou
 *   plus, le rejeu demande les deux moitiés, elles aussi en `cacheOnly`, et les
 *   recolle (`joinHalves`) ; jamais plus loin. Toute autre réponse non 200
 *   (409, 5xx, réseau), une moitié absente ou un `same` laisse la source et
 *   efface la mémoire. « Texte source » l'efface aussi. Pendant le rejeu l'état
 *   est `loading` : le minuteur de traduction automatique du volet s'efface ;
 *   quand le rejeu finit `idle`, il se réarme (voir `ReadingPane`).
 */
export function useArticleTranslation(input: ArticleTranslationInput): ArticleTranslation {
  const { t, i18n } = useTranslation();
  const isAdmin = useAuthStore((s) => s.backendUser?.role === 'admin');
  const { articleId, title, bodyHtml } = input;
  // Seul le hash et l'estimation sont calculés au rendu : le découpage et le
  // sanitiseur par bloc coûtent plusieurs fois la chaîne d'affichage du corps,
  // et ce volet s'ouvre à chaque article, IA allumée ou non.
  const source = useMemo(
    () => ({ hash: hashOf(`${title}\u0000${bodyHtml}`), readable: hasReadableText(bodyHtml) }),
    [title, bodyHtml],
  );
  const key = `${articleId ?? ''}:${source.hash}`;
  const [snap, setSnap] = useState<Snapshot>(() => idle(key));
  const current = snap.key === key ? snap : idle(key);
  // Corps dont le découpage n'a rien trouvé à traduire.
  const [nothingFor, setNothingFor] = useState<string | null>(null);
  const canTranslate = source.readable && nothingFor !== key;
  // Découpage du corps courant, gardé tant qu'il ne change pas.
  const preparedFor = useRef<{ key: string; prepared: Prepared } | null>(null);

  // Désigne la boucle de lots dont les réponses comptent encore : un nouveau
  // corps, un autre article, une nouvelle demande ou le démontage du volet
  // l'incrémente. Le volet se démonte en même temps que l'article se vide sur
  // tablette et en deux colonnes : sans ce démontage compté, la boucle
  // continuerait d'envoyer des lots payants que personne ne verra.
  const seq = useRef(0);
  useEffect(() => {
    seq.current++;
    setSnap((s) => (s.key === key ? s : idle(key)));
  }, [key]);
  useEffect(() => () => { seq.current++; }, []);

  const latest = useRef({ input, hash: source.hash, key, current, canTranslate, t, language: i18n.language, isAdmin });
  // Au moment du rendu validé, pas après : un clic arrivé entre l'affichage
  // et les effets (« Réessayer avec… » dès qu'il paraît) lisait encore l'état
  // « en cours » et était ignoré.
  useLayoutEffect(() => {
    latest.current = { input, hash: source.hash, key, current, canTranslate, t, language: i18n.language, isAdmin };
  });

  const translate = useCallback((choice?: TranslateChoice, options?: TranslateOptions) => {
    const automatic = options?.automatic === true;
    const regenerate = options?.regenerate === true;
    const cacheOnly = options?.cacheOnly === true;
    const { input: inp, hash, key: k, current: cur, canTranslate: can, t: tr, language, isAdmin: admin } = latest.current;
    const id = inp.articleId;
    if (!inp.enabled || !id || !can || cur.state === 'loading') return;
    const held = cur.state === 'done' && cur.html !== null ? cur : null;
    // « Traduire avec X » garde la langue de la traduction affichée, sinon la cible.
    const keptLang = choice?.providerId !== undefined ? held?.lang : null;
    const lang = choice?.lang ?? keptLang ?? inp.targetLang;
    // La traduction tenue répond déjà à la demande : la remontrer, sans appel.
    if (!regenerate && held && held.lang === lang && (choice?.providerId === undefined || choice.providerId === held.providerId)) {
      setSnap((s) => (s.key === k ? { ...s, showing: 'translation' } : s));
      const acct = accountKey();
      if (acct && held.lang) rememberShown(acct, id, { lang: held.lang, providerId: held.providerId, hash });
      return;
    }
    const failed = () => {
      const msg = aiErrorMessage(undefined, undefined, admin, language, { op: 'translate' });
      setSnap({ ...idle(k), state: 'error', error: tr(msg.key, msg.params) });
    };
    // Le découpage analyse du HTML venu du flux : une exception finit en
    // erreur affichée, jamais en exception non rattrapée dans le clic.
    if (preparedFor.current?.key !== k) {
      try {
        preparedFor.current = { key: k, prepared: prepare(inp.title, inp.bodyHtml) };
      } catch {
        failed();
        return;
      }
    }
    const prep = preparedFor.current.prepared;
    if (!prep.hasBody) {
      setNothingFor(k);
      return;
    }
    const mine = ++seq.current;
    const total = prep.batches.length;
    const routing = inp.routing();
    const startedAs = useAuthStore.getState();
    const user = startedAs.backendUser?.id ?? '';
    const token = startedAs.backendToken;
    // Une déconnexion ou un autre compte en cours de boucle : le lot suivant
    // partirait avec le jeton du compte suivant, à son plafond ou sur sa clé.
    const sameAccount = () => {
      const now = useAuthStore.getState();
      return now.backendToken === token && (now.backendUser?.id ?? '') === user;
    };
    const stillCurrent = () => seq.current === mine && sameAccount();
    const shownFor = accountKey();
    setSnap((s) => ({ ...(s.key === k ? s : idle(k)), state: 'loading', progress: { done: 0, total }, error: null, errorProvider: undefined, errorLang: undefined, automatic }));

    void (async () => {
      // Une chaîne vide laisse le segment d'origine en place (`apply`).
      const out: string[] = new Array<string>(prep.send.length).fill('');
      let providerId: number | undefined;
      let providerName: string | undefined;
      let fellBackFrom: string | undefined;
      const request = async (indices: number[]) => {
        const started = Date.now();
        try {
          return await requestAiTranslation({
            articleId: id, scope: 'article', targetLang: lang, segments: indices.map((i) => prep.send[i]),
            provider: choice?.providerId, ...routing,
            ...(regenerate ? { regenerate: true } : {}),
            ...(cacheOnly ? { cacheOnly: true } : {}),
          });
        } catch (err) {
          if (err && typeof err === 'object') Object.assign(err, { elapsedMs: Date.now() - started });
          throw err;
        }
      };
      // Un lot = une demande partagée, rejeu en deux moitiés compris : un
      // retour sur l'article pendant une moitié s'y rattache.
      const sendBatch = (b: number) => sharedTranslationRequest(
        articleBatchKey({ user, articleId: id, lang, providerId: choice?.providerId, hash, batch: b, regenerate, cacheOnly }),
        async (wanted) => {
          const indices = prep.batches[b];
          try {
            return await request(indices);
          } catch (err) {
            // Réponse perdue après une longue attente (coupure par un proxy,
            // réseau perdu, téléphone en arrière-plan) : le serveur, lui, a
            // continué. Le même lot entier est redemandé une fois — gratuit :
            // fini, il sort du cache ; en cours, la demande se rattache à la
            // génération (`shareInflight`). Le couper d'emblée en deux payait
            // deux moitiés pendant que le lot entier se payait déjà.
            // « Retraduire » ignore cache et partage : il paierait deux fois.
            const lost = !cacheOnly && !regenerate && axios.isAxiosError(err)
              && isUpstreamCut(err.response?.status, err.response?.data, elapsedOf(err) ?? 0);
            if (lost) {
              if (!wanted()) throw new Abandoned();
              try {
                return await request(indices);
              } catch (again) {
                if (indices.length < 2 || !worthSplitting(again)) throw again;
              }
            } else {
              // Un rejeu ne se coupe que sur un cache manquant : un lot payé en
              // deux moitiés n'est en cache que sous ses moitiés. Tout autre
              // échec (409, 5xx, réseau) n'y change rien.
              const split = cacheOnly ? isNotCached(err) : worthSplitting(err);
              if (indices.length < 2 || !split) throw err;
            }
          }
          // Coupé faute de temps ou rendu inexploitable (ou, au rejeu, lot
          // entier absent du cache) : rejoué une fois, en deux moitiés, en
          // série. Une moitié qui échoue à son tour finit en erreur, sans autre
          // découpe — au rejeu, une moitié absente du cache met fin au rejeu.
          if (!wanted()) throw new Abandoned();
          const mid = Math.ceil(indices.length / 2);
          const first = await request(indices.slice(0, mid));
          // Première réponse du premier lot déjà dans la langue : tout s'arrête là.
          if (first.same && b === 0) return first;
          if (!wanted()) throw new Abandoned();
          const second = await request(indices.slice(mid));
          return joinHalves(first, mid, second, indices.length - mid);
        },
        stillCurrent,
      );
      try {
        for (let b = 0; b < total; b++) {
          if (!stillCurrent()) return;
          const indices = prep.batches[b];
          const r = await sendBatch(b);
          if (!stillCurrent()) return;
          if (r.same && b === 0) {
            // Un rejeu n'a rien à montrer : la source, et plus de mémoire.
            if (cacheOnly) {
              setSnap({ ...idle(k) });
              if (shownFor) forgetShown(shownFor, id);
            } else {
              setSnap({ ...idle(k), state: 'same', lang, automatic });
            }
            return;
          }
          // Un lot plus loin déjà dans la langue (article mêlé) : ses segments restent.
          if (!r.same) indices.forEach((i, n) => { out[i] = r.segments[n]; });
          providerId = r.providerId;
          providerName = r.providerName;
          if (r.fellBackFrom) fellBackFrom = r.fellBackFrom;
          if (b + 1 < total) setSnap((s) => (s.key === k ? { ...s, progress: { done: b + 1, total } } : s));
        }
        const html = prep.segmented.apply(out, sanitizeTranslation);
        const translatedTitle = out[0] ? plainText(out[0], inp.title) : '';
        setSnap({
          ...idle(k), state: 'done', html, title: translatedTitle || null, lang, providerId, providerName, fellBackFrom,
          partialOf: prep.skipped > 0 ? { translated: total, total: total + prep.skipped } : null,
          showing: 'translation',
        });
        // Mémoire par appareil : le fournisseur de la traduction AFFICHÉE (le
        // dernier lot), pour retomber sur la même entrée de cache au retour.
        if (shownFor) rememberShown(shownFor, id, { lang, providerId, hash });
      } catch (err) {
        if (!stillCurrent()) return;
        // Un rejeu qui échoue (cache absent, fournisseur disparu, serveur
        // arrêté) n'a rien promis : source, sans message, et on oublie.
        if (cacheOnly) {
          setSnap({ ...idle(k) });
          if (shownFor) forgetShown(shownFor, id);
          return;
        }
        const resp = axios.isAxiosError(err) ? err.response : undefined;
        const msg = aiErrorMessage(resp?.status, resp?.data as Parameters<typeof aiErrorMessage>[1], admin, language, { op: 'translate', elapsedMs: elapsedOf(err), noResponse: axios.isAxiosError(err) && !err.response });
        // Une traduction déjà tenue (payée) reste affichée, l'erreur s'ajoute.
        setSnap(held
          ? { ...held, error: tr(msg.key, msg.params), errorProvider: msg.providerId, errorLang: lang }
          : { ...idle(k), state: 'error', error: tr(msg.key, msg.params), errorProvider: msg.providerId, errorLang: lang });
      }
    })();
  }, []);

  const showSource = useCallback(() => {
    setSnap((s) => ({ ...s, showing: 'source' }));
    // « Texte source » : on ne rejoue plus cette traduction au retour.
    const acct = accountKey();
    const id = latest.current.input.articleId;
    if (acct && id) forgetShown(acct, id);
  }, []);

  // Retour sur un article dont la traduction a été affichée : rejeu depuis le
  // cache serveur. Après la mise à jour de `latest` (effet du dessus), et avant
  // la traduction automatique du volet, que son délai fait partir après : elle
  // trouve l'état `loading` et ne double rien.
  useEffect(() => {
    const id = latest.current.input.articleId;
    const acct = accountKey();
    if (!input.enabled || !id || !acct || latest.current.current.state !== 'idle') return;
    const shown = recallShown(acct, id, source.hash);
    if (shown) translate({ lang: shown.lang, providerId: shown.providerId }, { cacheOnly: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, input.enabled]);

  return {
    state: current.state,
    html: current.html,
    title: current.title,
    progress: current.progress,
    partial: current.partialOf !== null,
    partialOf: current.partialOf,
    lang: current.lang,
    providerId: current.providerId,
    providerName: current.providerName,
    fellBackFrom: current.fellBackFrom,
    error: current.error,
    errorProvider: current.errorProvider,
    errorLang: current.errorLang,
    canTranslate,
    automatic: current.automatic,
    translate,
    showSource,
    showing: current.html !== null ? current.showing : 'source',
  };
}
