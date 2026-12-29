// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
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
import { ALL_LABELS_STREAM } from '../lib/allLabelsStream';

/**
 * « Tout lu » s'arrête à ce que FreshRSS avait quand la liste s'est affichée.
 * Avant : 3 articles à l'écran, 4 arrivés depuis, 7 marqués.
 */
const CAT = 'user/-/label/Presse';
const LABEL = 'user/-/label/Idées';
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
/** Pareil, « plus anciens d'abord » : jusqu'à la réponse de la petite demande qui suit la page. */
async function openKnown(feed: Subscription | null, filter: 'all' | 'unread' = 'unread') {
  await open(feed, filter);
  await vi.waitFor(() => { expect(store().listBound).not.toBeNull(); }, { timeout: 2000 });
}
/** Quatre arrivées, que le relevé des compteurs a vues ou non. */
async function arrive(ats: number[], { polled = true, feed = 'feed/1', labels = [] as string[] } = {}) {
  for (const t of ats) server.add(t, feed, { labels });
  if (polled) await store().syncCounts();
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

describe('« Tout lu » s’arrête à ce qui était là quand la liste s’est affichée', () => {
  it.each([['relevé des compteurs passé', true], ['aucun relevé entre-temps', false]])('trois articles affichés, quatre arrivés depuis (%s)', async (_n, polled) => {
    for (const t of [10, 20, 30]) server.add(t, 'feed/1');
    await store().syncCounts();
    await open(f1);
    await arrive([40, 50, 60, 70], { polled });

    await store().markAllAsRead();
    expect(server.unread()).toEqual([40, 50, 60, 70]);
    expect(lastToast()?.message).toBe('toast.markedRead:3');
    // Jamais à zéro, même un instant : le badge des arrivées reste.
    expect(store().unreadCounts['feed/1']).toBe(4);
    expect(shown()).toEqual([]);
    await settle();
    expect(store().unreadCounts['feed/1']).toBe(4);
    expect(store().newInView).toBe(4);

    await lastToast()!.action!.run();
    expect(server.unread()).toEqual([10, 20, 30, 40, 50, 60, 70]);
  });

  it('marque aussi les plus anciens, jamais chargés', async () => {
    for (let t = 1; t <= 130; t++) server.add(t, 'feed/1');
    await open(f1);
    expect(shown()).toHaveLength(50);
    await arrive([500, 501]);
    await store().markAllAsRead();
    expect(server.unread()).toEqual([500, 501]);
    expect(lastToast()?.message).toBe('toast.markedRead:130');
  });

  it('plus anciens d’abord : ce qui était là au-delà de la page est marqué, pas les arrivées', async () => {
    useUiStore.setState({ articleOrder: 'oldest' });
    for (let t = 1; t <= 130; t++) server.add(t, 'feed/1');
    await openKnown(f1);
    expect(shown()[0]).toBe(1);
    await arrive([500, 501, 502]);
    await store().markAllAsRead();
    expect(server.unread()).toEqual([500, 501, 502]);
  });

  it('plus anciens d’abord : une arrivée affichée en défilant est marquée avec le reste', async () => {
    useUiStore.setState({ articleOrder: 'oldest' });
    for (let t = 1; t <= 60; t++) server.add(t, 'feed/1');
    await openKnown(f1);
    await arrive([500]);
    await store().loadMore();
    expect(shown().at(-1)).toBe(500);
    await arrive([600]);
    await store().markAllAsRead();
    expect(server.unread()).toEqual([600]);
  });

  it('tri par publication : une arrivée datée d’il y a longtemps est épargnée', async () => {
    useUiStore.setState({ articleSort: 'published' });
    for (const t of [10, 20, 30]) server.add(t, 'feed/1');
    await open(f1);
    server.add(40, 'feed/1', { published: 1_600_000_000 });
    await store().markAllAsRead();
    expect(server.unread()).toEqual([40]);
  });

  it('tri par publication : un article gardé en réserve, jamais affiché, est marqué', async () => {
    useUiStore.setState({ articleSort: 'published' });
    for (let t = 1; t <= 400; t++) server.add(t, 'feed/1');
    // Arrivé le dernier, publié il y a longtemps : la lecture triée le retient.
    server.add(1000, 'feed/1', { published: 1_600_000_000 });
    await open(f1);
    expect(shown()).not.toContain(1000);
    server.add(2000, 'feed/1');
    await store().markAllAsRead();
    expect(server.unread()).toEqual([2000]);
  });

  it.each([['une catégorie', { id: CAT, title: 'Presse' } as Subscription], ['l’accueil', null]])('%s : chaque flux garde le badge de ses arrivées', async (_n, view) => {
    server.add(10, 'feed/1'); server.add(20, 'feed/2');
    await store().syncCounts();
    await open(view);
    await arrive([40, 50], { feed: 'feed/2' });
    await store().markAllAsRead();
    expect(store().unreadCounts['feed/2']).toBeGreaterThan(0);
    await settle();
    expect(server.unread()).toEqual([40, 50]);
    expect(store().unreadCounts['feed/1'] ?? 0).toBe(0);
    expect(store().unreadCounts['feed/2']).toBe(2);
    expect(store().newInView).toBe(2);
  });

  it('une étiquette, puis toutes les étiquettes', async () => {
    const other = 'user/-/label/Autre';
    server.labels = [LABEL, other];
    useFeedStore.setState({ labels: [{ id: LABEL, type: 'tag' }, { id: other, type: 'tag' }] as never });
    server.add(10, 'feed/1', { labels: [LABEL] });
    server.add(20, 'feed/2', { labels: [other] });
    await open({ id: LABEL, title: 'Idées' } as Subscription);
    await arrive([40], { labels: [LABEL] });
    await store().markAllAsRead();
    expect(server.unread()).toEqual([20, 40]);

    server.entries.forEach((e) => { e.read = false; });
    await open({ id: ALL_LABELS_STREAM, title: '' } as Subscription);
    expect(shown()).toEqual([40, 20, 10]);
    await arrive([60], { labels: [LABEL] });
    await arrive([70], { labels: [other] });
    await store().markAllAsRead();
    expect(server.unread()).toEqual([60, 70]);
  });
});

describe('le moment qui compte est celui du geste', () => {
  it('un article arrivé pendant la question est épargné, même entré dans la liste derrière elle', async () => {
    for (const t of [10, 20, 30]) server.add(t, 'feed/1');
    await store().syncCounts();
    await open(f1);
    store().prepareMarkAllUndo();
    await vi.waitFor(() => { expect(store().markAllCount).toBe(3); });
    server.add(40, 'feed/1');
    await store().silentRefresh();
    expect(shown()).toEqual([40, 30, 20, 10]);
    await store().markAllAsRead();
    expect(server.unread()).toEqual([40]);
    expect(shown()).toEqual([40]); // affiché : il ne disparaît pas
    expect(store().articles[0].read).toBe(false);
    expect(store().unreadCounts['feed/1']).toBe(1);
    await settle();
    expect(store().newInView).toBe(0); // et il n'est pas annoncé en plus
    expect(lastToast()?.message).toBe('toast.markedRead:3');
  });

  it('le compte de la question ne compte pas les arrivées', async () => {
    for (const t of [10, 20, 30]) server.add(t, 'feed/1');
    await open(f1);
    await arrive([40, 50, 60, 70]);
    store().prepareMarkAllUndo();
    await vi.waitFor(() => { expect(store().markAllCount).toBe(3); });
    store().cancelMarkAllUndo();
    expect(store().markAllCount).toBeNull();
  });

  it('un article arrivé pendant l’envoi, déjà compté, garde son badge', async () => {
    for (const t of [10, 20, 30]) server.add(t, 'feed/1');
    await store().syncCounts();
    await open(f1);
    store().prepareMarkAllUndo();
    await vi.waitFor(() => { expect(store().markAllCount).toBe(3); });
    await arrive([40]);
    expect(store().newInView).toBe(1);
    await store().markAllAsRead();
    expect(store().unreadCounts['feed/1']).toBe(1);
    await settle();
    await store().syncCounts();
    expect(store().newInView).toBe(1); // annoncé une fois, pas deux
  });

  it('deux clics de suite : le second ne prend pas les arrivées, et le dit', async () => {
    for (const t of [10, 20, 30]) server.add(t, 'feed/1');
    await open(f1);
    await arrive([40]);
    await store().markAllAsRead();
    await store().prefetchView(f1); // le survol du flux relit sa liste sans la montrer
    await store().markAllAsRead();
    expect(server.unread()).toEqual([40]);
    expect(lastToast()?.message).toBe('toast.markAllOnlyNew');
    expect(store().unreadCounts['feed/1']).toBe(1);
  });

  it('les arrivées affichées depuis (bandeau) sont marquées, les suivantes non', async () => {
    for (const t of [10, 20, 30]) server.add(t, 'feed/1');
    await open(f1);
    await arrive([40]);
    await store().loadNewArticles();
    await arrive([50]);
    await store().markAllAsRead();
    expect(server.unread()).toEqual([50]);
  });
});

describe('la borne suit la vue', () => {
  it('liste rendue par la mémoire, puis relue', async () => {
    for (const t of [10, 20, 30]) server.add(t, 'feed/1');
    await open(f1);
    await open(f2);
    await arrive([40]);
    // Retour : la liste de la mémoire est à l'écran, la relecture ne revient pas.
    let free!: () => void;
    server.before = (path) => (path.startsWith('/stream/contents') ? new Promise<void>((r) => { free = r; }) : undefined);
    store().selectView(f1, 'unread');
    expect(shown()).toEqual([30, 20, 10]);
    store().prepareMarkAllUndo();
    await vi.waitFor(() => { expect(store().markAllCount).toBe(3); });
    store().cancelMarkAllUndo();
    server.before = () => {};
    free();
    await vi.waitFor(() => { expect(shown()).toEqual([40, 30, 20, 10]); });
    await arrive([50]);
    await store().markAllAsRead();
    expect(server.unread()).toEqual([50]);
  });

  it('liste rangée sur l’appareil, servie quand FreshRSS échoue', async () => {
    useUiStore.setState({ articleOrder: 'oldest' });
    for (let t = 1; t <= 60; t++) server.add(t, 'feed/1');
    await openKnown(f1);
    const kept = [...disk.entries()].find(([k]) => k.includes('feed/1:unread'))!;
    // Autre portée : rien en mémoire, seul le disque a la liste.
    useAuthStore.setState({ activeServerId: '9001' });
    disk.set(kept[0].replace(/@[^|]*\|/, '@9001|'), kept[1]);
    server.failing.add('/stream/contents');
    await open(f1);
    expect(shown()).toHaveLength(50);
    server.failing.clear();
    await arrive([500]);
    await store().markAllAsRead();
    expect(server.unread()).toEqual([500]);
  });

  it('liste vidée à la main : ce qui restait non chargé est marqué, pas les arrivées', async () => {
    for (let t = 1; t <= 60; t++) server.add(t, 'feed/1');
    await open(f1);
    for (const a of [...store().articles]) await store().toggleRead(a);
    expect(shown()).toEqual([]);
    await arrive([500]);
    await store().markAllAsRead();
    expect(server.unread()).toEqual([500]);
    expect(lastToast()?.message).toBe('toast.markedRead:10');
  });

  it('liste Non lus vide, compteur non nul : rien n’est marqué, et c’est dit', async () => {
    server.add(10, 'feed/1', { read: true });
    await open(f1);
    await arrive([40, 50]);
    await store().markAllAsRead();
    expect(server.unread()).toEqual([40, 50]);
    expect(server.marks).toEqual([]);
    expect(lastToast()?.message).toBe('toast.markAllOnlyNew');
    await settle();
    expect(store().unreadCounts['feed/1']).toBe(2);
    expect(store().newInView).toBe(2);
  });

  it('recherche ouverte par-dessus la vue : la vue garde sa borne, et la liste relue montre l’arrivée', async () => {
    for (const t of [10, 20, 30]) server.add(t, 'feed/1');
    await open(f1);
    await arrive([40]);
    await store().search('a17');
    expect(shown()).toContain(40);
    await store().markAllAsRead();
    expect(server.unread()).toEqual([40]);
    await vi.waitFor(() => { expect(shown()).toEqual([40]); });
    await settle();
    expect(store().newInView).toBe(0);
  });

  it('avant toute liste (squelette) : ce que FreshRSS a au moment du geste', async () => {
    for (const t of [10, 20, 30]) server.add(t, 'feed/1');
    server.before = (path) => (path.startsWith('/stream/contents') ? new Promise<void>(() => {}) : undefined);
    store().selectView(f1, 'unread');
    store().prepareMarkAllUndo();
    await vi.waitFor(() => { expect(store().markAllCount).toBe(3); });
    server.add(40, 'feed/1');
    await store().markAllAsRead();
    expect(server.unread()).toEqual([40]);
  });

  it('ni liste ni relevé : rien ne part, et l’échec est dit', async () => {
    server.add(10, 'feed/1');
    server.failing.add('/stream/');
    await open(f1);
    await store().markAllAsRead();
    expect(server.marks).toEqual([]);
    expect(lastToast()?.message).toBe('toast.markAllUnknown');
  });
});

describe('ce qui suit s’accorde avec la borne', () => {
  it('les autres vues gardent l’arrivée qu’elles montrent déjà', async () => {
    for (const t of [10, 20]) server.add(t, 'feed/1');
    await open(f1, 'all');
    await arrive([40]);
    await open(null, 'unread');
    expect(shown()).toEqual([40, 20, 10]);
    // Retour au flux, dont la liste en mémoire date d'avant l'arrivée.
    server.before = (path) => (path.startsWith('/stream/contents') ? new Promise<void>(() => {}) : undefined);
    store().selectView(f1, 'all');
    expect(shown()).toEqual([20, 10]);
    await store().markAllAsRead();
    expect(store().articles.every((a) => a.read)).toBe(true);
    store().selectView(null, 'unread');
    expect(shown()).toEqual([40]);
    expect(store().articles[0].read).toBe(false);
  });

  it('l’article ouvert arrivé après la borne ne passe pas pour lu', async () => {
    for (const t of [10, 20]) server.add(t, 'feed/1');
    await open(f1);
    store().prepareMarkAllUndo();
    server.add(40, 'feed/1');
    await store().silentRefresh();
    useFeedStore.setState({ selectedArticle: store().articles[0] });
    await store().markAllAsRead();
    expect(store().selectedArticle?.read).toBe(false);
  });

  it('passer au suivant : le flux quitté garde le badge de ses arrivées', async () => {
    useUiStore.setState({ markAllJumpNext: true });
    server.add(10, 'feed/1'); server.add(20, 'feed/2');
    await store().syncCounts();
    await open(f1);
    await arrive([40]);
    await store().markAllAsRead();
    expect(store().selectedFeed?.id).toBe('feed/2');
    await settle();
    expect(store().unreadCounts['feed/1']).toBe(1);
  });
});

/**
 * « Plus anciens d'abord » : la première page ne dit pas ce que FreshRSS a de
 * plus récent. Une petite demande le lui fait dire, sans jamais passer devant
 * une liste ; tant qu'on l'ignore, le bouton n'oublie aucun ancien article.
 */
describe('plus anciens d’abord : jusqu’où aller se demande à part', () => {
  const isAsk = (path: string, params: Record<string, unknown>) => path === '/stream/items/ids' && Number(params.n) === 1;
  let calls: string[];
  /** Ce qu'une demande reçoit avant sa réponse : rien, une attente, un refus. */
  let onAsk: () => void | Promise<void>;
  let onPage: () => void | Promise<void>;
  const asks = () => calls.filter((c) => c.startsWith('demande'));
  const refuse = () => { throw new Error('502'); };
  const pause = () => new Promise((r) => setTimeout(r, 450));

  beforeEach(() => {
    useUiStore.setState({ articleOrder: 'oldest' });
    calls = []; onAsk = () => {}; onPage = () => {};
    server.before = (path, params) => {
      if (isAsk(path, params)) { calls.push(`demande ${String(params.s)}`); return onAsk(); }
      if (path.startsWith('/stream/contents/')) { calls.push('page'); return onPage(); }
    };
    for (let t = 1; t <= 170; t++) server.add(t, 'feed/1');
  });

  it('la demande part après la page, une seule fois', async () => {
    let free!: () => void;
    onPage = () => new Promise<void>((r) => { free = r; });
    store().selectView(f1, 'unread');
    await pause();
    expect(calls).toEqual(['page']);
    free();
    await vi.waitFor(() => { expect(store().listBound).not.toBeNull(); });
    await pause();
    expect(calls).toEqual(['page', 'demande feed/1']);
  });

  it('un tirage aléatoire prend l’écran pendant la pause : rien ne part', async () => {
    await open(f1);
    useFeedStore.setState({ randomView: true });
    await pause();
    expect(asks()).toEqual([]);
  });

  it('ordre changé, anciennes lignes encore à l’écran : « Tout lu » ne s’arrête pas à elles', async () => {
    await open(f1);
    expect(store().listBound).toBeNull();
    useUiStore.setState({ articleOrder: 'newest' });
    await store().markAllAsRead();
    expect(server.unread()).toEqual([]);
  });

  it('quatre changements de flux rapides : seule la vue où l’on reste la demande', async () => {
    for (const f of [f1, f2, f1, { id: 'feed/3', title: 'Trois' } as Subscription, f1]) { store().selectView(f, 'unread'); await settle(); }
    await pause();
    expect(asks()).toEqual(['demande feed/1']);
  });

  it('la vue quittée pendant la demande : elle est abandonnée', async () => {
    const get = vi.spyOn(server.client, 'get');
    onAsk = () => new Promise<void>(() => {});
    await open(f1);
    await vi.waitFor(() => { expect(asks()).toHaveLength(1); });
    const signal = () => (get.mock.calls.map((c) => c[1]).find((c) => c?.params?.n === 1) as { signal?: AbortSignal }).signal;
    expect(signal()?.aborted).toBe(false);
    store().selectView(f2, 'unread');
    expect(signal()?.aborted).toBe(true);
  });

  it('un flux préchauffé ne demande rien ; ouvert et « Tout lu » aussitôt, tout est marqué', async () => {
    await store().prefetchView(f1);
    await pause();
    expect(asks()).toEqual([]);
    onPage = () => new Promise<void>(() => {});
    store().selectView(f1, 'all');
    expect(shown()).toHaveLength(50);
    store().prepareMarkAllUndo();
    await vi.waitFor(() => { expect(store().markAllCount).toBe(170); });
    await store().markAllAsRead();
    expect(server.unread()).toEqual([]);
    await settle();
    expect(store().newInView).toBe(0);
    expect(lastToast()?.message).toBe('toast.markedRead:170');
  });

  it('« Tout lu » pendant la demande : il l’attend, et s’arrête à sa réponse', async () => {
    let free!: () => void;
    onAsk = () => new Promise<void>((r) => { free = r; });
    await open(f1);
    await vi.waitFor(() => { expect(asks()).toHaveLength(1); });
    store().prepareMarkAllUndo();
    await settle();
    expect(store().markAllCount).toBeNull(); // pas « 50 »
    free();
    await vi.waitFor(() => { expect(store().markAllCount).toBe(170); });
    server.add(500, 'feed/1');
    await store().markAllAsRead();
    expect(server.unread()).toEqual([500]);
  });

  it('demande refusée : le geste la refait, et un second clic épargne les arrivées', async () => {
    onAsk = refuse;
    await store().syncCounts();
    await open(f1);
    await vi.waitFor(() => { expect(asks()).toHaveLength(1); });
    await store().markAllAsRead();
    expect(server.unread()).toEqual([]);
    expect(lastToast()?.message).toBe('toast.markedRead:170');
    server.add(500, 'feed/1');
    await store().markAllAsRead();
    expect(server.unread()).toEqual([500]);
    expect(lastToast()?.message).toBe('toast.markAllOnlyNew');
  });

  it('tout est refusé : rien n’est marqué, aucun chiffre faux, et c’est dit', async () => {
    onAsk = refuse;
    await store().syncCounts();
    await open(f1);
    await vi.waitFor(() => { expect(asks()).toHaveLength(1); });
    server.failing.add('/stream/items/ids');
    store().prepareMarkAllUndo();
    await settle();
    expect(store().markAllCount).toBeNull();
    await store().markAllAsRead();
    expect(server.marks).toEqual([]);
    expect(lastToast()?.message).toBe('toast.markAllUnknown');
    expect(shown()).toHaveLength(50);
    expect(store().unreadCounts['feed/1']).toBe(170);
    expect(store().newInView).toBe(0);
  });

  it('page suivante chargée sans borne connue : elle ne passe pas pour la fin', async () => {
    onAsk = refuse;
    await open(f1);
    await store().loadMore();
    expect(shown()).toHaveLength(100);
    expect(store().listBound).toBeNull();
    await store().markAllAsRead();
    expect(server.unread()).toEqual([]);
  });

  it('page suivante demandée pendant la demande : elle passe devant, la demande se refait après', async () => {
    onAsk = () => new Promise<void>(() => {});
    await open(f1);
    await vi.waitFor(() => { expect(asks()).toHaveLength(1); });
    onAsk = () => {};
    await store().loadMore();
    expect(asks()).toHaveLength(1);
    await vi.waitFor(() => { expect(store().listBound).not.toBeNull(); });
    server.add(500, 'feed/1');
    await store().markAllAsRead();
    expect(server.unread()).toEqual([500]);
  });

  it('retour sur l’onglet : les arrivées du bas, ni chargées ni annoncées, restent non lues', async () => {
    await openKnown(f1);
    server.add(500, 'feed/1');
    await store().silentRefresh();
    await pause();
    expect(asks()).toHaveLength(1); // rien de plus à demander
    await store().markAllAsRead();
    expect(server.unread()).toEqual([500]);
  });

  it.each([
    ['vue rouverte', async () => { await open(f2); await openKnown(f1); }],
    ['liste tirée', async () => { await store().silentRefresh(true); await vi.waitFor(() => { expect(store().listBound).not.toBeNull(); }); }],
    ['bouton Rafraîchir', async () => { await store().loadArticles(); await vi.waitFor(() => { expect(store().listBound).not.toBeNull(); }); }],
  ])('%s : les arrivées d’avant comptent', async (_n, again) => {
    await openKnown(f1);
    server.add(500, 'feed/1');
    await again();
    server.add(600, 'feed/1');
    await store().markAllAsRead();
    expect(server.unread()).toEqual([600]);
  });

  it('vue rouverte et « Tout lu » avant sa réponse : ce qui est arrivé entre les deux visites est marqué', async () => {
    await openKnown(f1);
    await open(f2);
    server.add(500, 'feed/1');
    onPage = () => new Promise<void>(() => {});
    store().selectView(f1, 'unread');
    expect(shown()).toHaveLength(50);
    await store().markAllAsRead();
    expect(server.unread()).toEqual([]);
  });

  it('une arrivée que la relecture montre est marquée avec le reste', async () => {
    server.entries.length = 0;
    for (const t of [10, 20]) server.add(t, 'feed/1');
    await open(f1);
    server.add(40, 'feed/1');
    await store().silentRefresh();
    expect(shown()).toEqual([10, 20, 40]);
    server.add(50, 'feed/1');
    await store().markAllAsRead();
    expect(server.unread()).toEqual([50]);
  });
});

describe('quand FreshRSS ne répond qu’à moitié', () => {
  it('compteurs refusés : l’accueil n’annonce pas plus d’articles qu’il n’en est arrivé', async () => {
    const feeds = Array.from({ length: 12 }, (_, i) => ({ id: `feed/${i + 1}`, title: `${i}`, categories: [] }) as unknown as Subscription);
    useFeedStore.setState({ subscriptions: feeds });
    feeds.forEach((f, i) => { for (let k = 0; k < 20; k++) server.add(1 + i * 20 + k, f.id); });
    await store().syncCounts();
    await open(null);
    await arrive([5000, 5001], { feed: 'feed/3' });
    await arrive([5002, 5003], { feed: 'feed/7' });
    server.failing.add('/unread-count');
    await store().markAllAsRead();
    await settle();
    expect(feeds.reduce((n, f) => n + (store().unreadCounts[f.id] ?? 0), 0)).toBe(4);
  });

  it('liste vide et relevé refusé : aucun envoi, donc aucun « marqués comme lus »', async () => {
    await open(f1);
    await arrive([40, 50, 60, 70]);
    server.failing.add('/stream/items/ids');
    await store().markAllAsRead();
    expect(server.marks).toEqual([]);
    expect(lastToast()?.message).toBe('toast.markAllUnknown');
  });

  it('rien de non lu nulle part : c’est dit, sans annoncer un marquage', async () => {
    server.add(10, 'feed/1', { read: true });
    await open(f1);
    await store().markAllAsRead();
    expect(server.marks).toEqual([]);
    expect(lastToast()?.message).toBe('toast.markAllNothing');
  });
});
