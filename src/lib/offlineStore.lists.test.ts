import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeConnection, fakeIdb as idb } from '../test/fakeIdb';
import type { ListRecord } from './offlineStore';
import type { Article } from '../types';

/*
 * Chaque geste réécrit des listes entières. Une rafale en faisait attendre des
 * centaines, et la file des gestes, rangée derrière elles, disparaissait avec
 * l'app fermée. Les écritures d'une même liste se regroupent, sans rien changer
 * à ce qu'on lit ensuite : c'est l'ordre des appels qui compte.
 */
let store: typeof import('./offlineStore');
beforeEach(async () => {
  idb.reset();
  vi.resetModules();
  vi.doMock('./idbConnection', () => fakeConnection);
  store = await import('./offlineStore');
});

const rows = (n: number, read = false): Article[] =>
  Array.from({ length: n }, (_, i) => ({ id: `a${i}`, sourceId: 'feed/1', read }) as Article);
const markRead = (id: string) => (list: Article[]) =>
  (list.some((a) => a.id === id && !a.read) ? list.map((a) => (a.id === id ? { ...a, read: true } : a)) : list);
const list = (key: string) => idb.db.stores.lists.get(key) as ListRecord | undefined;
const readIds = (key: string) => list(key)?.articles.filter((a) => a.read).map((a) => a.id);

describe('écritures des listes gardées', () => {
  it('une rafale de gestes réécrit la liste quelques fois, pas une fois par geste', async () => {
    await store.listPut('7@1|:all', rows(200), null);
    idb.ops = [];
    let shown = rows(200);
    const done: Promise<void>[] = [];
    for (let i = 0; i < 200; i++) {
      shown = markRead(`a${i}`)(shown);
      done.push(store.listPut('7@1|:all', shown, null), store.listsPatch(['7@1|:all', '7@1|feed/1:all'], markRead(`a${i}`)));
    }
    await Promise.all(done);
    expect(idb.ops.length).toBeLessThanOrEqual(4);
    expect(readIds('7@1|:all')).toHaveLength(200);
  });

  it('le premier report part tout de suite, le dernier n’est jamais oublié', async () => {
    await store.listPut('k|1', rows(3), 'suite', 42);
    await Promise.all(['a0', 'a1', 'a2'].map((id) => store.listsPatch(['k|1'], markRead(id))));
    expect(readIds('k|1')).toEqual(['a0', 'a1', 'a2']);
    // Ni la date de lecture ni la suite ne bougent.
    expect(list('k|1')).toMatchObject({ cachedAt: 42, continuation: 'suite' });
  });

  it('une lecture voit les reports demandés avant elle', async () => {
    await store.listPut('k|1', rows(3), null);
    for (const id of ['a0', 'a1', 'a2']) void store.listsPatch(['k|1'], markRead(id));
    const seen = await store.listGet('k|1');
    expect(seen?.articles.every((a) => a.read)).toBe(true);
  });

  it('la déconnexion efface aussi ce qui attendait', async () => {
    void store.listPut('7@1|:all', rows(1), null);
    void store.listPut('7@1|:all', rows(2), null);
    void store.listPut('7@1|:all', rows(3), null);
    void store.listPut('9@1|:all', rows(1), null);
    await store.clearOfflineViews('7@');
    await new Promise((r) => { setTimeout(r, 30); });
    expect([...idb.db.stores.lists.keys()]).toEqual(['9@1|:all']);
  });

  it('un report ne crée pas une liste absente, et une liste refusée n’arrête pas les autres', async () => {
    await store.listsPatch(['k|absente'], markRead('a0'));
    expect(list('k|absente')).toBeUndefined();
    idb.failing = true;
    const refused = store.listPut('k|1', rows(1), null);
    await Promise.resolve();
    await Promise.resolve();
    idb.failing = false;
    await Promise.all([refused, store.listPut('k|1', rows(2), null)]);
    expect(list('k|1')?.articles).toHaveLength(2);
  });

  it('une plage sur cent flux ne demande pas une transaction par liste', async () => {
    const keys = Array.from({ length: 100 }, (_, i) => `7@1|feed/${i}:all`);
    for (const key of keys) await store.listPut(key, rows(2), null);
    idb.transactions = 0;
    await Promise.all([store.listsPatch(keys, markRead('a0')), store.listsPatch(keys, markRead('a1'))]);
    expect(idb.transactions).toBe(2); // la première, puis ce qui a attendu
    expect(keys.every((key) => readIds(key)?.length === 2)).toBe(true);
  });

  it('une liste refusée n’emporte pas celles qui partaient avec elle', async () => {
    for (const key of ['k|1', 'k|2', 'k|3']) await store.listPut(key, rows(2), null);
    idb.refuses = (rec) => rec.key === 'k|2';
    await Promise.all([
      store.listsPatch(['k|1', 'k|2', 'k|3'], markRead('a0')),
      store.listsPatch(['k|1', 'k|2', 'k|3'], markRead('a1')),
    ]);
    expect([readIds('k|1'), readIds('k|2'), readIds('k|3')]).toEqual([['a0', 'a1'], [], ['a0', 'a1']]);
  });

  it('un lot refusé après une déconnexion ne ramène rien', async () => {
    for (const key of ['7@1|1', '7@1|2']) await store.listPut(key, rows(1), null);
    idb.refuses = (rec) => rec.key === '7@1|2';
    const patched = store.listsPatch(['7@1|1', '7@1|2'], markRead('a0'));
    await Promise.all([patched, store.clearOfflineViews('7@')]);
    await new Promise((r) => { setTimeout(r, 30); });
    expect(idb.db.stores.lists.size).toBe(0);
  });

  it('une grande liste refusée : le geste fait pendant qu’elle attendait reste sur l’ancienne', async () => {
    await store.listPut('k|1', rows(2), null);
    idb.refuses = (rec) => (rec as ListRecord).articles.length > 5;
    await Promise.all([
      store.listsPatch(['k|1'], markRead('a0')),
      store.listPut('k|1', rows(50), null),
      store.listsPatch(['k|1'], markRead('a1')),
    ]);
    expect(list('k|1')?.articles).toHaveLength(2);
    expect(readIds('k|1')).toEqual(['a0', 'a1']);
  });

  it('stockage effacé pendant une écriture : la suivante va dans la nouvelle base', async () => {
    const lost = store.listPut('k|1', rows(1), null);
    await Promise.resolve();
    await Promise.resolve();
    idb.wipe();
    await Promise.all([lost, store.listPut('k|1', rows(2), null)]);
    expect(list('k|1')?.articles).toHaveLength(2);
  });

  it('même résultat qu’une exécution dans l’ordre, quelle que soit la suite d’appels', async () => {
    let seed = 7;
    const pick = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let round = 0; round < 40; round++) {
      idb.reset();
      const model = new Map<string, Article[]>();
      const done: Promise<unknown>[] = [];
      for (let step = 0; step < 25; step++) {
        const key = `7@1|${pick(3)}`;
        const op = pick(8);
        if (op < 3) {
          const next = rows(1 + pick(6));
          model.set(key, next);
          done.push(store.listPut(key, next, null));
        } else if (op < 6) {
          const change = markRead(`a${pick(6)}`);
          const before = model.get(key);
          if (before) model.set(key, change(before));
          done.push(store.listsPatch([key], change));
        } else if (op === 6) {
          const expected = model.get(key);
          done.push(store.listGet(key).then((r) => { expect(r?.articles).toEqual(expected); }));
        } else if (pick(3) === 0) {
          model.clear();
          done.push(store.clearOfflineViews('7@'));
        }
        if (pick(3) === 0) await new Promise((r) => { setTimeout(r, pick(3)); });
      }
      await Promise.all(done);
      expect(Object.fromEntries([...idb.db.stores.lists].map(([k, r]) => [k, (r as ListRecord).articles])))
        .toEqual(Object.fromEntries(model));
    }
  });
});

describe('articleFind', () => {
  beforeEach(() => {
    (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = { bound: (lower: string, upper: string) => ({ lower, upper }) };
  });
  const is = (id: string) => (a: Article) => a.id === id;

  it('entre deux copies, rend celle de la liste lue le plus récemment', async () => {
    const copy = (title: string) => [{ id: 'x', title } as Article];
    await store.listPut('7@1|:all', copy('accueil, ancien'), null, 1000);
    await store.listPut('7@1|feed/1:all', copy('flux, récent'), null, 3000);
    await store.listPut('7@1|feed/1:prepared', copy('préparé'), null, 2000);
    await store.listPut('7@1|feed/2:all', rows(3), null, 4000); // plus récente, sans l'article
    expect((await store.articleFind('7@1|', is('x')))?.title).toBe('flux, récent');
  });

  it('jamais celui d’un autre serveur ou d’un autre compte', async () => {
    for (const key of ['7@2|:all', '7@12|:all', '9@1|:all', '17@1|:all']) await store.listPut(key, rows(1), null);
    expect(await store.articleFind('7@1|', is('a0'))).toBeUndefined();
  });

  it('rien sans stockage', async () => {
    idb.unavailable = true;
    expect(await store.articleFind('7@1|', is('a0'))).toBeUndefined();
  });
});
