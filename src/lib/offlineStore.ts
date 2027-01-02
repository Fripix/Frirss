// Offline persistence for the feed data the UI needs to render without a
// network: the subscriptions snapshot (sidebar) and per-view article lists.
// Separate IndexedDB database from the extract cache (no migration coupling).
// Every method degrades gracefully (no-op / undefined) if IndexedDB is absent.
import type { Article, Subscription, Tag } from '../types';
import type { QueuedAction } from './actionQueue';
import { cachedConnection, transactionOn } from './idbConnection';

const DB_NAME = 'frirss-offline';
const VERSION = 2;
const LISTS = 'lists';
const SUBS = 'subs';
const ACTIONS = 'actions';

export interface ListRecord {
  key: string; // viewKey (feedId + filter)
  articles: Article[];
  continuation: string | null;
  cachedAt: number;
  /** Voir `ViewList.receptionOrder`. Absent des listes rangées avant lui : faux. */
  receptionOrder?: true;
  /** Voir `ViewList.bound`. Absent des listes rangées avant lui : inconnu. */
  bound?: string;
}

// Reopened when the browser closes it (see `idbConnection.ts`).
const conn = cachedConnection(() => new Promise<IDBDatabase>((resolve, reject) => {
  if (typeof indexedDB === 'undefined') {
    reject(new Error('IndexedDB unavailable'));
    return;
  }
  const req = indexedDB.open(DB_NAME, VERSION);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains(LISTS)) {
      db.createObjectStore(LISTS, { keyPath: 'key' }).createIndex('cachedAt', 'cachedAt');
    }
    if (!db.objectStoreNames.contains(SUBS)) {
      db.createObjectStore(SUBS, { keyPath: 'key' });
    }
    // Additive migration: the guards leave the existing stores untouched.
    if (!db.objectStoreNames.contains(ACTIONS)) {
      db.createObjectStore(ACTIONS, { keyPath: 'key' });
    }
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
}));

function openDB(): Promise<IDBDatabase> {
  return conn.get();
}

function tx(db: IDBDatabase, name: string, mode: IDBTransactionMode): IDBObjectStore {
  return transactionOn(conn, db, name, mode).objectStore(name);
}

export async function listGet(key: string): Promise<ListRecord | undefined> {
  try {
    const db = await openDB();
    flushListWork([key]);
    return await new Promise((resolve) => {
      const r = tx(db, LISTS, 'readonly').get(key);
      r.onsuccess = () => resolve(r.result as ListRecord | undefined);
      r.onerror = () => resolve(undefined);
    });
  } catch {
    return undefined;
  }
}

type ArticlesChange = (articles: Article[]) => Article[];
/** Ce qui reste à faire sur une liste : la ranger (`record`), puis y appliquer
 *  `changes`, ou les appliquer à celle qui est rangée. */
interface ListWork { record?: ListRecord; changes: ArticlesChange[] }
const applyChanges = (articles: Article[], changes: ArticlesChange[]): Article[] =>
  changes.reduce((rows, change) => change(rows), articles);

/**
 * Une liste s'écrit entière (plusieurs centaines d'articles, contenu compris),
 * et chaque geste en réécrit : une rafale en faisait attendre des centaines,
 * et la file des gestes (`queuePut`), derrière elles, n'était pas rangée avant
 * la fermeture de l'app. Tant qu'une écriture d'une liste tourne, les suivantes
 * de CETTE liste se regroupent en une seule ; la première part tout de suite.
 */
const waitingWork = new Map<string, ListWork>();
const runningWork = new Map<string, Promise<void>>();
/** La connexion de la dernière demande : l'ancienne a pu être fermée. */
let listsDb: IDBDatabase | null = null;

/** Lance ce qui attend sur ces listes, même si une écriture tourne : IndexedDB
 *  suit l'ordre des transactions, qui reste celui des appels. Les reports
 *  partent ensemble (marquer une plage en touche des centaines), une liste à
 *  ranger part seule : refusée, elle n'emporte rien. */
function runListWork(keys: Iterable<string>): void {
  const patches = new Map<string, ListWork>();
  for (const key of keys) {
    const work = waitingWork.get(key);
    if (!work) continue;
    waitingWork.delete(key);
    if (work.record) startListWork(new Map([[key, work]]));
    else patches.set(key, work);
  }
  if (patches.size) startListWork(patches);
}

function startListWork(works: Map<string, ListWork>): void {
  let refused = false;
  const run: Promise<void> = new Promise<void>((resolve) => {
    const store = tx(listsDb!, LISTS, 'readwrite');
    const failed = () => { refused = true; resolve(); };
    store.transaction.oncomplete = () => resolve();
    store.transaction.onabort = failed;
    store.transaction.onerror = failed;
    for (const [key, { record, changes }] of works) {
      if (record) {
        store.put({ ...record, articles: applyChanges(record.articles, changes) });
        continue;
      }
      const r = store.get(key);
      r.onsuccess = () => {
        const stored = r.result as ListRecord | undefined;
        if (!stored) return;
        const articles = applyChanges(stored.articles, changes);
        if (articles !== stored.articles) store.put({ ...stored, articles });
      };
    }
  }).catch(() => {}).then((): void => { // connexion fermée : comme sans stockage
    // Une liste relancée entre-temps (lecture, effacement) suit son propre cours.
    const mine = [...works.keys()].filter((key) => runningWork.get(key) === run);
    for (const key of mine) runningWork.delete(key);
    if (!refused) { runListWork(mine); return; }
    // Refusée (stockage plein) : chaque report repart seul, une fois, et ceux
    // qui accompagnaient une liste à ranger vont sur l'ancienne.
    for (const key of mine) {
      const { record, changes } = works.get(key)!;
      const next = waitingWork.get(key);
      if (changes.length && !next?.record && (record || works.size > 1)) {
        waitingWork.set(key, { changes: [...changes, ...(next?.changes ?? [])] });
      }
      runListWork([key]);
    }
  });
  for (const key of works.keys()) runningWork.set(key, run);
}

/** Avant de lire ou d'effacer des listes : ce qui a été demandé avant passe avant. */
function flushListWork(keys: Iterable<string> = [...waitingWork.keys()]): void {
  runListWork(keys);
}

async function doListWork(keys: string[]): Promise<void> {
  runListWork(keys.filter((key) => !runningWork.has(key)));
  for (const key of keys) while (runningWork.has(key)) await runningWork.get(key);
}

/**
 * Range une liste. `cachedAt` : à passer pour un report d'état sur une liste
 * qu'on n'a pas relue. Sa date dit quand elle a été LUE (`offlineViewList` la
 * compare à celle des autres listes), pas quand un geste l'a touchée.
 * `receptionOrder`, `bound` : voir `ViewList` ; de simples champs de plus, sans migration.
 */
export async function listPut(
  key: string, articles: Article[], continuation: string | null, cachedAt = Date.now(), receptionOrder = false,
  bound?: string | null,
): Promise<void> {
  if (withoutAccount(key)) return;
  try {
    const db = await openDB();
    const record: ListRecord = { key, articles, continuation, cachedAt };
    if (receptionOrder) record.receptionOrder = true;
    if (bound) record.bound = bound;
    listsDb = db;
    waitingWork.set(key, { record, changes: [] }); // remplace ce qui attendait
    await doListWork([key]);
  } catch {
    /* ignore */
  }
}

/**
 * Applique `change` aux listes présentes, sans les redater (voir `listPut`).
 * Lecture et écriture dans une seule transaction : une liste fraîche rangée
 * entre les deux serait écrasée par sa vieille version. Rendre le tableau reçu
 * n'écrit rien.
 */
export async function listsPatch(keys: readonly string[], change: ArticlesChange): Promise<void> {
  try {
    const db = await openDB();
    listsDb = db;
    const unique = [...new Set(keys)];
    for (const key of unique) {
      const work = waitingWork.get(key);
      waitingWork.set(key, { ...work, changes: [...(work?.changes ?? []), change] });
    }
    await doListWork(unique);
  } catch {
    /* ignore */
  }
}

/**
 * L'article gardé qui convient, dans les seules listes de la portée (`7@1|`).
 * De plusieurs copies, celle de la liste lue le plus récemment : une vieille
 * liste d'accueil disait non lu et sans étoile ce que le flux, relu depuis,
 * disait lu et favori. D'où un parcours complet, à réserver au cas où FreshRSS
 * n'a pas répondu.
 */
export async function articleFind(scopePrefix: string, wanted: (a: Article) => boolean): Promise<Article | undefined> {
  try {
    const db = await openDB();
    flushListWork();
    return await new Promise((resolve) => {
      let newest: { article: Article; at: number } | undefined;
      const cur = tx(db, LISTS, 'readonly').openCursor(IDBKeyRange.bound(scopePrefix, `${scopePrefix}￿`));
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) { resolve(newest?.article); return; }
        const { articles, cachedAt: at = 0 } = c.value as ListRecord;
        const article = !newest || at > newest.at ? articles.find(wanted) : undefined;
        if (article) newest = { article, at };
        c.continue();
      };
      cur.onerror = () => resolve(undefined);
    });
  } catch {
    return undefined;
  }
}

export async function listEvictOlderThan(ts: number): Promise<void> {
  try {
    const db = await openDB();
    flushListWork();
    await new Promise<void>((resolve) => {
      const store = tx(db, LISTS, 'readwrite');
      const cur = store.index('cachedAt').openCursor(IDBKeyRange.upperBound(ts, true));
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) {
          store.delete(c.primaryKey);
          c.continue();
        } else {
          resolve();
        }
      };
      cur.onerror = () => resolve();
    });
  } catch {
    /* ignore */
  }
}

/** `key` carries the account and server (`feedStore`): one browser, several of each. */
export async function subsGet(key: string): Promise<Subscription[] | undefined> {
  try {
    const db = await openDB();
    return await new Promise((resolve) => {
      const r = tx(db, SUBS, 'readonly').get(key);
      r.onsuccess = () => resolve((r.result as { subscriptions: Subscription[] } | undefined)?.subscriptions);
      r.onerror = () => resolve(undefined);
    });
  } catch {
    return undefined;
  }
}

export async function subsPut(key: string, subscriptions: Subscription[]): Promise<void> {
  if (withoutAccount(key)) return;
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const r = tx(db, SUBS, 'readwrite').put({ key, subscriptions, cachedAt: Date.now() });
      r.onsuccess = () => resolve();
      r.onerror = () => resolve();
    });
  } catch {
    /* ignore */
  }
}

/**
 * Une portée sans compte (`@|…`, `@1|…`) : celle d'après une déconnexion. Une
 * session fermée par le serveur déconnecte au 401 d'un geste, et le retour
 * arrière de ce geste rangeait la liste affichée, contenu compris, sous `@|:all`,
 * où aucune déconnexion ne la retirait. Rien ne s'y écrit.
 */
const withoutAccount = (key: string): boolean => key.startsWith('@');

/**
 * Unread counters, kept beside the subscriptions (same store, same scoped
 * key family): relaunched offline, the sidebar showed no counter at all.
 * Cleared with them at logout (`clearOfflineViews`).
 */
export async function countsGet(key: string): Promise<Record<string, number> | undefined> {
  try {
    const db = await openDB();
    return await new Promise((resolve) => {
      const r = tx(db, SUBS, 'readonly').get(key);
      r.onsuccess = () => resolve((r.result as { counts?: Record<string, number> } | undefined)?.counts);
      r.onerror = () => resolve(undefined);
    });
  } catch {
    return undefined;
  }
}

export async function countsPut(key: string, counts: Record<string, number>): Promise<void> {
  if (withoutAccount(key)) return;
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const r = tx(db, SUBS, 'readwrite').put({ key, counts, cachedAt: Date.now() });
      r.onsuccess = () => resolve();
      r.onerror = () => resolve();
    });
  } catch {
    /* ignore */
  }
}

/**
 * La liste des étiquettes de la barre latérale, gardée près des abonnements
 * (même magasin, même famille de clés, donc effacée avec eux à la
 * déconnexion) : relancée hors ligne, la barre n'en montrait plus aucune.
 */
export interface LabelsSnapshot {
  labels: Tag[];
  folderIds: string[];
  /** `labelUnreadServer` du dernier relevé : ses non-lus d'étiquette s'affichent ou non. */
  labelUnreadServer: boolean | null;
}

export async function labelsGet(key: string): Promise<LabelsSnapshot | undefined> {
  try {
    const db = await openDB();
    return await new Promise((resolve) => {
      const r = tx(db, SUBS, 'readonly').get(key);
      r.onsuccess = () => {
        const rec = r.result as Partial<LabelsSnapshot> | undefined;
        resolve(Array.isArray(rec?.labels)
          ? { labels: rec.labels, folderIds: rec.folderIds ?? [], labelUnreadServer: rec.labelUnreadServer ?? null }
          : undefined);
      };
      r.onerror = () => resolve(undefined);
    });
  } catch {
    return undefined;
  }
}

export async function labelsPut(key: string, snapshot: LabelsSnapshot): Promise<void> {
  if (withoutAccount(key)) return;
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const r = tx(db, SUBS, 'readwrite').put({ key, ...snapshot, cachedAt: Date.now() });
      r.onsuccess = () => resolve();
      r.onerror = () => resolve();
    });
  } catch {
    /* ignore */
  }
}

/**
 * Is this stored view the leaving account's? Keys start with the scope
 * (`7@1|…`, see `feedStore`); an `accountPrefix` of `7@` covers every server
 * of account 7. Keys without a scope (before 1.8.0) belong to no one any more
 * and go with the first logout, like those without an account (`@|…`, left by
 * a version before 1.12.0).
 */
export function ownedByAccount(key: string, accountPrefix: string): boolean {
  return key.startsWith(accountPrefix) || !key.includes('|') || withoutAccount(key);
}

/**
 * Forget the leaving account's cached lists and subscriptions snapshots — on
 * logout, so the next account on this browser never sees its feeds and
 * articles. Only that account's: the database is shared by every tab, and a
 * stale tab logging out wiped the views of the account open next to it. The
 * action queue stays: each action names its account and server, and is
 * replayed only under them.
 */
export async function clearOfflineViews(accountPrefix: string): Promise<void> {
  try {
    const db = await openDB();
    flushListWork();
    await new Promise<void>((resolve) => {
      const t = transactionOn(conn, db, [LISTS, SUBS], 'readwrite');
      for (const name of [LISTS, SUBS]) {
        const cur = t.objectStore(name).openCursor();
        cur.onsuccess = () => {
          const c = cur.result;
          if (!c) return;
          if (ownedByAccount(String(c.primaryKey), accountPrefix)) c.delete();
          c.continue();
        };
      }
      t.oncomplete = () => resolve();
      t.onerror = () => resolve();
      t.onabort = () => resolve();
    });
  } catch { /* storage unavailable */ }
}

/**
 * A stored list once a feed is gone: `null` when untouched, `'delete'` for
 * the feed's own lists (`<scope>|feed/12:…`), otherwise the articles left.
 */
export function withoutSource(
  record: Pick<ListRecord, 'key' | 'articles'>,
  scopePrefix: string,
  sourceId: string,
): 'delete' | Article[] | null {
  if (!record.key.startsWith(scopePrefix)) return null;
  if (record.key.startsWith(`${scopePrefix}${sourceId}:`)) return 'delete';
  if (!record.articles.some((a) => a.sourceId === sourceId)) return null;
  return record.articles.filter((a) => a.sourceId !== sourceId);
}

/** Unsubscribed: the feed's articles leave every list kept for this scope —
 *  the home view, reloaded offline, showed them again. */
export async function listsWithoutSource(scopePrefix: string, sourceId: string): Promise<void> {
  try {
    const db = await openDB();
    flushListWork();
    await new Promise<void>((resolve) => {
      const t = transactionOn(conn, db, LISTS, 'readwrite');
      // Les seules clés de la portée : parcourir toute la table désérialisait
      // chaque liste de chaque compte (plusieurs Mo après une préparation),
      // pendant que la transaction en écriture retenait les lectures.
      const cur = t.objectStore(LISTS).openCursor(IDBKeyRange.bound(scopePrefix, `${scopePrefix}￿`));
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return;
        const rec = c.value as ListRecord;
        const next = withoutSource(rec, scopePrefix, sourceId);
        if (next === 'delete') c.delete();
        else if (next) c.update({ ...rec, articles: next });
        c.continue();
      };
      t.oncomplete = () => resolve();
      t.onerror = () => resolve();
      t.onabort = () => resolve();
    });
  } catch { /* storage unavailable */ }
}

/**
 * Ce que cet onglet sait rangé de la file, clé par clé : l'action telle quelle
 * (les actions ne sont jamais modifiées sur place, l'identité suffit), ou
 * `null` quand le contenu n'est plus sûr (transaction échouée, base rouverte).
 */
const knownQueue = new Map<string, QueuedAction | null>();
/** La connexion sur laquelle `knownQueue` a été relevé : effacée par le
 *  navigateur, la base rouvre vide, et tout est à ranger de nouveau. */
let knownQueueDb: IDBDatabase | null = null;
/** La dernière file demandée : la base peut mettre du temps à s'ouvrir. */
let wantedQueue: QueuedAction[] = [];

/** Actions made offline, waiting to be replayed. Empty when unavailable. */
export async function queueGet(): Promise<QueuedAction[]> {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const req = tx(db, ACTIONS, 'readonly').getAll();
      req.onsuccess = () => {
        const stored = (req.result as QueuedAction[]) ?? [];
        // Pour retirer plus tard celles que la file n'a plus.
        for (const a of stored) if (!knownQueue.has(a.key)) knownQueue.set(a.key, null);
        resolve(stored);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

/**
 * Range la file, en n'écrivant que ce qui change depuis la dernière fois.
 * Tout réécrire à chaque geste faisait 245 000 écritures pour 700 articles
 * lus d'affilée, et l'app fermée aussitôt perdait en silence celles qui
 * attendaient. Chaque geste part tout de suite dans sa transaction, validée
 * sans attendre de réponse (`commit`) : rien n'est retenu dans la page. `false` :
 * refusé, l'appelant n'a plus que sa mémoire.
 */
export async function queuePut(actions: QueuedAction[]): Promise<boolean> {
  wantedQueue = actions;
  try {
    const db = await openDB();
    if (db !== knownQueueDb) {
      for (const key of knownQueue.keys()) knownQueue.set(key, null);
      knownQueueDb = db;
    }
    const wanted = new Map(wantedQueue.map((a) => [a.key, a]));
    const puts = wantedQueue.filter((a) => knownQueue.get(a.key) !== a);
    const gone = [...knownQueue.keys()].filter((key) => !wanted.has(key));
    if (puts.length || gone.length) await new Promise<void>((resolve) => {
      const store = tx(db, ACTIONS, 'readwrite');
      // Refusée (stockage plein, connexion perdue) : la prochaine écriture
      // reprend ces clés, retraits compris.
      const failed = () => {
        for (const key of [...puts.map((a) => a.key), ...gone]) knownQueue.set(key, null);
        resolve();
      };
      store.transaction.oncomplete = () => resolve();
      store.transaction.onabort = failed;
      store.transaction.onerror = failed;
      for (const a of puts) { store.put(a); knownQueue.set(a.key, a); }
      for (const key of gone) { store.delete(key); knownQueue.delete(key); }
      store.transaction.commit?.();
    });
    // Une demande plus récente a pu prendre le relais : la sienne en répond.
    return actions.every((a) => knownQueue.get(a.key) === a || !wantedQueue.includes(a));
  } catch {
    return false; // storage unavailable — the in-memory queue still serves
  }
}
