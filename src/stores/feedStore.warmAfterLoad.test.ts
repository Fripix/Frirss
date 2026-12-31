// @vitest-environment jsdom
//
// La préparation de fond partait 3 s après l'ouverture, une fois : un serveur
// plus lent n'avait encore donné aucun compteur, donc aucun flux à préparer, et
// un second serveur n'en avait jamais.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useFeedStore } from './feedStore';
import { useAuthStore } from './authStore';

const lists = vi.fn(async () => {});
const favorites = vi.fn(async () => {});
const real = useFeedStore.getState();
let loaded: () => void;
const loading = () => new Promise<void>((r) => { loaded = r; });
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const ran = () => [lists.mock.calls.length, favorites.mock.calls.length];

beforeEach(() => {
  vi.useFakeTimers();
  lists.mockClear(); favorites.mockClear();
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 } as never, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true });
  useFeedStore.setState({ warmFeedLists: lists, warmOfflineCache: favorites });
});
afterEach(() => { useFeedStore.setState(real, true); vi.useRealTimers(); });

describe('préparation de fond', () => {
  it('serveur rapide : 3 et 4 s après l’ouverture, comme avant', async () => {
    useFeedStore.getState().warmAfterLoad(Promise.resolve());
    await tick(2900); expect(ran()).toEqual([0, 0]);
    await tick(200); expect(ran()).toEqual([1, 0]);
    await tick(1000); expect(ran()).toEqual([1, 1]);
  });

  it('serveur lent : attend les compteurs, puis part', async () => {
    useFeedStore.getState().warmAfterLoad(loading());
    await tick(12_000); expect(ran()).toEqual([0, 0]);
    loaded(); await tick(0); expect(ran()).toEqual([1, 1]);
  });

  it('serveur suivant : préparé aussi, et une seule fois', async () => {
    useFeedStore.setState({ loadSubscriptions: async () => {}, loadArticles: async () => {} } as never);
    useFeedStore.getState().warmAfterLoad(Promise.resolve());
    await tick(1000);
    useAuthStore.setState({ activeServerId: '2' });
    useFeedStore.getState().resetAndReload();
    await tick(2500); expect(ran()).toEqual([0, 0]);
    await tick(5000); expect(ran()).toEqual([1, 1]);
  });

  it('serveur quitté, déconnexion ou annulation : rien ne part', async () => {
    useFeedStore.getState().warmAfterLoad(Promise.resolve());
    useAuthStore.setState({ activeServerId: '2' });
    await tick(5000); expect(ran()).toEqual([0, 0]);
    useFeedStore.getState().warmAfterLoad(Promise.resolve());
    useAuthStore.setState({ backendToken: null, isAuthenticated: false });
    await tick(5000); expect(ran()).toEqual([0, 0]);
    useAuthStore.setState({ backendToken: 'jwt', isAuthenticated: true });
    const cancel = useFeedStore.getState().warmAfterLoad(Promise.resolve());
    cancel();
    await tick(5000); expect(ran()).toEqual([0, 0]);
  });

  it('une liste attendue passe devant la préparation des flux', async () => {
    const prefetchView = vi.fn(async () => {});
    useFeedStore.setState({
      warmFeedLists: real.warmFeedLists, prefetchView, loading: true,
      subscriptions: [{ id: 'feed/1', title: 'F', categories: [] }] as never, unreadCounts: { 'feed/1': 3 },
    });
    void useFeedStore.getState().warmFeedLists();
    await tick(2000); expect(prefetchView).not.toHaveBeenCalled();
    useFeedStore.setState({ loading: false });
    await tick(500); expect(prefetchView).toHaveBeenCalledTimes(1);
  });
});
