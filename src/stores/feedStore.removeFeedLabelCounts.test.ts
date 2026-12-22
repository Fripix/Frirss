// @vitest-environment jsdom
//
// Après un désabonnement, le total gris d'une étiquette comptait encore les
// articles du flux retiré, jusqu'au rechargement : ces totaux ne se relevaient
// qu'avec la liste complète des étiquettes (`loadLabels`).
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

const subs = [
  { id: 'feed/1', title: 'Garde', categories: [], iconUrl: '' },
  { id: 'feed/9', title: 'Retiré', categories: [], iconUrl: '' },
];
const IMPORTANT = { id: 'user/-/label/Important', label: 'Important' };
const TEST = { id: 'user/-/label/Test', label: 'Test' };

const flush = () => new Promise((r) => setTimeout(r, 0));
const settled = async () => { for (let i = 0; i < 6; i++) await flush(); };

async function load() {
  vi.resetModules();
  const api = await import('../api/feeds');
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  const { useUiStore } = await import('./uiStore');
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
  useUiStore.setState({ showLabelCounts: true });
  vi.mocked(api.getSubscriptionList).mockResolvedValue(subs as never);
  await useFeedStore.getState().loadSubscriptions();
  await settled();
  vi.clearAllMocks();
  vi.mocked(api.unsubscribeFeed).mockResolvedValue(undefined as never);
  vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
  // Avant : Important 5 et Test 1, dont un article du flux qu'on va retirer.
  useFeedStore.setState({
    selectedFeed: null, filter: 'all', searchQuery: '', randomView: false, articles: [], continuation: null,
    labels: [IMPORTANT, TEST], labelCounts: { [IMPORTANT.id]: 5, [TEST.id]: 1 },
  } as never);
  // Ce que FreshRSS répond une fois le flux parti.
  vi.mocked(api.getStreamItemCount).mockImplementation(async (id: string) => (id === IMPORTANT.id ? 4 : 0));
  const labelCountCalls = () => vi.mocked(api.getStreamItemCount).mock.calls.filter((c) => !c[2]).map((c) => c[0]);
  return { api, useFeedStore, useAuthStore, useUiStore, labelCountCalls };
}

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  localStorage.clear();
});

describe('désabonnement et totaux des étiquettes', () => {
  it('les totaux gris des étiquettes ne comptent plus le flux retiré', async () => {
    const { useFeedStore } = await load();
    expect(await useFeedStore.getState().removeFeed('feed/9')).toBe(true);
    await vi.waitFor(() => expect(useFeedStore.getState().labelCounts).toEqual({ [IMPORTANT.id]: 4, [TEST.id]: 0 }));
  });

  it('totaux masqués : aucune requête de total', async () => {
    const { useFeedStore, useUiStore, labelCountCalls } = await load();
    useUiStore.setState({ showLabelCounts: false });
    expect(await useFeedStore.getState().removeFeed('feed/9')).toBe(true);
    await settled();
    expect(labelCountCalls()).toEqual([]);
  });

  it('désabonnement refusé : rien n’est relu, les totaux restent', async () => {
    const { api, useFeedStore, labelCountCalls } = await load();
    vi.mocked(api.unsubscribeFeed).mockRejectedValue(new Error('refused'));
    expect(await useFeedStore.getState().removeFeed('feed/9')).toBe(false);
    await settled();
    expect(labelCountCalls()).toEqual([]);
    expect(useFeedStore.getState().labelCounts).toEqual({ [IMPORTANT.id]: 5, [TEST.id]: 1 });
  });

  it('serveur changé pendant le désabonnement : les totaux du nouveau serveur ne sont pas relus', async () => {
    const { api, useFeedStore, useAuthStore, labelCountCalls } = await load();
    vi.mocked(api.unsubscribeFeed).mockImplementation(async () => {
      useAuthStore.setState({ activeServerId: '2' } as never);
      return undefined as never;
    });
    expect(await useFeedStore.getState().removeFeed('feed/9')).toBe(true);
    await settled();
    expect(labelCountCalls()).toEqual([]);
  });

  it('sans étiquette : aucune requête', async () => {
    const { useFeedStore, labelCountCalls } = await load();
    useFeedStore.setState({ labels: [], labelCounts: {} } as never);
    expect(await useFeedStore.getState().removeFeed('feed/9')).toBe(true);
    await settled();
    expect(labelCountCalls()).toEqual([]);
  });

  it('un total en échec garde sa dernière valeur, les autres suivent', async () => {
    const { api, useFeedStore } = await load();
    vi.mocked(api.getStreamItemCount).mockImplementation(async (id: string) => {
      if (id === TEST.id) throw new Error('offline');
      return 4;
    });
    expect(await useFeedStore.getState().removeFeed('feed/9')).toBe(true);
    await vi.waitFor(() => expect(useFeedStore.getState().labelCounts[IMPORTANT.id]).toBe(4));
    expect(useFeedStore.getState().labelCounts[TEST.id]).toBe(1);
  });
});
