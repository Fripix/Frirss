// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Article, Subscription } from '../types';
import { publishListCanScroll, resetListCanScroll, listCanScroll } from '../lib/listOverflow';

// Mock the FreshRSS API layer so the store never hits the network.
vi.mock('../api/feeds', () => ({
  newestItemId: vi.fn(() => new Promise(() => {})), // jamais de réponse : sa minuterie déborderait sur l'essai suivant
  getSubscriptionList: vi.fn(),
  getUnreadCounts: vi.fn(),
  getStreamContents: vi.fn(),
  getStarredItems: vi.fn(),
  markAsRead: vi.fn(() => Promise.resolve()),
  markAsUnread: vi.fn(() => Promise.resolve()),
  markAsStarred: vi.fn(() => Promise.resolve()),
  removeStarred: vi.fn(() => Promise.resolve()),
  markAllAsRead: vi.fn(() => Promise.resolve()),
  fetchStreamPage: vi.fn(),
  subscribeFeed: vi.fn(),
  editFeed: vi.fn(),
  unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(),
  setArticleLabel: vi.fn(),
  renameTag: vi.fn(),
  deleteTag: vi.fn(),
  clearWriteToken: vi.fn(),
}));

// Mock the offline (IndexedDB) layer — unavailable in jsdom anyway. Defaults
// mirror its graceful-degrade behaviour (reads → undefined, writes → no-op).
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(() => Promise.resolve(undefined)),
  listPut: vi.fn(() => Promise.resolve()),
  listEvictOlderThan: vi.fn(() => Promise.resolve()),
  subsGet: vi.fn(() => Promise.resolve(undefined)),
  subsPut: vi.fn(() => Promise.resolve()),
  queueGet: vi.fn(() => Promise.resolve([])),
  queuePut: vi.fn(() => Promise.resolve()),
  clearOfflineViews: vi.fn(() => Promise.resolve()),
}));

// The real-refresh backend calls (POST/GET .../actualize) — refresh()'s
// routing logic is exercised without a network.
vi.mock('../api/backend', () => ({
  startActualize: vi.fn(),
  getActualizeStatus: vi.fn(),
}));

// Stub i18n so toast text is deterministic: t(key) → key. Mirrors dates.test.ts.
vi.mock('../i18n', () => ({
  default: { t: (k: string) => k },
}));

import { useFeedStore, pickPrefetchFeeds, isCategoryStreamId, resolveSearchStreamId, READ_LATER_LABEL, __resetNewArticlesStateForTests, __resetSearchStateForTests } from './feedStore';
import { useUiStore } from './uiStore';
import { useAuthStore } from './authStore';
import * as api from '../api/feeds';
import * as offline from '../lib/offlineStore';
import * as backendApi from '../api/backend';
import { BACKEND_AUTH_MARKERS } from '../lib/loginErrors';
import { POLL_INTERVAL_MS } from '../lib/refreshPolling';
import { unreadChoiceKey } from '../lib/unreadScope';

const READING_LIST = 'user/-/state/com.google/reading-list';
const baseArticle = { id: 'a1', read: false, sourceId: 'feed/1' } as Article;

beforeEach(() => {
  vi.clearAllMocks();
  // Une session : le rejeu de la file d'actions n'en part plus sans (un 401
  // jetait toute la file, relecture 1.8.0).
  useAuthStore.setState({ backendToken: 'test-jwt', activeServerId: useAuthStore.getState().activeServerId ?? '1' });
  // M2 (revue finale) : seul fichier de test à appeler `search()` sans
  // remettre à zéro l'état module-level qui la porte (`searchCorpus`,
  // `scanToken`) — un corpus complet y survivait à tous les tests suivants.
  // Et `searchQuery` (état du STORE, pas module-level : `__resetSearchStateForTests`
  // ne le touche pas) n'était remis à '' par aucun test : un test qui le
  // posait le laissait derrière lui pour tous les suivants du fichier.
  __resetSearchStateForTests();
  useFeedStore.setState({
    pendingActions: 0,
    failedActions: 0,
    articles: [{ ...baseArticle }],
    selectedArticle: null,
    unreadCounts: { 'feed/1': 3, [READING_LIST]: 5 },
    revalidating: false,
    searchQuery: '',
    searchResults: [],
    searchScan: { running: false, scanned: 0, done: false, stopped: false, error: null },
  });
  useUiStore.setState({ toasts: [] });
});

describe('feedStore.selectArticle', () => {
  it('marks read optimistically and syncs in the background', () => {
    useFeedStore.getState().selectArticle({ ...baseArticle });
    const s = useFeedStore.getState();
    expect(s.selectedArticle!.read).toBe(true);
    expect(s.articles[0].read).toBe(true);
    expect(s.unreadCounts['feed/1']).toBe(2);
    expect(s.unreadCounts[READING_LIST]).toBe(4);
    expect(api.markAsRead).toHaveBeenCalledWith('a1');
  });

  // Reading an article goes through selectArticle, NOT toggleRead — this is
  // the path that has to survive being offline.
  it('keeps the article read and queues it when there is no network', async () => {
    vi.mocked(api.markAsRead).mockRejectedValueOnce(new Error('Network Error'));
    useFeedStore.getState().selectArticle({ ...baseArticle });
    expect(useFeedStore.getState().articles[0].read).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    const s = useFeedStore.getState();
    // Still read: the action is remembered, not undone.
    expect(s.articles[0].read).toBe(true);
    expect(s.unreadCounts['feed/1']).toBe(2);
    expect(s.pendingActions).toBe(1);
    expect(offline.queuePut).toHaveBeenCalled();
  });

  it('reverts the optimistic update when the server refuses', async () => {
    // A 4xx is a real refusal — replaying it later would never succeed.
    vi.mocked(api.markAsRead).mockRejectedValueOnce({ response: { status: 403 } });
    useFeedStore.getState().selectArticle({ ...baseArticle });
    expect(useFeedStore.getState().articles[0].read).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    const s = useFeedStore.getState();
    expect(s.articles[0].read).toBe(false);
    expect(s.unreadCounts['feed/1']).toBe(3);
    expect(s.unreadCounts[READING_LIST]).toBe(5);
    expect(s.pendingActions).toBe(0);
  });

  it('does not call the API for an already-read article', () => {
    useFeedStore.getState().selectArticle({ id: 'a1', read: true, sourceId: 'feed/1' } as Article);
    expect(api.markAsRead).not.toHaveBeenCalled();
    expect(useFeedStore.getState().selectedArticle!.read).toBe(true);
    expect(useFeedStore.getState().unreadCounts['feed/1']).toBe(3);
  });
});

describe('feedStore — per-feed unread default filter', () => {
  type FeedArg = Parameters<ReturnType<typeof useFeedStore.getState>['selectView']>[0];
  const feedA = { id: 'feed/A', title: 'A' } as unknown as FeedArg;
  const feedB = { id: 'feed/B', title: 'B' } as unknown as FeedArg;

  beforeEach(() => {
    localStorage.clear();
    // Prevent network: stub the loader triggered by selectView / setFilter.
    useFeedStore.setState({ loadArticles: vi.fn() as never, selectedFeed: null });
    useUiStore.setState({ unreadOnlyByFeed: {} });
  });

  it('opening a feed with no stored preference defaults to "all"', () => {
    useFeedStore.getState().selectView(feedA);
    expect(useFeedStore.getState().filter).toBe('all');
  });

  it('remembers "unread only" per feed, independently of other feeds', () => {
    useUiStore.getState().setFeedUnreadOnly('feed/A', true);
    useFeedStore.getState().selectView(feedA);
    expect(useFeedStore.getState().filter).toBe('unread');
    // Feed B was never toggled → stays "all".
    useFeedStore.getState().selectView(feedB);
    expect(useFeedStore.getState().filter).toBe('all');
  });

  it('an explicit filter still wins over the stored default', () => {
    useUiStore.getState().setFeedUnreadOnly('feed/A', true);
    useFeedStore.getState().selectView(feedA, 'starred');
    expect(useFeedStore.getState().filter).toBe('starred');
  });

  it('setUnreadFilter stores the preference for the current feed only', () => {
    useFeedStore.setState({ selectedFeed: feedA as never });
    // Rangé sous le serveur actif depuis la 1.12 : `unreadChoiceKey`.
    const key = (id: string) => unreadChoiceKey(id, useAuthStore.getState().activeServerId);
    useFeedStore.getState().setUnreadFilter(true);
    expect(useUiStore.getState().unreadOnlyByFeed[key('feed/A')]).toBe(true);
    expect(useFeedStore.getState().filter).toBe('unread');

    // Switch to feed B and turn it off there — feed A keeps its preference.
    useFeedStore.setState({ selectedFeed: feedB as never });
    useFeedStore.getState().setUnreadFilter(false);
    expect(useUiStore.getState().unreadOnlyByFeed[key('feed/B')]).toBe(false);
    expect(useUiStore.getState().unreadOnlyByFeed[key('feed/A')]).toBe(true);
  });
});

// FreshRSS numérote les flux par serveur ; `feed/1` du serveur 1
// n'est pas `feed/1` du serveur 2.
describe('feedStore — filtre Non lus retenu par flux ET par serveur', () => {
  type FeedArg = Parameters<ReturnType<typeof useFeedStore.getState>['selectView']>[0];
  const feed1 = { id: 'feed/1', title: 'Banc Tech' } as unknown as FeedArg;
  const label = { id: 'user/-/label/Tech', title: 'Tech' } as unknown as FeedArg;
  const original = useAuthStore.getState().activeServerId;

  beforeEach(() => {
    localStorage.clear();
    useFeedStore.setState({ loadArticles: vi.fn() as never, selectedFeed: null });
    useUiStore.setState({ unreadOnlyScope: 'feed', unreadOnlyAll: false, unreadOnlyByFeed: {} });
    useAuthStore.setState({ activeServerId: '1' });
  });

  afterEach(() => {
    useAuthStore.setState({ activeServerId: original });
    useUiStore.setState({ unreadOnlyScope: 'feed', unreadOnlyAll: false, unreadOnlyByFeed: {} });
  });

  it('Unread turned on for feed/1 on server 1 does not open feed/1 of server 2 filtered', () => {
    useFeedStore.setState({ selectedFeed: feed1 as never });
    useFeedStore.getState().setUnreadFilter(true);
    useAuthStore.setState({ activeServerId: '2' });
    useFeedStore.getState().selectView(feed1);
    expect(useFeedStore.getState().filter).toBe('all');
    // De retour sur le serveur 1, le flux garde son choix.
    useAuthStore.setState({ activeServerId: '1' });
    useFeedStore.getState().selectView(feed1);
    expect(useFeedStore.getState().filter).toBe('unread');
  });

  it('a label of the same name on two servers keeps one choice per server', () => {
    useFeedStore.setState({ selectedFeed: label as never });
    useFeedStore.getState().setUnreadFilter(true);
    useAuthStore.setState({ activeServerId: '2' });
    useFeedStore.getState().selectView(label);
    expect(useFeedStore.getState().filter).toBe('all');
  });

  it('a choice stored by an earlier version (no server) still opens the feed filtered', () => {
    useUiStore.setState({ unreadOnlyByFeed: { 'feed/1': true } });
    useFeedStore.getState().selectView(feed1);
    expect(useFeedStore.getState().filter).toBe('unread');
    // L'éteindre ici ne touche que ce serveur, et laisse l'ancienne entrée en place.
    useFeedStore.setState({ selectedFeed: feed1 as never });
    useFeedStore.getState().setUnreadFilter(false);
    useFeedStore.getState().selectView(feed1);
    expect(useFeedStore.getState().filter).toBe('all');
    expect(useUiStore.getState().unreadOnlyByFeed['feed/1']).toBe(true);
    useAuthStore.setState({ activeServerId: '2' });
    useFeedStore.getState().selectView(feed1);
    expect(useFeedStore.getState().filter).toBe('unread');
  });

  it('the home view keeps one choice for every server', () => {
    useFeedStore.setState({ selectedFeed: null });
    useFeedStore.getState().setUnreadFilter(true);
    expect(useUiStore.getState().unreadOnlyByFeed['']).toBe(true);
    useAuthStore.setState({ activeServerId: '2' });
    useFeedStore.getState().selectView(null);
    expect(useFeedStore.getState().filter).toBe('unread');
  });

  it('all feeds scope: unchanged, one state for every view on every server', () => {
    useUiStore.setState({ unreadOnlyScope: 'all', unreadOnlyAll: false });
    useFeedStore.setState({ selectedFeed: feed1 as never });
    useFeedStore.getState().setUnreadFilter(true);
    expect(useUiStore.getState().unreadOnlyAll).toBe(true);
    expect(useUiStore.getState().unreadOnlyByFeed).toEqual({});
    useAuthStore.setState({ activeServerId: '2' });
    useFeedStore.getState().selectView(feed1);
    expect(useFeedStore.getState().filter).toBe('unread');
  });

  it('switching to all feeds takes the choice the view shows on the active server', () => {
    useFeedStore.setState({ selectedFeed: feed1 as never });
    useFeedStore.getState().setUnreadFilter(true);
    useAuthStore.setState({ activeServerId: '2' });
    useUiStore.getState().setUnreadOnlyScope('all', 'feed/1');
    expect(useUiStore.getState().unreadOnlyAll).toBe(false);
  });

  it('a table synced from another device keeps both kinds of keys and reads the server one first', () => {
    useUiStore.getState().applyServerPrefs({ unreadOnlyByFeed: { 'feed/1': false, '1|feed/1': true } });
    useFeedStore.getState().selectView(feed1);
    expect(useFeedStore.getState().filter).toBe('unread');
    useAuthStore.setState({ activeServerId: '2' });
    useFeedStore.getState().selectView(feed1);
    expect(useFeedStore.getState().filter).toBe('all');
  });
});

describe('feedStore — filtre Non lus en portée « Tous les flux »', () => {
  const feedA = { id: 'feed/A', title: 'A' } as unknown as Subscription;
  const feedB = { id: 'feed/B', title: 'B' } as unknown as Subscription;

  beforeEach(() => {
    localStorage.clear();
    useFeedStore.setState({ loadArticles: vi.fn() as never, selectedFeed: null });
    useUiStore.setState({ unreadOnlyScope: 'all', unreadOnlyAll: false, unreadOnlyByFeed: { 'feed/B': false } });
  });

  afterEach(() => {
    // Les describe suivants supposent la portée par défaut.
    useUiStore.setState({ unreadOnlyScope: 'feed', unreadOnlyAll: false, unreadOnlyByFeed: {} });
  });

  it('setUnreadFilter writes the global state and leaves the per-feed table alone', () => {
    useFeedStore.setState({ selectedFeed: feedA as never });
    useFeedStore.getState().setUnreadFilter(true);
    expect(useUiStore.getState().unreadOnlyAll).toBe(true);
    expect(useUiStore.getState().unreadOnlyByFeed).toEqual({ 'feed/B': false });
    expect(useFeedStore.getState().filter).toBe('unread');
  });

  it('every view opens filtered, even a feed whose own choice was "all"', () => {
    useUiStore.setState({ unreadOnlyAll: true });
    useFeedStore.getState().selectView(feedB);
    expect(useFeedStore.getState().filter).toBe('unread');
    useFeedStore.getState().selectView(null);
    expect(useFeedStore.getState().filter).toBe('unread');
  });

  it('an explicit filter still wins over the global state', () => {
    useUiStore.setState({ unreadOnlyAll: true });
    useFeedStore.getState().selectView(feedA, 'starred');
    expect(useFeedStore.getState().filter).toBe('starred');
  });
});

describe('feedStore — entrée d\'accueil « Tous les flux »', () => {
  const feedA = { id: 'feed/A', title: 'A' } as unknown as Subscription;

  beforeEach(() => {
    localStorage.clear();
    useFeedStore.setState({ loadArticles: vi.fn() as never, selectedFeed: null, filter: 'all', homeEntry: 'all' });
  });

  afterEach(() => {
    useUiStore.setState({ unreadOnlyScope: 'feed', unreadOnlyAll: false, unreadOnlyByFeed: {} });
  });

  it('per feed: « Tous les flux » still shows everything, whatever the home view remembered', () => {
    useUiStore.setState({ unreadOnlyScope: 'feed', unreadOnlyAll: false, unreadOnlyByFeed: { '': true } });
    useFeedStore.getState().selectHomeAll();
    expect(useFeedStore.getState().filter).toBe('all');
    expect(useFeedStore.getState().selectedFeed).toBeNull();
    expect(useFeedStore.getState().homeEntry).toBe('all');
  });

  it('all feeds: « Tous les flux » follows the global unread state', () => {
    useUiStore.setState({ unreadOnlyScope: 'all', unreadOnlyAll: true, unreadOnlyByFeed: {} });
    useFeedStore.getState().selectHomeAll();
    expect(useFeedStore.getState().filter).toBe('unread');
    expect(useFeedStore.getState().homeEntry).toBe('all');
  });

  it('asking for the unread view explicitly records the « Non lus » entry', () => {
    useFeedStore.getState().selectView(null, 'unread');
    expect(useFeedStore.getState().homeEntry).toBe('unread');
    useFeedStore.getState().selectView(null, 'all');
    expect(useFeedStore.getState().homeEntry).toBe('all');
  });

  it('opening a feed leaves the recorded home entry alone', () => {
    useFeedStore.getState().selectView(null, 'unread');
    useFeedStore.getState().selectView(feedA);
    expect(useFeedStore.getState().homeEntry).toBe('unread');
  });
});

describe('feedStore.silentRefresh — keep the article being read (unread filter)', () => {
  const feed = { id: 'feed/1', title: 'F' } as unknown as Subscription;
  const A = { id: 'a', read: true, sourceId: 'feed/1', title: 'A', published: 1000 } as Article;
  const B = { id: 'b', read: false, sourceId: 'feed/1', title: 'B', published: 2000 } as Article;

  beforeEach(() => {
    vi.mocked(api.getUnreadCounts).mockResolvedValue([]);
    vi.mocked(api.getStarredItems).mockResolvedValue({ items: [], continuation: null } as never);
    // The fresh unread stream for the feed excludes the now-read A → only B.
    vi.mocked(api.getStreamContents).mockImplementation((streamId: string) =>
      Promise.resolve(
        (streamId === 'feed/1'
          ? { items: [{ id: 'b', categories: [] }], continuation: null }
          : { items: [], continuation: null }) as never
      )
    );
  });

  it('re-inserts the selected (now-read) article so it does not vanish', async () => {
    useFeedStore.setState({ selectedFeed: feed, filter: 'unread', articles: [A, B], selectedArticle: A });
    await useFeedStore.getState().silentRefresh();
    const s = useFeedStore.getState();
    expect(s.articles.map((a) => a.id)).toEqual(['a', 'b']);
    expect(s.articles.find((a) => a.id === 'a')!.read).toBe(true);
    expect(s.selectedArticle!.id).toBe('a');
  });

  it('drops the read article once it is no longer the one being read', async () => {
    useFeedStore.setState({ selectedFeed: feed, filter: 'unread', articles: [A, B], selectedArticle: B });
    await useFeedStore.getState().silentRefresh();
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['b']);
  });
});

// Issue #30 : faire défiler un long flux charge des pages ; au retour sur
// l'onglet, la relecture discrète remplaçait TOUTE la liste par la seule
// première page. Descendu à la carte 240, on retombait près du haut.
describe('feedStore.silentRefresh — garde les pages déjà chargées (#30)', () => {
  const feed = { id: 'feed/1', title: 'F' } as unknown as Subscription;
  const art = (i: number) => ({ id: `i${i}`, read: false, sourceId: 'feed/1', title: `T${i}`, published: 10_000 - i } as Article);
  const item = (i: number) => ({ id: `i${i}`, categories: [], origin: { streamId: 'feed/1' }, published: 10_000 - i });
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => from + k);

  beforeEach(() => {
    vi.mocked(api.getUnreadCounts).mockResolvedValue([]);
    vi.mocked(api.getStarredItems).mockResolvedValue({ items: [], continuation: null } as never);
  });

  it('trois pages chargées : la relecture met à jour le haut et garde le reste', async () => {
    useFeedStore.setState({ selectedFeed: feed, filter: 'all', articles: range(0, 150).map(art), continuation: 'after-150', selectedArticle: null });
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: range(0, 50).map(item), continuation: 'after-50' } as never);
    await useFeedStore.getState().silentRefresh();
    const s = useFeedStore.getState();
    expect(s.articles).toHaveLength(150);
    expect(s.articles.map((a) => a.id)).toEqual(range(0, 150).map((i) => `i${i}`));
    // La suite reprend après la dernière page chargée, pas après la première.
    expect(s.continuation).toBe('after-150');
  });

  it('des arrivées en tête s’ajoutent, la queue chargée reste', async () => {
    useFeedStore.setState({ selectedFeed: feed, filter: 'all', articles: range(0, 150).map(art), continuation: 'after-150', selectedArticle: null });
    // Trois nouveaux articles (-3..-1) poussent i47..i49 hors de la première page.
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: range(-3, 47).map(item), continuation: 'after-46' } as never);
    await useFeedStore.getState().silentRefresh();
    const ids = useFeedStore.getState().articles.map((a) => a.id);
    expect(ids).toEqual(range(-3, 150).map((i) => `i${i}`));
    expect(useFeedStore.getState().continuation).toBe('after-150');
  });

  it('un article lu ailleurs dans la première page part (vue non-lus), la queue reste', async () => {
    useFeedStore.setState({ selectedFeed: feed, filter: 'unread', articles: range(0, 100).map(art), continuation: 'after-100', selectedArticle: null });
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: range(0, 51).filter((i) => i !== 10).map(item), continuation: 'after-50' } as never);
    await useFeedStore.getState().silentRefresh();
    const ids = useFeedStore.getState().articles.map((a) => a.id);
    expect(ids).not.toContain('i10');
    expect(ids).toHaveLength(99);
    expect(ids.at(-1)).toBe('i99');
  });

  it('aucun recouvrement entre la page reçue et la liste : la page remplace tout', async () => {
    useFeedStore.setState({ selectedFeed: feed, filter: 'all', articles: range(0, 100).map(art), continuation: 'after-100', selectedArticle: null });
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: range(200, 250).map(item), continuation: 'after-250' } as never);
    await useFeedStore.getState().silentRefresh();
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(range(200, 250).map((i) => `i${i}`));
    expect(useFeedStore.getState().continuation).toBe('after-250');
  });

  it('le flux tient dans la page reçue : elle fait foi, sans suite', async () => {
    useFeedStore.setState({ selectedFeed: feed, filter: 'unread', articles: range(0, 80).map(art), continuation: 'after-80', selectedArticle: null });
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: range(0, 30).map(item), continuation: null } as never);
    await useFeedStore.getState().silentRefresh();
    expect(useFeedStore.getState().articles).toHaveLength(30);
    expect(useFeedStore.getState().continuation).toBeNull();
  });
});

describe('feedStore.silentRefresh — le bas de la liste a quitté la vue (L-01)', () => {
  const feed = { id: 'feed/1', title: 'F' } as unknown as Subscription;
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => from + k);
  const art = (i: number) => ({ id: `i${i}`, read: false, sourceId: 'feed/1', title: `T${i}`, published: 10_000 - i } as Article);
  const item = (i: number) => ({ id: `i${i}`, categories: [], origin: { streamId: 'feed/1' }, published: 10_000 - i });
  const ids = () => useFeedStore.getState().articles.map((a) => a.id);

  beforeEach(() => {
    vi.mocked(api.getUnreadCounts).mockResolvedValue([]);
    vi.mocked(api.getStarredItems).mockResolvedValue({ items: [], continuation: null } as never);
  });
  afterEach(() => useUiStore.setState({ articleOrder: 'newest' }));

  it('non-lus, rangs 30 à 100 lus ailleurs : la liste reste dans l’ordre, puis la suite arrive sans doublon', async () => {
    // Deux pages chargées (i0…i99) ; i29…i99 lus sur un autre appareil.
    useFeedStore.setState({ selectedFeed: feed, filter: 'unread', articles: range(0, 100).map(art), continuation: 'after-100', selectedArticle: null });
    // La première page du serveur s'étend désormais au-delà de i99.
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [...range(0, 29), ...range(100, 121)].map(item), continuation: 'after-120' } as never);
    await useFeedStore.getState().silentRefresh();
    expect(ids()).toEqual([...range(0, 29), ...range(100, 121)].map((i) => `i${i}`));

    // Défiler jusqu'au bout : la page suivante dépend de la suite retenue.
    vi.mocked(api.getStreamContents).mockImplementation(async (_s, _n, c) => (
      c === 'after-100'
        ? { items: range(100, 150).map(item), continuation: 'after-150' }
        : { items: range(121, 171).map(item), continuation: 'after-170' }
    ) as never);
    await useFeedStore.getState().loadMore();
    expect(new Set(ids()).size).toBe(ids().length);
    expect(ids().slice(48, 52)).toEqual(['i119', 'i120', 'i121', 'i122']);
  });

  it('favoris, plus anciens d’abord : un favori revenu en bout de page garde la queue qui le suit', async () => {
    useUiStore.setState({ articleOrder: 'oldest' });
    const gid = (n: number) => `tag:google.com,2005:reader/item/${n.toString(16).padStart(16, '0')}`;
    const g = (n: number) => ({ ...art(n), id: gid(n) });
    const gItem = (n: number) => ({ ...item(n), id: gid(n) });
    const even = (from: number, to: number) => range(from, to + 1).filter((n) => n % 2 === 0);
    // Favoris 2, 4 … 200 chargés ; 100 retiré ailleurs, 101 ajouté ailleurs.
    useFeedStore.setState({ selectedFeed: null, filter: 'starred', articles: even(2, 200).map(g), continuation: 'after-200', selectedArticle: null });
    vi.mocked(api.getStarredItems).mockResolvedValue({ items: [...even(2, 98), 101].map(gItem), continuation: 'after-101' } as never);
    await useFeedStore.getState().silentRefresh();
    expect(ids()).toEqual([...even(2, 98), 101, ...even(102, 200)].map(gid));
    expect(useFeedStore.getState().continuation).toBe('after-200');
  });

  it('loadMore n’ajoute pas un article déjà dans la liste', async () => {
    useFeedStore.setState({ selectedFeed: feed, filter: 'all', articles: range(0, 50).map(art), continuation: 'c', selectedArticle: null, loadingMore: false });
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: range(40, 90).map(item), continuation: 'd' } as never);
    await useFeedStore.getState().loadMore();
    expect(ids()).toEqual(range(0, 90).map((i) => `i${i}`));
  });
});

describe('feedStore.silentRefresh — l’article ouvert garde sa place (L-02)', () => {
  const feed = { id: 'feed/1', title: 'F' } as unknown as Subscription;
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => from + k);
  const art = (i: number, read = false) => ({ id: `v${i}`, read, sourceId: 'feed/1', title: `T${i}`, published: 10_000 - i } as Article);
  const item = (i: number) => ({ id: `v${i}`, categories: [], origin: { streamId: 'feed/1' }, published: 10_000 - i });

  beforeEach(() => {
    vi.mocked(api.getUnreadCounts).mockResolvedValue([]);
    vi.mocked(api.getStarredItems).mockResolvedValue({ items: [], continuation: null } as never);
  });

  it('V001→V040 lus ici à la flèche, retour sur l’onglet : ↓ ouvre V041', async () => {
    const articles = [...range(1, 41).map((i) => art(i, true)), ...range(41, 101).map((i) => art(i))];
    useFeedStore.setState({ selectedFeed: feed, filter: 'unread', articles, continuation: 'after-100', selectedArticle: articles[39] });
    // Les lus ont quitté la vue côté serveur.
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: range(41, 91).map(item), continuation: 'after-90' } as never);
    await useFeedStore.getState().silentRefresh();
    expect(useFeedStore.getState().articles.slice(0, 2).map((a) => a.id)).toEqual(['v40', 'v41']);
    useFeedStore.getState().selectNextArticle();
    expect(useFeedStore.getState().selectedArticle?.id).toBe('v41');
  });
});

describe('feedStore — pastille « nouveaux articles »', () => {
  const feedA = { id: 'feed/A', title: 'A', categories: [{ id: 'user/-/label/Tech' }] } as unknown as Subscription;
  const feedB = { id: 'feed/B', title: 'B' } as unknown as Subscription;
  const counts = (m: Record<string, number>) => Object.entries(m).map(([id, count]) => ({ id, count })) as never;
  const real = {
    loadSpecialCounts: useFeedStore.getState().loadSpecialCounts,
    loadArticles: useFeedStore.getState().loadArticles,
  };

  beforeEach(() => {
    // L'état module-level de la garde (epoch mis à part, qui n'a besoin que
    // d'être COHÉRENT avec lui-même, pas remis à zéro) n'est jamais nettoyé
    // entre les tests d'un même fichier — contrairement au store Zustand,
    // remis à plat ci-dessous.
    __resetNewArticlesStateForTests();
    useFeedStore.setState({
      subscriptions: [feedA, feedB],
      selectedFeed: feedA,
      filter: 'unread',
      searchQuery: '',
      unreadCounts: { 'feed/A': 2, 'feed/B': 1 },
      newInView: 0,
      loadSpecialCounts: vi.fn() as never,
    });
  });

  afterEach(() => {
    useFeedStore.setState({ ...real, selectedFeed: null, filter: 'all', newInView: 0 });
  });

  it('counts the arrivals of the feed on screen', async () => {
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 5, 'feed/B': 1 }));
    await useFeedStore.getState().syncCounts();
    expect(useFeedStore.getState().newInView).toBe(3);
    expect(useFeedStore.getState().unreadCounts['feed/A']).toBe(5);
  });

  it('adds successive polls up', async () => {
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 3, 'feed/B': 1 }));
    await useFeedStore.getState().syncCounts();
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 4, 'feed/B': 1 }));
    await useFeedStore.getState().syncCounts();
    expect(useFeedStore.getState().newInView).toBe(2);
  });

  it('ignores other feeds and decreases', async () => {
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 1, 'feed/B': 4 }));
    await useFeedStore.getState().syncCounts();
    expect(useFeedStore.getState().newInView).toBe(0);
  });

  it('ignores a change the app already applied locally', async () => {
    // Marquer non lu dans FriRSS a déjà porté le compteur local à 3.
    useFeedStore.setState({ unreadCounts: { 'feed/A': 3, 'feed/B': 1 } });
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 3, 'feed/B': 1 }));
    await useFeedStore.getState().syncCounts();
    expect(useFeedStore.getState().newInView).toBe(0);
  });

  it('counts nothing on the very first poll', async () => {
    useFeedStore.setState({ unreadCounts: {} });
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 5, 'feed/B': 1 }));
    await useFeedStore.getState().syncCounts();
    expect(useFeedStore.getState().newInView).toBe(0);
  });

  it('the home view counts every feed; favourites count nothing', async () => {
    useFeedStore.setState({ selectedFeed: null, filter: 'all' });
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 3, 'feed/B': 2 }));
    await useFeedStore.getState().syncCounts();
    expect(useFeedStore.getState().newInView).toBe(2);

    useFeedStore.setState({ filter: 'starred', newInView: 0 });
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 6, 'feed/B': 2 }));
    await useFeedStore.getState().syncCounts();
    expect(useFeedStore.getState().newInView).toBe(0);
  });

  it('a category counts only its own feeds', async () => {
    useFeedStore.setState({ selectedFeed: { id: 'user/-/label/Tech', title: 'Tech' } as unknown as Subscription });
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 4, 'feed/B': 3 }));
    await useFeedStore.getState().syncCounts();
    expect(useFeedStore.getState().newInView).toBe(2);
  });

  it('a search counts nothing', async () => {
    useFeedStore.setState({ searchQuery: 'kernel' });
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 9, 'feed/B': 1 }));
    await useFeedStore.getState().syncCounts();
    expect(useFeedStore.getState().newInView).toBe(0);
  });

  it('reloading the list resets the count', async () => {
    // Un item UNREAD, pas une liste vide : une liste vide rendrait
    // `articles.every(a => a.read)` vacuously vrai et poserait un plancher
    // zéro de 30 s sur feed/A (`setZeroFloor`, non lié à cette
    // fonctionnalité) — qui fausserait ensuite les tests de la revue finale
    // plus bas dans ce même fichier (`applyZeroFloor` forcerait feed/A à 0).
    vi.mocked(api.getStreamContents).mockResolvedValue(
      { items: [{ id: 'n1', categories: [] }], continuation: null } as never,
    );
    useFeedStore.setState({ newInView: 4 });
    const pending = useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().newInView).toBe(0);
    await pending;
  });

  it('loadNewArticles resets the count and reloads the list', async () => {
    const loadArticles = vi.fn().mockResolvedValue(undefined);
    useFeedStore.setState({ newInView: 4, loadArticles: loadArticles as never });
    await useFeedStore.getState().loadNewArticles();
    expect(useFeedStore.getState().newInView).toBe(0);
    expect(loadArticles).toHaveBeenCalledTimes(1);
  });

  // Ignorer le bandeau : remet le compte à zéro mais ne recharge RIEN — le
  // bandeau réapparaîtra à la prochaine arrivée, c'est voulu.
  it('dismissNewArticles resets the count without reloading the list', () => {
    const loadArticles = vi.fn().mockResolvedValue(undefined);
    useFeedStore.setState({ newInView: 4, loadArticles: loadArticles as never });
    useFeedStore.getState().dismissNewArticles();
    expect(useFeedStore.getState().newInView).toBe(0);
    expect(loadArticles).not.toHaveBeenCalled();
  });

  it('a silent refresh resets the count once the list is reloaded', async () => {
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 2, 'feed/B': 1 }));
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
    useFeedStore.setState({ newInView: 4 });
    await useFeedStore.getState().silentRefresh();
    expect(useFeedStore.getState().newInView).toBe(0);
  });

  // Fix 1 (revue finale) : une recherche qui démarre alors qu'une pastille
  // était déjà affichée ne doit pas la laisser flotter au-dessus des
  // résultats — un clic dessus rechargerait le flux normal pendant qu'une
  // recherche est en cours.
  it('a search resets the count', async () => {
    vi.mocked(api.fetchStreamPage).mockResolvedValue({ items: [], continuation: null } as never);
    useFeedStore.setState({ newInView: 4 });
    await useFeedStore.getState().search('x');
    expect(useFeedStore.getState().newInView).toBe(0);
  });

  // Fix 2 (revue finale) : un relevé de compteurs lit APRÈS son aller-retour
  // réseau. Toute écriture locale faite par l'app pendant ce vol (le sien,
  // pas un vrai changement serveur) ne doit jamais ressembler à une arrivée.
  describe('un relevé en vol ne doit jamais compter les écritures locales de l’app', () => {
    const feedArticle = { id: 'x1', read: false, starred: false, sourceId: 'feed/A', title: 'x1' } as Article;

    function deferredCounts() {
      let resolve!: (v: unknown) => void;
      const promise = new Promise((r) => { resolve = r; });
      vi.mocked(api.getUnreadCounts).mockReturnValueOnce(promise as never);
      return (v: Record<string, number>) => resolve(counts(v));
    }

    it('un ✓ local pendant le vol ne compte pas comme une arrivée', async () => {
      vi.mocked(api.markAsRead).mockResolvedValue(undefined);
      useFeedStore.setState({ articles: [feedArticle] });
      const resolveCounts = deferredCounts();
      const pending = useFeedStore.getState().syncCounts();
      // Écriture locale PENDANT le vol : le compteur local baisse tout de
      // suite, avant que le serveur ne le sache.
      await useFeedStore.getState().toggleRead(feedArticle);
      // Le serveur répond avec l'ANCIEN compte (il ne sait rien du ✓) : sans
      // la garde, ce relevé lirait une hausse (compte serveur 2 contre
      // compte local déjà baissé à 1 par le ✓) qui n'est que le propre
      // changement de l'app.
      resolveCounts({ 'feed/A': 2, 'feed/B': 1 });
      await pending;
      expect(useFeedStore.getState().newInView).toBe(0);
    });

    // Important 1 (deuxième re-revue) : `countsEpoch` est bumpé à l'écriture
    // OPTIMISTE, pas à son règlement. Un relevé qui démarre APRÈS ce bump —
    // donc dont l'epoch capturé est DÉJÀ à jour — mais alors que l'appel
    // réseau n'a pas encore atteint FreshRSS ne verrait, sans
    // `readWritesInFlight`, aucun écart d'epoch : le compte local a pourtant
    // déjà bougé, et le serveur répond encore avec l'ancien. Contrairement au
    // test précédent (où le ✓ se règle ENTIÈREMENT avant que le relevé ne
    // démarre son propre aller-retour), ici l'écriture est TOUJOURS en vol
    // quand `syncCounts` capture son epoch de départ.
    it('une écriture ✓ encore en vol au démarrage du relevé ne compte pas comme une arrivée', async () => {
      let resolveWrite!: () => void;
      vi.mocked(api.markAsRead).mockReturnValueOnce(
        new Promise<void>((r) => { resolveWrite = r; }),
      );
      useFeedStore.setState({ articles: [feedArticle] });
      // Ne PAS attendre : l'écriture reste en vol pendant tout le relevé.
      const writePending = useFeedStore.getState().toggleRead(feedArticle);
      vi.mocked(api.getUnreadCounts).mockResolvedValueOnce(counts({ 'feed/A': 2, 'feed/B': 1 }));
      await useFeedStore.getState().syncCounts();
      expect(useFeedStore.getState().newInView).toBe(0);
      // Régler l'écriture après coup ne doit rien changer rétroactivement au
      // relevé déjà terminé — juste laisser le ✓ se conclure proprement.
      resolveWrite();
      await writePending;
    });

    // Contrôle final (2026-09-17) : le pendant du test ci-dessus — un ✓ qui
    // RÉUSSIT doit relâcher `readWritesInFlight`, sans quoi TOUTE arrivée
    // future resterait masquée pour toujours (pas seulement le relevé qui
    // suit). Passe par `selectArticle` (pas `toggleRead`) : c'est le seul des
    // deux sites où l'appel réseau est fire-and-forget (`.catch().finally()`,
    // jamais `await`é par la fonction elle-même) — le risque d'oublier le
    // décrément y est distinct.
    it('un ✓ réussi via selectArticle libère le compteur — une vraie hausse ultérieure est comptée', async () => {
      vi.mocked(api.markAsRead).mockResolvedValue(undefined);
      useFeedStore.setState({ articles: [feedArticle] });
      useFeedStore.getState().selectArticle(feedArticle);
      // `selectArticle` ne rend pas la chaîne `.catch().finally()` : le seul
      // moyen de laisser le `finally` s'exécuter est de rendre la main à la
      // boucle d'événements.
      await new Promise((r) => setTimeout(r, 0));
      vi.mocked(api.getUnreadCounts).mockResolvedValueOnce(counts({ 'feed/A': 5, 'feed/B': 1 }));
      await useFeedStore.getState().syncCounts();
      expect(useFeedStore.getState().newInView).toBeGreaterThan(0);
    });

    it('« tout marquer lu » pendant le vol ne compte pas comme une arrivée', async () => {
      vi.mocked(api.markAllAsRead).mockResolvedValue(undefined);
      const resolveCounts = deferredCounts();
      const pending = useFeedStore.getState().syncCounts();
      await useFeedStore.getState().markAllAsRead();
      // Compte d'avant le marquage — sans la garde, `syncCounts` verrait une
      // hausse de 2 sur feed/A (2 → 0 localement, 2 côté « serveur »).
      resolveCounts({ 'feed/A': 2, 'feed/B': 1 });
      await pending;
      expect(useFeedStore.getState().newInView).toBe(0);
    });

    it('changer de serveur pendant le vol : rien n’est touché', async () => {
      const original = useAuthStore.getState().activeServerId;
      const before = { ...useFeedStore.getState().unreadCounts };
      const resolveCounts = deferredCounts();
      const pending = useFeedStore.getState().syncCounts();
      useAuthStore.setState({ activeServerId: 'other-server' });
      resolveCounts({ 'feed/A': 99, 'feed/B': 99 });
      await pending;
      expect(useFeedStore.getState().newInView).toBe(0);
      expect(useFeedStore.getState().unreadCounts).toEqual(before);
      useAuthStore.setState({ activeServerId: original });
    });

    it('un rafraîchissement manuel en cours ne compte aucune hausse', async () => {
      useFeedStore.setState({ refreshPhase: 'running' });
      vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 9, 'feed/B': 1 }));
      await useFeedStore.getState().syncCounts();
      expect(useFeedStore.getState().newInView).toBe(0);
      useFeedStore.setState({ refreshPhase: 'idle' });
    });

    // Contrôleur (2026-09-17) : `pendingActions > 0` masquerait la pastille
    // pour toute une session (`replayQueue` ne tourne qu'au montage et sur
    // `online`) — remplacé par `skipNextArrivals`, posé au moment de la mise
    // en file et consommé par le SEUL relevé qui suit.
    it('un ✓ mis en file (échec réseau) n’est ignoré que par le relevé qui suit', async () => {
      vi.mocked(api.markAsRead).mockRejectedValueOnce(new Error('Network Error'));
      useFeedStore.setState({ articles: [feedArticle] });
      await useFeedStore.getState().toggleRead(feedArticle);
      // La file d'actions hors-ligne est un état privé du module, partagé par
      // tout le fichier de test (contrairement au champ `pendingActions` du
      // store, remis à zéro par le `beforeEach` global, elle n'est jamais
      // vidée entre des tests qui ne rejouent pas la file) : sa TAILLE
      // absolue n'est donc pas fiable ici. `queuePut` l'est — il est appelé à
      // chaque mise en file, avec le contenu réel qu'elle vient d'écrire.
      expect(offline.queuePut).toHaveBeenCalled();

      // Premier relevé après la mise en file : le serveur ne sait encore rien
      // du ✓, donc semble en hausse par rapport au compte local déjà baissé —
      // ignoré, mais les compteurs sont quand même appliqués.
      vi.mocked(api.getUnreadCounts).mockResolvedValueOnce(counts({ 'feed/A': 2, 'feed/B': 1 }));
      await useFeedStore.getState().syncCounts();
      expect(useFeedStore.getState().newInView).toBe(0);

      // Le relevé SUIVANT redevient normal, sans attendre que la file soit
      // rejouée : une vraie hausse est de nouveau comptée.
      vi.mocked(api.getUnreadCounts).mockResolvedValueOnce(counts({ 'feed/A': 5, 'feed/B': 1 }));
      await useFeedStore.getState().syncCounts();
      expect(useFeedStore.getState().newInView).toBe(3);
    });

    it('une vraie hausse, sans écriture locale, compte toujours (garde de non-régression)', async () => {
      vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 5, 'feed/B': 1 }));
      await useFeedStore.getState().syncCounts();
      expect(useFeedStore.getState().newInView).toBe(3);
    });
  });
});

// `loadSubscriptions` relève lui aussi les compteurs du serveur : il doit
// compter les arrivées comme `syncCounts`, sinon celles de la minute qui
// précède un renommage, un déplacement ou un ajout disparaissent — le relevé
// suivant part d'une base déjà relevée.
describe('feedStore.loadSubscriptions — arrivées du bandeau « nouveaux articles »', () => {
  const feedA = { id: 'feed/A', title: 'A', categories: [{ id: 'user/-/label/Tech', label: 'Tech' }] } as unknown as Subscription;
  const feedB = { id: 'feed/B', title: 'B' } as unknown as Subscription;
  const feedC = { id: 'feed/C', title: 'C' } as unknown as Subscription;
  const counts = (m: Record<string, number>) => Object.entries(m).map(([id, count]) => ({ id, count })) as never;
  const real = {
    loadSpecialCounts: useFeedStore.getState().loadSpecialCounts,
    loadArticles: useFeedStore.getState().loadArticles,
  };

  beforeEach(() => {
    __resetNewArticlesStateForTests();
    vi.mocked(api.getTagList).mockResolvedValue([] as never);
    vi.mocked(api.renameTag).mockResolvedValue(undefined as never);
    vi.mocked(api.editFeed).mockResolvedValue(undefined as never);
    vi.mocked(api.subscribeFeed).mockResolvedValue(undefined as never);
    useFeedStore.setState({
      subscriptions: [feedA, feedB],
      selectedFeed: null,
      filter: 'all',
      searchQuery: '',
      unreadCounts: { 'feed/A': 2, 'feed/B': 1 },
      newInView: 0,
      refreshPhase: 'idle',
      hasRefreshToken: false,
      refreshResult: null,
      loadSpecialCounts: vi.fn() as never,
    });
  });

  afterEach(() => {
    useFeedStore.setState({ ...real, selectedFeed: null, filter: 'all', newInView: 0, refreshResult: null });
  });

  it('loadSubscriptions after a rename keeps arrivals of the last minute', async () => {
    const renamed = { ...feedA, categories: [{ id: 'user/-/label/Dev', label: 'Dev' }] } as unknown as Subscription;
    vi.mocked(api.getSubscriptionList).mockResolvedValue([renamed, feedB] as never);
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 5, 'feed/B': 1 }));
    await useFeedStore.getState().renameCategory('user/-/label/Tech', 'Dev');
    expect(useFeedStore.getState().newInView).toBe(3);
    expect(useFeedStore.getState().unreadCounts['feed/A']).toBe(5);
  });

  it('moving a feed keeps the arrivals too', async () => {
    vi.mocked(api.getSubscriptionList).mockResolvedValue([feedA, feedB] as never);
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 2, 'feed/B': 3 }));
    await useFeedStore.getState().moveFeedToCategory('feed/B', 'Tech');
    expect(useFeedStore.getState().newInView).toBe(2);
  });

  // Voulu : la liste ouverte ne se recharge pas d'elle-même, dans un sens (le
  // bandeau annonce les arrivées) comme dans l'autre.
  it('moving a feed out of the open category leaves the list alone until the next read', async () => {
    const loadArticles = vi.fn();
    const rows = [{ id: 'b1', sourceId: 'feed/B', read: false, labels: [] }] as never;
    useFeedStore.setState({ selectedFeed: { id: 'user/-/label/Tech', title: 'Tech' } as never, articles: rows, loadArticles: loadArticles as never });
    vi.mocked(api.getSubscriptionList).mockResolvedValue([feedA, feedB] as never);
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 2, 'feed/B': 1 }));
    await useFeedStore.getState().moveFeedToCategory('feed/B', 'News');
    expect(useFeedStore.getState().articles).toBe(rows);
    expect(loadArticles).not.toHaveBeenCalled();
    useFeedStore.setState({ loadArticles: real.loadArticles });
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
    await useFeedStore.getState().silentRefresh();
    expect(useFeedStore.getState().articles).toEqual([]);
  });

  it('adding a feed with 30 unread does not announce 30 new articles', async () => {
    vi.mocked(api.getSubscriptionList).mockResolvedValue([feedA, feedB, feedC] as never);
    // Une vraie arrivée sur A (+1) ET le stock du flux ajouté (30).
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 3, 'feed/B': 1, 'feed/C': 30 }));
    await useFeedStore.getState().addFeed('https://example.com/feed.xml');
    expect(useFeedStore.getState().newInView).toBe(1);
    expect(useFeedStore.getState().unreadCounts['feed/C']).toBe(30);
  });

  // Un flux déjà abonné mais absent des compteurs (aucun non-lu connu) n'est
  // pas un flux inconnu : ses arrivées comptent.
  it('a subscribed feed missing from the previous counts still counts its arrivals', async () => {
    useFeedStore.setState({ unreadCounts: { 'feed/A': 2 } });
    vi.mocked(api.getSubscriptionList).mockResolvedValue([feedA, feedB] as never);
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 2, 'feed/B': 2 }));
    await useFeedStore.getState().loadSubscriptions();
    expect(useFeedStore.getState().newInView).toBe(2);
  });

  it('counts nothing on the very first load (startup)', async () => {
    useFeedStore.setState({ unreadCounts: {}, subscriptions: [] });
    vi.mocked(api.getSubscriptionList).mockResolvedValue([feedA, feedB] as never);
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 5, 'feed/B': 1 }));
    await useFeedStore.getState().loadSubscriptions();
    expect(useFeedStore.getState().newInView).toBe(0);
  });

  it('a local write during the load counts nothing', async () => {
    let resolve!: (v: unknown) => void;
    vi.mocked(api.getSubscriptionList).mockResolvedValue([feedA, feedB] as never);
    vi.mocked(api.getUnreadCounts).mockReturnValueOnce(new Promise((r) => { resolve = r; }) as never);
    vi.mocked(api.markAsRead).mockResolvedValue(undefined);
    const pending = useFeedStore.getState().loadSubscriptions();
    // ✓ local pendant le vol : 2 → 1 ; le serveur répond encore avec 2.
    await useFeedStore.getState().toggleRead({ id: 'x1', read: false, starred: false, sourceId: 'feed/A', title: 'x1' } as Article);
    resolve(counts({ 'feed/A': 2, 'feed/B': 1 }));
    await pending;
    expect(useFeedStore.getState().newInView).toBe(0);
  });

  // `refresh()` a son propre bandeau (`refreshResult`, calculé depuis
  // `before`) : son `loadSubscriptions` ne doit pas annoncer les mêmes
  // arrivées une seconde fois dans `newInView`.
  it('refresh() does not count arrivals twice', async () => {
    const loadArticles = vi.fn().mockResolvedValue(undefined);
    useFeedStore.setState({ loadArticles: loadArticles as never });
    vi.mocked(api.getSubscriptionList).mockResolvedValue([feedA, feedB] as never);
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/A': 5, 'feed/B': 1 }));
    let maxInView = 0;
    const unsub = useFeedStore.subscribe((s) => { maxInView = Math.max(maxInView, s.newInView); });
    await useFeedStore.getState().refresh();
    unsub();
    expect(useFeedStore.getState().refreshResult?.totalNew).toBe(3);
    expect(maxInView).toBe(0);
  });

  // Fix 3 de `syncCounts`, appliqué à `loadSubscriptions` : un chargement
  // parti sur le serveur A et revenu après le passage au serveur B ne doit
  // rien écrire. Sinon la base de B serait celle de A (les ids `feed/1`,
  // `feed/2`… se recouvrent d'un serveur à l'autre) et le premier
  // chargement de B annoncerait des « arrivées » qui ne sont que des
  // différences entre deux serveurs.
  it('a load that lands after a server switch writes nothing', async () => {
    const prevServer = useAuthStore.getState().activeServerId;
    useAuthStore.setState({ activeServerId: '1' });
    try {
      let resolveSubs!: (v: unknown) => void;
      let resolveCounts!: (v: unknown) => void;
      vi.mocked(api.getSubscriptionList).mockReturnValueOnce(new Promise((r) => { resolveSubs = r; }) as never);
      vi.mocked(api.getUnreadCounts).mockReturnValueOnce(new Promise((r) => { resolveCounts = r; }) as never);
      const pendingA = useFeedStore.getState().loadSubscriptions();
      // Passage au serveur B, comme `resetAndReload` : base vide.
      useAuthStore.setState({ activeServerId: '2' });
      useFeedStore.setState({ subscriptions: [], unreadCounts: {}, newInView: 0 });
      resolveSubs([feedA, feedB]);
      resolveCounts(counts({ 'feed/A': 2, 'feed/B': 1 }));
      await pendingA;
      expect(useFeedStore.getState().subscriptions).toEqual([]);
      expect(useFeedStore.getState().unreadCounts).toEqual({});

      // Le chargement de B, ensuite : ses compteurs n'ont aucune base à
      // comparer, rien n'est annoncé.
      vi.mocked(api.getSubscriptionList).mockResolvedValueOnce([feedA, feedB] as never);
      vi.mocked(api.getUnreadCounts).mockResolvedValueOnce(counts({ 'feed/A': 9, 'feed/B': 7 }));
      await useFeedStore.getState().loadSubscriptions();
      expect(useFeedStore.getState().newInView).toBe(0);
      expect(useFeedStore.getState().unreadCounts['feed/A']).toBe(9);
    } finally {
      useAuthStore.setState({ activeServerId: prevServer });
    }
  });
});

describe('pickPrefetchFeeds', () => {
  const feed = (id: string) => ({ id } as unknown as Subscription);
  it('keeps only unread feeds, most-unread first', () => {
    const subs = [feed('a'), feed('b'), feed('c'), feed('d')];
    const counts = { a: 0, b: 5, c: 2, d: 0 };
    expect(pickPrefetchFeeds(subs, counts, 10).map((f) => f.id)).toEqual(['b', 'c']);
  });
  it('honours the cap', () => {
    const subs = Array.from({ length: 5 }, (_, i) => feed(`f${i}`));
    const counts = Object.fromEntries(subs.map((f, i) => [f.id, i + 1]));
    expect(pickPrefetchFeeds(subs, counts, 2)).toHaveLength(2);
  });
});

describe('feedStore.loadSubscriptions — offline-first paint + syncing flag', () => {
  beforeEach(() => {
    useFeedStore.setState({ subscriptions: [], categoryIds: [], syncing: false });
    vi.mocked(api.getUnreadCounts).mockResolvedValue([]);
    vi.mocked(api.getTagList).mockResolvedValue([] as never);
    vi.mocked(api.getStarredItems).mockResolvedValue({ items: [], continuation: null } as never);
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
  });

  it('paints the persisted subscriptions snapshot before the live request resolves', async () => {
    const snapshot = [{ id: 'feed/1', title: 'Cached Feed' }] as unknown as Subscription[];
    vi.mocked(offline.subsGet).mockResolvedValueOnce(snapshot);
    // Live subscription request stays pending → only the snapshot can paint.
    let release!: (v: unknown) => void;
    vi.mocked(api.getSubscriptionList).mockReturnValueOnce(
      new Promise((r) => { release = r; }) as never
    );

    const p = useFeedStore.getState().loadSubscriptions();
    await Promise.resolve();
    await Promise.resolve();
    expect(useFeedStore.getState().subscriptions).toEqual(snapshot);

    release([]); // let loadSubscriptions finish
    await p;
  });

  it('marks syncing true while the live load runs and false once it settles', async () => {
    vi.mocked(api.getSubscriptionList).mockResolvedValue([] as never);
    const p = useFeedStore.getState().loadSubscriptions();
    expect(useFeedStore.getState().syncing).toBe(true);
    await p;
    expect(useFeedStore.getState().syncing).toBe(false);
  });

  it('clears syncing even when the live load fails', async () => {
    vi.mocked(api.getSubscriptionList).mockRejectedValueOnce(new Error('offline'));
    await useFeedStore.getState().loadSubscriptions();
    expect(useFeedStore.getState().syncing).toBe(false);
  });
});

describe('isCategoryStreamId', () => {
  it('detects category label streams, not feeds or empty ids', () => {
    expect(isCategoryStreamId('user/-/label/News')).toBe(true);
    expect(isCategoryStreamId('feed/https://example.com/rss')).toBe(false);
    expect(isCategoryStreamId(undefined)).toBe(false);
    expect(isCategoryStreamId(null)).toBe(false);
  });
});

describe('resolveSearchStreamId', () => {
  const feed = { id: 'feed/https://ex.com/rss', title: 'Ex' } as unknown as Subscription;
  it('scopes to the selected feed/category', () => {
    expect(resolveSearchStreamId(feed, 'all')).toBe('feed/https://ex.com/rss');
    expect(resolveSearchStreamId(feed, 'unread')).toBe('feed/https://ex.com/rss');
  });
  it('scopes to read-later when that filter is active', () => {
    expect(resolveSearchStreamId(null, 'readlater')).toBe('user/-/label/À lire plus tard');
  });
  it('scopes to starred (global) when that filter is active', () => {
    expect(resolveSearchStreamId(null, 'starred')).toBe('user/-/state/com.google/starred');
  });
  it('defaults to the whole reading-list on the all-feeds view', () => {
    expect(resolveSearchStreamId(null, 'all')).toBe('user/-/state/com.google/reading-list');
    expect(resolveSearchStreamId(null, 'unread')).toBe('user/-/state/com.google/reading-list');
  });
});

describe('feedStore.refresh — routing between the read-only sync and the real (server-side) refresh', () => {
  const origLoadSubscriptions = useFeedStore.getState().loadSubscriptions;
  const origLoadArticles = useFeedStore.getState().loadArticles;
  const origSilentRefresh = useFeedStore.getState().silentRefresh;
  const origSyncCounts = useFeedStore.getState().syncCounts;
  const origActiveServerId = useAuthStore.getState().activeServerId;

  let loadSubscriptions: ReturnType<typeof vi.fn>;
  let loadArticles: ReturnType<typeof vi.fn>;
  let silentRefresh: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    // refresh() delegates the actual list/subscription reload to these — stub
    // them so this describe block pins refresh()'s *routing* (which branch it
    // takes, and what it does to hasRefreshToken/refreshPhase), not the
    // network plumbing behind loadSubscriptions/loadArticles, which already
    // has its own coverage above.
    loadSubscriptions = vi.fn(() => Promise.resolve());
    loadArticles = vi.fn(() => Promise.resolve());
    silentRefresh = vi.fn(() => Promise.resolve());
    useFeedStore.setState({
      loadSubscriptions: loadSubscriptions as never,
      loadArticles: loadArticles as never,
      silentRefresh: silentRefresh as never,
      refreshPhase: 'idle',
      hasRefreshToken: false,
      refreshResult: null,
      unreadCounts: {},
    });
    useAuthStore.setState({ activeServerId: '1' });
  });

  afterEach(() => {
    useFeedStore.setState({
      loadSubscriptions: origLoadSubscriptions,
      loadArticles: origLoadArticles,
      silentRefresh: origSilentRefresh,
      syncCounts: origSyncCounts,
    });
    useAuthStore.setState({ activeServerId: origActiveServerId });
    vi.useRealTimers();
  });

  it('no refresh token: unchanged read-only sync, never starts a real job, phase stays idle', async () => {
    useFeedStore.setState({ hasRefreshToken: false });

    await useFeedStore.getState().refresh();

    expect(backendApi.startActualize).not.toHaveBeenCalled();
    expect(loadSubscriptions).toHaveBeenCalledTimes(1);
    expect(loadArticles).toHaveBeenCalledTimes(1);
    expect(useFeedStore.getState().refreshPhase).toBe('idle');
  });

  it('a 409 (no master token) falls back to a read-only sync AND clears hasRefreshToken', async () => {
    useFeedStore.setState({ hasRefreshToken: true });
    vi.mocked(backendApi.startActualize).mockResolvedValueOnce(null);

    await useFeedStore.getState().refresh();

    expect(backendApi.startActualize).toHaveBeenCalledTimes(1);
    expect(useFeedStore.getState().hasRefreshToken).toBe(false);
    expect(loadSubscriptions).toHaveBeenCalledTimes(1);
    expect(loadArticles).toHaveBeenCalledTimes(1);
    expect(useFeedStore.getState().refreshPhase).toBe('idle');
  });

  it('a non-409 failure falls back for this attempt but does NOT clear hasRefreshToken', async () => {
    useFeedStore.setState({ hasRefreshToken: true });
    vi.mocked(backendApi.startActualize).mockRejectedValueOnce(new Error('Network Error'));

    await useFeedStore.getState().refresh();

    expect(useFeedStore.getState().hasRefreshToken).toBe(true);
    expect(loadSubscriptions).toHaveBeenCalledTimes(1);
    expect(loadArticles).toHaveBeenCalledTimes(1);
  });

  it('re-entrancy guard: a second call while a refresh is running returns without starting a new loop', async () => {
    useFeedStore.setState({ refreshPhase: 'running', hasRefreshToken: true });

    await useFeedStore.getState().refresh();

    expect(backendApi.startActualize).not.toHaveBeenCalled();
    expect(loadSubscriptions).not.toHaveBeenCalled();
    expect(loadArticles).not.toHaveBeenCalled();
    expect(useFeedStore.getState().refreshPhase).toBe('running');
  });

  it('polls until the job reaches a terminal phase, then does the final load', async () => {
    useFeedStore.setState({ hasRefreshToken: true });
    vi.mocked(backendApi.startActualize).mockResolvedValueOnce({ status: 'running', startedAt: Date.now() });
    vi.mocked(backendApi.getActualizeStatus).mockResolvedValueOnce({ status: 'done', startedAt: Date.now() });

    vi.useFakeTimers();
    const p = useFeedStore.getState().refresh();
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await p;

    expect(silentRefresh).toHaveBeenCalledTimes(1);
    expect(backendApi.getActualizeStatus).toHaveBeenCalledTimes(1);
    // The final load, after the loop exits — not the read-only-sync path
    // (which would have run before ever calling startActualize).
    expect(loadSubscriptions).toHaveBeenCalledTimes(1);
    expect(loadArticles).toHaveBeenCalledTimes(1);
    expect(useFeedStore.getState().refreshPhase).toBe('done');
  });

  // R3T3-1 : FriRSS redémarré pendant la relève, son registre en mémoire est
  // vide. `{job:null}` est une réponse définitive, pas un échec réseau.
  it('R3T3-1 — a job the server no longer knows ({job:null}) stops the polling at once, frees the button and reloads', async () => {
    useFeedStore.setState({ hasRefreshToken: true });
    vi.mocked(backendApi.startActualize).mockResolvedValueOnce({ status: 'running', startedAt: Date.now() });
    vi.mocked(backendApi.getActualizeStatus).mockResolvedValue(null);

    vi.useFakeTimers();
    const p = useFeedStore.getState().refresh();
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 5);
    // Sans le correctif, la boucle sonde encore : on la libère pour que le
    // test échoue sur ses attentes, pas sur un délai dépassé.
    const polls = vi.mocked(backendApi.getActualizeStatus).mock.calls.length;
    vi.mocked(backendApi.getActualizeStatus).mockResolvedValue({ status: 'done', startedAt: Date.now() });
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await p;

    expect(polls).toBe(1);
    expect(useFeedStore.getState().refreshPhase).toBe('timeout');
    expect(loadSubscriptions).toHaveBeenCalledTimes(1);
    expect(loadArticles).toHaveBeenCalledTimes(1);
    vi.mocked(backendApi.getActualizeStatus).mockReset();
  });

  it('R3T3-1 — a failed status request stays transient: polling goes on', async () => {
    useFeedStore.setState({ hasRefreshToken: true });
    vi.mocked(backendApi.startActualize).mockResolvedValueOnce({ status: 'running', startedAt: Date.now() });
    vi.mocked(backendApi.getActualizeStatus)
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({ status: 'done', startedAt: Date.now() });

    vi.useFakeTimers();
    const p = useFeedStore.getState().refresh();
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2);
    await p;

    expect(backendApi.getActualizeStatus).toHaveBeenCalledTimes(2);
    expect(useFeedStore.getState().refreshPhase).toBe('done');
  });

  it('a poll tick falls back to syncCounts (not silentRefresh) once the user has paged past page 1, leaving their list alone', async () => {
    const pagedArticles = Array.from({ length: 51 }, (_, i) => ({ ...baseArticle, id: `a${i}` }));
    const syncCounts = vi.fn(() => Promise.resolve());
    useFeedStore.setState({
      hasRefreshToken: true,
      articles: pagedArticles as never,
      syncCounts: syncCounts as never,
    });
    vi.mocked(backendApi.startActualize).mockResolvedValueOnce({ status: 'running', startedAt: Date.now() });
    vi.mocked(backendApi.getActualizeStatus).mockResolvedValueOnce({ status: 'done', startedAt: Date.now() });

    vi.useFakeTimers();
    const p = useFeedStore.getState().refresh();
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await p;

    // The mid-loop tick must not call the page-1-replacing silentRefresh...
    expect(silentRefresh).not.toHaveBeenCalled();
    // ...but counters (and thus the pulse/banner) must still stay live.
    expect(syncCounts).toHaveBeenCalledTimes(1);
    // And the user's paged-deeper list must be left untouched.
    expect(useFeedStore.getState().articles).toHaveLength(51);
  });
});

describe('feedStore.selectCategory', () => {
  it('opens a category as a label-stream feed (id = stream, title = name)', () => {
    const original = useFeedStore.getState().selectView;
    const selectViewSpy = vi.fn();
    useFeedStore.setState({ selectView: selectViewSpy as never });

    useFeedStore.getState().selectCategory({ id: 'user/-/label/News', label: 'News' });

    expect(selectViewSpy).toHaveBeenCalledWith({ id: 'user/-/label/News', title: 'News' });
    useFeedStore.setState({ selectView: original });
  });
});

describe('feedStore.toggleStar — refus du serveur depuis la vue Favoris', () => {
  const starred = { id: 'a1', read: false, starred: true, sourceId: 'feed/1' } as Article;

  beforeEach(() => {
    useFeedStore.setState({
      filter: 'starred',
      articles: [{ id: 'a0', sourceId: 'feed/1' } as Article, { ...starred }],
      selectedArticle: { ...starred },
      starredCount: 1,
    });
    vi.mocked(api.removeStarred).mockRejectedValue(
      Object.assign(new Error('refused'), { response: { status: 403 } }),
    );
  });

  afterEach(() => {
    vi.mocked(api.removeStarred).mockResolvedValue(undefined);
    useFeedStore.setState({ filter: 'all', starredCount: 0 });
  });

  // Retirer le favori depuis la vue Favoris SORT l'article de la liste — c'est
  // voulu. Mais le rollback ne faisait qu'un `.map()`, incapable de remettre un
  // élément déjà retiré : sur un refus du serveur, l'article disparaissait de
  // l'écran tout en restant en favori côté FreshRSS, et le compteur restauré
  // annonçait « 1 favori » au-dessus d'une liste qui n'en montrait aucun.
  // Retirer le favori ne SORT PLUS l'article de la liste ; la vue se
  // réconcilie au rechargement. Le retrait venait du commit initial, sans
  // qu'aucune décision ne l'ait jamais établi.
  //
  // `toggleRead` retire désormais la ligne sous le filtre non-lus (issue #10),
  // sur un geste explicite et après confirmation du serveur. Les deux vues
  // divergent donc à nouveau — cette fois par décision, pas par accident.
  //
  // Ce n'est pas le seul site d'écriture qui retire : `toggleReadLater` sort
  // aussi la ligne de la vue « À lire plus tard ». Il le faisait de façon
  // OPTIMISTE, avant la réponse du serveur, avec le même rollback en `.map()`
  // incapable de la remettre — le défaut exact corrigé ici en 1.4.4. Corrigé
  // à son tour le 2026-09-01 (retrait après confirmation) ; son bloc de tests
  // est en fin de fichier.
  it('garde la ligne en place quand le retrait réussit', async () => {
    vi.mocked(api.removeStarred).mockResolvedValue(undefined);
    await useFeedStore.getState().toggleStar({ ...starred });
    const { articles } = useFeedStore.getState();
    expect(articles.map((a) => a.id)).toEqual(['a0', 'a1']);
    expect(articles[1].starred).toBe(false);
    expect(useFeedStore.getState().selectedArticle?.id).toBe('a1');
  });

  it('remet l’article dans la liste, à sa place d’origine', async () => {
    await useFeedStore.getState().toggleStar({ ...starred });
    const { articles } = useFeedStore.getState();
    expect(articles.map((a) => a.id)).toEqual(['a0', 'a1']);
    expect(articles[1].starred).toBe(true);
  });

  it('remet l’article sélectionné', async () => {
    await useFeedStore.getState().toggleStar({ ...starred });
    expect(useFeedStore.getState().selectedArticle?.id).toBe('a1');
    expect(useFeedStore.getState().selectedArticle?.starred).toBe(true);
  });

  it('restaure le compteur de favoris', async () => {
    await useFeedStore.getState().toggleStar({ ...starred });
    expect(useFeedStore.getState().starredCount).toBe(1);
  });

  // La file d'actions est un état de MODULE : elle survit d'un test à l'autre
  // dans ce fichier. On vérifie donc ce qui vient d'être déposé, pas la taille
  // totale de la file — sans quoi le test dépendrait de ce qui l'a précédé.
  it('hors ligne, garde l’état optimiste et met l’action en file', async () => {
    vi.mocked(api.removeStarred).mockRejectedValue(new Error('network down'));
    await useFeedStore.getState().toggleStar({ ...starred });
    const { articles } = useFeedStore.getState();
    expect(articles.map((a) => a.id)).toEqual(['a0', 'a1']);
    expect(articles[1].starred).toBe(false); // l'état optimiste est conservé
    const queued = vi.mocked(offline.queuePut).mock.calls.at(-1)?.[0] ?? [];
    expect(queued).toContainEqual(
      expect.objectContaining({ articleId: 'a1', type: 'star', value: false }),
    );
  });
});

describe('feedStore — le cache hors-ligne suit toutes les écritures', () => {
  // `persistCurrentView` n'était appelé que par les deux chemins de LECTURE.
  // La liste rejouée hors ligne gardait donc l'ancien état du favori et de
  // « à lire plus tard » : mettre un favori puis recharger sans réseau le
  // montrait non favori.
  beforeEach(() => {
    useFeedStore.setState({
      filter: 'all',
      articles: [{ id: 'a1', read: false, starred: false, sourceId: 'feed/1', labels: [] as string[] } as Article],
      selectedArticle: null,
    });
  });

  it('persiste la vue après un favori', async () => {
    await useFeedStore.getState().toggleStar(useFeedStore.getState().articles[0]);
    expect(offline.listPut).toHaveBeenCalled();
    const stored = vi.mocked(offline.listPut).mock.calls.at(-1)?.[1] as Article[];
    expect(stored.find((a) => a.id === 'a1')?.starred).toBe(true);
  });

  it('persiste la vue après un « à lire plus tard »', async () => {
    await useFeedStore.getState().toggleReadLater(useFeedStore.getState().articles[0]);
    expect(offline.listPut).toHaveBeenCalled();
    const stored = vi.mocked(offline.listPut).mock.calls.at(-1)?.[1] as Article[];
    // Comparé à ce que le store porte, pas à un littéral : le libellé « à lire
    // plus tard » est une étiquette FreshRSS localisée, pas un état standard.
    const inStore = useFeedStore.getState().articles.find((a) => a.id === 'a1');
    expect(inStore?.labels?.length).toBe(1);
    expect(stored.find((a) => a.id === 'a1')?.labels).toEqual(inStore?.labels);
  });

  // I4 — `viewKey` ignore `searchQuery` : persister pendant une recherche
  // écrirait les résultats filtrés sous la clé de la vue nue.
  it('ne persiste rien pendant une recherche', async () => {
    useFeedStore.setState({ searchQuery: 'moteur' });
    await useFeedStore.getState().toggleStar(useFeedStore.getState().articles[0]);
    expect(offline.listPut).not.toHaveBeenCalled();
  });
});

describe('feedStore.replayQueue — réentrance', () => {
  // Le rejeu est déclenché au montage ET à chaque événement `online`
  // (`App.tsx`). Deux exécutions pouvaient donc se chevaucher, lire la même
  // file et se réécrire l'une l'autre : chaque action partait deux fois, et la
  // passe la plus lente pouvait ressusciter une action déjà traitée.
  beforeEach(() => {
    useFeedStore.setState({ articles: [], selectedArticle: null });
  });

  it('ne rejoue pas deux fois la même action quand deux passes se chevauchent', async () => {
    // Une action mise en file parce que le réseau manquait.
    vi.mocked(api.markAsRead).mockRejectedValue(new Error('network down'));
    await useFeedStore.getState().toggleRead({ id: 'r1', read: false, sourceId: 'feed/1' } as Article);

    // Un rejeu lent, pour que la seconde passe démarre pendant la première —
    // exactement deux événements `online` rapprochés.
    vi.mocked(api.markAsRead).mockReset();
    vi.mocked(api.markAsRead).mockImplementation(
      () => new Promise<void>((r) => setTimeout(r, 5)),
    );

    await Promise.all([
      useFeedStore.getState().replayQueue(),
      useFeedStore.getState().replayQueue(),
    ]);

    const forR1 = vi.mocked(api.markAsRead).mock.calls.filter((c) => c[0] === 'r1');
    expect(forR1).toHaveLength(1);
  });
});

describe('feedStore.toggleRead — retrait de la ligne sous le filtre non-lus', () => {
  const row = (id: string): Article =>
    ({ id, read: false, starred: false, sourceId: 'feed/1', title: id } as Article);

  beforeEach(() => {
    vi.mocked(api.markAsRead).mockReset();
    vi.mocked(api.markAsRead).mockResolvedValue(undefined);
    vi.mocked(api.markAsUnread).mockReset();
    vi.mocked(api.markAsUnread).mockResolvedValue(undefined);
    useFeedStore.setState({
      articles: [row('a0'), row('a1'), row('a2')],
      selectedArticle: null,
      filter: 'unread',
    });
  });

  it('retire la ligne sans attendre la réponse du serveur', async () => {
    // Le retrait était différé jusqu'à la confirmation : la ligne restait à
    // l'écran le temps de l'aller-retour vers FreshRSS, soit plusieurs
    // secondes quand il traîne. Elle part maintenant tout de suite, et c'est
    // le rollback qui sait la remettre (test suivant).
    let confirm!: () => void;
    vi.mocked(api.markAsRead).mockReturnValueOnce(
      new Promise<void>((resolve) => { confirm = () => resolve(); }),
    );
    const pending = useFeedStore.getState().toggleRead(row('a1'));
    // Rien n'a encore été confirmé.
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a2']);
    confirm();
    await pending;
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a2']);
  });

  it('remet la ligne à sa place exacte quand le serveur refuse', async () => {
    // Le prix du retrait optimiste : un rollback qui ne ferait qu'un `.map()`
    // serait incapable de remettre une ligne déjà sortie, et l'article
    // disparaîtrait de l'écran en restant non lu côté FreshRSS. C'est le bug
    // déjà payé sur `toggleStar`. Le rollback réinsère donc à l'INDEX retenu
    // avant le retrait — l'ordre complet est vérifié, pas la seule présence.
    vi.mocked(api.markAsRead).mockRejectedValueOnce({ response: { status: 403 } });
    await useFeedStore.getState().toggleRead(row('a1'));
    const s = useFeedStore.getState();
    expect(s.articles.map((a) => a.id)).toEqual(['a0', 'a1', 'a2']);
    expect(s.articles[1].read).toBe(false);
    expect(s.unreadCounts['feed/1']).toBe(3);
  });

  it('remet la première ligne en tête, pas à la fin', async () => {
    vi.mocked(api.markAsRead).mockRejectedValueOnce({ response: { status: 403 } });
    await useFeedStore.getState().toggleRead(row('a0'));
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a1', 'a2']);
  });

  it('remet l’article sélectionné quand le serveur refuse', async () => {
    // L'article ouvert ne voit jamais sa ligne partir, mais un autre chemin
    // peut le sélectionner après coup : le drapeau `read` du volet doit
    // revenir comme celui de la ligne.
    vi.mocked(api.markAsRead).mockRejectedValueOnce({ response: { status: 403 } });
    const target = row('a1');
    useFeedStore.setState({ articles: [row('a0'), row('a1'), row('a2')], selectedArticle: null });
    const pending = useFeedStore.getState().toggleRead(target);
    useFeedStore.setState({ selectedArticle: { ...target, read: true } });
    await pending;
    expect(useFeedStore.getState().selectedArticle?.read).toBe(false);
  });

  it('hors ligne, laisse la ligne retirée et met l’action en file', async () => {
    // Pas de rollback sans réseau : l'état optimiste est CONSERVÉ et rejoué
    // plus tard, exactement comme l'est déjà le drapeau `read`. Remettre la
    // ligne contredirait la file d'attente.
    vi.mocked(api.markAsRead).mockRejectedValueOnce(new Error('Network Error'));
    await useFeedStore.getState().toggleRead(row('a1'));
    const s = useFeedStore.getState();
    expect(s.articles.map((a) => a.id)).toEqual(['a0', 'a2']);
    expect(s.pendingActions).toBe(1);
  });

  it('ne retire rien hors du filtre non-lus', async () => {
    useFeedStore.setState({ filter: 'all' });
    await useFeedStore.getState().toggleRead(row('a1'));
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a1', 'a2']);
  });

  it('ne retire rien pour une écriture implicite (marquage au défilement)', async () => {
    await useFeedStore.getState().toggleRead(row('a1'), { implicit: true });
    const s = useFeedStore.getState();
    expect(s.articles.map((a) => a.id)).toEqual(['a0', 'a1', 'a2']);
    expect(s.articles[1].read).toBe(true);
  });

  it('ne retire PAS la ligne d’un article simplement ouvert', async () => {
    // Le garde-fou central de cette fonctionnalité. `selectArticle` marque lu
    // sans passer par `toggleRead` : si l'implémentation se branchait sur
    // l'état « devenu lu » plutôt que sur le geste, la ligne de l'article
    // qu'on vient d'ouvrir disparaîtrait pendant qu'on le lit. Ce test doit
    // échouer dans ce cas.
    useFeedStore.getState().selectArticle(row('a1'));
    await new Promise((r) => setTimeout(r, 0));
    const s = useFeedStore.getState();
    expect(s.articles.map((a) => a.id)).toEqual(['a0', 'a1', 'a2']);
    expect(s.articles[1].read).toBe(true);
  });

  it('ne retire rien quand on remet un article en non-lu', async () => {
    useFeedStore.setState({ articles: [row('a0'), { ...row('a1'), read: true }, row('a2')] });
    await useFeedStore.getState().toggleRead({ ...row('a1'), read: true });
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a1', 'a2']);
  });
});

describe('feedStore.toggleRead — la ligne de l’article ouvert ne part jamais', () => {
  const row = (id: string): Article =>
    ({ id, read: false, starred: false, sourceId: 'feed/1', title: id } as Article);

  beforeEach(() => {
    vi.mocked(api.markAsRead).mockReset();
    vi.mocked(api.markAsRead).mockResolvedValue(undefined);
    useFeedStore.setState({
      articles: [row('a0'), row('a1'), row('a2')],
      selectedArticle: { ...row('a1') },
      filter: 'unread',
    });
  });

  // Deux bascules depuis le volet de lecture (lu → non lu, puis non lu → lu)
  // atteignent une vraie transition non-lu → lu sur l'article OUVERT. Retirer
  // sa ligne le laisse à l'écran sans ligne : `selectNextArticle` ne le trouve
  // plus (`findIndex` → -1, puis `articles[0]`) et saute en tête de liste, et
  // le balayage suivant/précédent du mobile devient inerte. `silentRefresh`
  // entretient déjà l'invariant inverse : il RÉINSÈRE l'article en lecture.
  it('garde la ligne quand l’article marqué lu est celui qui est ouvert', async () => {
    await useFeedStore.getState().toggleRead(row('a1'));
    const s = useFeedStore.getState();
    expect(s.articles.map((a) => a.id)).toEqual(['a0', 'a1', 'a2']);
    expect(s.articles[1].read).toBe(true);
  });

  it('laisse suivant/précédent utilisables depuis l’article marqué lu', async () => {
    await useFeedStore.getState().toggleRead(row('a1'));
    useFeedStore.getState().selectNextArticle();
    expect(useFeedStore.getState().selectedArticle?.id).toBe('a2');
  });

  it('retire toujours la ligne d’un AUTRE article', async () => {
    await useFeedStore.getState().toggleRead(row('a2'));
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a1']);
  });
});

describe('feedStore.toggleRead — le retrait survit au cache mémoire', () => {
  const feed1 = { id: 'feed/1', title: 'F1' } as unknown as Subscription;
  const feed2 = { id: 'feed/2', title: 'F2' } as unknown as Subscription;
  const item = (id: string) => ({ id, categories: [] });

  beforeEach(() => {
    vi.mocked(api.markAsRead).mockReset();
    vi.mocked(api.markAsRead).mockResolvedValue(undefined);
    vi.mocked(api.getStreamContents).mockReset();
    vi.mocked(api.getStreamContents).mockImplementation((streamId: string) =>
      Promise.resolve(
        (streamId === 'feed/1'
          ? { items: [item('a0'), item('a1'), item('a2')], continuation: null }
          : { items: [], continuation: null }) as never
      )
    );
    useFeedStore.setState({
      selectedFeed: feed1,
      filter: 'unread',
      articles: [],
      continuation: null,
      selectedArticle: null,
    });
  });

  // Le retrait mettait à jour `articles` et le cache hors-ligne, mais PAS le
  // cache mémoire des vues. Quitter la vue puis y revenir la repeignait depuis
  // ce cache — sans spinner, `loading` valant `!cached` — et la ligne marquée
  // lue réapparaissait dans la liste « Non lus ».
  it('ne repeint pas la ligne retirée en revenant sur la vue', async () => {
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a1', 'a2']);

    await useFeedStore.getState().toggleRead(useFeedStore.getState().articles[1]);
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a2']);

    useFeedStore.getState().selectView(feed2, 'unread');
    useFeedStore.getState().selectView(feed1, 'unread');
    // Peinture immédiate depuis le cache mémoire, avant toute réponse serveur.
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a2']);
  });

  // Le retrait de la LIGNE est optimiste, la purge du cache ne l'est pas :
  // celle-ci n'a lieu qu'une fois le serveur d'accord. Un refus n'a donc rien
  // à défaire dans le cache — la ligne réinsérée y est toujours.
  it('laisse le cache mémoire intact quand le serveur refuse', async () => {
    await useFeedStore.getState().loadArticles();
    vi.mocked(api.markAsRead).mockRejectedValueOnce({ response: { status: 403 } });
    await useFeedStore.getState().toggleRead(useFeedStore.getState().articles[1]);
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a1', 'a2']);

    useFeedStore.getState().selectView(feed2, 'unread');
    useFeedStore.getState().selectView(feed1, 'unread');
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a1', 'a2']);
  });

  // Hors ligne, la ligne RESTE retirée — la file la rejouera — mais le cache
  // mémoire, lui, n'était pas purgé : quitter la vue et y revenir la repeignait
  // depuis ce cache, marquée LUE, sous le filtre « Non lus », sans spinner et
  // sans limite de temps. C'est le symptôme exact de l'issue #10, reparu par
  // le seul chemin qui ne purgeait pas.
  it('hors ligne, ne repeint pas la ligne retirée en revenant sur la vue', async () => {
    await useFeedStore.getState().loadArticles();
    vi.mocked(api.markAsRead).mockRejectedValueOnce(new Error('Network Error'));
    await useFeedStore.getState().toggleRead(useFeedStore.getState().articles[1]);
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a2']);
    expect(useFeedStore.getState().pendingActions).toBe(1);

    useFeedStore.getState().selectView(feed2, 'unread');
    useFeedStore.getState().selectView(feed1, 'unread');
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a2']);
  });
});

describe('feedStore.toggleRead — le rollback ne réinsère qu’à bon escient', () => {
  const feed1 = { id: 'feed/1', title: 'F1' } as unknown as Subscription;
  const feed2 = { id: 'feed/2', title: 'F2' } as unknown as Subscription;
  const row = (id: string, published: number): Article =>
    ({ id, read: false, starred: false, sourceId: 'feed/1', title: id, published } as Article);

  // Un refus 4xx qui n'arrive QUE lorsqu'on le déclenche : c'est entre le
  // retrait et ce refus que la liste change sous les pieds du rollback.
  const refusalInFlight = (): (() => void) => {
    let fail!: () => void;
    vi.mocked(api.markAsRead).mockReturnValueOnce(
      new Promise<void>((_, reject) => { fail = () => reject({ response: { status: 403 } }); }),
    );
    return () => fail();
  };

  beforeEach(() => {
    vi.mocked(api.markAsRead).mockReset();
    vi.mocked(api.markAsRead).mockResolvedValue(undefined);
    useFeedStore.setState({
      selectedFeed: feed1,
      filter: 'unread',
      searchQuery: '',
      continuation: null,
      selectedArticle: null,
      articles: [row('a0', 5), row('a1', 4), row('a2', 3)],
    });
  });

  afterEach(() => {
    useFeedStore.setState({ selectedFeed: null, filter: 'all' });
  });

  it('ne réinsère pas dans la liste d’un autre flux', async () => {
    // `selectView` remplace `articles` en bloc : au retour du refus, la liste
    // à l'écran est celle du flux B. Y replacer un article du flux A le posait
    // au milieu d'articles étrangers — et `persistCurrentView` l'écrivait
    // aussitôt dans le cache de B, où il survivait au rechargement.
    const fail = refusalInFlight();
    const pending = useFeedStore.getState().toggleRead(row('a1', 4));
    useFeedStore.setState({ selectedFeed: feed2, articles: [row('b0', 9), row('b1', 8)] });
    fail();
    await pending;
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['b0', 'b1']);
  });

  it('n’écrit pas l’article étranger dans le cache hors-ligne de l’autre flux', async () => {
    const fail = refusalInFlight();
    const pending = useFeedStore.getState().toggleRead(row('a1', 4));
    useFeedStore.setState({ selectedFeed: feed2, articles: [row('b0', 9), row('b1', 8)] });
    fail();
    await pending;
    const foreign = vi.mocked(offline.listPut).mock.calls.filter(
      ([key, articles]) => key === 'feed/2:unread' && (articles as Article[]).some((a) => a.id === 'a1'),
    );
    expect(foreign).toHaveLength(0);
  });

  it('ne duplique pas la ligne qu’un rafraîchissement a déjà ramenée', async () => {
    // Le marquage a échoué : la page serveur rapportée par un
    // tiré-pour-rafraîchir (ou par `silentRefresh`) contient toujours
    // l'article, non lu. Réinsérer en faisait une seconde copie — deux enfants
    // React sous la même clé, et le doublon persisté.
    const fail = refusalInFlight();
    const pending = useFeedStore.getState().toggleRead(row('a1', 4));
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a2']);
    useFeedStore.setState({ articles: [row('a0', 5), row('a1', 4), row('a2', 3)] });
    fail();
    await pending;
    const ids = useFeedStore.getState().articles.map((a) => a.id);
    expect(ids).toEqual(['a0', 'a1', 'a2']);
    expect(ids.filter((id) => id === 'a1')).toHaveLength(1);
  });

  it('replace la ligne au bon endroit quand un autre ✓ a été confirmé entre-temps', async () => {
    // Deux ✓ rapprochés : a3 est refusé, a0 confirmé. L'index retenu pour a3
    // désigne désormais la fin de la liste — la date, elle, désigne toujours
    // la place entre a2 et a4.
    useFeedStore.setState({
      articles: [row('a0', 5), row('a1', 4), row('a2', 3), row('a3', 2), row('a4', 1)],
    });
    const fail = refusalInFlight();
    const pending = useFeedStore.getState().toggleRead(row('a3', 2));
    await useFeedStore.getState().toggleRead(row('a0', 5));
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a1', 'a2', 'a4']);
    fail();
    await pending;
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a1', 'a2', 'a3', 'a4']);
  });

  it('rend le compteur de non-lus même quand la ligne n’est pas réinsérée', async () => {
    // Le serveur a refusé : l'article est toujours non lu. Le compteur doit
    // revenir, que la ligne ait pu retrouver sa place ou non.
    useFeedStore.setState({ unreadCounts: { 'feed/1': 3 } });
    const fail = refusalInFlight();
    const pending = useFeedStore.getState().toggleRead(row('a1', 4));
    useFeedStore.setState({ selectedFeed: feed2, articles: [row('b0', 9)] });
    fail();
    await pending;
    expect(useFeedStore.getState().unreadCounts['feed/1']).toBe(3);
  });
});

describe('feedStore.toggleReadLater — retrait de la ligne depuis la vue « À lire plus tard »', () => {
  const row = (id: string): Article =>
    ({ id, read: false, starred: false, sourceId: 'feed/1', labels: [READ_LATER_LABEL] } as Article);

  beforeEach(() => {
    vi.mocked(api.setArticleLabel).mockReset();
    vi.mocked(api.setArticleLabel).mockResolvedValue(undefined);
    useFeedStore.setState({
      filter: 'readlater',
      articles: [row('a1')],
      selectedArticle: null,
      readLaterCount: 1,
    });
  });

  afterEach(() => {
    useFeedStore.setState({ filter: 'all', readLaterCount: 0 });
  });

  it('retire la ligne une fois le serveur confirmé', async () => {
    await useFeedStore.getState().toggleReadLater(row('a1'));
    const s = useFeedStore.getState();
    expect(s.articles.map((a) => a.id)).toEqual([]);
    expect(s.readLaterCount).toBe(0);
  });

  // Le défaut corrigé : le retrait était OPTIMISTE, et le rollback n'est qu'un
  // `.map()` — incapable de remettre une ligne déjà partie. Sur un refus, on
  // finissait avec `articles: []` et `readLaterCount: 1` : un élément compté
  // au-dessus d'une liste vide. C'est le bug déjà payé sur `toggleStar` en 1.4.4.
  it('garde la ligne quand le serveur refuse', async () => {
    vi.mocked(api.setArticleLabel).mockRejectedValueOnce({ response: { status: 403 } });
    await useFeedStore.getState().toggleReadLater(row('a1'));
    const s = useFeedStore.getState();
    expect(s.articles.map((a) => a.id)).toEqual(['a1']);
    expect(s.articles[0].labels).toContain(READ_LATER_LABEL);
    expect(s.readLaterCount).toBe(1);
  });

  it('garde la ligne hors ligne, l’action étant seulement mise en file', async () => {
    vi.mocked(api.setArticleLabel).mockRejectedValueOnce(new Error('Network Error'));
    await useFeedStore.getState().toggleReadLater(row('a1'));
    const s = useFeedStore.getState();
    expect(s.articles.map((a) => a.id)).toEqual(['a1']);
    const queued = vi.mocked(offline.queuePut).mock.calls.at(-1)?.[0] ?? [];
    expect(queued).toContainEqual(
      expect.objectContaining({ articleId: 'a1', type: 'readLater', value: false }),
    );
  });

  it('ne retire rien hors de la vue « À lire plus tard »', async () => {
    useFeedStore.setState({ filter: 'all' });
    await useFeedStore.getState().toggleReadLater(row('a1'));
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a1']);
  });
});

describe('feedStore.toggleRead — la remise à niveau de la liste est bornée', () => {
  const row = (id: string): Article =>
    ({ id, read: false, starred: false, sourceId: 'feed/1', title: id } as Article);
  const item = (id: string) => ({ id, categories: [] });

  beforeEach(() => {
    vi.mocked(api.markAsRead).mockReset();
    vi.mocked(api.markAsRead).mockResolvedValue(undefined);
    vi.mocked(api.getStreamContents).mockReset();
    // La liste ne défile plus : c'est l'état que le ✓ crée en dépilant par le
    // haut, et le seul qui justifie une page supplémentaire.
    publishListCanScroll(false);
    useFeedStore.setState({
      selectedFeed: null,
      filter: 'unread',
      articles: [row('a0'), row('a1')],
      continuation: 'page-2',
      selectedArticle: null,
      loadingMore: false,
    });
  });

  afterEach(() => {
    resetListCanScroll();
    useFeedStore.setState({ filter: 'all', continuation: null, loadingMore: false });
  });

  // Sans cela, dépiler par le haut laisse une liste plus courte que la fenêtre :
  // plus rien ne défile, aucun `scroll` n'est émis, la pagination s'arrête et
  // l'utilisateur croit être au bout alors que `continuation` promet la suite.
  it('demande une page quand le retrait laisse la liste sans rien à faire défiler', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue(
      { items: [item('b0'), item('b1')], continuation: 'page-3' } as never
    );
    await useFeedStore.getState().toggleRead(row('a1'));
    expect(api.getStreamContents).toHaveBeenCalledTimes(1);
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'b0', 'b1']);
  });

  // La tempête d'échecs mesurée sur l'effet retiré : le `catch` de `loadMore`
  // remet `loadingMore` à `false` en gardant `continuation`, ce qui relançait
  // l'effet, qui rappelait `loadMore` — 51 appels et plus. Un échec doit
  // simplement s'arrêter.
  it('n’en redemande pas quand la page échoue', async () => {
    vi.mocked(api.getStreamContents).mockRejectedValue(new Error('boom'));
    await useFeedStore.getState().toggleRead(row('a1'));
    expect(api.getStreamContents).toHaveBeenCalledTimes(1);
    expect(useFeedStore.getState().loadingMore).toBe(false);
    expect(useFeedStore.getState().continuation).toBe('page-2');
  });

  // Le vidage complet du flux : une page peut ne rendre AUCUNE ligne (les
  // favoris d'un flux sont filtrés côté client) tout en gardant une
  // continuation. L'effet repaginait alors jusqu'à épuiser le flux. La mesure
  // reste « ne défile plus » — c'est le cas le plus tentant — et pourtant rien
  // ne repart : la décision est prise une fois, au retrait.
  it('n’enchaîne pas quand la page reçue ne rend aucune ligne', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue(
      { items: [], continuation: 'page-3' } as never
    );
    await useFeedStore.getState().toggleRead(row('a1'));
    expect(api.getStreamContents).toHaveBeenCalledTimes(1);
  });

  it('ne demande rien quand le flux est épuisé', async () => {
    useFeedStore.setState({ continuation: null });
    await useFeedStore.getState().toggleRead(row('a1'));
    expect(api.getStreamContents).not.toHaveBeenCalled();
  });

  // Le comptage de lignes que cette règle remplace : vingt-cinq lignes
  // restantes passaient très au-dessus du seuil de huit, alors qu'elles ne
  // remplissaient pas la fenêtre — la pagination s'arrêtait là. Ce qui compte
  // est le débordement, pas le nombre.
  it('ne demande rien quand la liste déborde encore, si courte soit-elle', async () => {
    publishListCanScroll(true);
    await useFeedStore.getState().toggleRead(row('a1'));
    expect(api.getStreamContents).not.toHaveBeenCalled();
  });

  it('demande une page même avec beaucoup de lignes restantes, si rien ne défile', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue(
      { items: [item('b0')], continuation: 'page-3' } as never
    );
    const many = Array.from({ length: 30 }, (_, i) => row(`a${i}`));
    useFeedStore.setState({ articles: many });
    await useFeedStore.getState().toggleRead(row('a5'));
    expect(api.getStreamContents).toHaveBeenCalledTimes(1);
  });

  it('ne demande rien quand une page est déjà en vol', async () => {
    useFeedStore.setState({ loadingMore: true });
    await useFeedStore.getState().toggleRead(row('a1'));
    expect(api.getStreamContents).not.toHaveBeenCalled();
  });

  it('ne demande rien quand le serveur refuse le marquage', async () => {
    vi.mocked(api.markAsRead).mockRejectedValueOnce({ response: { status: 403 } });
    await useFeedStore.getState().toggleRead(row('a1'));
    expect(api.getStreamContents).not.toHaveBeenCalled();
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a1']);
  });

  // La borne, dite frontalement : un geste ⇒ au plus une page, quoi que
  // rapporte cette page et quoi qu'en dise la mesure ensuite. C'est ce qu'un
  // effet React ne savait pas garantir.
  it('un seul retrait ne produit jamais plus d’un `loadMore`', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue(
      { items: [], continuation: 'page-3' } as never
    );
    await useFeedStore.getState().toggleRead(row('a1'));
    expect(api.getStreamContents).toHaveBeenCalledTimes(1);
    // Rien ne se rejoue : ni la page vide, ni le retour de `loadingMore` à
    // faux, ni une mesure toujours à « ne défile plus ».
    await Promise.resolve();
    await Promise.resolve();
    expect(api.getStreamContents).toHaveBeenCalledTimes(1);
    expect(listCanScroll()).toBe(false);
  });
});

describe('feedStore.toggleRead — la remise à niveau se tait pendant une recherche', () => {
  const row = (id: string): Article =>
    ({ id, read: false, starred: false, sourceId: 'feed/1', title: id } as Article);
  const item = (id: string) => ({ id, categories: [] });

  beforeEach(() => {
    vi.mocked(api.markAsRead).mockReset();
    vi.mocked(api.markAsRead).mockResolvedValue(undefined);
    vi.mocked(api.getStreamContents).mockReset();
    vi.mocked(api.getStreamContents).mockResolvedValue(
      { items: [item('intrus1'), item('intrus2')], continuation: 'page-3' } as never
    );
    publishListCanScroll(false);
    useFeedStore.setState({
      selectedFeed: null,
      filter: 'unread',
      searchQuery: 'zustand',
      articles: [row('r0'), row('r1')],
      continuation: 'page-2',
      selectedArticle: null,
      loadingMore: false,
    });
  });

  afterEach(() => {
    resetListCanScroll();
    useFeedStore.setState({ filter: 'all', searchQuery: '', continuation: null, loadingMore: false });
  });

  // `shouldLeaveList` ne regarde que le filtre, qui reste « unread » pendant
  // une recherche : le ✓ retire donc bien sa ligne. Mais `loadMore` ignore
  // `searchQuery` et rapporte le flux nu — la remise à niveau injectait des
  // articles étrangers à la requête au milieu des résultats.
  it('retire la ligne sans aller chercher la page suivante', async () => {
    await useFeedStore.getState().toggleRead(row('r1'));
    expect(api.getStreamContents).not.toHaveBeenCalled();
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['r0']);
  });
});

describe('feedStore.toggleReadLater — le retrait survit au cache mémoire', () => {
  const feedA = { id: 'feed/rl-a', title: 'A' } as unknown as Subscription;
  const feedB = { id: 'feed/rl-b', title: 'B' } as unknown as Subscription;
  const item = (id: string) => ({ id, categories: [READ_LATER_LABEL] });

  beforeEach(() => {
    vi.mocked(api.setArticleLabel).mockReset();
    vi.mocked(api.setArticleLabel).mockResolvedValue(undefined);
    vi.mocked(api.getStreamContents).mockReset();
    vi.mocked(api.getStreamContents).mockImplementation((streamId: string) =>
      Promise.resolve(
        (streamId === READ_LATER_LABEL
          ? { items: [item('l0'), item('l1')], continuation: null }
          : { items: [], continuation: null }) as never
      )
    );
    useFeedStore.setState({
      selectedFeed: null,
      filter: 'readlater',
      articles: [],
      continuation: null,
      selectedArticle: null,
      readLaterCount: 2,
    });
  });

  afterEach(() => {
    useFeedStore.setState({ filter: 'all', selectedFeed: null, readLaterCount: 0 });
  });

  // Exactement le défaut que `memRemoveFromUnreadViews` avait corrigé pour
  // `toggleRead`, laissé en l'état sur son jumeau : quitter « À lire plus
  // tard » puis y revenir repeignait la ligne retirée depuis `memGet`.
  it('ne repeint pas la ligne retirée en revenant sur la vue', async () => {
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['l0', 'l1']);

    await useFeedStore.getState().toggleReadLater(useFeedStore.getState().articles[0]);
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['l1']);

    useFeedStore.getState().selectView(feedA, 'readlater');
    useFeedStore.getState().selectView(feedB, 'readlater');
    useFeedStore.getState().selectView(null, 'readlater');
    // Peinture immédiate depuis le cache mémoire, avant toute réponse serveur.
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['l1']);
  });
});

describe('feedStore.loadMore — échec réseau/serveur', () => {
  const row = (id: string): Article =>
    ({ id, read: false, starred: false, sourceId: 'feed/1', title: id } as Article);

  beforeEach(() => {
    vi.mocked(api.getStreamContents).mockReset();
    useFeedStore.setState({
      selectedFeed: null,
      filter: 'all',
      articles: [row('a0')],
      continuation: 'page-2',
      selectedArticle: null,
      loadingMore: false,
      revalidating: false,
    });
  });

  afterEach(() => {
    useFeedStore.setState({ continuation: null, loadingMore: false, revalidating: false });
  });

  // Le `catch` ne faisait que remettre `loadingMore` à faux : sur un 502 le
  // bouton affichait « Chargement… » le temps de l'aller-retour puis
  // reprenait son état de départ, sans un mot nulle part. Réutilise le
  // mécanisme de toast existant et un message d'erreur déjà traduit plutôt
  // que d'en inventer un nouveau.
  it('signale l’échec par un toast au lieu de se taire', async () => {
    vi.mocked(api.getStreamContents).mockRejectedValue(new Error('502'));
    await useFeedStore.getState().loadMore();
    expect(useFeedStore.getState().loadingMore).toBe(false);
    // `continuation` reste en place : l'utilisateur peut retenter le clic.
    expect(useFeedStore.getState().continuation).toBe('page-2');
    const [toast] = useUiStore.getState().toasts;
    expect(toast).toMatchObject({ message: 'sidebar.loadError', tone: 'error' });
  });
});

describe('feedStore.loadMore — page qui n’ajoute aucune ligne visible', () => {
  const feed1 = { id: 'feed/1', title: 'F1' } as unknown as Subscription;

  beforeEach(() => {
    vi.mocked(api.getStreamContents).mockReset();
    useFeedStore.setState({
      selectedFeed: feed1,
      filter: 'starred',
      articles: [],
      continuation: 'page-2',
      selectedArticle: null,
      loadingMore: false,
      revalidating: false,
    });
  });

  afterEach(() => {
    useFeedStore.setState({ selectedFeed: null, filter: 'all', continuation: null, loadingMore: false, revalidating: false });
  });

  // Les favoris d'un flux sont filtrés CÔTÉ CLIENT (voir `feedStore`) : une
  // page de 50 articles peut légitimement n'en rendre AUCUN. Sur un flux de
  // 500 articles dont l'unique favori se trouve vers la position 480, dix
  // clics d'affilée repeignaient le même écran vide sans un mot.
  it('signale un clic sans effet visible, tant qu’il reste une page', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue(
      { items: [], continuation: 'page-3' } as never
    );
    await useFeedStore.getState().loadMore();
    const [toast] = useUiStore.getState().toasts;
    expect(toast).toMatchObject({ message: 'toast.loadMoreEmpty' });
    expect(toast.tone).not.toBe('error');
  });

  it('se tait quand la page ajoute des lignes visibles', async () => {
    // `filter: 'starred'` + `selectedFeed` filtre côté client sur ce tag :
    // sans lui l'article n'aurait jamais passé le filtre, faussant le test.
    vi.mocked(api.getStreamContents).mockResolvedValue(
      { items: [{ id: 'b0', categories: ['user/-/state/com.google/starred'] }], continuation: 'page-3' } as never
    );
    await useFeedStore.getState().loadMore();
    expect(useUiStore.getState().toasts).toEqual([]);
  });

  it('se tait quand le flux est épuisé : l’état vide définitif le dit déjà', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue(
      { items: [], continuation: null } as never
    );
    await useFeedStore.getState().loadMore();
    expect(useUiStore.getState().toasts).toEqual([]);
  });
});

describe('feedStore — le clic sur « charger la suite » pendant la revalidation d’une vue en cache', () => {
  const feed1 = { id: 'feed/1', title: 'F1' } as unknown as Subscription;
  const item = (id: string) => ({ id, categories: [] });

  beforeEach(() => {
    vi.mocked(api.getStreamContents).mockReset();
    useFeedStore.setState({
      selectedFeed: feed1,
      filter: 'unread',
      articles: [],
      continuation: null,
      selectedArticle: null,
      loadingMore: false,
      revalidating: false,
    });
  });

  afterEach(() => {
    useFeedStore.setState({ selectedFeed: null, filter: 'all', continuation: null, loadingMore: false, revalidating: false });
  });

  // Le cache mémoire peint une vue déjà visitée instantanément — `loading`
  // reste faux, aucun squelette — pendant que `loadArticles` revalide encore
  // en tâche de fond. Rien d'autre ne le disait avant `revalidating`.
  it('revalide en tâche de fond après un hit du cache mémoire, sans lever le squelette', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue(
      { items: [item('a0')], continuation: null } as never
    );
    await useFeedStore.getState().loadArticles(); // peuple le cache mémoire
    expect(useFeedStore.getState().revalidating).toBe(false);

    let resolveLive!: (v: unknown) => void;
    vi.mocked(api.getStreamContents).mockReturnValueOnce(
      new Promise((resolve) => { resolveLive = resolve; }) as never
    );
    const p = useFeedStore.getState().loadArticles(); // deuxième visite : hit de cache
    expect(useFeedStore.getState().loading).toBe(false);
    expect(useFeedStore.getState().revalidating).toBe(true);

    resolveLive({ items: [item('a0')], continuation: null });
    await p;
    expect(useFeedStore.getState().revalidating).toBe(false);
  });

  // Le cœur de la course : cliquer dans cette fenêtre lançait `loadMore` en
  // même temps que la revalidation, qui gagne presque toujours et écrase la
  // page ajoutée en réinitialisant `continuation` — le travail du clic est
  // jeté sans un mot.
  it('ignore un clic sur « charger la suite » pendant la revalidation', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue(
      { items: [item('a0')], continuation: 'page-2' } as never
    );
    await useFeedStore.getState().loadArticles();

    let resolveLive!: (v: unknown) => void;
    vi.mocked(api.getStreamContents).mockReturnValueOnce(
      new Promise((resolve) => { resolveLive = resolve; }) as never
    );
    const p = useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().revalidating).toBe(true);

    vi.mocked(api.getStreamContents).mockClear();
    await useFeedStore.getState().loadMore();
    expect(api.getStreamContents).not.toHaveBeenCalled();
    expect(useFeedStore.getState().continuation).toBe('page-2');
    expect(useFeedStore.getState().loadingMore).toBe(false);

    resolveLive({ items: [item('a0')], continuation: 'page-2' });
    await p;
  });
});

describe('un changement refusé se dit', () => {
  // Mot de passe d'API changé : l'étoile s'éteignait, l'article ouvert
  // redevenait non lu, l'étiquette partait, sans un mot.
  const row = { id: 'a1', read: false, starred: false, labels: [], sourceId: 'feed/1', title: 'a1' } as unknown as Article;
  const refused = () => Object.assign(new Error('refused'), { response: { status: 401, data: 'Unauthorized!' } });
  const gestures: [string, () => unknown][] = [
    ['étoile', () => useFeedStore.getState().toggleStar(row)],
    ['« À lire plus tard »', () => useFeedStore.getState().toggleReadLater(row)],
    ['étiquette', () => useFeedStore.getState().toggleArticleLabel(row, 'user/-/label/Tech')],
    ['ouverture', () => useFeedStore.getState().selectArticle(row)],
  ];
  const failAll = (err: () => unknown) => {
    for (const f of [api.markAsStarred, api.setArticleLabel, api.markAsRead]) vi.mocked(f).mockReset().mockImplementation(async () => { throw err(); });
  };
  const settled = () => new Promise((r) => setTimeout(r, 20));
  const messages = () => useUiStore.getState().toasts.map((t) => t.message);
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useFeedStore.setState({ articles: [{ ...row }], selectedArticle: null, filter: 'all', savedList: null });
    useUiStore.setState({ toasts: [] });
  });
  afterEach(() => {
    for (const f of [api.markAsStarred, api.setArticleLabel, api.markAsRead]) vi.mocked(f).mockReset().mockResolvedValue(undefined);
  });

  it.each(gestures)('%s : remis comme avant, un seul message même répété', async (_n, act) => {
    failAll(refused);
    await act(); await settled();
    expect(useFeedStore.getState().articles[0]).toMatchObject({ read: false, starred: false, labels: [] });
    expect(messages()).toEqual(['toast.changeUndone']);
    await act(); await settled();
    expect(messages()).toEqual(['toast.changeUndone']);
  });

  it.each([...gestures, ['✓ lu', () => useFeedStore.getState().toggleRead(row)] as (typeof gestures)[number]])('%s : serveur quitté avant le refus, rien ne s’affiche sur le suivant', async (_n, act) => {
    let refuse: (() => void)[] = [];
    for (const f of [api.markAsStarred, api.setArticleLabel, api.markAsRead]) {
      vi.mocked(f).mockReset().mockImplementation(() => new Promise((_ok, no) => { refuse.push(() => no(refused())); }));
    }
    const before = useAuthStore.getState().activeServerId;
    const done = act();
    await settled();
    expect(refuse).toHaveLength(1);
    useAuthStore.setState({ activeServerId: 'autre' });
    try {
      refuse.forEach((no) => no()); refuse = [];
      await done; await settled();
      expect(messages()).toEqual([]);
    } finally { useAuthStore.setState({ activeServerId: before }); }
  });

  it.each(gestures)('%s : session FriRSS expirée, rien : l’écran de connexion le dit', async (_n, act) => {
    failAll(() => Object.assign(new Error('401'), { response: { status: 401, data: { error: BACKEND_AUTH_MARKERS[0] } } }));
    await act(); await settled();
    expect(messages()).toEqual([]);
  });

  it.each(gestures)('%s : panne de réseau, gardé pour plus tard, sans ce message', async (_n, act) => {
    failAll(() => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }));
    await act(); await settled();
    expect(messages()).toEqual([]);
  });
});

describe('feedStore.toggleRead — une écriture perdue se voit', () => {
  // Le ✓ retire la ligne AVANT la réponse de FreshRSS. Un échec ressemble donc
  // à une réussite : la ligne part, le compteur baisse, et l'utilisateur
  // n'apprend qu'au rechargement que rien n'a été écrit. Ces trois cas sont
  // ceux qui doivent parler — ou se taire, pour le dernier.
  const row = (id: string): Article =>
    ({ id, read: false, starred: false, sourceId: 'feed/1', title: id } as Article);
  let onLine: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.mocked(api.markAsRead).mockReset();
    vi.mocked(api.markAsRead).mockResolvedValue(undefined);
    onLine = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
    useFeedStore.setState({
      articles: [row('a0'), row('a1'), row('a2')],
      selectedArticle: null,
      filter: 'unread',
    });
    useUiStore.setState({ toasts: [] });
  });

  afterEach(() => { onLine.mockRestore(); });

  it('dit que le marquage a été refusé et que la ligne est revenue', async () => {
    vi.mocked(api.markAsRead).mockRejectedValueOnce({ response: { status: 403 } });
    await useFeedStore.getState().toggleRead(row('a1'));
    // Le rollback fait déjà son travail ; ce qui manquait, c'est de le DIRE.
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a1', 'a2']);
    const [toast] = useUiStore.getState().toasts;
    expect(toast).toMatchObject({ message: 'toast.markFailed', tone: 'error' });
  });

  it('dit qu’une écriture mise en file n’est pas passée quand le navigateur est en ligne', async () => {
    // Un 5xx de FreshRSS, ou une requête sans réponse alors que la connexion
    // est là : la ligne RESTE partie, et rien ne le signalait.
    vi.mocked(api.markAsRead).mockRejectedValueOnce({ response: { status: 502 } });
    const before = useFeedStore.getState().pendingActions;
    await useFeedStore.getState().toggleRead(row('a1'));
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a0', 'a2']);
    expect(useFeedStore.getState().pendingActions).toBeGreaterThan(before);
    const [toast] = useUiStore.getState().toasts;
    expect(toast).toMatchObject({ message: 'toast.markQueued', tone: 'error' });
  });

  it('se tait quand le navigateur est vraiment hors ligne', async () => {
    // Le bandeau hors-ligne couvre déjà le cas ; un toast par clic serait du
    // bruit pendant toute une session de lecture sans réseau.
    onLine.mockReturnValue(false);
    vi.mocked(api.markAsRead).mockRejectedValueOnce(new Error('Network Error'));
    await useFeedStore.getState().toggleRead(row('a1'));
    expect(offline.queuePut).toHaveBeenCalled();
    expect(useUiStore.getState().toasts).toEqual([]);
  });

  it('ne dit rien quand l’écriture passe', async () => {
    await useFeedStore.getState().toggleRead(row('a1'));
    expect(useUiStore.getState().toasts).toEqual([]);
  });
});

describe('feedStore.loadMore — changement de vue pendant que la page est en vol', () => {
  // `loadMore` capture le flux et le filtre AVANT sa requête, puis écrit son
  // résultat sur l'état d'APRÈS. Changer de flux pendant l'aller-retour
  // abîmait donc deux choses d'un coup : la page de l'ancienne vue était
  // appendue à la liste de la nouvelle, et cette liste mélangée était écrite
  // dans les caches (mémoire et hors-ligne) sous la clé de l'ANCIENNE — la
  // corruption survivait au rechargement.
  const feedA = { id: 'feed/A', title: 'A' } as unknown as Subscription;
  const feedB = { id: 'feed/B', title: 'B' } as unknown as Subscription;
  const item = (id: string) => ({ id, categories: [] });
  const row = (id: string): Article =>
    ({ id, read: false, starred: false, sourceId: 'feed/B', title: id } as Article);

  beforeEach(() => {
    vi.mocked(api.getStreamContents).mockReset();
  });

  afterEach(() => {
    useFeedStore.setState({
      selectedFeed: null, filter: 'all', searchQuery: '',
      continuation: null, loadingMore: false, revalidating: false,
    });
  });

  it('jette la page au lieu de l’appendre à la vue arrivée entre-temps', async () => {
    // 1. La vue A est chargée : son cache mémoire porte [a1] / 'page-2'.
    vi.mocked(api.getStreamContents).mockResolvedValueOnce(
      { items: [item('a1')], continuation: 'page-2' } as never
    );
    useFeedStore.setState({ selectedFeed: feedA, filter: 'all', searchQuery: '' });
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().continuation).toBe('page-2');

    // 2. Une page part pour A…
    let resolvePage!: (v: unknown) => void;
    vi.mocked(api.getStreamContents).mockReturnValueOnce(
      new Promise((resolve) => { resolvePage = resolve; }) as never
    );
    const p = useFeedStore.getState().loadMore();

    // 3. …et l'utilisateur bascule sur B avant qu'elle n'arrive.
    useFeedStore.setState({
      selectedFeed: feedB, articles: [row('b1')], continuation: 'b-page-2', revalidating: false,
    });
    vi.mocked(offline.listPut).mockClear();
    resolvePage({ items: [item('a2')], continuation: 'page-3' });
    await p;

    // La liste de B est intacte, sa continuation aussi, et le drapeau est levé.
    const s = useFeedStore.getState();
    expect(s.articles.map((a) => a.id)).toEqual(['b1']);
    expect(s.continuation).toBe('b-page-2');
    expect(s.loadingMore).toBe(false);
    // Rien n'a été persisté : ni sous la clé de B, ni sous celle de A.
    expect(offline.listPut).not.toHaveBeenCalled();

    // Et le cache mémoire de A n'a pas été empoisonné : y revenir repeint
    // exactement ce qui y avait été chargé.
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
    useFeedStore.getState().selectView(feedA, 'all');
    expect(useFeedStore.getState().articles.map((a) => a.id)).toEqual(['a1']);
    expect(useFeedStore.getState().continuation).toBe('page-2');
  });
});

describe('feedStore.loadMore — pendant une recherche', () => {
  // `loadMore` appelait autrefois `searchItems` avec la continuation de la
  // recherche, en repartant au réseau. Depuis 1.4.12, une recherche est
  // entièrement balayée d'avance (`search`, voir feedStore.search.test.ts) :
  // `loadMore` ne fait plus que montrer la tranche suivante de
  // `searchResults`, sans le moindre aller-retour.
  const feed1 = { id: 'feed/1', title: 'F1' } as unknown as Subscription;
  const row = (id: string): Article =>
    ({ id, read: false, starred: false, sourceId: 'feed/1', title: id } as Article);

  beforeEach(() => {
    vi.mocked(api.getStreamContents).mockReset();
    vi.mocked(api.fetchStreamPage).mockReset();
    useFeedStore.setState({
      selectedFeed: feed1,
      filter: 'unread',
      searchQuery: 'zèbre',
      searchResults: [row('r1'), row('r2')],
      searchVisible: 1,
      articles: [row('r1')],
      continuation: null,
      selectedArticle: null,
      loadingMore: false,
      revalidating: false,
    });
  });

  afterEach(() => {
    useFeedStore.setState({
      selectedFeed: null, filter: 'all', searchQuery: '',
      searchResults: [], searchVisible: 50,
      continuation: null, loadingMore: false, revalidating: false,
    });
  });

  it('affiche la tranche suivante de searchResults, sans requête réseau', async () => {
    await useFeedStore.getState().loadMore();
    expect(api.getStreamContents).not.toHaveBeenCalled();
    expect(api.fetchStreamPage).not.toHaveBeenCalled();
    const s = useFeedStore.getState();
    expect(s.articles.map((a) => a.id)).toEqual(['r1', 'r2']);
    expect(s.loadingMore).toBe(false);
  });
});

describe('feedStore.silentRefresh — gardes contre une recherche en cours', () => {
  const feed = { id: 'feed/1', title: 'F' } as unknown as Subscription;
  const article = { id: 'a1', read: false, sourceId: 'feed/1', title: 'A' } as Article;
  const searchedArticle = { id: 's1', read: false, sourceId: 'feed/1', title: 'Result' } as Article;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getUnreadCounts).mockResolvedValue([]);
    __resetSearchStateForTests();
  });

  it('garde d\'entree : n\'appelle pas l\'API si une recherche est en cours', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [{ id: 'api-result', categories: [] }], continuation: null } as never);
    const originalArticles = [article];
    useFeedStore.setState({
      selectedFeed: feed,
      filter: 'all',
      articles: originalArticles,
      searchQuery: 'kernel',
      searchResults: [searchedArticle],
    });

    await useFeedStore.getState().silentRefresh();

    // `syncCounts` tourne avant le renoncement et relève légitimement les
    // compteurs (favoris, à lire plus tard) : ce qui est épinglé ici, c'est
    // que la LISTE du flux affiché n'est jamais demandée.
    const askedForTheFeed = vi.mocked(api.getStreamContents).mock.calls.some((c) => c[0] === feed.id);
    expect(askedForTheFeed).toBe(false);
  });

  it("garde après l'await : n'écrase pas les résultats si une recherche démarre pendant le vol", async () => {
    // La requête de LISTE est tenue en vol ; les relevés de compteurs que
    // `syncCounts` déclenche avant elle répondent tout de suite, sinon c'est la
    // garde d'ENTRÉE qui attraperait le cas et celle d'après l'attente ne
    // serait jamais exercée.
    let resolveList!: (v: unknown) => void;
    vi.mocked(api.getStreamContents).mockImplementation(((streamId: string) =>
      streamId === feed.id
        ? new Promise((r) => { resolveList = r; })
        : Promise.resolve({ items: [], continuation: null })) as never);

    useFeedStore.setState({
      selectedFeed: feed,
      filter: 'all',
      articles: [article],
      searchQuery: '',
      searchResults: [],
    });

    const silentRefreshPromise = useFeedStore.getState().silentRefresh();
    await vi.waitFor(() => expect(resolveList).toBeDefined());

    vi.mocked(api.fetchStreamPage).mockResolvedValueOnce(
      { items: [{ id: 's1', categories: [] }], continuation: null } as never
    );
    await useFeedStore.getState().search('noyau');
    const idsAvantResolution = useFeedStore.getState().articles.map((a) => a.id);

    resolveList({ items: [{ id: 'new1', categories: [] }], continuation: null });
    await silentRefreshPromise;

    const s = useFeedStore.getState();
    expect(s.searchQuery).toBe('noyau');
    expect(s.articles.map((a) => a.id)).toEqual(idsAvantResolution);
  });
});
