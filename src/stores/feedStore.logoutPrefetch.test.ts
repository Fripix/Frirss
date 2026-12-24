// @vitest-environment jsdom
//
// « Se déconnecter » pendant la préchauffe des flux non lus : le balayage
// continuait, et ses requêtes, sans serveur ni session, partaient telles quelles
// vers l'origine (`/api/greader.php/…` → 404).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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
  getSubscriptionList: vi.fn(async () => []), getUnreadCounts: vi.fn(async () => []), getStreamContents: vi.fn(),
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

const feeds = [1, 2, 3, 4, 5, 6].map((n) => ({ id: `feed/${n}`, title: `F${n}`, categories: [], iconUrl: '' }));
const counts = Object.fromEntries(feeds.map((f, i) => [f.id, 10 - i]));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Préchauffe lancée, ses trois premières lectures tenues en vol. */
async function warming() {
  vi.resetModules();
  const api = await import('../api/feeds');
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
  useFeedStore.setState({ subscriptions: feeds, unreadCounts: counts } as never);
  const held: Array<() => void> = [];
  vi.mocked(api.getStreamContents).mockImplementation(() => new Promise((r) => {
    held.push(() => r({ items: [], continuation: null } as never));
  }));
  const sweep = useFeedStore.getState().warmFeedLists();
  await vi.waitFor(() => expect(held.length).toBe(3));
  const releaseAll = () => { while (held.length) held.shift()!(); };
  const asked = () => vi.mocked(api.getStreamContents).mock.calls.map((c) => c[0]);
  /** Les flux que la préchauffe n'avait pas encore atteints. */
  const later = () => asked().filter((id) => ['feed/4', 'feed/5', 'feed/6'].includes(id));
  return { api, useFeedStore, useAuthStore, sweep, releaseAll, asked, later };
}

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  localStorage.clear();
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('déconnexion pendant la préchauffe des flux', () => {
  it('« Se déconnecter » arrête la préchauffe : aucune lecture ne part après', async () => {
    const { useAuthStore, sweep, releaseAll, later } = await warming();
    useAuthStore.getState().logout();
    releaseAll();
    await pause(400); // plus que la pause de 150 ms entre deux lectures
    expect(later()).toEqual([]);
    releaseAll();
    await sweep;
  });

  it('une session fermée par le serveur l’arrête aussi', async () => {
    const { useAuthStore, sweep, releaseAll, later } = await warming();
    useAuthStore.getState().logout('session_ended');
    releaseAll();
    await pause(400);
    expect(later()).toEqual([]);
    releaseAll();
    await sweep;
  });

  it('sans déconnexion, la préchauffe va jusqu’au bout', async () => {
    const { sweep, releaseAll, later } = await warming();
    await vi.waitFor(() => { releaseAll(); expect(later()).toHaveLength(3); }, { timeout: 2000 });
    releaseAll();
    await sweep;
  });

  it('se reconnecter relance une préchauffe qui va jusqu’au bout', async () => {
    const { useFeedStore, useAuthStore, sweep, releaseAll, later } = await warming();
    useAuthStore.getState().logout();
    releaseAll();
    await sweep;
    useAuthStore.setState({ backendToken: 'jwt2', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
    const again = useFeedStore.getState().warmFeedLists();
    await vi.waitFor(() => { releaseAll(); expect(later()).toHaveLength(3); }, { timeout: 2000 });
    releaseAll();
    await again;
  });

  it('une bascule de serveur l’arrête toujours, comme avant', async () => {
    const { useFeedStore, sweep, releaseAll, later } = await warming();
    useFeedStore.getState().resetAndReload();
    releaseAll();
    await pause(400);
    expect(later()).toEqual([]);
    releaseAll();
    await sweep;
  });
});

// Retour sur l'onglet d'une session fermée ailleurs : le relevé des compteurs
// reçoit le 401 et déconnecte, puis la relecture de la liste partait quand
// même, sans serveur ni session, vers l'origine (`/api/greader.php/…` → 404).
describe('retour sur l’onglet après une fin de session', () => {
  const refused = (status: number) => Object.assign(new Error('refused'), { response: { status } });
  async function shown() {
    vi.resetModules();
    const api = await import('../api/feeds');
    const { useFeedStore } = await import('./feedStore');
    const { useAuthStore } = await import('./authStore');
    useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
    useFeedStore.setState({ subscriptions: feeds, unreadCounts: counts } as never);
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
    useFeedStore.getState().selectView(null, 'all');
    await pause(20);
    vi.mocked(api.getStreamContents).mockClear();
    return { api, useFeedStore, useAuthStore };
  }

  it('la session fermée au relevé des compteurs : la liste n’est pas relue', async () => {
    const { api, useFeedStore, useAuthStore } = await shown();
    vi.mocked(api.getUnreadCounts).mockImplementationOnce(() => {
      useAuthStore.getState().logout('session_ended');
      return Promise.reject(refused(401));
    });
    await useFeedStore.getState().silentRefresh();
    expect(useAuthStore.getState().backendToken).toBeNull();
    expect(api.getStreamContents).not.toHaveBeenCalled();
  });

  it('session toujours là : la liste est relue', async () => {
    const { api, useFeedStore } = await shown();
    await useFeedStore.getState().silentRefresh();
    expect(api.getStreamContents).toHaveBeenCalledTimes(1);
  });

  it('un relevé en panne réseau, session gardée : la liste est relue quand même', async () => {
    const { api, useFeedStore } = await shown();
    vi.mocked(api.getUnreadCounts).mockRejectedValueOnce(Object.assign(new Error('Network Error'), { response: undefined }));
    await useFeedStore.getState().silentRefresh();
    expect(api.getStreamContents).toHaveBeenCalledTimes(1);
  });

  it('un 401 de FreshRSS, qui ne ferme pas la session FriRSS : la liste est relue', async () => {
    const { api, useFeedStore, useAuthStore } = await shown();
    vi.mocked(api.getUnreadCounts).mockRejectedValueOnce(refused(401));
    await useFeedStore.getState().silentRefresh();
    expect(useAuthStore.getState().backendToken).toBe('jwt');
    expect(api.getStreamContents).toHaveBeenCalledTimes(1);
  });

  it('une reconnexion pendant le relevé : rien ne part pour la session d’avant', async () => {
    const { api, useFeedStore, useAuthStore } = await shown();
    vi.mocked(api.getUnreadCounts).mockImplementationOnce(async () => {
      useAuthStore.setState({ backendToken: 'jwt2' } as never);
      return [];
    });
    await useFeedStore.getState().silentRefresh();
    expect(api.getStreamContents).not.toHaveBeenCalled();
  });
});
