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
    return await new Promise((resolve) => {
      const r = tx(db, LISTS, 'readonly').get(key);
      r.onsuccess = () => resolve(r.result as ListRecord | undefined);
      r.onerror = () => resolve(undefined);
    });
  } catch {
    return undefined;
  }
}

/**
 * Range une liste. `cachedAt` : à passer pour un report d'état sur une liste
 * qu'on n'a pas relue. Sa date dit quand elle a été LUE (`offlineViewList` la
 * compare à celle des autres listes), pas quand un geste l'a touchée.
 * `receptionOrder` : voir `ViewList` ; un simple champ de plus, sans migration.
 */
export async function listPut(
  key: string, articles: Article[], continuation: string | null, cachedAt = Date.now(), receptionOrder = false,
): Promise<void> {
  if (withoutAccount(key)) return;
  try {
    const db = await openDB();
    const record: ListRecord = { key, articles, continuation, cachedAt };
    if (receptionOrder) record.receptionOrder = true;
    await new Promise<void>((resolve) => {
      const r = tx(db, LISTS, 'readwrite').put(record);
      r.onsuccess = () => resolve();
      r.onerror = () => resolve();
    });
  } catch {
    /* ignore */
  }
}

/**
 * Applique `change` aux listes présentes, sans les redater (voir `listPut`).
 * Une seule transaction, lecture comprise : une liste fraîche rangée entre une
 * lecture et une écriture séparées serait écrasée par sa vieille version. Rendre
 * le tableau reçu n'écrit rien.
 */
export async function listsPatch(keys: readonly string[], change: (articles: Article[]) => Article[]): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const store = tx(db, LISTS, 'readwrite');
      store.transaction.oncomplete = () => resolve();
      store.transaction.onabort = () => resolve();
      store.transaction.onerror = () => resolve();
      for (const key of keys) {
        const r = store.get(key);
        r.onsuccess = () => {
          const record = r.result as ListRecord | undefined;
          if (!record) return;
          const articles = change(record.articles);
          if (articles !== record.articles) store.put({ ...record, articles });
        };
      }
    });
  } catch {
    /* ignore */
  }
}

export async function listEvictOlderThan(ts: number): Promise<void> {
  try {
    const db = await openDB();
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

/** Actions made offline, waiting to be replayed. Empty when unavailable. */
export async function queueGet(): Promise<QueuedAction[]> {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const req = tx(db, ACTIONS, 'readonly').getAll();
      req.onsuccess = () => resolve((req.result as QueuedAction[]) ?? []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

/** Replace the whole queue (it is small — merging keeps it that way). */
export async function queuePut(actions: QueuedAction[]): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const store = tx(db, ACTIONS, 'readwrite');
      const clear = store.clear();
      clear.onsuccess = () => {
        for (const a of actions) store.put(a);
        resolve();
      };
      clear.onerror = () => reject(clear.error);
    });
  } catch { /* storage unavailable — the in-memory queue still serves */ }
}
