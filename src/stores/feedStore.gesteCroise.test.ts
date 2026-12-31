// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Subscription } from '../types';

const fake = vi.hoisted(() => ({ current: null as unknown as import('../test/fakeFreshrss').FakeFreshrss }));
vi.mock('../api/client', () => ({
  default: {
    get: (...a: Parameters<typeof fake.current.client.get>) => fake.current.client.get(...a),
    post: (...a: Parameters<typeof fake.current.client.post>) => fake.current.client.post(...a),
  },
}));
const disk = vi.hoisted(() => new Map<string, Record<string, unknown>>());
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async (key: string) => disk.get(key)),
  listPut: vi.fn(async (key: string, articles: unknown, continuation: unknown) => { disk.set(key, { key, articles, continuation, cachedAt: Date.now() }); }),
  listEvictOlderThan: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
  articleFind: vi.fn(async () => undefined), clearOfflineViews: vi.fn(async () => {}),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { useFeedStore, __resetNewArticlesStateForTests } from './feedStore';
import { useUiStore } from './uiStore';
import { useAuthStore } from './authStore';
import { FakeFreshrss } from '../test/fakeFreshrss';
import { pendingUndo } from '../lib/pendingUndo';

/*
 * Un geste qui croise un marquage de masse encore en cours (campagne 4 : T3-2,
 * T3-3, T3-4, T3-5) : le dernier geste gagne, à l'écran comme chez FreshRSS.
 */
const f1 = { id: 'feed/1', title: 'Un', categories: [] } as unknown as Subscription;
const f2 = { id: 'feed/2', title: 'Deux', categories: [] } as unknown as Subscription;
let server: FakeFreshrss;
const store = () => useFeedStore.getState();
const settle = () => new Promise((r) => setTimeout(r, 25));
const calm = async () => { await settle(); await vi.waitFor(() => expect(store().loading || store().revalidating || store().loadingMore).toBe(false)); await settle(); };
const row = (id: string) => store().articles.find((a) => a.id === id)!;
/** Retient la première requête dont l'adresse contient `part`. */
function hold(part: string) {
  let release = () => {};
  let seen = false;
  const gate = new Promise<void>((r) => { release = r; });
  server.before = (path) => { if (!seen && path.includes(part)) { seen = true; return gate; } };
  return { release: () => { server.before = () => {}; release(); }, asked: () => vi.waitFor(() => expect(seen).toBe(true)) };
}

beforeEach(() => {
  __resetNewArticlesStateForTests();
  localStorage.clear();
  disk.clear();
  server = new FakeFreshrss();
  fake.current = server;
  useUiStore.setState({ toasts: [], articleOrder: 'newest', articleSort: 'received', markAllJumpNext: false, confirmMarkAll: false } as never);
  useAuthStore.setState({ activeServerId: String(Number(useAuthStore.getState().activeServerId ?? 0) + 1), backendToken: 'x', isAuthenticated: true });
  useFeedStore.setState({
    subscriptions: [f1, f2], unreadCounts: {}, articles: [], continuation: null, selectedFeed: null, selectedArticle: null,
    filter: 'all', searchQuery: '', randomView: false, newInView: 0, savedList: null, loading: false, revalidating: false, loadingMore: false, labels: [], listFailed: false,
  });
});

describe('un geste croise un marquage de masse', () => {
  it('« non lu » pendant « Lu au-dessus » : l’article reste non lu', async () => {
    const ids = Array.from({ length: 6 }, (_, i) => server.add(i, 'feed/1'));
    store().selectView(f1, 'all'); await calm();
    const wait = hold('/items/ids');
    const run = store().markReadRelative(row(ids[0]), 'above');
    await wait.asked();
    await store().toggleRead(row(ids[3]));
    wait.release();
    await run; await calm();
    expect(row(ids[3]).read).toBe(false);
    expect(server.unread()).toEqual([0, 3]);
  });

  it('« non lu » pendant « Tout lu », puis une autre vue : le geste tient', async () => {
    const ids = Array.from({ length: 5 }, (_, i) => server.add(i, 'feed/1', { read: i === 2 }));
    server.add(50, 'feed/2');
    store().selectView(f1, 'all'); await calm();
    await store().syncCounts();
    const wait = hold('/items/ids');
    const run = store().markAllAsRead();
    await wait.asked();
    await store().toggleRead(row(ids[2]));
    store().selectView(f2, 'all');
    wait.release();
    await run; await calm();
    expect(server.unread()).toEqual([2, 50]);
    expect(store().unreadCounts['feed/1']).toBe(1);
  });

  it('« Lu en dessous » pendant le chargement de la suite : ses lignes arrivent lues', async () => {
    const ids = Array.from({ length: 90 }, (_, i) => server.add(i, 'feed/1'));
    store().selectView(f1, 'all'); await calm();
    const before = store().articles.length;
    expect(before).toBeLessThan(90);
    // La page est lue par FreshRSS avant le marquage, et arrive après.
    const get = server.client.get.bind(server.client);
    let release = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    server.client.get = (async (...a: Parameters<typeof get>) => {
      const answer = await get(...a);
      if (JSON.stringify(a).includes('"c":')) await gate;
      return answer;
    }) as typeof get;
    const more = store().loadMore();
    await settle();
    await store().markReadRelative(row(ids[80]), 'below');
    release();
    await more; await calm();
    expect(store().articles.length).toBeGreaterThan(before);
    expect(store().articles.filter((a) => !a.read)).toHaveLength(10);
    expect(server.unread()).toHaveLength(10);
  });

  it('recherche refermée, ✓ sur un résultat encore affiché, coupure : la liste d’avant revient', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => server.add(i, 'feed/1'));
    store().selectView(f1, 'all'); await calm();
    const kept = store().articles.length;
    useFeedStore.setState({ searchQuery: 'x', articles: store().articles.slice(0, 2), continuation: null });
    server.before = (path) => (path.includes('/stream/contents') ? new Promise(() => {}) : undefined);
    store().clearSearch();
    await store().toggleRead(row(ids[11]));
    server.before = () => {};
    server.failing.add('/stream/');
    store().selectView(f2, 'all'); await settle();
    store().selectView(f1, 'all'); await calm();
    expect(store().articles).toHaveLength(kept);
    expect(row(ids[11]).read).toBe(true);
  });
});

/* Relecture de la 1.12.1 : ce que les corrections ci-dessus avaient cassé. */
describe('remis en non lu, puis relu, pendant un marquage de masse', () => {
  /** « Tout lu » sur feed/1 attend son relevé, et l'on est passé sur feed/2. */
  async function toutLuPuisAutreVue() {
    const ids = Array.from({ length: 5 }, (_, i) => server.add(i, 'feed/1', { read: i === 2 }));
    const autres = [server.add(50, 'feed/2'), server.add(51, 'feed/2', { read: true })];
    store().selectView(f1, 'all'); await calm();
    await store().syncCounts();
    const x = row(ids[2]);
    const wait = hold('/items/ids');
    const run = store().markAllAsRead();
    await wait.asked();
    return { x, ids, autres, wait, run };
  }

  it('« Tout lu », autre vue : un article rouvert reste lu', async () => {
    const { x, wait, run } = await toutLuPuisAutreVue();
    await store().toggleRead(x);
    store().selectView(f2, 'all'); await settle();
    store().selectArticle({ ...x, read: false });
    wait.release();
    await run; await calm();
    expect(server.unread()).toEqual([50]);
    expect(store().unreadCounts['feed/1'] ?? 0).toBe(0);
  });

  it('« Tout lu », borne en vol : un ✓ posé pendant ce temps tient', async () => {
    const { x, wait, run } = await toutLuPuisAutreVue();
    await store().toggleRead(x);
    store().selectView(f2, 'all'); await settle();
    wait.release();
    const borne = hold('/mark-all-as-read');
    await borne.asked();
    const lu = store().toggleRead({ ...x, read: false });
    await settle();
    borne.release();
    await Promise.all([run, lu]); await calm();
    expect(server.unread()).toEqual([50]);
  });

  it('« Tout lu » d’un flux : le compteur d’un autre ne compte pas deux fois', async () => {
    const { autres, wait, run } = await toutLuPuisAutreVue();
    store().selectView(f2, 'all'); await settle(); await vi.waitFor(() => expect(row(autres[1])).toBeTruthy());
    await store().toggleRead(row(autres[1]));
    server.failing.add('/unread-count');
    wait.release();
    await run; await settle();
    expect(store().unreadCounts['feed/2']).toBe(2);
    expect(server.unread()).toEqual([50, 51]);
  });

  it('« Lu en dessous » en attente : un article rouvert est lu partout', async () => {
    const ids = Array.from({ length: 6 }, (_, i) => server.add(i, 'feed/1', { read: i === 1 }));
    store().selectView(f1, 'all'); await calm();
    const wait = hold('/edit-tag');
    const enVol = store().toggleRead(row(ids[5]));
    await wait.asked();
    const run = store().markReadRelative(row(ids[4]), 'below');
    void store().toggleRead(row(ids[1]));
    store().selectArticle(row(ids[1]));
    wait.release();
    await Promise.all([enVol, run]); await calm();
    expect(row(ids[1]).read).toBe(true);
    expect(server.unread()).toEqual([4]);
  });
});

describe('un « Annuler » interrompu croise la suite', () => {
  beforeEach(() => { pendingUndo.clear(); });
  const lus = (from: number, to: number) => server.unread().filter((n) => n >= from && n <= to);
  /** « Tout lu » sur `feed`, « Annuler », et FreshRSS refuse : tout reste à rendre. */
  async function annulerInterrompu(feed: Subscription | null) {
    store().selectView(feed, 'all'); await calm();
    await store().markAllAsRead(); await calm();
    server.failing.add('/edit-tag');
    await useUiStore.getState().toasts.at(-1)!.action!.run(); await calm();
    server.failing.clear();
  }
  const reprendre = async () => { await store().replayQueue(); await calm(); };

  it('« Lu en dessous » sur ces articles : ils restent lus', async () => {
    const ids = Array.from({ length: 6 }, (_, i) => server.add(i, 'feed/1'));
    await annulerInterrompu(f1);
    await store().markReadRelative(row(ids[4]), 'below');
    await reprendre();
    expect(server.unread()).toEqual([4, 5]);
  });

  it('« Lu au-dessus » aussi', async () => {
    const ids = Array.from({ length: 6 }, (_, i) => server.add(i, 'feed/1'));
    await annulerInterrompu(f1);
    await store().markReadRelative(row(ids[1]), 'above');
    await reprendre();
    expect(server.unread()).toEqual([0, 1]);
  });

  it('« Tout lu » d’un flux, le reste venant de l’accueil : ce flux reste lu, les autres reviennent', async () => {
    for (let i = 0; i < 4; i++) server.add(i, 'feed/1');
    for (let i = 10; i < 13; i++) server.add(i, 'feed/2');
    await annulerInterrompu(null);
    store().selectView(f1, 'all'); await calm();
    await store().markAllAsRead();
    await reprendre();
    expect(lus(0, 9)).toEqual([]);
    expect(lus(10, 19)).toEqual([10, 11, 12]);
  });

  it('la reprise ne raccourcit pas la liste, et ses lignes redeviennent non lues', async () => {
    for (let i = 0; i < 90; i++) server.add(i, 'feed/1');
    await annulerInterrompu(f1);
    await store().loadMore(); await calm();
    const longueur = store().articles.length;
    expect(longueur).toBe(90);
    await reprendre();
    expect(store().articles).toHaveLength(longueur);
    expect(store().articles.every((a) => !a.read)).toBe(true);
    expect(store().newInView).toBe(0);
    expect(store().unreadCounts['feed/1']).toBe(90);
  });
});

