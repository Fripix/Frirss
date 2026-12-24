// @vitest-environment jsdom
//
// Relancée hors ligne, l'app n'affichait plus aucun compteur de non-lus
// (barre latérale, en-tête) : les abonnements étaient gardés pour le hors
// ligne, pas les compteurs. Ils le sont maintenant, par compte et serveur,
// et la file d'actions en attente s'y applique, comme à la liste.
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

const TOTAL = 'user/-/state/com.google/reading-list';
const subs = [
  { id: 'feed/1', title: 'Un', categories: [{ id: 'user/-/label/Tech', label: 'Tech' }] },
  { id: 'feed/2', title: 'Deux', categories: [] },
];
const counts = (c: Record<string, number>) => Object.entries(c).map(([id, count]) => ({ id, count, newestItemTimestampUsec: '0' }));
const netErr = () => Object.assign(new Error('Network Error'), { response: undefined });
const flush = () => new Promise((r) => setTimeout(r, 0));
let online = true;

/** Un lancement de l'app : modules neufs, base et file gardées. */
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
async function onlineSession(c: Record<string, number>, auth?: { user?: number; server?: string }) {
  const app = await launch(auth);
  vi.mocked(app.api.getSubscriptionList).mockResolvedValue(subs as never);
  vi.mocked(app.api.getUnreadCounts).mockResolvedValue(counts(c) as never);
  await app.useFeedStore.getState().loadSubscriptions();
  await flush();
  return app;
}
async function offlineLaunch(auth?: { user?: number; server?: string }) {
  online = false;
  const app = await launch(auth);
  vi.mocked(app.api.getSubscriptionList).mockRejectedValue(netErr());
  vi.mocked(app.api.getUnreadCounts).mockRejectedValue(netErr());
  await app.useFeedStore.getState().loadSubscriptions();
  await flush();
  return app;
}

beforeEach(() => {
  online = true;
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  idb.subs.clear(); idb.counts.clear(); idb.queue = [];
  localStorage.clear();
  vi.clearAllMocks();
});

describe('compteurs gardés pour une relance hors ligne', () => {
  it('relancée hors ligne, l’app montre les derniers compteurs connus', async () => {
    await onlineSession({ 'feed/1': 5, 'feed/2': 2, 'user/-/label/Tech': 5, [TOTAL]: 7 });
    const { useFeedStore } = await offlineLaunch();
    expect(useFeedStore.getState().subscriptions).toHaveLength(2);
    expect(useFeedStore.getState().unreadCounts).toMatchObject({ 'feed/1': 5, 'feed/2': 2, [TOTAL]: 7 });
  });

  it('les relevés suivants mettent à jour les compteurs gardés', async () => {
    const { api, useFeedStore } = await onlineSession({ 'feed/1': 5, [TOTAL]: 5 });
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/1': 3, [TOTAL]: 3 }) as never);
    await useFeedStore.getState().syncCounts();
    await flush();
    const off = await offlineLaunch();
    expect(off.useFeedStore.getState().unreadCounts).toMatchObject({ 'feed/1': 3, [TOTAL]: 3 });
  });

  it('la file en attente s’y applique : un article lu hors ligne ne compte plus', async () => {
    await onlineSession({ 'feed/1': 5, 'feed/2': 2, [TOTAL]: 7 });
    idb.queue = [
      { key: '7@1|a1|read', articleId: 'a1', type: 'read', value: true, at: 1, attempts: 0, scope: '7@1', sourceId: 'feed/1' },
      { key: '7@1|a2|read', articleId: 'a2', type: 'read', value: false, at: 2, attempts: 0, scope: '7@1', sourceId: 'feed/2' },
      // Un favori ne touche pas les non-lus.
      { key: '7@1|a3|star', articleId: 'a3', type: 'star', value: true, at: 3, attempts: 0, scope: '7@1', sourceId: 'feed/2' },
    ];
    const { useFeedStore } = await offlineLaunch();
    expect(useFeedStore.getState().unreadCounts).toMatchObject({ 'feed/1': 4, 'feed/2': 3, [TOTAL]: 7 });
  });

  it('une action d’un autre compte ou serveur, ou nette nulle, ne s’applique pas', async () => {
    await onlineSession({ 'feed/1': 5, [TOTAL]: 5 });
    idb.queue = [
      { key: '7@2|a1|read', articleId: 'a1', type: 'read', value: true, at: 1, attempts: 0, scope: '7@2', sourceId: 'feed/1' },
      { key: '8@1|a2|read', articleId: 'a2', type: 'read', value: true, at: 2, attempts: 0, scope: '8@1', sourceId: 'feed/1' },
      { key: '7@1|a3|read', articleId: 'a3', type: 'read', value: false, before: false, at: 3, attempts: 0, scope: '7@1', sourceId: 'feed/1' },
    ];
    const { useFeedStore } = await offlineLaunch();
    expect(useFeedStore.getState().unreadCounts).toMatchObject({ 'feed/1': 5, [TOTAL]: 5 });
  });

  it('les compteurs d’un autre serveur du même compte ne s’affichent pas', async () => {
    await onlineSession({ 'feed/1': 5, [TOTAL]: 5 }, { server: '2' });
    idb.subs.set('7@1|subscriptions', subs);
    const { useFeedStore } = await offlineLaunch({ server: '1' });
    expect(useFeedStore.getState().unreadCounts).toEqual({});
  });

  it('au retour du réseau, le premier relevé n’annonce pas d’arrivées', async () => {
    await onlineSession({ 'feed/1': 5, [TOTAL]: 5 });
    const { api, useFeedStore } = await offlineLaunch();
    online = true;
    vi.mocked(api.getUnreadCounts).mockResolvedValue(counts({ 'feed/1': 9, [TOTAL]: 9 }) as never);
    await useFeedStore.getState().syncCounts();
    expect(useFeedStore.getState().unreadCounts).toMatchObject({ 'feed/1': 9 });
    expect(useFeedStore.getState().newInView).toBe(0);
  });

  it('en ligne, les compteurs viennent du serveur, pas de la copie gardée', async () => {
    await onlineSession({ 'feed/1': 5, [TOTAL]: 5 });
    const { useFeedStore } = await onlineSession({ 'feed/1': 1, [TOTAL]: 1 });
    expect(useFeedStore.getState().unreadCounts).toMatchObject({ 'feed/1': 1, [TOTAL]: 1 });
  });
});
