// @vitest-environment jsdom
//
// Relancée hors ligne, l'app n'affichait plus les étiquettes dans la barre
// latérale : les abonnements et les compteurs étaient gardés pour le hors
// ligne, pas la liste des étiquettes. Elle l'est maintenant, par compte et
// serveur, à côté des abonnements.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const idb = vi.hoisted(() => ({
  subs: new Map<string, unknown>(),
  counts: new Map<string, Record<string, number>>(),
  labels: new Map<string, unknown>(),
  queue: [] as unknown[],
}));

vi.mock('../lib/offlineStore', async (orig) => ({
  ownedByAccount: (await orig<typeof import('../lib/offlineStore')>()).ownedByAccount,
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined),
  listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async (k: string) => idb.subs.get(k)),
  subsPut: vi.fn(async (k: string, s: unknown) => { idb.subs.set(k, s); }),
  countsGet: vi.fn(async (k: string) => idb.counts.get(k)),
  countsPut: vi.fn(async (k: string, c: Record<string, number>) => { idb.counts.set(k, c); }),
  labelsGet: vi.fn(async (k: string) => idb.labels.get(k)),
  labelsPut: vi.fn(async (k: string, l: unknown) => { idb.labels.set(k, l); }),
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
  renameTag: vi.fn(), deleteTag: vi.fn(async () => {}), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(async () => []),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

const TOTAL = 'user/-/state/com.google/reading-list';
const LIRE = 'user/-/label/Lire';
const subs = [{ id: 'feed/1', title: 'Un', categories: [{ id: 'user/-/label/Tech', label: 'Tech' }] }];
const tags = [
  { id: 'user/-/label/Tech', type: 'folder' },
  { id: 'user/-/label/Vide', type: 'folder' },
  { id: LIRE, type: 'tag' },
];
const counts = (c: Record<string, number>) => Object.entries(c).map(([id, count]) => ({ id, count, newestItemTimestampUsec: '0' }));
const netErr = () => Object.assign(new Error('Network Error'), { response: undefined });
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
const names = (s: { labels: { id: string }[] }) => s.labels.map((l) => l.id);
let online = true;

async function launch(auth: { user?: number; server?: string } = {}) {
  vi.resetModules();
  const api = await import('../api/feeds');
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  useAuthStore.setState({
    backendToken: 'jwt', backendUser: { id: auth.user ?? 7 }, activeServerId: auth.server ?? '1',
    serverUrl: 'https://a.example', isAuthenticated: true,
  } as never);
  return { api, useFeedStore };
}
async function onlineSession(t: unknown[] = tags, auth?: { user?: number; server?: string }) {
  online = true;
  const app = await launch(auth);
  vi.mocked(app.api.getSubscriptionList).mockResolvedValue(subs as never);
  vi.mocked(app.api.getUnreadCounts).mockResolvedValue(counts({ 'feed/1': 3, [LIRE]: 1, [TOTAL]: 3 }) as never);
  vi.mocked(app.api.getTagList).mockResolvedValue(t as never);
  await app.useFeedStore.getState().loadSubscriptions();
  await flush();
  return app;
}
async function offlineLaunch(auth?: { user?: number; server?: string }) {
  online = false;
  const app = await launch(auth);
  vi.mocked(app.api.getSubscriptionList).mockRejectedValue(netErr());
  vi.mocked(app.api.getUnreadCounts).mockRejectedValue(netErr());
  vi.mocked(app.api.getTagList).mockRejectedValue(netErr());
  await app.useFeedStore.getState().loadSubscriptions();
  await flush();
  return app;
}

beforeEach(() => {
  online = true;
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  idb.subs.clear(); idb.counts.clear(); idb.labels.clear(); idb.queue = [];
  localStorage.clear();
  vi.clearAllMocks();
});

describe('étiquettes gardées pour une relance hors ligne', () => {
  it('relancée hors ligne, la barre latérale montre les étiquettes connues', async () => {
    await onlineSession();
    const { useFeedStore } = await offlineLaunch();
    const s = useFeedStore.getState();
    // Les catégories, vides comprises, ne deviennent pas des étiquettes.
    expect(names(s)).toEqual([LIRE]);
    expect(s.folderIds).toEqual(['user/-/label/Tech', 'user/-/label/Vide']);
  });

  it('les non-lus d’étiquette restent affichables : le drapeau du serveur et le compteur sont gardés', async () => {
    await onlineSession();
    const { useFeedStore } = await offlineLaunch();
    expect(useFeedStore.getState().labelUnreadServer).toBe(true);
    expect(useFeedStore.getState().unreadCounts[LIRE]).toBe(1);
  });

  it('les étiquettes d’un autre serveur ou d’un autre compte ne s’affichent pas', async () => {
    await onlineSession(tags, { server: '2' });
    await onlineSession(tags, { user: 8 });
    idb.subs.set('7@1|subscriptions', subs);
    const { useFeedStore } = await offlineLaunch({ user: 7, server: '1' });
    expect(useFeedStore.getState().subscriptions).toHaveLength(1);
    expect(names(useFeedStore.getState())).toEqual([]);
  });

  it('une étiquette supprimée en ligne ne revient pas hors ligne', async () => {
    const { useFeedStore: online1 } = await onlineSession();
    expect(await online1.getState().deleteLabel(LIRE)).toBe(true);
    await flush();
    const { useFeedStore } = await offlineLaunch();
    expect(names(useFeedStore.getState())).toEqual([]);
  });

  it('en ligne, la liste du serveur remplace celle gardée (rien de l’ancienne ne reste)', async () => {
    await onlineSession();
    const renamed = [{ id: 'user/-/label/Tech', type: 'folder' }, { id: 'user/-/label/Neuve', type: 'tag' }];
    const { useFeedStore } = await onlineSession(renamed);
    expect(names(useFeedStore.getState())).toEqual(['user/-/label/Neuve']);
    const off = await offlineLaunch();
    expect(names(off.useFeedStore.getState())).toEqual(['user/-/label/Neuve']);
  });

  it('un compte sans étiquette le reste hors ligne', async () => {
    await onlineSession();
    await onlineSession([{ id: 'user/-/label/Tech', type: 'folder' }]);
    const { useFeedStore } = await offlineLaunch();
    expect(names(useFeedStore.getState())).toEqual([]);
  });

  it('une lecture réussie pendant que la liste gardée se lit n’est pas écrasée par elle', async () => {
    await onlineSession();
    const { api, useFeedStore } = await launch();
    const store = await import('../lib/offlineStore');
    vi.mocked(store.labelsGet).mockImplementationOnce(
      (k: string) => { const kept = idb.labels.get(k); return new Promise((r) => setTimeout(() => r(kept as never), 20)); },
    );
    vi.mocked(api.getTagList)
      .mockRejectedValueOnce(netErr())
      .mockResolvedValueOnce([{ id: 'user/-/label/Neuve', type: 'tag' }] as never);
    const first = useFeedStore.getState().loadLabels();
    await flush();
    await useFeedStore.getState().loadLabels();
    await first;
    await new Promise((r) => setTimeout(r, 30));
    expect(names(useFeedStore.getState())).toEqual(['user/-/label/Neuve']);
  });

  it('rangée sous la portée du compte : la déconnexion l’efface avec les abonnements', async () => {
    await onlineSession();
    const keys = [...idb.labels.keys()];
    expect(keys).toEqual(['7@1|labels']);
    const { ownedByAccount } = await import('../lib/offlineStore');
    expect(ownedByAccount(keys[0], '7@')).toBe(true);
    expect(ownedByAccount(keys[0], '8@')).toBe(false);
  });
});
