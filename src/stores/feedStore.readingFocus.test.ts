// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/feeds', async () => {
  const actual = await vi.importActual<typeof import('../api/feeds')>('../api/feeds');
  return {
    ...actual,
    markAsRead: vi.fn().mockResolvedValue(undefined),
    markAsUnread: vi.fn().mockResolvedValue(undefined),
    getUnreadCounts: vi.fn().mockResolvedValue([]),
  };
});
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { useFeedStore } from './feedStore';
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
