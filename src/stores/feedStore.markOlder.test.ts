// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Article, Subscription } from '../types';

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
  listPut: vi.fn(async (key: string, articles: unknown, continuation: unknown, cachedAt = Date.now(), receptionOrder = false, bound?: string) => {
    disk.set(key, { key, articles, continuation, cachedAt, ...(receptionOrder ? { receptionOrder } : {}), ...(bound ? { bound } : {}) });
  }),
  listEvictOlderThan: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined),
  subsPut: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []),
  queuePut: vi.fn(async () => {}),
  articleFind: vi.fn(async () => undefined),
  clearOfflineViews: vi.fn(async () => {}),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string, o?: { count?: number }) => (o?.count === undefined ? k : `${k}:${o.count}`) } }));

import { useFeedStore, __resetNewArticlesStateForTests } from './feedStore';
import { useUiStore } from './uiStore';
import { useAuthStore } from './authStore';
import { FakeFreshrss } from '../test/fakeFreshrss';

/** « Tout lu » réduit aux articles reçus il y a plus d'un, trois ou sept jours. */
const CAT = 'user/-/label/Presse';
const f1 = { id: 'feed/1', title: 'Un', categories: [{ id: CAT, label: 'Presse' }] } as Subscription;
const f2 = { id: 'feed/2', title: 'Deux', categories: [{ id: CAT, label: 'Presse' }] } as Subscription;

let server: FakeFreshrss;
const store = () => useFeedStore.getState();
const at = (a: Article) => Number(BigInt(`0x${a.id.slice(a.id.lastIndexOf('/') + 1)}`) / 1_000_000n) - 1_700_000_000;
const shown = () => store().articles.map(at);
const lastToast = () => useUiStore.getState().toasts.at(-1);
const settle = () => new Promise((r) => setTimeout(r, 20));

async function open(feed: Subscription | null, filter: 'all' | 'unread' = 'unread') {
  store().selectView(feed, filter);
  await vi.waitFor(() => { expect(store().loading || store().revalidating).toBe(false); });
  await settle();
}
beforeEach(() => {
  __resetNewArticlesStateForTests();
  localStorage.clear();
  disk.clear();
  server = new FakeFreshrss();
  server.categories = { 'feed/1': CAT, 'feed/2': CAT };
  fake.current = server;
  useUiStore.setState({ toasts: [], articleOrder: 'newest', articleSort: 'received', markAllJumpNext: false });
  // Un compte neuf à chaque test : ses vues en mémoire ne sont celles de personne.
  useAuthStore.setState({ activeServerId: String(Number(useAuthStore.getState().activeServerId ?? 0) + 1), backendToken: 'x', isAuthenticated: true });
  useFeedStore.setState({
    subscriptions: [f1, f2], unreadCounts: {}, articles: [], continuation: null, selectedFeed: null, selectedArticle: null,
    filter: 'all', searchQuery: '', randomView: false, newInView: 0, savedList: null, loading: false, revalidating: false, labels: [], listFailed: false,
  });
});

const DAY = 86_400;
/** Le « maintenant » des tests : trente jours après le zéro du faux FreshRSS. */
const NOW = 30 * DAY;
const ago = (days: number) => NOW - days * DAY;
beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue((1_700_000_000 + NOW) * 1000); });
afterEach(() => { vi.restoreAllMocks(); });

describe('« Tout lu » : plus vieux que…', () => {
  it('ne marque que les anciens, garde les autres à l’écran et au compteur, et s’annule', async () => {
    for (const d of [10, 5, 2, 0.5, 0.1]) server.add(ago(d), 'feed/1');
    await store().syncCounts();
    await open(f1);
    store().prepareMarkAllUndo();
    await vi.waitFor(() => { expect(store().markAllOlder).toEqual({ 1: 3, 3: 2, 7: 1 }); });
    expect(store().markAllCount).toBe(5);

    await store().markAllAsRead(3);
    expect(server.unread()).toEqual([ago(2), ago(0.5), ago(0.1)]);
    expect(shown().sort((a, b) => a - b)).toEqual([ago(2), ago(0.5), ago(0.1)]);
    expect(lastToast()?.message).toBe('toast.markedRead:2');
    await settle();
    expect(store().unreadCounts['feed/1']).toBe(3);
    // Ce qui reste n'est pas une arrivée.
    expect(store().newInView).toBe(0);

    await lastToast()!.action!.run();
    expect(server.unread()).toHaveLength(5);
  });

  it('le « Tout lu » suivant va jusqu’au bout, pas à la borne d’avant', async () => {
    for (const d of [10, 2, 0.1]) server.add(ago(d), 'feed/1');
    await open(f1);
    await store().markAllAsRead(7);
    expect(server.unread()).toEqual([ago(2), ago(0.1)]);
    await store().markAllAsRead();
    expect(server.unread()).toEqual([]);
  });

  it('atteint les anciens jamais chargés, et la suite de la liste reste demandable', async () => {
    for (let i = 1; i <= 60; i++) server.add(ago(5) + i, 'feed/1');
    for (let i = 1; i <= 70; i++) server.add(ago(0.5) + i, 'feed/1');
    await open(f1);
    expect(shown()).toHaveLength(50);
    await store().markAllAsRead(3);
    expect(server.unread()).toHaveLength(70);
    expect(shown()).toHaveLength(50);
    await store().loadMore();
    expect(shown()).toHaveLength(70);
  });

  it('« Plus anciens d’abord » : la liste repart des plus anciens qui restent', async () => {
    useUiStore.setState({ articleOrder: 'oldest' });
    for (let i = 1; i <= 60; i++) server.add(ago(5) + i, 'feed/1');
    for (let i = 1; i <= 10; i++) server.add(ago(0.5) + i, 'feed/1');
    await open(f1);
    await store().markAllAsRead(3);
    await vi.waitFor(() => { expect(shown()).toHaveLength(10); });
    expect(shown()[0]).toBe(ago(0.5) + 1);
  });

  it('sous « Tous », les lignes restent : seules les anciennes passent lues', async () => {
    for (const d of [10, 0.1]) server.add(ago(d), 'feed/1');
    await open(f1, 'all');
    await store().markAllAsRead(7);
    expect(store().articles.map((a) => [at(a), a.read])).toEqual([[ago(0.1), false], [ago(10), true]]);
  });

  it('une catégorie : chaque flux garde ses récents, et l’on ne passe pas à la suivante', async () => {
    useUiStore.setState({ markAllJumpNext: true });
    server.add(ago(10), 'feed/1'); server.add(ago(0.1), 'feed/1'); server.add(ago(0.2), 'feed/2');
    await store().syncCounts();
    await open({ id: CAT, title: 'Presse' } as Subscription);
    await store().markAllAsRead(7);
    await settle();
    expect(store().unreadCounts).toMatchObject({ 'feed/1': 1, 'feed/2': 1 });
    expect(store().selectedFeed?.id).toBe(CAT);
  });

  it('des arrivées pendant la question ne sont annoncées qu’une fois', async () => {
    for (const d of [10, 5, 2, 0.5, 0.1]) server.add(ago(d), 'feed/1');
    await store().syncCounts();
    await open(f1);
    store().prepareMarkAllUndo();
    await settle();
    server.add(NOW + 1, 'feed/1'); server.add(NOW + 2, 'feed/1');
    await store().syncCounts();
    expect(store().newInView).toBe(2);
    await store().markAllAsRead(3);
    await settle();
    expect(store().newInView).toBe(2);
    expect(store().unreadCounts['feed/1']).toBe(5);
  });

  it('tout est assez ancien : la liste est finie, sans promettre une suite', async () => {
    for (let i = 1; i <= 60; i++) server.add(ago(5) + i, 'feed/1');
    await open(f1);
    expect(store().continuation).not.toBeNull();
    await store().markAllAsRead(1);
    expect(server.unread()).toEqual([]);
    expect(store()).toMatchObject({ articles: [], continuation: null });
  });

  it('trop d’articles pour les relever : la question sait que rien ne s’annulera', async () => {
    for (let i = 1; i <= 25_100; i++) server.add(ago(10) + i, 'feed/1');
    await open(f1);
    store().prepareMarkAllUndo();
    await vi.waitFor(() => { expect(store().markAllUnsure).toBe('capped'); }, 5000);
    expect(store().markAllOlder).toBeNull();
  });

  it('non-lus illisibles : « plus vieux que… » ne part pas, et le dit', async () => {
    server.add(ago(10), 'feed/1');
    await open(f1);
    const get = server.client.get;
    server.client = { ...server.client, get: (async (...a: Parameters<typeof get>) => {
      if (JSON.stringify(a).includes('items/ids')) throw new Error('502');
      return get(...a);
    }) as typeof get };
    store().prepareMarkAllUndo();
    await vi.waitFor(() => { expect(store().markAllUnsure).toBe('failed'); });
    await store().markAllAsRead(3);
    expect(server.unread()).toHaveLength(1);
    expect(lastToast()?.message).toBe('toast.markAllUnknown');
  });

  it('rien d’aussi ancien : rien ne part, et c’est dit', async () => {
    server.add(ago(0.1), 'feed/1');
    await open(f1);
    await store().markAllAsRead(1);
    expect(server.unread()).toEqual([ago(0.1)]);
    expect(lastToast()?.message).toBe('toast.markAllNoneOlder');
    expect(shown()).toEqual([ago(0.1)]);
  });

  it('une horloge en avance ne marque jamais au-delà de la liste affichée', async () => {
    server.add(ago(0.2), 'feed/1');
    await open(f1);
    server.add(ago(0.1), 'feed/1');
    vi.spyOn(Date, 'now').mockReturnValue((1_700_000_000 + NOW + 400 * DAY) * 1000);
    await store().markAllAsRead(1);
    expect(server.unread()).toEqual([ago(0.1)]);
  });
});
