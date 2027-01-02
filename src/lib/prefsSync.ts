// ═══════════════════════════════════════════════════════════════════════
// Preference sync — server-side, per-user (not tied to the browser)
//
// Scope ("tout sauf le géométrique"): logical preferences (theme, feed /
// category / label order, display toggles, shortcuts, title/logo, viewMode,
// topbarVisible) are synced to the backend per user. Screen-dependent prefs
// (panel widths, 2/3-column layout, sidebar visibility) stay local.
//
//   • hydratePrefs()  — pull from the server on login and apply to the stores
//   • write-through   — debounced push of the keys changed HERE, and only those
//   • refreshPrefs()  — re-read the server on return to the foreground, and
//     before muted words act on new articles
//
// Clés modifiées seulement : un envoi ne porte que ce qui a changé ICI depuis
// la dernière valeur connue du serveur. Un appareil resté ouvert ne réécrit
// plus, avec ses vieilles valeurs, ce qu'un autre a changé entre-temps
// (reproduit le 2026-10-27 : le panneau IA replié sur Android, rouvert par Oya
// qui repliait une catégorie). Au-delà, le dernier écrivain gagne au niveau de
// la clé : pour une clé qui range plusieurs entrées (`feedSettings`,
// `collapsedCategories`…, liste dans docs/FEATURES.md, « Non couvert,
// assumé »), deux appareils qui en changent deux entrées dans la même minute
// perdent la première.
//
// Un DOSSIER par compte dans le localStorage (`frirss_prefsSync_<n>`, voir
// `AccountRecord`) : ce qui attend d'être envoyé y est avec sa valeur. Un
// rechargement, l'app iOS tuée ou un envoi hors ligne le retrouvent ; il
// l'emporte sur le serveur et repart. Tous les onglets du compte y lisent la
// même chose, et aucun autre compte n'y touche. Un envoi en échec est retenté
// au retour du réseau (`online`), au retour au premier plan (`refreshPrefs`) et
// par attente croissante. Une clé refusée par le serveur (400 qui la nomme)
// sort du lot, reprend la valeur connue du serveur, et les autres repartent.
//
// Les réglages AFFICHÉS, eux, sont dans des clés communes à tous les comptes
// (`frirss_<clé>`). Deux repères disent à qui ils sont : `loadedFor` pour cette
// page, `frirss_prefsLastAccount` pour le stockage. Si l'un des deux n'est pas
// le compte qui se connecte, rien n'est gardé de l'affichage : usine, puis
// serveur, puis dossier du compte. Un compte recevait sinon, et enregistrait
// sous son nom, les étiquettes, catégories, titre et logo d'un autre.
//
// A `hydrating` guard prevents the hydration writes from re-triggering a push.
//
// A failed read is NOT an empty account: on any error the stores are left
// alone, nothing is written, and write-through stays off — a 200 without a
// `preferences` object is an error too (`getPreferences`) — (without a server
// read there is no known value to tell what really changed). The read is
// retried with backoff; the first successful one decides.
// ═══════════════════════════════════════════════════════════════════════
import { getPreferences, savePreferences } from '../api/backend';
import i18next from 'i18next';
import { useUiStore, UI_SYNC_KEYS, resetSyncedUiPrefs } from '../stores/uiStore';
import { useThemeStore, SHIPPED_THEMES, THEME_SYNC_KEYS, resetSyncedThemePrefs, withoutAside } from '../stores/themeStore';
import type { Theme } from '../types';
import { useAiStore } from '../stores/aiStore';
import { useInstapaperStore } from '../stores/instapaperStore';
import { setPrefsReader, useFeedStore } from '../stores/feedStore';
import { useAuthStore } from '../stores/authStore';
import { jwtUserId } from './jwtUserId';
import { effectiveOrder, effectiveListOrder } from './effectiveOrder';
import { changedKeys, mergeForRelecture, pickKeys, type PrefsSnapshot } from './prefsDiff';
import { writeLocal } from './localStore';
import { latestMarks } from './mutedWords';

let hydrating = false;
let started = false;
let unsubUi: (() => void) | null = null;
let unsubTheme: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = 0;
let pushRetryTimer: ReturnType<typeof setTimeout> | null = null;
let pushRetryDelay = 0;
let inFlight: Promise<void> | null = null;
// Bumped by stopSync() and by every new hydration, so a read still in flight
// from an older session can no longer apply, seed or start anything.
let generation = 0;
// Relectures au premier plan : seule la dernière lancée applique sa réponse.
let refreshSeq = 0;
// Le compte que cette page suit, dès sa première lecture demandée : `null` sans
// compte identifiable, `undefined` quand rien n'est suivi.
let account: number | null | undefined;
// Dernière valeur du serveur que cette page a reçue, clé par clé.
let known: PrefsSnapshot = {};
// Quand le serveur a été lu pour la dernière fois (voir `MARKS`).
let readAt = -Infinity;
// La première lecture en cours, et la dernière relecture lancée.
let hydration: Promise<void> = Promise.resolve();
let latestRefresh: Promise<boolean> = Promise.resolve(false);
// Clés changées dans cette page depuis qu'elle attend sa première lecture réussie.
let touched = new Set<string>();

// À qui sont les réglages synchronisés du stockage. Pas effacé à la
// déconnexion : c'est au compte SUIVANT qu'il sert.
const LAST_ACCOUNT_STORAGE = 'frirss_prefsLastAccount';
// Aucun compte sûr (les numéros commencent à 1).
const NO_ACCOUNT = 0;
// À qui sont les réglages que cette PAGE a en mémoire : un autre onglet peut
// avoir changé le repère du stockage depuis qu'elle les a lus. `null` des deux
// côtés : version antérieure ou navigateur vierge, l'affichage est gardé.
let loadedFor = readStored<number>(LAST_ACCOUNT_STORAGE);

const RETRY_FIRST_MS = 5_000;
const RETRY_MAX_MS = 60_000;

/**
 * Le repère des mots masqués, le seul réglage qui n'est pas un choix : il dit
 * jusqu'où les arrivées ont été examinées. Le dernier écrivain ne gagne donc pas
 * (`latestMarks`) : un vieux repère resté à envoyer ramenait celui du compte en
 * arrière, et des articles vus et laissés non lus étaient marqués lus.
 */
const MARKS = 'mutedUpTo';
/** Ce que l'examen des arrivées lit avant de marquer un article lu. */
const MUTED_KEYS = ['mutedWords', 'mutedWhere', MARKS];
/** Au-delà, un repère ne part qu'après une relecture du serveur. */
const MARKS_FRESH_MS = 10_000;

const SYNCED_KEYS: readonly string[] = [...UI_SYNC_KEYS, ...THEME_SYNC_KEYS];
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const isEmpty = (o: object) => Object.keys(o).length === 0;

function clearRetry(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

function clearPushRetry(): void {
  if (pushRetryTimer) clearTimeout(pushRetryTimer);
  pushRetryTimer = null;
}

// ── Persistance ─────────────────────────────────────────────────────
// Un localStorage plein ou interdit ne doit rien casser : la synchronisation
// continue en mémoire, seule la reprise après rechargement est perdue.
function readStored<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: unknown): void {
  try {
    writeLocal(key, JSON.stringify(value));
  } catch {
    /* quota, mode privé : sans reprise après rechargement */
  }
}

/**
 * Le compte de la session en cours : l'id du jeton (connu dès le retour OIDC,
 * où `backendUser` est encore nul), sinon celui de l'utilisateur stocké.
 */
function currentOwner(): number | null {
  const auth = useAuthStore.getState();
  return jwtUserId(auth.backendToken) ?? auth.backendUser?.id ?? null;
}

// ── Dossier d'un compte ─────────────────────────────────────────────
interface AccountRecord {
  /** Dernière valeur connue du serveur. À la déconnexion, réduite aux clés de `unsent`. */
  known: PrefsSnapshot;
  /** Changé dans ce navigateur, pas encore reçu par le serveur. */
  unsent: PrefsSnapshot;
  /** Refusé par le serveur, qui n'en a aucune valeur : gardé ici, pas renvoyé. */
  refused: PrefsSnapshot;
  /** Le compte s'est déconnecté depuis (voir `stillUnsent`). */
  left?: boolean;
}
const RECORD_STORAGE = 'frirss_prefsSync_';
// Sans compte identifiable, ou quand le stockage refuse d'écrire : en mémoire.
const inMemory = new Map<number | null, string>();

function readRecord(id: number | null): AccountRecord {
  const kept = inMemory.get(id);
  const stored = kept ? (JSON.parse(kept) as AccountRecord)
    : id === null ? null : readStored<Partial<AccountRecord>>(RECORD_STORAGE + id);
  const part = (v: unknown) => (v && typeof v === 'object' ? pickKeys(v as PrefsSnapshot, SYNCED_KEYS) : {});
  return { known: part(stored?.known), unsent: part(stored?.unsent), refused: part(stored?.refused), ...(stored?.left && { left: true }) };
}

function writeRecord(id: number | null, record: AccountRecord): void {
  const empty = isEmpty(record.known) && isEmpty(record.unsent) && isEmpty(record.refused);
  const json = JSON.stringify(record);
  // Stockage plein : sans la copie du serveur, ce qui attend tient presque toujours.
  const slim = () => JSON.stringify({ ...record, known: pickKeys(record.known, Object.keys(record.unsent)) });
  if (id !== null && !empty && (writeLocal(RECORD_STORAGE + id, json) || writeLocal(RECORD_STORAGE + id, slim()))) {
    inMemory.delete(id);
    return;
  }
  // Une copie périmée restée dans un stockage plein partirait à la place de celle-ci.
  if (id !== null) localStorage.removeItem(RECORD_STORAGE + id);
  if (empty) inMemory.delete(id);
  else inMemory.set(id, json);
}

const hasUnsent = () => account !== undefined && !isEmpty(readRecord(account).unsent);

/**
 * Jusqu'à la 1.11.4, un seul jeu de clés pour tous les comptes. Repris une fois,
 * s'il est à ce compte et si l'affichage, où sont les valeurs, l'est encore.
 */
function adoptOldKeys(id: number | null): void {
  if (id === null) return;
  const owner = readStored<number>('frirss_prefsOwner');
  if (owner === null) return;
  const keys = readStored<string[]>('frirss_prefsDirty');
  if (owner === id && !isForeign(id) && localStorage.getItem(RECORD_STORAGE + id) === null) {
    const old = readStored<PrefsSnapshot>('frirss_prefsKnown');
    writeRecord(id, {
      known: old && typeof old === 'object' ? pickKeys(old, SYNCED_KEYS) : {},
      unsent: pickKeys(collectPrefs(), Array.isArray(keys) ? keys : []),
      refused: {},
    });
  }
  for (const k of ['Owner', 'Dirty', 'Known']) localStorage.removeItem(`frirss_prefs${k}`);
}

/** Ce qui attend, son repère accordé avec celui que le serveur a reçu d'un autre appareil entre-temps. */
function withServerMarks({ unsent, known: last }: AccountRecord, server: PrefsSnapshot): PrefsSnapshot {
  if (!has(unsent, MARKS) || !has(server, MARKS) || !changedKeys(pickKeys(server, [MARKS]), last).length) return unsent;
  return { ...unsent, [MARKS]: latestMarks(unsent[MARKS] as Record<string, string>, server[MARKS]) };
}

/** Le même accord, rangé et affiché ; rend le dossier à jour. */
function settleMarks(record: AccountRecord, server: PrefsSnapshot): AccountRecord {
  const unsent = withServerMarks(record, server);
  if (unsent === record.unsent) return record;
  const theirs = pickKeys(server, [MARKS]);
  known = { ...known, ...theirs };
  const settled = { ...record, known: { ...record.known, ...theirs }, unsent };
  writeRecord(account!, settled);
  applyQuietly(pickKeys(unsent, [MARKS]), { onlyPresent: true });
  return settled;
}

// ── À qui sont les réglages affichés ────────────────────────────────
/** Ce que cette page a en mémoire est-il à un autre compte que `id` ? */
const holdsAnother = (id: number | null) =>
  id !== null && loadedFor !== id && !(loadedFor === null && readStored<number>(LAST_ACCOUNT_STORAGE) === null);

/** … ou le stockage commun, où un autre onglet a pu écrire. */
const isForeign = (id: number | null) =>
  holdsAnother(id) || (id !== null && (readStored<number>(LAST_ACCOUNT_STORAGE) ?? loadedFor ?? id) !== id);

/**
 * `id` écrit dans l'affichage. Si cette page ou le stockage a encore celui d'un
 * autre, les deux sont mêlés : à personne de sûr, jusqu'à la prochaine lecture.
 */
function noteWrite(id: number | null | undefined): void {
  if (id == null) return;
  const last = readStored<number>(LAST_ACCOUNT_STORAGE);
  if (last === null && loadedFor === null) {
    loadedFor = id;
    writeStored(LAST_ACCOUNT_STORAGE, id);
    return;
  }
  if (loadedFor !== id) loadedFor = NO_ACCOUNT;
  if (last !== id || loadedFor !== id) writeStored(LAST_ACCOUNT_STORAGE, NO_ACCOUNT);
}

/**
 * Une restauration vient de remplacer les comptes : le même numéro peut
 * désigner quelqu'un d'autre. La session est morte avec eux : plus rien n'est
 * suivi ni envoyé, et aucun dossier ne reste.
 */
export function forgetPrefsAccount(): void {
  stopSync();
  inMemory.clear();
  for (const k of Object.keys(localStorage)) if (k.startsWith(RECORD_STORAGE)) localStorage.removeItem(k);
  writeStored(LAST_ACCOUNT_STORAGE, NO_ACCOUNT);
  loadedFor = NO_ACCOUNT;
}

/**
 * Ce qu'un compte change pendant que l'affichage est encore celui d'un autre.
 * Une valeur simple ou un thème livré, couleurs intactes, est son choix ; une
 * collection (catégories, réglages par flux…) ou un thème retouché mêle ses
 * entrées à celles de l'autre : abandonné. Les couleurs que l'autre avait mises
 * de côté dans le thème (`aside`) ne sont pas à lui non plus.
 */
function ownChoices(prefs: PrefsSnapshot): PrefsSnapshot {
  const own = prefs.theme ? { ...prefs, theme: withoutAside(prefs.theme as Theme) } : prefs;
  return Object.fromEntries(Object.entries(own).filter(([k, v]) =>
    v === null || typeof v !== 'object'
    || (k === 'theme' && SHIPPED_THEMES.some(({ name, colors }) =>
      changedKeys({ name, colors }, v as PrefsSnapshot).length === 0))));
}

// Build the full set of synced prefs from the current store state.
function collectPrefs(): PrefsSnapshot {
  const ui = useUiStore.getState() as unknown as Record<string, unknown>;
  const th = useThemeStore.getState() as unknown as Record<string, unknown>;
  const out: PrefsSnapshot = {};
  for (const k of UI_SYNC_KEYS) out[k] = ui[k];
  for (const k of THEME_SYNC_KEYS) out[k] = th[k];
  return out;
}

// Appliquer aux deux stores sans que leurs abonnements marquent quoi que ce
// soit comme modifié ici.
function applyQuietly(prefs: PrefsSnapshot, opts?: { onlyPresent?: boolean }): void {
  hydrating = true;
  try {
    useUiStore.getState().applyServerPrefs(prefs, opts);
    useThemeStore.getState().applyServerPrefs(prefs, opts);
  } finally {
    hydrating = false;
  }
  noteWrite(account);
}

/** Les réglages synchronisés à l'usine, sans que rien passe pour modifié ici. */
function resetQuietly(): void {
  hydrating = true;
  try {
    resetSyncedUiPrefs();
    resetSyncedThemePrefs();
  } finally {
    hydrating = false;
  }
}

/**
 * Ordre de la liste affichée : le global, ou celui du flux ouvert, et le critère
 * de tri — un critère changé ailleurs est une autre liste, à recharger aussi.
 */
function shownOrder(): string {
  const ui = useUiStore.getState();
  const order = effectiveOrder(ui.articleOrder, ui.feedSettings, useFeedStore.getState().selectedFeed?.id, useAuthStore.getState().activeServerId);
  return effectiveListOrder(order, ui.articleSort);
}

/**
 * Un ordre ou un critère de tri arrivé d'ailleurs : la liste affichée est une
 * autre liste, à recharger. Sauf sur un tirage : il ne dépend pas de l'ordre,
 * et changerait sous les yeux. Un critère de tri changé passe par
 * `reloadForSort`, comme depuis les Préférences : l'ancienne liste et sa suite
 * ne restent pas le temps du chargement.
 *
 * `onlyShown` (lecture du démarrage) : seulement si une liste est affichée ou
 * en route. Avant le choix de la vue, celle-ci partira d'elle-même avec le bon
 * ordre ; après, la lecture partie avec l'ancien était jugée périmée et
 * personne ne relevait ses drapeaux (squelette sans fin), ou la liste restait
 * dans l'ancien ordre.
 */
function reloadIfOrderChanged(orderBefore: string, sortChanged: boolean, opts?: { onlyShown?: boolean }): void {
  const feed = useFeedStore.getState();
  if (shownOrder() === orderBefore || feed.randomView) return;
  if (opts?.onlyShown && !feed.loading && !feed.revalidating && feed.articles.length === 0) return;
  if (sortChanged) feed.reloadForSort();
  else void feed.loadArticles();
}

/**
 * Afficher les réglages d'un compte : ceux du serveur (avec ses défauts de
 * compte ancien), puis les siens que le serveur n'a pas. À partir de l'usine
 * si l'affichage était à un autre.
 */
function showAccount(id: number | null, server: PrefsSnapshot, own: PrefsSnapshot): void {
  const orderBefore = shownOrder();
  const sortBefore = useUiStore.getState().articleSort;
  if (isForeign(id)) resetQuietly();
  if (id !== null) {
    writeStored(LAST_ACCOUNT_STORAGE, id);
    loadedFor = id;
  }
  if (!isEmpty(server)) applyQuietly(server);
  if (!isEmpty(own)) applyQuietly(own, { onlyPresent: true });
  reloadIfOrderChanged(orderBefore, useUiStore.getState().articleSort !== sortBefore, { onlyShown: true });
}

// ── Envoi ───────────────────────────────────────────────────────────
function armPushRetry(): void {
  clearPushRetry();
  pushRetryDelay = pushRetryDelay ? Math.min(pushRetryDelay * 2, RETRY_MAX_MS) : RETRY_FIRST_MS;
  pushRetryTimer = setTimeout(() => {
    pushRetryTimer = null;
    void pushNow();
  }, pushRetryDelay);
}

// Clé refusée : elle sort du lot et reprend la dernière valeur connue du
// serveur. Sans valeur connue (jamais reçue), elle garde la valeur locale
// mais n'est plus renvoyée tant qu'elle ne change pas.
function dropRefused(key: string, value: unknown): void {
  const record = readRecord(account!);
  delete record.unsent[key];
  if (!has(known, key)) record.refused[key] = value;
  writeRecord(account!, record);
  if (has(known, key)) applyQuietly({ [key]: known[key] }, { onlyPresent: true });
}

/**
 * Le dernier lot refusé pour sa taille. `refreshPrefs` relance l'envoi à chaque
 * relecture (60 s, focus) : le même lot repartait chaque minute. Il ne repart
 * que s'il a changé, et le refus ne se redit que pour un autre lot.
 */
let refusedBatch: string | null = null;

async function doPush(): Promise<void> {
  if (account === undefined) return;
  const gen = generation;
  const id = account;
  // Le dossier dit ce qui attend, pour tous les onglets du compte : une clé
  // qu'un autre a fait recevoir n'y est plus, et ne repart pas d'ici plus vieille.
  const record = readRecord(id);
  // Comparé au dossier aussi : ce que cet onglet sait du serveur peut être plus
  // vieux que ce qu'un autre onglet du compte lui a fait recevoir depuis.
  const keys = [...new Set([...changedKeys(record.unsent, known), ...changedKeys(record.unsent, record.known)])];
  const batch = pickKeys(record.unsent, keys);
  // Une clé revenue à la valeur du serveur n'a plus rien à envoyer.
  if (keys.length < Object.keys(record.unsent).length) writeRecord(id, { ...record, unsent: batch });
  if (!keys.length) {
    pushRetryDelay = 0;
    refusedBatch = null;
    return;
  }
  // Envoi raté, ou page endormie avant lui : un autre appareil a pu avancer.
  if (keys.includes(MARKS) && Date.now() - readAt > MARKS_FRESH_MS) {
    let server: PrefsSnapshot;
    try {
      server = await getPreferences();
    } catch (err) {
      if (gen === generation && (err as { response?: { status?: number } })?.response?.status !== 401) armPushRetry();
      return;
    }
    if (gen !== generation) return;
    readAt = Date.now();
    settleMarks(readRecord(id), server);
    return doPush();
  }
  const signature = JSON.stringify(batch);
  if (signature === refusedBatch) return;
  try {
    await savePreferences(batch);
  } catch (err) {
    if (gen !== generation) return;
    const res = (err as { response?: { status?: number; data?: { key?: unknown; code?: unknown } } })?.response;
    // A 401 has already logged the user out (backend interceptor): no retry.
    if (res?.status === 401) return;
    // Total du compte dépassé : ce refus ne passera pas seul, le retenter
    // bouclait sans fin et sans rien dire. Les clés restent sales : le
    // prochain changement réessaie, le compte a pu maigrir entre-temps.
    if (res?.status === 413 && res.data?.code === 'preferences_too_large') {
      refusedBatch = signature;
      useUiStore.getState().pushToast(
        i18next.isInitialized ? i18next.t('preferences.tooLarge') : 'preferences.tooLarge',
        { tone: 'error' },
      );
      return;
    }
    const refusedKey = res?.status === 400 ? res.data?.key : undefined;
    if (typeof refusedKey === 'string' && keys.includes(refusedKey)) {
      // Le serveur valide tout avant d'écrire : rien n'est passé, les autres
      // clés repartent tout de suite, sans la fautive.
      dropRefused(refusedKey, batch[refusedKey]);
      return doPush();
    }
    armPushRetry();
    return;
  }
  // Reçu : noté au dossier du compte qui l'a envoyé, même s'il est parti entre-
  // temps — sa valeur passerait sinon, à son retour, pour celle d'un autre appareil.
  const after = readRecord(id);
  for (const k of keys) {
    after.known[k] = batch[k];
    // Modifiée de nouveau pendant l'envoi : elle attend le suivant.
    if (has(after.unsent, k) && !changedKeys({ [k]: batch[k] }, after.unsent).length) delete after.unsent[k];
  }
  if (after.left) after.known = pickKeys(after.known, Object.keys(after.unsent));
  writeRecord(id, after);
  if (gen !== generation) return;
  pushRetryDelay = 0;
  refusedBatch = null;
  const now = collectPrefs();
  for (const k of keys) {
    // Changée dans un autre onglet du compte et envoyée d'ici : pas encore à
    // l'écran, la prochaine relecture l'y mettra.
    if (has(after.unsent, k) || !changedKeys({ [k]: batch[k] }, now).length) known[k] = batch[k];
  }
}

// Envoyer maintenant les clés sales (annule l'envoi différé en attente). Un
// envoi déjà en cours est attendu, puis ce qui est resté sale repart.
function pushNow(): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  clearPushRetry();
  if (inFlight) return inFlight.then(() => (started && hasUnsent() ? pushNow() : undefined));
  if (!hasUnsent()) return Promise.resolve();
  const p: Promise<void> = doPush().finally(() => {
    if (inFlight === p) inFlight = null;
  });
  inFlight = p;
  return p;
}

// Debounced write-through to the server.
function schedulePush(): void {
  if (hydrating) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void pushNow();
  }, 800);
}

function onOnline(): void {
  if (started && hasUnsent()) void pushNow();
}

// Un téléphone fige la page qui passe à l'arrière-plan : l'envoi différé
// n'arrivait aux autres appareils qu'au retour sur celui-ci.
function onHidden(): void {
  if (started && timer && document.visibilityState === 'hidden') void pushNow();
}

// Noter dans le dossier du compte les clés synchronisées qui ont changé de référence.
function track(keys: readonly string[], state: unknown, prev: unknown): void {
  if (hydrating || account === undefined) return;
  const s = state as Record<string, unknown>;
  const p = prev as Record<string, unknown>;
  const changed = keys.filter((k) => s[k] !== p[k]);
  if (!changed.length) return;
  const me = currentOwner();
  const mixed = holdsAnother(me);
  noteWrite(me ?? (started ? account : null));
  // Session déjà passée à un autre compte (ou fermée) et pas encore relue :
  // ce qui change maintenant n'est pas un réglage du compte suivi. C'est
  // l'effacement que déclenche le départ du compte (`onSessionLeft` : choix IA)
  // — noté ici, il lui serait renvoyé à sa prochaine connexion.
  if (me !== account) return;
  const values = pickKeys(s, changed);
  const record = readRecord(me);
  Object.assign(record.unsent, mixed ? ownChoices(values) : values);
  for (const k of changed) {
    delete record.refused[k];
    if (!started) touched.add(k);
  }
  delete record.left;
  writeRecord(me, record);
  // Avant la première lecture réussie, rien ne part (aucune valeur connue du
  // serveur ne dit encore ce qui a changé), mais rien ne se perd non plus :
  // une PWA tuée avant le retour du réseau (courant sur iOS) le retrouve.
  if (started) schedulePush();
}

// Avant la première lecture réussie, le retour du réseau relit tout de suite,
// au lieu d'attendre le réessai suivant (jusqu'à une minute).
function onOnlineBeforeSync(): void {
  if (!started && retryTimer) void hydratePrefs();
}

// Suivre les deux stores. Posé dès la PREMIÈRE lecture, réussie ou non : une
// modification faite pendant une panne (PWA ouverte hors ligne) n'était
// suivie par personne, et la lecture finalement réussie la recouvrait de la
// valeur du serveur, sans rien dire.
function startTracking(): void {
  if (unsubUi) return;
  if (typeof window !== 'undefined') window.addEventListener('online', onOnlineBeforeSync);
  unsubUi = useUiStore.subscribe((state, prev) => track(UI_SYNC_KEYS, state, prev));
  unsubTheme = useThemeStore.subscribe((state, prev) => track(THEME_SYNC_KEYS, state, prev));
}

function stopWriting(): void {
  started = false;
  if (typeof window !== 'undefined') window.removeEventListener('online', onOnline);
}

// Write-through : à partir de la première lecture réussie.
function startSync(): void {
  startTracking();
  if (started) return;
  started = true;
  if (typeof window !== 'undefined') window.addEventListener('online', onOnline);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onHidden);
}

/**
 * Ce qui attend encore, une fois le serveur lu. Ce qui a été changé pendant
 * l'attente de cette lecture (`touched`) part toujours. Sinon, une clé revenue à
 * la valeur alors connue n'a plus rien à dire ; et si le compte s'est absenté de
 * ce navigateur (`away`), une vieille modification n'écrase pas une valeur
 * changée depuis sur un autre appareil.
 */
function stillUnsent(record: AccountRecord, server: PrefsSnapshot, away: boolean): PrefsSnapshot {
  const changed = changedKeys(record.unsent, record.known);
  return pickKeys(withServerMarks(record, server), Object.keys(record.unsent).filter((k) => {
    if (touched.has(k)) return true;
    if (k === MARKS) return changed.includes(k); // déjà accordé, l'absence n'y change rien
    const changedElsewhere = has(server, k) && has(record.known, k) && changedKeys({ [k]: server[k] }, record.known).length > 0;
    return changed.includes(k) && !(away && changedElsewhere);
  }));
}

// Pull preferences from the server and apply them; then start write-through.
// On a brand-new account (the server answered, with nothing stored), seed the
// server with whatever is currently local so future devices inherit it —
// unless what is local belongs to another account (`showAccount`).
export function hydratePrefs(): Promise<void> {
  return (hydration = readAccount());
}

async function readAccount(): Promise<void> {
  clearRetry();
  const gen = ++generation;

  // Un autre compte que celui de cette page (jeton remplacé sans déconnexion) :
  // son envoi en attente ne part pas sous ce compte-ci, ni pendant la lecture
  // (le jeton de B est déjà posé), ni après. Son dossier l'attend.
  const me = currentOwner();
  if (me !== account) {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    clearPushRetry();
    pushRetryDelay = 0;
    stopWriting();
    known = {};
    touched = new Set();
    account = me;
  }
  adoptOldKeys(me);
  // Aucun repère encore (mise à jour, navigateur vierge) : posé dès maintenant, un
  // onglet ouvert avant la première lecture réussie doit savoir à qui il est.
  if (loadedFor === null && readStored<number>(LAST_ACCOUNT_STORAGE) === null) noteWrite(me);
  const before = readRecord(me);

  startTracking();

  let serverPrefs: Record<string, unknown>;
  try {
    serverPrefs = await getPreferences();
  } catch (err) {
    if (gen !== generation) return;
    // A 401 has already logged the user out (backend interceptor): no retry.
    if ((err as { response?: { status?: number } })?.response?.status === 401) return;
    // Hors ligne sur l'affichage d'un autre : ce navigateur connaît déjà les
    // réglages de ce compte, les siens valent mieux que ceux de l'autre.
    if (isForeign(me) && !isEmpty(before.known) && !before.left) {
      const { known: last, unsent, refused } = readRecord(me);
      showAccount(me, last, { ...refused, ...unsent });
    }
    retryDelay = retryDelay ? Math.min(retryDelay * 2, RETRY_MAX_MS) : RETRY_FIRST_MS;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void hydratePrefs();
    }, retryDelay);
    return;
  }
  if (gen !== generation) return;
  retryDelay = 0;
  readAt = Date.now();

  const record = readRecord(me);
  let server = pickKeys(serverPrefs ?? {}, SYNCED_KEYS);
  // Reçu par le serveur depuis un autre onglet pendant la lecture : plus récent
  // qu'elle. Compte neuf amorcé ainsi : l'amorcer d'ici aussi écraserait ce qui
  // y a été réglé depuis, la lecture est refaite.
  const received = changedKeys(record.known, before.known);
  if (isEmpty(server) && received.length) return hydratePrefs();
  server = { ...server, ...pickKeys(record.known, received) };

  let unsent = stillUnsent(record, server, isForeign(me) || record.left === true);
  const refused = pickKeys(record.refused, Object.keys(record.refused).filter((k) => !has(server, k) && !has(unsent, k)));
  showAccount(me, server, { ...refused, ...unsent });
  known = server;
  touched = new Set();
  if (isEmpty(server)) {
    // Seed the server from local state (migration on first login) — the factory
    // settings when another account was here before. Notées aussi comme connues,
    // sauf ce que le compte a changé : non reçues, elles céderont à ce qu'un
    // autre appareil aura réglé entre-temps.
    const all = collectPrefs();
    writeRecord(me, { known: pickKeys(all, SYNCED_KEYS.filter((k) => !has(unsent, k))), unsent: all, refused: {} });
    unsent = all;
  } else {
    writeRecord(me, { known, unsent, refused });
  }

  startSync();
  void useAiStore.getState().load();
  void useInstapaperStore.getState().load();

  if (!isEmpty(unsent)) void pushNow();
}

/**
 * Relecture du serveur au retour au premier plan : un autre appareil a pu
 * changer des réglages pendant que celui-ci dormait. L'envoi en attente part
 * d'abord ; ensuite seules s'appliquent les clés que le serveur porte, qui ont
 * changé depuis la dernière valeur connue, et qui ne sont pas sales ici.
 */
export function refreshPrefs(): Promise<boolean> {
  return (latestRefresh = reread());
}

/** Rend `false` si rien n'a pu être lu, ou si une relecture plus récente a pris la suite. */
async function reread(): Promise<boolean> {
  if (!started) return false;
  const gen = generation;
  const seq = ++refreshSeq;
  await pushNow();
  if (gen !== generation || seq !== refreshSeq) return false;

  // Un envoi peut aboutir pendant la lecture, lue côté serveur AVANT lui, d'ici
  // ou d'un autre onglet : la réponse porterait l'ancienne valeur d'une clé qui
  // n'attend déjà plus. Les clés dont la valeur connue a bougé entre-temps sont
  // donc écartées.
  const knownBefore = readRecord(account ?? null).known;
  let serverPrefs: Record<string, unknown>;
  try {
    serverPrefs = await getPreferences();
  } catch {
    return false; // rien de su : rien ne change, le prochain retour réessaiera
  }
  // Deux retours au premier plan rapprochés : les réponses peuvent arriver
  // dans le désordre. Une relecture dépassée par une plus récente n'applique
  // rien — ni réglage, ni valeur connue périmée.
  if (gen !== generation || seq !== refreshSeq || !serverPrefs || typeof serverPrefs !== 'object') return false;
  readAt = Date.now();

  const server = pickKeys(serverPrefs, SYNCED_KEYS);
  // Le dossier est lu APRÈS la lecture : une modification faite pendant qu'elle
  // était en route est protégée elle aussi, envoyée ou non.
  let record = readRecord(account ?? null);
  const pushedMeanwhile = changedKeys(record.known, knownBefore);
  if (!pushedMeanwhile.includes(MARKS)) record = settleMarks(record, server);
  const incoming = mergeForRelecture(server, new Set([...Object.keys(record.unsent), ...pushedMeanwhile]));
  const changes = pickKeys(incoming, changedKeys(incoming, known));
  // Un repère plus ancien, envoyé en retard par un autre appareil, ne fait pas reculer
  // celui d'ici. Un serveur absent de la réponse a été oublié exprès : il l'est ici aussi.
  const theirs = changes[MARKS];
  if (theirs && typeof theirs === 'object') changes[MARKS] = { ...theirs, ...latestMarks(useUiStore.getState().mutedUpTo, theirs) };
  const orderBefore = shownOrder();
  // Changés dans un autre onglet et pas encore reçus par le serveur (envoi refusé) :
  // celui-ci marquerait lu ce que l'utilisateur ne masque plus, ou a remis en non lu.
  const waiting = pickKeys(record.unsent, MUTED_KEYS);
  Object.assign(changes, pickKeys(waiting, changedKeys(waiting, collectPrefs())));
  if (Object.keys(changes).length) applyQuietly(changes, { onlyPresent: true });
  // La valeur envoyée pendant la lecture est plus récente que celle lue. Envoyée
  // d'un autre onglet, elle n'est pas à l'écran ici : cette page ne la connaît
  // pas encore, la relecture suivante l'appliquera.
  known = { ...mergeForRelecture(server, new Set(pushedMeanwhile)), ...pickKeys(known, pushedMeanwhile) };
  writeRecord(account ?? null, {
    known: { ...server, ...pickKeys(record.known, pushedMeanwhile) }, unsent: record.unsent, refused: record.refused,
  });

  // Changer l'ordre ne recharge que là où l'interface le fait (Préférences,
  // menu du flux) : un ordre arrivé d'ailleurs doit recharger la liste aussi.
  reloadIfOrderChanged(orderBefore, 'articleSort' in changes);
  if (Object.keys(changes).some((k) => k.startsWith('ai'))) void useAiStore.getState().load();
  return true;
}

/**
 * Les réglages du compte sont-ils ceux du serveur, à l'instant ? L'examen des
 * mots masqués le demande avant d'agir, même à l'arrière-plan, où rien d'autre ne
 * les relit. Une requête à FriRSS, aucune à FreshRSS, et seulement quand des
 * articles sont arrivés.
 */
setPrefsReader(async () => {
  if (!started) {
    await hydration;
    return started;
  }
  for (let read = refreshPrefs(); ; read = latestRefresh) {
    if (await read) return true;
    if (read === latestRefresh) return false;
  }
});

// Tear down the write-through subscriptions (on logout).
export function stopSync(): void {
  refusedBatch = null;
  if (unsubUi) unsubUi();
  if (unsubTheme) unsubTheme();
  unsubUi = null;
  unsubTheme = null;
  if (typeof window !== 'undefined') {
    window.removeEventListener('online', onOnlineBeforeSync);
  }
  stopWriting();
  generation++;
  clearRetry();
  retryDelay = 0;
  clearPushRetry();
  pushRetryDelay = 0;
  inFlight = null;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  // Le dossier ne garde que ce que le serveur n'a pas : le compte le retrouve à
  // son retour, ou dans un autre onglet encore ouvert. `known` en est réduit
  // d'autant (voir `stillUnsent`) : pas de copie complète après un départ.
  if (account != null) {
    const record = readRecord(account);
    writeRecord(account, { ...record, known: pickKeys(record.known, Object.keys(record.unsent)), left: true });
  }
  inMemory.delete(null);
  account = undefined;
  known = {};
  touched = new Set();
}
