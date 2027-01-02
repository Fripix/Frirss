import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeConnection, fakeIdb as idb } from '../test/fakeIdb';
import type { QueuedAction } from './actionQueue';

/*
 * La file des gestes hors ligne vidait puis réécrivait TOUT à chaque geste :
 * 700 articles lus d'affilée faisaient 245 000 écritures, et l'app fermée deux
 * secondes plus tard annulait celles qui attendaient. Environ 200 à 400 gestes
 * restaient, sans un mot. Une écriture ne porte plus que sur ce qui change.
 */
const action = (id: string, more: Partial<QueuedAction> = {}): QueuedAction => ({
  key: `7@1|${id}|read`, articleId: id, type: 'read', value: true, at: 1, attempts: 0, scope: '7@1', ...more,
});
const records = () => idb.db.stores.actions as Map<string, QueuedAction>;
const stored = () => [...records().values()].map((a) => a.articleId).sort();

let store: typeof import('./offlineStore');
beforeEach(async () => {
  idb.reset();
  vi.resetModules();
  vi.doMock('./idbConnection', () => fakeConnection);
  store = await import('./offlineStore');
});

describe('queuePut', () => {
  it('n’écrit que ce qui change : 700 gestes font 700 écritures', async () => {
    await store.queueGet();
    let queue: QueuedAction[] = [];
    const writes: Promise<unknown>[] = [];
    for (let i = 0; i < 700; i++) {
      queue = [...queue, action(`a${i}`)];
      writes.push(store.queuePut(queue));
      await Promise.resolve();
    }
    await Promise.all(writes);
    expect(idb.ops.length).toBe(700);
    expect(stored()).toHaveLength(700);
  });

  it('envoie chaque geste au stockage sans attendre la fin du précédent', async () => {
    await store.queueGet();
    const a = action('a');
    void store.queuePut([a]);
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(() => r(null))); });
    void store.queuePut([a, action('b')]);
    await new Promise((r) => { queueMicrotask(() => queueMicrotask(() => r(null))); });
    // Aucune transaction n'a encore abouti (elles le font au tour suivant).
    expect(stored()).toEqual([]);
    expect(idb.ops).toEqual(['actions.put 7@1|a|read', 'actions.put 7@1|b|read']);
    // Validées d'emblée : fermer la page ne les annule pas.
    expect(idb.committed).toBe(2);
  });

  it('remplace une action, en retire une, garde les autres', async () => {
    await store.queueGet();
    const [a, b, c] = [action('a'), action('b'), action('c')];
    await store.queuePut([a, b, c]);
    idb.ops = [];
    await store.queuePut([a, { ...b, value: false }]);
    expect([...idb.ops].sort()).toEqual(['actions.delete 7@1|c|read', 'actions.put 7@1|b|read']);
    expect(stored()).toEqual(['a', 'b']);
    expect(records().get('7@1|b|read')?.value).toBe(false);
  });

  it('une file inchangée n’écrit rien', async () => {
    await store.queueGet();
    const a = action('a');
    await store.queuePut([a]);
    idb.ops = [];
    await store.queuePut([a]);
    expect(idb.ops).toEqual([]);
  });

  it('retire une action rangée par la version précédente', async () => {
    records().set('7@1|vieux|read', action('vieux'));
    records().set('sans-portee|read', { ...action('nu'), key: 'sans-portee|read', scope: undefined });
    const [nu] = (await store.queueGet()).filter((a) => !a.scope);
    // Adoptée : elle change de clé, l'ancienne ne doit pas rester.
    await store.queuePut([{ ...nu, key: '7@1|nu|read', scope: '7@1' }]);
    expect([...records().keys()]).toEqual(['7@1|nu|read']);
  });

  it('une écriture refusée est refaite à la suivante, retrait compris', async () => {
    await store.queueGet();
    const [a, b, c] = [action('a'), action('b'), action('c')];
    await store.queuePut([a]);
    idb.failing = true;
    await store.queuePut([b]); // ajout de b et retrait de a, refusés ensemble
    expect(stored()).toEqual(['a']);
    idb.failing = false;
    await store.queuePut([b, c]);
    expect(stored()).toEqual(['b', 'c']);
  });

  it('stockage effacé par le navigateur : la file entière est rangée de nouveau', async () => {
    await store.queueGet();
    const [a, b] = [action('a'), action('b')];
    await store.queuePut([a, b]);
    idb.wipe();
    await store.queuePut([a, b, action('c')]);
    expect(stored()).toEqual(['a', 'b', 'c']);
  });

  it('n’efface pas ce qu’un autre onglet a rangé', async () => {
    await store.queueGet();
    records().set('7@1|ailleurs|read', action('ailleurs'));
    await store.queuePut([action('a')]);
    expect(stored()).toEqual(['a', 'ailleurs']);
  });

  it('une file illisible au départ n’est pas vidée par le premier geste', async () => {
    records().set('7@1|vieux|read', action('vieux'));
    idb.unavailable = true;
    expect(await store.queueGet()).toEqual([]);
    idb.unavailable = false;
    await store.queuePut([action('a')]);
    expect(stored()).toEqual(['a', 'vieux']);
  });

  it('sans IndexedDB (navigation privée), rien ne casse, et le refus est dit', async () => {
    idb.unavailable = true;
    await expect(store.queueGet()).resolves.toEqual([]);
    await expect(store.queuePut([action('a')])).resolves.toBe(false);
  });

  it('gestes faits pendant l’ouverture de la base : le dernier état est rangé', async () => {
    const [a, b] = [action('a'), action('b')];
    await Promise.all([store.queuePut([a]), store.queuePut([a, b])]);
    expect(stored()).toEqual(['a', 'b']);
  });
});
