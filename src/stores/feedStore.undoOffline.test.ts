// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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

const CAT = 'user/-/label/Presse';
const f1 = { id: 'feed/1', title: 'Un', categories: [{ id: CAT, label: 'Presse' }] } as Subscription;
const f2 = { id: 'feed/2', title: 'Deux', categories: [{ id: CAT, label: 'Presse' }] } as Subscription;

let server: FakeFreshrss;
const store = () => useFeedStore.getState();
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

describe('« Annuler », puis coupure : la liste gardée dit encore non lu (REG-646)', () => {
  for (const f of ['all','unread'] as const) for (const later of [0, 30]) it(`${f}, coupure ${later} min après`, async () => {
    for (let i = 0; i < 6; i++) server.add(ago(1) + i, 'feed/1');
    server.add(ago(1), 'feed/2');
    await store().syncCounts();
    await open(f1, f);
    await store().markAllAsRead(); await settle();
    expect(server.unread()).toHaveLength(1);
    await lastToast()!.action!.run(); await settle();
    expect(server.unread()).toHaveLength(7);
    expect(store().articles.filter((a) => !a.read)).toHaveLength(6); // l'écran, en ligne : juste
    await open(f2, f); await open(f1, f); // relue en ligne une fois de plus
    expect(store().articles.filter((a) => !a.read)).toHaveLength(6);
    const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + later * 60_000);
    await open(f2, f);
    server.failing.add('/stream/');
    store().selectView(f1, f);
    await vi.waitFor(() => { expect(store().loading || store().revalidating).toBe(false); }); await settle();
    const unread = store().articles.filter((a) => !a.read).length;
    expect(unread).toBe(6);
  });
});
