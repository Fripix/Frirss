// @vitest-environment jsdom
//
// Un démarrage freiné (429 du proxy sur `tag/list`) laissait la barre latérale
// sans étiquettes jusqu'au retour sur l'onglet ou à un rechargement :
// `loadLabels` avalait l'échec sans nouvel essai. Le relevé de la minute
// suivante la relit, seulement si la dernière lecture a échoué.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const idb = vi.hoisted(() => ({
  subs: new Map<string, unknown>(),
  counts: new Map<string, Record<string, number>>(),
  queue: [] as unknown[],
}));

vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined),
  listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async (k: string) => idb.subs.get(k)),
  subsPut: vi.fn(async (k: string, s: unknown) => { idb.subs.set(k, s); }),
  countsGet: vi.fn(async (k: string) => idb.counts.get(k)),
  countsPut: vi.fn(async (k: string, c: Record<string, number>) => { idb.counts.set(k, c); }),
  clearOfflineViews: vi.fn(async () => {}),
  queueGet: vi.fn(async () => [...idb.queue]),
  queuePut: vi.fn(async (q: unknown[]) => { idb.queue = [...q]; }),
}));
vi.mock('../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(), getStreamContents: vi.fn(async () => ({ items: [], continuation: null })),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}),
  markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), getUnreadItemIds: vi.fn(async () => ({ ids: [], complete: true })),
  fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(async () => 0), setArticleLabel: vi.fn(async () => {}),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(async () => []),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

const subs = [{ id: 'feed/1', title: 'Un', categories: [{ id: 'user/-/label/Tech', label: 'Tech' }] }];
const tags = [{ id: 'user/-/label/Tech', type: 'folder' }, { id: 'user/-/label/Lire', type: 'tag' }];
const tooMany = () => Object.assign(new Error('Too Many Requests'), { response: { status: 429 } });
const netErr = () => Object.assign(new Error('Network Error'), { response: undefined });
const flush = () => new Promise((r) => setTimeout(r, 0));

async function start() {
  vi.resetModules();
  const api = await import('../api/feeds');
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  useAuthStore.setState({
    backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true,
  } as never);
  vi.mocked(api.getSubscriptionList).mockResolvedValue(subs as never);
  vi.mocked(api.getUnreadCounts).mockResolvedValue([{ id: 'feed/1', count: 1, newestItemTimestampUsec: '0' }] as never);
  return { api, useFeedStore };
}
const names = (s: { labels: { id: string }[] }) => s.labels.map((l) => l.id);

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  localStorage.clear();
  vi.clearAllMocks();
});

describe('étiquettes relues après un démarrage freiné', () => {
  it('un 429 sur tag/list au démarrage : le relevé suivant les ramène', async () => {
    const { api, useFeedStore } = await start();
    vi.mocked(api.getTagList).mockRejectedValueOnce(tooMany());
    await useFeedStore.getState().loadSubscriptions();
    await flush();
    expect(names(useFeedStore.getState())).toEqual([]);
    vi.mocked(api.getTagList).mockResolvedValue(tags as never);
    await useFeedStore.getState().syncCounts();
    await flush();
    expect(names(useFeedStore.getState())).toEqual(['user/-/label/Lire']);
  });

  it('lecture réussie : le relevé de la minute ne redemande pas tag/list', async () => {
    const { api, useFeedStore } = await start();
    vi.mocked(api.getTagList).mockResolvedValue(tags as never);
    await useFeedStore.getState().loadSubscriptions();
    await flush();
    vi.mocked(api.getTagList).mockClear();
    await useFeedStore.getState().syncCounts();
    await useFeedStore.getState().syncCounts();
    await flush();
    expect(api.getTagList).not.toHaveBeenCalled();
  });

  it('après la reprise réussie, plus de nouvel essai', async () => {
    const { api, useFeedStore } = await start();
    vi.mocked(api.getTagList).mockRejectedValueOnce(tooMany());
    await useFeedStore.getState().loadSubscriptions();
    await flush();
    vi.mocked(api.getTagList).mockResolvedValue(tags as never);
    await useFeedStore.getState().syncCounts();
    await flush();
    vi.mocked(api.getTagList).mockClear();
    await useFeedStore.getState().syncCounts();
    await flush();
    expect(api.getTagList).not.toHaveBeenCalled();
  });

  it('un nouvel échec garde l’essai pour le relevé suivant', async () => {
    const { api, useFeedStore } = await start();
    vi.mocked(api.getTagList).mockRejectedValueOnce(tooMany()).mockRejectedValueOnce(tooMany());
    await useFeedStore.getState().loadSubscriptions();
    await flush();
    await useFeedStore.getState().syncCounts();
    await flush();
    expect(names(useFeedStore.getState())).toEqual([]);
    vi.mocked(api.getTagList).mockResolvedValue(tags as never);
    await useFeedStore.getState().syncCounts();
    await flush();
    expect(names(useFeedStore.getState())).toEqual(['user/-/label/Lire']);
  });

  it('un relevé qui échoue (hors ligne) ne relance rien', async () => {
    const { api, useFeedStore } = await start();
    vi.mocked(api.getTagList).mockRejectedValueOnce(netErr());
    await useFeedStore.getState().loadSubscriptions();
    await flush();
    vi.mocked(api.getTagList).mockClear();
    vi.mocked(api.getUnreadCounts).mockRejectedValue(netErr());
    await useFeedStore.getState().syncCounts();
    await flush();
    expect(api.getTagList).not.toHaveBeenCalled();
  });

  it('des étiquettes déjà affichées restent pendant l’échec d’une relecture', async () => {
    const { api, useFeedStore } = await start();
    vi.mocked(api.getTagList).mockResolvedValueOnce(tags as never).mockRejectedValueOnce(tooMany());
    await useFeedStore.getState().loadSubscriptions();
    await flush();
    await useFeedStore.getState().loadLabels();
    expect(names(useFeedStore.getState())).toEqual(['user/-/label/Lire']);
  });
});

// Revue du lot : le menu « Étiquettes » relit la liste à chaque ouverture.
// Lente, cette lecture répondait après celle de la création d'une étiquette
// faite depuis le menu, et la nouvelle étiquette disparaissait de la liste.
describe('lectures des étiquettes concurrentes : la dernière partie gagne', () => {
  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((res) => { resolve = res; });
    return { promise, resolve };
  }
  const withNew = [...tags, { id: 'user/-/label/Nouvelle', type: 'tag' }];

  it('une lecture lente partie avant n’efface pas l’étiquette créée ensuite', async () => {
    const { api, useFeedStore } = await start();
    const slow = deferred<unknown>();
    vi.mocked(api.getTagList).mockReturnValueOnce(slow.promise as never).mockResolvedValueOnce(withNew as never);
    const opening = useFeedStore.getState().loadLabels({ newCountsOnly: true });
    await useFeedStore.getState().loadLabels(); // après la création
    expect(names(useFeedStore.getState())).toEqual(['user/-/label/Lire', 'user/-/label/Nouvelle']);
    slow.resolve(tags);
    await opening;
    expect(names(useFeedStore.getState())).toEqual(['user/-/label/Lire', 'user/-/label/Nouvelle']);
  });

  it('deux lectures dans l’ordre : la seconde s’écrit', async () => {
    const { api, useFeedStore } = await start();
    vi.mocked(api.getTagList).mockResolvedValueOnce(tags as never).mockResolvedValueOnce(withNew as never);
    await useFeedStore.getState().loadLabels();
    expect(names(useFeedStore.getState())).toEqual(['user/-/label/Lire']);
    await useFeedStore.getState().loadLabels();
    expect(names(useFeedStore.getState())).toEqual(['user/-/label/Lire', 'user/-/label/Nouvelle']);
  });

  it('la dernière partie échoue : la liste reste, et le relevé suivant réessaie', async () => {
    const { api, useFeedStore } = await start();
    const slow = deferred<unknown>();
    vi.mocked(api.getTagList).mockReturnValueOnce(slow.promise as never).mockRejectedValueOnce(tooMany());
    const first = useFeedStore.getState().loadLabels();
    await useFeedStore.getState().loadLabels();
    slow.resolve(tags);
    await first;
    vi.mocked(api.getTagList).mockResolvedValue(withNew as never);
    await useFeedStore.getState().syncCounts();
    await flush();
    expect(names(useFeedStore.getState())).toEqual(['user/-/label/Lire', 'user/-/label/Nouvelle']);
  });
});
