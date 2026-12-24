// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/feeds', async () => {
  const actual = await vi.importActual<typeof import('../api/feeds')>('../api/feeds');
  return {
    ...actual,
    markAsRead: vi.fn().mockResolvedValue(undefined),
    markAsUnread: vi.fn().mockResolvedValue(undefined),
    getUnreadCounts: vi.fn().mockResolvedValue([]),
    setArticleLabel: vi.fn().mockResolvedValue(undefined),
    unsubscribeFeed: vi.fn().mockResolvedValue(undefined),
    getStreamContents: vi.fn(() => new Promise(() => {})),
    getStarredItems: vi.fn(() => new Promise(() => {})),
    getSubscriptionList: vi.fn(() => new Promise(() => {})),
    getTagList: vi.fn(() => new Promise(() => {})),
    fetchStreamPage: vi.fn(() => new Promise(() => {})),
    getStreamItemCount: vi.fn(() => new Promise(() => {})),
  };
});
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(() => Promise.resolve(undefined)), listPut: vi.fn(() => Promise.resolve()),
  listEvictOlderThan: vi.fn(() => Promise.resolve()), subsGet: vi.fn(() => Promise.resolve(undefined)), subsPut: vi.fn(() => Promise.resolve()),
  queueGet: vi.fn(() => Promise.resolve([])), queuePut: vi.fn(() => Promise.resolve()), clearOfflineViews: vi.fn(() => Promise.resolve()),
  listsWithoutSource: vi.fn(() => Promise.resolve()),
}));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { useFeedStore, READ_LATER_LABEL } from './feedStore';
import { useAuthStore } from './authStore';
import { useUiStore } from './uiStore';

/*
 * Fermer l'article quitte le mode Focus, comme Échap. Avant, `readingFocus`
 * survivait à la fermeture : en 2 colonnes, en grille ou en « Liste », le
 * bouton « Retour » du volet laissait un écran vide, sans liste ni barre
 * latérale ; et sur une tablette Android passée par le format téléphone,
 * revenir au grand format rouvrait ce Focus sans article, en poussant une
 * entrée d'historique sans geste que Chrome sautait (le retour suivant
 * quittait l'app).
 */
const art = (id: string, read = true) => ({ id, title: id, read, sourceId: 'feed/1', labels: [] }) as never;

describe('mode Focus — fermer l’article le quitte', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ activeServerId: '1', backendToken: 'x' });
    useUiStore.setState({ toasts: [], readingFocus: true });
    useFeedStore.setState({
      selectedFeed: null, filter: 'all', articles: [art('a1'), art('a2'), art('a3')],
      selectedArticle: art('a2'), loading: false, revalidating: false, listFailed: false,
    });
  });

  it('« Retour » (l’article fermé) quitte le Focus : la liste revient, pas un écran vide', () => {
    useFeedStore.getState().selectArticle(null);
    expect(useFeedStore.getState().selectedArticle).toBeNull();
    expect(useUiStore.getState().readingFocus).toBe(false);
  });

  it('passer à l’article suivant ou précédent garde le Focus', () => {
    useFeedStore.getState().selectNextArticle();
    expect(useFeedStore.getState().selectedArticle).toMatchObject({ id: 'a3' });
    expect(useUiStore.getState().readingFocus).toBe(true);
    useFeedStore.getState().selectPrevArticle();
    expect(useFeedStore.getState().selectedArticle).toMatchObject({ id: 'a2' });
    expect(useUiStore.getState().readingFocus).toBe(true);
  });

  it('ouvrir un autre article (non lu) garde le Focus', () => {
    useFeedStore.getState().selectArticle(art('a9', false));
    expect(useUiStore.getState().readingFocus).toBe(true);
  });

  it('hors Focus, fermer l’article ne l’allume pas', () => {
    useUiStore.setState({ readingFocus: false });
    useFeedStore.getState().selectArticle(null);
    expect(useUiStore.getState().readingFocus).toBe(false);
  });

  it('sans article ouvert, la fermeture ne change rien d’autre (Focus déjà éteint)', () => {
    useUiStore.setState({ readingFocus: false });
    useFeedStore.setState({ selectedArticle: null });
    useFeedStore.getState().selectArticle(null);
    expect(useFeedStore.getState().selectedArticle).toBeNull();
    expect(useUiStore.getState().readingFocus).toBe(false);
  });
});

// Les autres chemins qui vident l'article ouvert sans passer par
// `selectArticle(null)` : ils laissaient le Focus allumé sur un volet vide,
// dont seul Échap sortait (rien au doigt sur un iPad en paysage).
describe('mode Focus — l’article retiré par une autre action le quitte aussi', () => {
  const later = (id: string, sourceId = 'feed/1') => ({ id, title: id, read: true, sourceId, labels: [READ_LATER_LABEL] }) as never;
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ activeServerId: '1', backendToken: 'x' });
    useUiStore.setState({ toasts: [], readingFocus: true });
  });

  it('retirer de « À lire plus tard » l’article ouvert, dans cette vue : le Focus s’éteint', async () => {
    const a = later('a1');
    useFeedStore.setState({ filter: 'readlater', selectedFeed: null, articles: [a, later('a2')], selectedArticle: a, loading: false, revalidating: false });
    await useFeedStore.getState().toggleReadLater(a);
    expect(useFeedStore.getState().selectedArticle).toBeNull();
    expect(useUiStore.getState().readingFocus).toBe(false);
  });

  it('retirer de « À lire plus tard » un autre article que l’ouvert : le Focus reste', async () => {
    const a = later('a1'); const b = later('a2');
    useFeedStore.setState({ filter: 'readlater', selectedFeed: null, articles: [a, b], selectedArticle: a, loading: false, revalidating: false });
    await useFeedStore.getState().toggleReadLater(b);
    expect(useFeedStore.getState().selectedArticle).toMatchObject({ id: 'a1' });
    expect(useUiStore.getState().readingFocus).toBe(true);
  });

  it('retirer l’article ouvert de « À lire plus tard » hors de cette vue : il reste ouvert, le Focus aussi', async () => {
    const a = later('a1');
    useFeedStore.setState({ filter: 'all', selectedFeed: null, articles: [a], selectedArticle: a, loading: false, revalidating: false });
    await useFeedStore.getState().toggleReadLater(a);
    expect(useFeedStore.getState().selectedArticle).toMatchObject({ id: 'a1' });
    expect(useUiStore.getState().readingFocus).toBe(true);
  });

  it('se désabonner du flux de l’article ouvert : le Focus s’éteint', async () => {
    const a = later('a1', 'feed/9');
    useFeedStore.setState({ filter: 'all', selectedFeed: null, subscriptions: [{ id: 'feed/9', title: 'F' }] as never, articles: [a], selectedArticle: a, loading: false, revalidating: false });
    await useFeedStore.getState().removeFeed('feed/9');
    expect(useFeedStore.getState().selectedArticle).toBeNull();
    expect(useUiStore.getState().readingFocus).toBe(false);
  });

  it('se désabonner d’un autre flux : l’article et le Focus restent', async () => {
    const a = later('a1', 'feed/1');
    useFeedStore.setState({ filter: 'all', selectedFeed: null, subscriptions: [{ id: 'feed/1', title: 'A' }, { id: 'feed/9', title: 'F' }] as never, articles: [a], selectedArticle: a, loading: false, revalidating: false });
    await useFeedStore.getState().removeFeed('feed/9');
    expect(useFeedStore.getState().selectedArticle).toMatchObject({ id: 'a1' });
    expect(useUiStore.getState().readingFocus).toBe(true);
  });

  it('changer de serveur : le Focus s’éteint avec l’article', () => {
    useFeedStore.setState({ selectedArticle: later('a1'), articles: [later('a1')] });
    useFeedStore.getState().resetAndReload();
    expect(useFeedStore.getState().selectedArticle).toBeNull();
    expect(useUiStore.getState().readingFocus).toBe(false);
  });
});
