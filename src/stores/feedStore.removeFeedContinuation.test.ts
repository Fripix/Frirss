// @vitest-environment jsdom
//
// Campagne 1.11.5-r2, anomalie 16 : après un désabonnement, « Charger la
// suite » sautait le premier non-lu. La suite désignait un article du flux
// retiré, et FreshRSS jette toujours le premier article de la page suivante.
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


const hex = (n: number) => n.toString(16).padStart(16, '0');
const art = (n: number, sourceId: string, over: Record<string, unknown> = {}) => ({
  id: `tag:google.com,2005:reader/item/${hex(n)}`, title: `t${n}`, summary: '', content: '', author: '', url: `https://e.example/${n}`,
  source: sourceId, sourceId, published: n, read: false, starred: false, labels: [], tags: [], ...over,
});
const subs = [
  { id: 'feed/1', title: 'Garde', categories: [], iconUrl: '' },
  { id: 'feed/9', title: 'Retiré', categories: [], iconUrl: '' },
];

async function load() {
  vi.resetModules();
  const api = await import('../api/feeds');
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
  vi.mocked(api.getSubscriptionList).mockResolvedValue(subs as never);
  await useFeedStore.getState().loadSubscriptions();
  await settled();
  vi.clearAllMocks();
  vi.mocked(api.unsubscribeFeed).mockResolvedValue(undefined as never);
  vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
  return { api, useFeedStore };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const settled = async () => { for (let i = 0; i < 6; i++) await flush(); };
/** La suite demandée à FreshRSS par le dernier appel. */
const askedFrom = (api: { getStreamContents: unknown }) => vi.mocked(api.getStreamContents as (...a: unknown[]) => unknown).mock.calls.at(-1)?.[2];

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  localStorage.clear();
});

describe('désabonnement puis « Charger la suite » (anomalie 16)', () => {
  it('la page finissait par le flux retiré : la suite repart du dernier article resté', async () => {
    const { api, useFeedStore } = await load();
    // Tous les flux, Non lus : 109 et 108 gardés, puis 107…100 du flux retiré ; la suite pointe sur 100.
    useFeedStore.setState({
      selectedFeed: null, filter: 'unread', searchQuery: '', randomView: false, revalidating: false, loadingMore: false, loading: false,
      articles: [art(109, 'feed/1'), art(108, 'feed/1'), ...[107, 106, 105, 100].map((n) => art(n, 'feed/9'))], continuation: '100',
    } as never);
    expect(await useFeedStore.getState().removeFeed('feed/9')).toBe(true);
    await useFeedStore.getState().loadMore();
    expect(askedFrom(api)).toBe('108');
  });

  it('Non lus : un article lu entre-temps ne sert pas de borne', async () => {
    const { api, useFeedStore } = await load();
    useFeedStore.setState({
      selectedFeed: null, filter: 'unread', searchQuery: '', randomView: false, revalidating: false, loadingMore: false, loading: false,
      articles: [art(109, 'feed/1'), art(108, 'feed/1', { read: true }), art(100, 'feed/9')], continuation: '100',
    } as never);
    await useFeedStore.getState().removeFeed('feed/9');
    await useFeedStore.getState().loadMore();
    expect(askedFrom(api)).toBe('109');
  });

  it('toute la page était au flux retiré : la vue se relit depuis le début', async () => {
    const { api, useFeedStore } = await load();
    useFeedStore.setState({
      selectedFeed: null, filter: 'unread', searchQuery: '', randomView: false, revalidating: false, loadingMore: false, loading: false,
      articles: [107, 106, 100].map((n) => art(n, 'feed/9')), continuation: '100',
    } as never);
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
    await useFeedStore.getState().removeFeed('feed/9');
    await settled();
    expect(api.getStreamContents).toHaveBeenCalled();
    expect(askedFrom(api)).toBeNull();
  });

  it('le flux retiré n’avait pas la borne : la suite ne change pas', async () => {
    const { api, useFeedStore } = await load();
    useFeedStore.setState({
      selectedFeed: null, filter: 'unread', searchQuery: '', randomView: false, revalidating: false, loadingMore: false, loading: false,
      articles: [art(109, 'feed/9'), art(108, 'feed/1'), art(100, 'feed/1')], continuation: '100',
    } as never);
    await useFeedStore.getState().removeFeed('feed/9');
    expect(useFeedStore.getState().continuation).toBe('100');
    await useFeedStore.getState().loadMore();
    expect(askedFrom(api)).toBe('100');
  });
});
