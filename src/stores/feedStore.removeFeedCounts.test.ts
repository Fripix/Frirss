// @vitest-environment jsdom
//
// Après un désabonnement, les non-lus d'étiquette et les deux nombres de
// Favoris et d'« À lire plus tard » comptaient encore les articles du flux
// retiré, jusqu'au relevé suivant (une minute au plus).
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined),
  listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined),
  subsPut: vi.fn(async () => {}),
  clearOfflineViews: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []),
  queuePut: vi.fn(async () => {}),
}));
vi.mock('../api/feeds', () => ({
  COUNT_CAP: 9999,
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []), getStreamContents: vi.fn(async () => ({ items: [], continuation: null })),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}),
  markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), getUnreadItemIds: vi.fn(async () => ({ ids: [], complete: true })),
  fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(async () => 3), setArticleLabel: vi.fn(async () => {}),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(async () => []),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../lib/extractCache', () => ({
  peekExtract: vi.fn(() => undefined), getExtract: vi.fn(async () => undefined), putExtract: vi.fn(async () => {}),
  pinExtract: vi.fn(async () => {}), unpinExtractsExcept: vi.fn(async () => {}),
}));
vi.mock('../utils/extractContent', () => ({ extractFullContent: vi.fn(async () => { throw new Error('no'); }) }));

const subs = [
  { id: 'feed/1', title: 'Garde', categories: [], iconUrl: '' },
  { id: 'feed/9', title: 'Retiré', categories: [], iconUrl: '' },
];
const IMPORTANT = { id: 'user/-/label/Important', label: 'Important' };
const TEST = { id: 'user/-/label/Test', label: 'Test' };

const flush = () => new Promise((r) => setTimeout(r, 0));
const settled = async () => { for (let i = 0; i < 6; i++) await flush(); };

async function load(ui: Record<string, boolean>) {
  vi.resetModules();
  const api = await import('../api/feeds');
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  const { useUiStore } = await import('./uiStore');
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
  useUiStore.setState({ showLabelCounts: false, showLabelUnread: false, showSpecialTotals: false, showSpecialUnread: false, ...ui });
  vi.mocked(api.getSubscriptionList).mockResolvedValue(subs as never);
  vi.mocked(api.getUnreadCounts).mockResolvedValue([]);
  vi.mocked(api.getStreamItemCount).mockResolvedValue(0);
  await useFeedStore.getState().loadSubscriptions();
  await settled();
  vi.clearAllMocks();
  vi.mocked(api.unsubscribeFeed).mockResolvedValue(undefined as never);
  vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
  // Avant : Important 5 et Test 1, dont un article du flux qu'on va retirer.
  useFeedStore.setState({
    selectedFeed: null, filter: 'all', searchQuery: '', randomView: false, articles: [], continuation: null,
    labels: [IMPORTANT, TEST], labelCounts: {}, labelUnreadServer: true, newInView: 0,
    unreadCounts: { 'feed/1': 2, 'feed/9': 3, [IMPORTANT.id]: 4, [TEST.id]: 1 },
    starredCount: 4, readLaterCount: 3, specialUnread: { starred: 4, readLater: 2 },
  } as never);
  // Ce que FreshRSS répond une fois le flux parti.
  vi.mocked(api.getUnreadCounts).mockResolvedValue([['feed/1', 2], [IMPORTANT.id, 1], [TEST.id, 0]].map(([id, count]) => ({ id, count, newestItemTimestampUsec: '0' })) as never);
  vi.mocked(api.getStreamItemCount).mockImplementation(async (_id: string, _cap?: number, o?: { excludeRead?: boolean }) => (o?.excludeRead ? 0 : 1));
  return { api, useFeedStore, useAuthStore, useUiStore };
}

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  localStorage.clear();
});

const ALL = { showLabelUnread: true, showSpecialTotals: true, showSpecialUnread: true };

describe('désabonnement : les compteurs affichés sont relus tout de suite', () => {
  it('étiquettes, Favoris et « À lire plus tard »', async () => {
    const { useFeedStore } = await load(ALL);
    expect(await useFeedStore.getState().removeFeed('feed/9')).toBe(true);
    await settled();
    const s = useFeedStore.getState();
    expect(s.unreadCounts).toEqual({ 'feed/1': 2, [IMPORTANT.id]: 1, [TEST.id]: 0 });
    expect([s.starredCount, s.readLaterCount]).toEqual([1, 1]);
    expect(s.specialUnread).toEqual({ starred: 0, readLater: 0 });
    expect(s.newInView).toBe(0);
  });

  it('un seul de ces compteurs affiché suffit', async () => {
    for (const ui of [{ showLabelUnread: true }, { showSpecialTotals: true }, { showSpecialUnread: true }]) {
      const { api, useFeedStore } = await load(ui as unknown as Record<string, boolean>);
      await useFeedStore.getState().removeFeed('feed/9');
      await settled();
      expect(api.getUnreadCounts, JSON.stringify(ui)).toHaveBeenCalledTimes(1);
    }
  });

  it('compteurs éteints : aucune requête en plus', async () => {
    const { api, useFeedStore } = await load({});
    await useFeedStore.getState().removeFeed('feed/9');
    await settled();
    expect(api.getUnreadCounts).not.toHaveBeenCalled();
    expect(api.getStreamItemCount).not.toHaveBeenCalled();
  });

  it('non-lus d’étiquette voulus, mais ce FreshRSS ne les compte pas : aucune requête', async () => {
    const { api, useFeedStore } = await load({ showLabelUnread: true });
    useFeedStore.setState({ labelUnreadServer: false });
    await useFeedStore.getState().removeFeed('feed/9');
    await settled();
    expect(api.getUnreadCounts).not.toHaveBeenCalled();
  });

  it('désabonnement refusé : rien n’est relu', async () => {
    const { api, useFeedStore } = await load(ALL);
    vi.mocked(api.unsubscribeFeed).mockRejectedValue(new Error('refused'));
    expect(await useFeedStore.getState().removeFeed('feed/9')).toBe(false);
    await settled();
    expect(api.getUnreadCounts).not.toHaveBeenCalled();
  });

  it('serveur changé pendant le désabonnement : rien n’est relu', async () => {
    const { api, useFeedStore, useAuthStore } = await load(ALL);
    vi.mocked(api.unsubscribeFeed).mockImplementation(async () => { useAuthStore.setState({ activeServerId: '2' } as never); return undefined as never; });
    await useFeedStore.getState().removeFeed('feed/9');
    await settled();
    expect(api.getUnreadCounts).not.toHaveBeenCalled();
  });

  it('réseau coupé juste après : les derniers nombres restent', async () => {
    const { api, useFeedStore } = await load(ALL);
    vi.mocked(api.getUnreadCounts).mockRejectedValue(new Error('offline'));
    vi.mocked(api.getStreamItemCount).mockRejectedValue(new Error('offline'));
    expect(await useFeedStore.getState().removeFeed('feed/9')).toBe(true);
    await settled();
    const s = useFeedStore.getState();
    expect(s.unreadCounts).toEqual({ 'feed/1': 2, [IMPORTANT.id]: 4, [TEST.id]: 1 });
    expect([s.starredCount, s.readLaterCount]).toEqual([4, 3]);
  });

  it('un article lu pendant la relecture n’est pas annoncé comme nouveau', async () => {
    const { api, useFeedStore } = await load(ALL);
    let answer!: () => void;
    vi.mocked(api.getUnreadCounts).mockImplementation(() => new Promise((r) => {
      answer = () => r([{ id: 'feed/1', count: 2, newestItemTimestampUsec: '0' }] as never);
    }));
    await useFeedStore.getState().removeFeed('feed/9');
    useFeedStore.getState().selectArticle({ id: 'a', read: false, starred: false, labels: [], sourceId: 'feed/1' } as never);
    await settled();
    answer();
    await settled();
    expect(useFeedStore.getState().newInView).toBe(0);
  });

  it('plusieurs désabonnements de suite : les nombres finissent justes', async () => {
    const { api, useFeedStore } = await load(ALL);
    await Promise.all([useFeedStore.getState().removeFeed('feed/9'), useFeedStore.getState().removeFeed('feed/1')]);
    await settled();
    expect(api.unsubscribeFeed).toHaveBeenCalledTimes(2);
    expect(useFeedStore.getState().starredCount).toBe(1);
    expect(useFeedStore.getState().newInView).toBe(0);
  });
});
