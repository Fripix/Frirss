// @vitest-environment jsdom
//
// Relancée hors ligne, l'app montrait les compteurs du dernier relevé : un
// article lu et confirmé depuis comptait encore, un article ouvert pendant un
// lancement sur un réseau muet les faisait tous disparaître, et les totaux de
// Favoris et d'« À lire plus tard » repartaient de zéro.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Article } from '../types';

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
  clearOfflineViews: vi.fn(async (prefix: string) => {
    for (const m of [idb.subs, idb.counts]) for (const k of [...m.keys()]) if (k.startsWith(prefix)) m.delete(k);
  }),
  queueGet: vi.fn(async () => [...idb.queue]),
  queuePut: vi.fn(async (q: unknown[]) => { idb.queue = [...q]; }),
}));
vi.mock('../api/feeds', () => ({
  COUNT_CAP: 9999,
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(), getStreamContents: vi.fn(async () => ({ items: [], continuation: null })),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}),
  markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), getUnreadItemIds: vi.fn(async () => ({ ids: [], complete: true })),
  fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(), setArticleLabel: vi.fn(async () => {}),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(async () => []),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

const STARRED = 'user/-/state/com.google/starred';
const LATER = 'user/-/label/À lire plus tard';
const TOTAL = 'user/-/state/com.google/reading-list';
const subs = [
  { id: 'feed/1', title: 'Un', categories: [{ id: 'user/-/label/Tech', label: 'Tech' }] },
  { id: 'feed/2', title: 'Deux', categories: [] },
];
const counts = (c: Record<string, number>) => Object.entries(c).map(([id, count]) => ({ id, count, newestItemTimestampUsec: '0' }));
const netErr = () => Object.assign(new Error('Network Error'), { response: undefined });
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
let online = true;
let totals: Record<string, number> = {};
const refused = () => Object.assign(new Error('refused'), { response: { status: 400 } });
const art = (id: string, over: Partial<Article> = {}): Article =>
  ({ id, title: id, read: false, starred: false, labels: [], tags: [], sourceId: 'feed/1', url: '', content: '', summary: '', source: '', author: '', published: 1, ...over }) as Article;

/** Un lancement de l'app : modules neufs, base et file gardées. */
async function launch(auth: { user?: number; server?: string } = {}) {
  vi.resetModules();
  const api = await import('../api/feeds');
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  const { useUiStore } = await import('./uiStore');
  useUiStore.setState({ showSpecialTotals: true, showSpecialUnread: false });
  vi.mocked(api.getStreamItemCount).mockImplementation(async (id: string) => totals[id] ?? 0);
  // Les refus et pannes d'un test ne passent pas au lancement suivant.
  vi.mocked(api.markAsRead).mockResolvedValue(undefined as never);
  vi.mocked(api.markAsStarred).mockResolvedValue(undefined as never);
  useAuthStore.setState({
    backendToken: 'jwt', backendUser: { id: auth.user ?? 7 }, activeServerId: auth.server ?? '1',
    serverUrl: 'https://a.example', isAuthenticated: true,
  } as never);
  return { api, useFeedStore, useAuthStore, useUiStore };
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
  totals = { [STARRED]: 5, [LATER]: 3 };
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  idb.subs.clear(); idb.counts.clear(); idb.queue = [];
  localStorage.clear();
  vi.clearAllMocks();
});

/** Lancement où le réseau est là mais ne répond pas : la lecture échoue quand le test le dit. */
async function muteLaunch() {
  const app = await launch();
  let fail!: () => void;
  const silence = new Promise<never>((_, reject) => { fail = () => reject(netErr()); });
  silence.catch(() => {});
  vi.mocked(app.api.getSubscriptionList).mockReturnValue(silence as never);
  vi.mocked(app.api.getUnreadCounts).mockReturnValue(silence as never);
  const loading = app.useFeedStore.getState().loadSubscriptions();
  await flush();
  return { ...app, failNow: async () => { fail(); await loading; await flush(); } };
}
const START = { 'feed/1': 5, 'feed/2': 200, [TOTAL]: 205 };
const shown = (app: { useFeedStore: { getState: () => { unreadCounts: Record<string, number> } } }) => {
  const c = app.useFeedStore.getState().unreadCounts;
  return [c['feed/1'], c['feed/2'], c[TOTAL]];
};
const queued = (over: Record<string, unknown>) => ({ key: '7@1|q|read', articleId: 'q', type: 'read', value: true, at: 1, attempts: 0, scope: '7@1', sourceId: 'feed/1', ...over });

describe('compteurs gardés : les gestes confirmés depuis le dernier relevé comptent', () => {
  it('trois articles lus en ligne, app fermée, relancée hors ligne : les compteurs vus en quittant', async () => {
    const app = await onlineSession(START);
    for (const id of ['a', 'b', 'c']) app.useFeedStore.getState().selectArticle(art(id));
    await flush();
    expect(shown(app)).toEqual([2, 200, 202]);
    expect(shown(await offlineLaunch())).toEqual([2, 200, 202]);
  });

  it('« Tout lu » d’un flux, puis de l’accueil', async () => {
    const app = await onlineSession(START);
    app.useFeedStore.setState({ selectedFeed: subs[0] as never });
    await app.useFeedStore.getState().markAllAsRead();
    await flush();
    expect(shown(await offlineLaunch()).slice(0, 2)).toEqual([0, 200]);
    online = true;
    const again = await onlineSession(START);
    await again.useFeedStore.getState().markAllAsRead();
    await flush();
    expect(shown(await offlineLaunch()).slice(0, 2)).toEqual([0, 0]);
  });

  it('un « Tout lu » refusé ne change rien', async () => {
    const app = await onlineSession(START);
    vi.mocked(app.api.getUnreadItemIds).mockResolvedValueOnce({ ids: ['12'], complete: true });
    vi.mocked(app.api.markAllAsRead).mockRejectedValueOnce(refused());
    await app.useFeedStore.getState().markAllAsRead();
    await flush();
    expect(shown(await offlineLaunch())).toEqual([5, 200, 205]);
  });

  it('un article lu hors ligne et un lu en ligne : chacun compté une fois', async () => {
    const app = await onlineSession(START);
    app.useFeedStore.getState().selectArticle(art('a'));
    await flush();
    vi.mocked(app.api.markAsRead).mockRejectedValue(netErr());
    app.useFeedStore.getState().selectArticle(art('b'));
    await flush();
    expect(idb.queue).toHaveLength(1);
    expect(shown(await offlineLaunch())).toEqual([3, 200, 203]);
  });

  it('lu puis non lu, ou refusé par FreshRSS : les compteurs reviennent', async () => {
    const app = await onlineSession(START);
    await app.useFeedStore.getState().toggleRead(art('a'));
    await app.useFeedStore.getState().toggleRead(art('a', { read: true }));
    vi.mocked(app.api.markAsRead).mockRejectedValueOnce(refused());
    app.useFeedStore.getState().selectArticle(art('b'));
    await flush();
    expect(shown(await offlineLaunch())).toEqual([5, 200, 205]);
  });

  it('la file partie au retour du réseau, app fermée avant le relevé suivant', async () => {
    await onlineSession(START);
    idb.queue = [queued({}), queued({ key: '7@1|z|read', articleId: 'z', value: false, sourceId: 'feed/2' }), queued({ key: '7@1|n|read', articleId: 'n', value: false, before: false })];
    const off = await offlineLaunch();
    expect(shown(off)).toEqual([4, 201, 205]);
    online = true;
    await off.useFeedStore.getState().replayQueue();
    await flush();
    expect(idb.queue).toEqual([]);
    expect(shown(await offlineLaunch())).toEqual([4, 201, 205]);
  });

  it('une action gardée, puis le geste contraire confirmé en ligne : rien n’est compté deux fois', async () => {
    await onlineSession(START);
    idb.queue = [queued({ articleId: 'a', key: '7@1|a|read' })];
    const app = await launch();
    await app.useFeedStore.getState().toggleRead(art('a', { read: true }));
    await flush();
    expect(idb.queue).toEqual([]);
    expect(shown(await offlineLaunch())).toEqual([5, 200, 205]);
  });

  it('un relevé arrivé après le geste a le dernier mot', async () => {
    const app = await onlineSession(START);
    app.useFeedStore.getState().selectArticle(art('a'));
    await flush();
    vi.mocked(app.api.getUnreadCounts).mockResolvedValue(counts({ 'feed/1': 4, 'feed/2': 201, [TOTAL]: 205 }) as never);
    await app.useFeedStore.getState().syncCounts();
    expect(shown(await offlineLaunch())).toEqual([4, 201, 205]);
  });

  it('un relevé arrivé pendant l’envoi : la copie gardée dit la même chose que l’écran', async () => {
    const app = await onlineSession(START);
    let confirm!: () => void;
    vi.mocked(app.api.markAsRead).mockReturnValueOnce(new Promise<void>((r) => { confirm = r; }) as never);
    app.useFeedStore.getState().selectArticle(art('a'));
    vi.mocked(app.api.getUnreadCounts).mockResolvedValue(counts({ 'feed/1': 4, 'feed/2': 200, [TOTAL]: 204 }) as never);
    await app.useFeedStore.getState().syncCounts();
    confirm();
    await flush();
    expect(shown(app)).toEqual([4, 200, 204]);
    expect(shown(await offlineLaunch())).toEqual([4, 200, 204]);
  });

  it('confirmé après un changement de serveur : seul le serveur du geste est touché', async () => {
    await onlineSession({ 'feed/1': 9, 'feed/2': 9, [TOTAL]: 18 }, { server: '2' });
    const app = await onlineSession(START);
    let confirm!: () => void;
    vi.mocked(app.api.markAsRead).mockReturnValueOnce(new Promise<void>((r) => { confirm = r; }) as never);
    app.useFeedStore.getState().selectArticle(art('a'));
    app.useAuthStore.setState({ activeServerId: '2' } as never);
    confirm();
    await flush();
    expect(shown(await offlineLaunch({ server: '2' }))).toEqual([9, 9, 18]);
    expect(shown(await offlineLaunch({ server: '1' }))).toEqual([4, 200, 204]);
  });

  it('confirmé après la déconnexion : rien n’est réécrit pour ce compte', async () => {
    const app = await onlineSession(START);
    let confirm!: () => void;
    vi.mocked(app.api.markAsRead).mockReturnValueOnce(new Promise<void>((r) => { confirm = r; }) as never);
    app.useFeedStore.getState().selectArticle(art('a'));
    app.useAuthStore.setState({ backendToken: null, backendUser: null, activeServerId: null } as never);
    await flush();
    confirm();
    await flush();
    expect([...idb.counts.keys()]).toEqual([]);
  });

  it('les non-lus d’une étiquette suivent aussi', async () => {
    const L = 'user/-/label/Lire';
    const app = await onlineSession({ ...START, [L]: 3 });
    app.useFeedStore.getState().selectArticle(art('a', { labels: [L] }));
    await app.useFeedStore.getState().toggleArticleLabel(art('b'), L);
    await app.useFeedStore.getState().toggleArticleLabel(art('c', { read: true }), L);
    await flush();
    expect((await offlineLaunch()).useFeedStore.getState().unreadCounts[L]).toBe(3);
  });
});

describe('réseau muet au lancement : un geste fait avant l’échec ne perd pas les compteurs', () => {
  it('article ouvert et confirmé avant l’échec de la lecture', async () => {
    await onlineSession(START);
    const app = await muteLaunch();
    app.useFeedStore.getState().selectArticle(art('a'));
    await flush();
    await app.failNow();
    expect(shown(app)).toEqual([4, 200, 204]);
  });

  it('article ouvert, envoi encore en route à l’échec, puis réglé', async () => {
    await onlineSession(START);
    const app = await muteLaunch();
    let fail!: () => void;
    vi.mocked(app.api.markAsRead).mockReturnValueOnce(new Promise<void>((_, reject) => { fail = () => reject(netErr()); }) as never);
    app.useFeedStore.getState().selectArticle(art('a'));
    await app.failNow();
    expect(shown(app)).toEqual([4, 200, 204]);
    fail();
    await flush();
    expect(idb.queue).toHaveLength(1);
    expect(shown(app)).toEqual([4, 200, 204]);
    expect(shown(await offlineLaunch())).toEqual([4, 200, 204]);
  });

  it('article ouvert, envoi échoué et mis en attente avant l’échec', async () => {
    await onlineSession(START);
    const app = await muteLaunch();
    vi.mocked(app.api.markAsRead).mockRejectedValue(netErr());
    app.useFeedStore.getState().selectArticle(art('a'));
    await flush();
    await app.failNow();
    expect(shown(app)).toEqual([4, 200, 204]);
  });

  it('geste refusé, ou aller-retour : rien ne bouge', async () => {
    await onlineSession(START);
    const app = await muteLaunch();
    vi.mocked(app.api.markAsRead).mockRejectedValueOnce(refused());
    app.useFeedStore.getState().selectArticle(art('a'));
    await app.useFeedStore.getState().toggleRead(art('b'));
    await app.useFeedStore.getState().toggleRead(art('b', { read: true }));
    await flush();
    await app.failNow();
    expect(shown(app)).toEqual([5, 200, 205]);
  });

  it('au retour du serveur, le premier relevé n’annonce pas d’arrivées', async () => {
    await onlineSession(START);
    const app = await muteLaunch();
    app.useFeedStore.getState().selectArticle(art('a'));
    await app.failNow();
    vi.mocked(app.api.getUnreadCounts).mockResolvedValue(counts({ 'feed/1': 9, 'feed/2': 210, [TOTAL]: 219 }) as never);
    await app.useFeedStore.getState().syncCounts();
    expect(app.useFeedStore.getState().newInView).toBe(0);
    expect(shown(app)).toEqual([9, 210, 219]);
  });

  it('des compteurs déjà lus au serveur ne sont pas remplacés par la copie quand une relecture échoue', async () => {
    const app = await onlineSession(START);
    idb.counts.set('7@1|unreadCounts', { 'feed/1': 50, [TOTAL]: 50 });
    vi.mocked(app.api.getSubscriptionList).mockRejectedValue(netErr());
    await app.useFeedStore.getState().loadSubscriptions();
    await flush();
    expect(shown(app)).toEqual([5, 200, 205]);
  });

  it('serveur changé entre-temps : la copie du serveur quitté ne s’affiche pas', async () => {
    await onlineSession(START);
    const app = await muteLaunch();
    app.useAuthStore.setState({ activeServerId: '2' } as never);
    await app.failNow();
    expect(app.useFeedStore.getState().unreadCounts).toEqual({});
  });
});

describe('totaux de Favoris et d’« À lire plus tard » gardés pour une relance hors ligne', () => {
  const both = (app: { useFeedStore: { getState: () => { starredCount: number; readLaterCount: number } } }) => {
    const s = app.useFeedStore.getState();
    return [s.starredCount, s.readLaterCount];
  };

  it('relancée hors ligne, l’app montre les derniers totaux, et une étoile s’y ajoute', async () => {
    await onlineSession(START);
    const app = await offlineLaunch();
    expect(both(app)).toEqual([5, 3]);
    vi.mocked(app.api.markAsStarred).mockRejectedValue(netErr());
    await app.useFeedStore.getState().toggleStar(art('a'));
    expect(both(app)).toEqual([6, 3]);
    // Relancée encore : l'étoile en attente n'est comptée qu'une fois.
    expect(both(await offlineLaunch())).toEqual([6, 3]);
  });

  it('les gestes confirmés en ligne depuis le relevé comptent', async () => {
    const app = await onlineSession(START);
    await app.useFeedStore.getState().toggleStar(art('a'));
    await app.useFeedStore.getState().toggleStar(art('b'));
    await app.useFeedStore.getState().toggleReadLater(art('c', { labels: [LATER] }));
    vi.mocked(app.api.markAsStarred).mockRejectedValueOnce(refused());
    await app.useFeedStore.getState().toggleStar(art('d'));
    await flush();
    expect(both(await offlineLaunch())).toEqual([7, 2]);
  });

  it('la file s’applique : net nul, autre serveur et lecture ne comptent pas', async () => {
    await onlineSession(START);
    idb.queue = [
      queued({ key: '7@1|a|star', articleId: 'a', type: 'star' }),
      queued({ key: '7@1|b|star', articleId: 'b', type: 'star', value: false, before: false }),
      queued({ key: '7@2|c|star', articleId: 'c', type: 'star', scope: '7@2' }),
      queued({ key: '7@1|d|readLater', articleId: 'd', type: 'readLater', value: false }),
      queued({}),
    ];
    const app = await offlineLaunch();
    expect(both(app)).toEqual([6, 2]);
    expect(shown(app)).toEqual([4, 200, 204]);
  });

  it('une étoile posée avant l’échec de la lecture est comptée une fois', async () => {
    await onlineSession(START);
    const app = await muteLaunch();
    await app.useFeedStore.getState().toggleStar(art('a'));
    await app.failNow();
    expect(both(app)).toEqual([6, 3]);
  });

  it('les totaux d’un autre serveur ne s’affichent pas', async () => {
    await onlineSession(START, { server: '2' });
    idb.subs.set('7@1|subscriptions', subs);
    expect(both(await offlineLaunch({ server: '1' }))).toEqual([0, 0]);
  });

  it('de nouveau en ligne, le relevé du serveur remplace la copie', async () => {
    await onlineSession(START);
    totals = { [STARRED]: 9, [LATER]: 1 };
    expect(both(await onlineSession(START))).toEqual([9, 1]);
    expect(both(await offlineLaunch())).toEqual([9, 1]);
  });

  it('un des deux totaux en échec garde sa dernière valeur dans la copie', async () => {
    const app = await onlineSession(START);
    vi.mocked(app.api.getStreamItemCount).mockImplementation(async (id: string) => {
      if (id === LATER) throw netErr();
      return 8;
    });
    await app.useFeedStore.getState().loadSpecialCounts();
    await flush();
    expect(both(await offlineLaunch())).toEqual([8, 3]);
  });

  it('totaux éteints : aucune requête, et la relance hors ligne se passe bien', async () => {
    const app = await launch();
    app.useUiStore.setState({ showSpecialTotals: false });
    vi.mocked(app.api.getSubscriptionList).mockResolvedValue(subs as never);
    vi.mocked(app.api.getUnreadCounts).mockResolvedValue(counts(START) as never);
    await app.useFeedStore.getState().loadSubscriptions();
    await flush();
    expect(app.api.getStreamItemCount).not.toHaveBeenCalled();
    expect(shown(await offlineLaunch())).toEqual([5, 200, 205]);
  });

  it('la déconnexion efface la copie du compte', async () => {
    const app = await onlineSession(START);
    expect([...idb.counts.keys()].length).toBeGreaterThan(0);
    app.useAuthStore.setState({ backendToken: null, backendUser: null, activeServerId: null } as never);
    await flush();
    expect([...idb.counts.keys()]).toEqual([]);
  });
});
