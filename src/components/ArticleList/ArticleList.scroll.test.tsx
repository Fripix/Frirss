// @vitest-environment jsdom
//
// Défilement de la liste : la position appartient à la vue, la suite se
// charge quand la relecture finit en bas, la ligne choisie au clavier reste à
// l'écran, et passer de la liste à la grille garde l'article en haut.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useLayoutEffect } from 'react';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}), listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  clearOfflineViews: vi.fn(async () => {}), queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
}));
vi.mock('../../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []),
  getStreamContents: vi.fn(async () => ({ items: [], continuation: null })),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}), markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), getUnreadItemIds: vi.fn(async () => ({ ids: [], complete: true })),
  fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(), setArticleLabel: vi.fn(async () => {}),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(async () => []),
}));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));

import ArticleList from './ArticleList';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { useAuthStore } from '../../stores/authStore';
import * as feedsApi from '../../api/feeds';

// D'autres cas remplacent `loadMore` par un espion : le vrai est gardé ici.
const realLoadMore = useFeedStore.getState().loadMore;

const rows = (n: number, prefix = 'a'): Article[] => Array.from({ length: n }, (_, i) => ({
  id: `${prefix}${i}`, title: `Article ${i}`, summary: 'S', source: 'Src', sourceId: 'feed/1', content: '', author: '',
  url: `https://example.com/${i}`, published: 1_700_000_000_000 - i * 1000, read: false, starred: false, labels: [], tags: [],
}));

/**
 * jsdom ne met rien en page : chaque ligne fait `rowHeight`, une carte de
 * grille aussi, trois par rangée. Le conteneur va de 0 à `clientHeight`.
 */
const metrics = { rowHeight: 100, clientHeight: 800 };
const scroller = () => document.querySelector<HTMLElement>('[data-article-scroll]')!;
const contentHeight = () => document.querySelectorAll('[data-article-id]').length * metrics.rowHeight;
const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
const realRect = Element.prototype.getBoundingClientRect;
let view = 0;

beforeEach(() => {
  metrics.rowHeight = 100;
  metrics.clientHeight = 800;
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: contentHeight });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => metrics.clientHeight });
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.hasAttribute('data-article-scroll')) return box(0, metrics.clientHeight);
    if (this.hasAttribute('data-article-id')) {
      const i = [...document.querySelectorAll('[data-article-id]')].indexOf(this);
      const per = this.classList.contains('article-card') ? 3 : 1;
      const top = Math.floor(i / per) * metrics.rowHeight - (scroller()?.scrollTop ?? 0);
      return box(top, top + metrics.rowHeight);
    }
    return box(0, 0);
  };
  localStorage.clear();
  useUiStore.setState({ panelLayout: '3', viewMode: 'preview', layoutMode: 'desktop', showDateSeparators: false, gridDateSeparators: false } as never);
  useFeedStore.setState({
    articles: [], selectedArticle: null, selectedFeed: { id: `feed/s${++view}`, title: 'F' } as never, filter: 'all',
    continuation: null, loading: false, loadingMore: false, revalidating: false, searchQuery: '', searchResults: [], listFailed: false,
    randomView: false,
  } as never);
});
afterEach(() => {
  cleanup();
  Element.prototype.getBoundingClientRect = realRect;
});

describe('↓/↑ font défiler la liste jusqu’à la ligne choisie (L-15)', () => {
  it('une ligne sous la fenêtre arrive en bas de la liste', () => {
    const list = rows(100);
    useFeedStore.setState({ articles: list });
    render(<ArticleList />);
    act(() => useFeedStore.setState({ selectedArticle: list[20] }));
    expect(scroller().scrollTop).toBe(1300);
  });

  it('y compris au-delà de la tranche montée', () => {
    const list = rows(200);
    useFeedStore.setState({ articles: list });
    render(<ArticleList />);
    act(() => useFeedStore.setState({ selectedArticle: list[120] }));
    expect(scroller().scrollTop).toBe(11300);
  });

  it('une ligne au-dessus de la fenêtre arrive en haut', () => {
    const list = rows(100);
    useFeedStore.setState({ articles: list });
    render(<ArticleList />);
    scroller().scrollTop = 3000;
    act(() => useFeedStore.setState({ selectedArticle: list[10] }));
    expect(scroller().scrollTop).toBe(1000);
  });

  it('une ligne déjà visible ne fait rien bouger', () => {
    const list = rows(100);
    useFeedStore.setState({ articles: list });
    render(<ArticleList />);
    act(() => useFeedStore.setState({ selectedArticle: list[3] }));
    expect(scroller().scrollTop).toBe(0);
  });
});

// Campagne 1.11.5-r2, cinquième tour, N7 : un lien d'article ouvert au
// démarrage. L'article seul arrive souvent avant la liste (une requête d'un
// article contre une page de 50) : la sélection tombait sur une liste vide,
// puis la liste arrivait, se restaurait en haut, et rien ne ramenait la ligne.
describe('un article ouvert avant l’arrivée de sa liste est montré quand elle arrive (N7)', () => {
  /** La vue démarre : liste vide en chargement, l'article ouvert par le lien arrive d'abord. */
  const openBeforeList = (article: Article) => {
    useFeedStore.setState({ articles: [], loading: true });
    render(<ArticleList />);
    act(() => useFeedStore.setState({ selectedArticle: article }));
  };

  it('la liste arrive après l’article : sa ligne est amenée en bas de la liste', () => {
    const list = rows(100);
    openBeforeList(list[20]);
    act(() => useFeedStore.setState({ articles: list, loading: false }));
    expect(scroller().scrollTop).toBe(1300);
  });

  it('une ligne déjà visible à l’arrivée ne fait rien bouger', () => {
    const list = rows(100);
    openBeforeList(list[3]);
    act(() => useFeedStore.setState({ articles: list, loading: false }));
    expect(scroller().scrollTop).toBe(0);
  });

  it('un clic sur une ligne visible ne fait pas défiler la liste', () => {
    const list = rows(100);
    useFeedStore.setState({ articles: list });
    render(<ArticleList />);
    scroller().scrollTop = 500;
    fireEvent.scroll(scroller());
    fireEvent.click(document.querySelector('[data-article-id="a8"] [role="button"], [data-article-id="a8"]')!);
    expect(useFeedStore.getState().selectedArticle?.id).toBe('a8');
    expect(scroller().scrollTop).toBe(500);
  });

  it('↓ ensuite suit la ligne suivante comme avant', () => {
    const list = rows(100);
    openBeforeList(list[20]);
    act(() => useFeedStore.setState({ articles: list, loading: false }));
    act(() => useFeedStore.setState({ selectedArticle: list[21] }));
    expect(scroller().scrollTop).toBe(1400);
    act(() => useFeedStore.setState({ selectedArticle: list[20] }));
    expect(scroller().scrollTop).toBe(1400);
  });

  it('un autre article choisi avant l’arrivée : c’est lui qui est montré', () => {
    const list = rows(100);
    openBeforeList(list[20]);
    act(() => useFeedStore.setState({ selectedArticle: list[40] }));
    act(() => useFeedStore.setState({ articles: list, loading: false }));
    expect(scroller().scrollTop).toBe(3300);
  });

  it('l’article refermé avant l’arrivée : la liste s’ouvre à sa position', () => {
    const list = rows(100);
    openBeforeList(list[20]);
    act(() => useFeedStore.setState({ selectedArticle: null }));
    act(() => useFeedStore.setState({ articles: list, loading: false }));
    expect(scroller().scrollTop).toBe(0);
  });

  it('un article absent de la première page (plus loin, ou lu sous « Non lus ») : la liste reste à sa position, même quand la suite le monte', () => {
    const list = rows(100);
    openBeforeList({ ...rows(1, 'z')[0], read: true });
    act(() => useFeedStore.setState({ articles: list.slice(0, 50), loading: false }));
    expect(scroller().scrollTop).toBe(0);
    // Le lecteur défile, la page suivante arrive avec l'article : rien ne saute.
    scroller().scrollTop = 1200;
    fireEvent.scroll(scroller());
    act(() => useFeedStore.setState({ articles: [...list.slice(0, 50), { ...rows(1, 'z')[0], read: true }, ...list.slice(50)] }));
    expect(scroller().scrollTop).toBe(1200);
  });

  it('une vue retrouvée à sa position : la ligne déjà visible là n’y change rien', () => {
    const feedA = useFeedStore.getState().selectedFeed;
    const list = rows(100);
    useFeedStore.setState({ articles: list });
    render(<ArticleList />);
    scroller().scrollTop = 3000;
    fireEvent.scroll(scroller());
    act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never, articles: rows(100, 'b') }));
    // Retour sur A : la liste repart vide, l'article (visible à 3 000) arrive d'abord.
    act(() => useFeedStore.setState({ selectedFeed: feedA, articles: [], loading: true }));
    act(() => useFeedStore.setState({ selectedArticle: list[33] }));
    act(() => useFeedStore.setState({ articles: list, loading: false }));
    expect(scroller().scrollTop).toBe(3000);
  });

  it('une vue retrouvée à sa position : la ligne hors de vue y est amenée', () => {
    const feedA = useFeedStore.getState().selectedFeed;
    const list = rows(100);
    useFeedStore.setState({ articles: list });
    render(<ArticleList />);
    scroller().scrollTop = 3000;
    fireEvent.scroll(scroller());
    act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never, articles: rows(100, 'b') }));
    act(() => useFeedStore.setState({ selectedFeed: feedA, articles: [], loading: true }));
    act(() => useFeedStore.setState({ selectedArticle: list[60] }));
    act(() => useFeedStore.setState({ articles: list, loading: false }));
    expect(scroller().scrollTop).toBe(5300);
  });

  it('la vue change avant l’arrivée : la nouvelle vue garde sa position', () => {
    const list = rows(100);
    openBeforeList(list[20]);
    // Une autre vue où l'article figure aussi, ouverte avant l'arrivée de la première.
    act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never }));
    act(() => useFeedStore.setState({ articles: list, loading: false }));
    expect(scroller().scrollTop).toBe(0);
  });

  describe('lien vers un autre serveur', () => {
    const ALL = { id: 'user/-/state/com.google/reading-list', title: 'Tous' } as never;
    beforeEach(() => { useAuthStore.setState({ activeServerId: 1 } as never); });
    afterEach(() => { useAuthStore.setState({ activeServerId: null } as never); });

    it('la liste du nouveau serveur arrive après l’article : la ligne est montrée', () => {
      useFeedStore.setState({ selectedFeed: ALL, articles: rows(100) });
      render(<ArticleList />);
      scroller().scrollTop = 3000;
      fireEvent.scroll(scroller());
      const list = rows(100, 'b');
      act(() => {
        useAuthStore.setState({ activeServerId: 2 } as never);
        useFeedStore.setState({ articles: [], loading: true });
      });
      act(() => useFeedStore.setState({ selectedArticle: list[20] }));
      act(() => useFeedStore.setState({ articles: list, loading: false }));
      expect(scroller().scrollTop).toBe(1300);
    });

    it('revenir ensuite au premier serveur retrouve sa position', () => {
      useFeedStore.setState({ selectedFeed: ALL, articles: rows(100) });
      render(<ArticleList />);
      scroller().scrollTop = 3000;
      fireEvent.scroll(scroller());
      const list = rows(100, 'b');
      act(() => {
        useAuthStore.setState({ activeServerId: 2 } as never);
        useFeedStore.setState({ articles: [], loading: true });
      });
      act(() => useFeedStore.setState({ selectedArticle: list[20] }));
      act(() => useFeedStore.setState({ articles: list, loading: false }));
      act(() => {
        useAuthStore.setState({ activeServerId: 1 } as never);
        useFeedStore.setState({ articles: [], loading: true, selectedArticle: null });
      });
      act(() => useFeedStore.setState({ articles: rows(100), loading: false }));
      expect(scroller().scrollTop).toBe(3000);
    });
  });
});

// Suite de la relecture du lot N7. m2 : la ligne se mesure posée, sans les
// 4 px de son animation d'entrée. m1 : la liste à jour qui remplace la copie
// du serveur avec des nouveautés en haut ne fait pas ressortir la ligne
// montrée (moteur sans ancrage du défilement : WebKit, ici jsdom).
describe('la ligne montrée reste montrée (N7, relecture m1 et m2)', () => {
  const fresh = (list: Article[], k: number) => [...rows(k, 'n'), ...list];

  describe('m2 : lignes en pleine entrée (translateY 4 px)', () => {
    const realStyle = window.getComputedStyle;
    beforeEach(() => {
      const rect = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function (this: Element) {
        const b = rect.call(this);
        return this.hasAttribute('data-stagger') ? box(b.top + 4, b.bottom + 4) : b;
      };
      vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
        const style = realStyle.call(window, el, pseudo);
        if (!el.hasAttribute('data-stagger')) return style;
        return new Proxy(style, {
          get: (target, key) => {
            if (key === 'transform') return 'matrix(1, 0, 0, 1, 0, 4)';
            const value = (target as unknown as Record<string | symbol, unknown>)[key];
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
          },
        });
      });
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it('à l’arrivée, une ligne posée juste au-dessus du bord du bas ne fait rien bouger', () => {
      const list = rows(100);
      useFeedStore.setState({ articles: [], loading: true });
      render(<ArticleList />);
      act(() => useFeedStore.setState({ selectedArticle: list[7] }));
      act(() => useFeedStore.setState({ articles: list, loading: false }));
      expect(document.querySelector('[data-article-id="a7"]')!.hasAttribute('data-stagger')).toBe(true);
      expect(scroller().scrollTop).toBe(0);
    });

    it('une ligne en entrée sous le bord est amenée à sa place posée, pas 4 px plus bas', () => {
      const list = rows(100);
      useFeedStore.setState({ articles: [], loading: true });
      render(<ArticleList />);
      act(() => useFeedStore.setState({ selectedArticle: list[8] }));
      act(() => useFeedStore.setState({ articles: list, loading: false }));
      expect(scroller().scrollTop).toBe(100);
    });

    it('une ligne sans entrée se mesure comme avant', () => {
      const list = rows(100);
      useFeedStore.setState({ articles: [], loading: true });
      render(<ArticleList />);
      act(() => useFeedStore.setState({ selectedArticle: list[20] }));
      act(() => useFeedStore.setState({ articles: list, loading: false }));
      expect(scroller().scrollTop).toBe(1300);
    });
  });

  describe('m1 : la liste à jour remplace la copie du serveur', () => {
    /** La copie gardée par le serveur s'affiche, la relecture est encore en vol. */
    const copyArrives = (list: Article[]) => act(() => useFeedStore.setState({ articles: list, loading: false, revalidating: true }));
    const freshArrives = (list: Article[]) => act(() => useFeedStore.setState({ articles: list, revalidating: false }));

    it('article ouvert avant la copie, trois nouveautés en haut de la liste à jour : la ligne reste à sa place', () => {
      const list = rows(100);
      useFeedStore.setState({ articles: [], loading: true, revalidating: true });
      render(<ArticleList />);
      act(() => useFeedStore.setState({ selectedArticle: list[20] }));
      copyArrives(list);
      expect(scroller().scrollTop).toBe(1300);
      freshArrives(fresh(list, 3));
      expect(scroller().scrollTop).toBe(1600);
    });

    it('article ouvert après la copie (la liste d’abord), trois nouveautés en haut : pareil', () => {
      const list = rows(100);
      useFeedStore.setState({ articles: [], loading: true, revalidating: true });
      render(<ArticleList />);
      copyArrives(list);
      act(() => useFeedStore.setState({ selectedArticle: list[20] }));
      expect(scroller().scrollTop).toBe(1300);
      freshArrives(fresh(list, 3));
      expect(scroller().scrollTop).toBe(1600);
    });

    it('sans nouveauté, rien ne bouge', () => {
      const list = rows(100);
      useFeedStore.setState({ articles: [], loading: true, revalidating: true });
      render(<ArticleList />);
      act(() => useFeedStore.setState({ selectedArticle: list[20] }));
      copyArrives(list);
      freshArrives([...list]);
      expect(scroller().scrollTop).toBe(1300);
    });

    it('le lecteur a défilé entre les deux : sa position gagne', () => {
      const list = rows(100);
      useFeedStore.setState({ articles: [], loading: true, revalidating: true });
      render(<ArticleList />);
      act(() => useFeedStore.setState({ selectedArticle: list[20] }));
      copyArrives(list);
      scroller().scrollTop = 1500;
      fireEvent.scroll(scroller());
      freshArrives(fresh(list, 3));
      expect(scroller().scrollTop).toBe(1500);
    });

    it('aucune relecture en vol : un changement de liste ensuite (✓ d’une ligne au-dessus) ne recale rien', () => {
      const list = rows(100);
      useFeedStore.setState({ articles: list });
      render(<ArticleList />);
      act(() => useFeedStore.setState({ selectedArticle: list[20] }));
      expect(scroller().scrollTop).toBe(1300);
      act(() => useFeedStore.setState({ articles: list.slice(1) }));
      expect(scroller().scrollTop).toBe(1300);
    });

    it('un clic sur une ligne visible pendant la relecture ne fait rien bouger, ni à l’arrivée de la liste à jour', () => {
      const list = rows(100);
      useFeedStore.setState({ articles: [], loading: true, revalidating: true });
      render(<ArticleList />);
      copyArrives(list);
      fireEvent.click(document.querySelector('[data-article-id="a3"]')!);
      expect(useFeedStore.getState().selectedArticle?.id).toBe('a3');
      expect(scroller().scrollTop).toBe(0);
      freshArrives(fresh(list, 3));
      expect(scroller().scrollTop).toBe(0);
    });
  });
});

// Campagne 1.11.5-r3 (relecture J, M1) : l'article ouvert par son adresse dont
// la ligne était déjà visible en haut. La vue, laissée tout en haut, rouvre en
// haut (REG-371) ; la liste à jour arrive avec des nouveautés en tête et
// poussait la ligne hors de vue. Le lecteur est venu pour cet article.
describe('article ouvert par son adresse, ligne déjà visible : la liste à jour ne la pousse pas hors de vue (relecture J, M1)', () => {
  const fresh = (list: Article[], k: number) => [...rows(k, 'n'), ...list];
  const copyArrives = (list: Article[]) => act(() => useFeedStore.setState({ articles: list, loading: false, revalidating: true }));
  const freshArrives = (list: Article[]) => act(() => useFeedStore.setState({ articles: list, revalidating: false }));
  const rowTop = (id: string) => document.querySelector(`[data-article-id="${id}"]`)!.getBoundingClientRect().top;

  it('vue laissée en haut, huit nouveautés en tête de la liste à jour : la ligne reste à sa place', () => {
    const list = rows(100);
    useFeedStore.setState({ articles: [], loading: true, revalidating: true });
    render(<ArticleList />);
    act(() => useFeedStore.setState({ selectedArticle: list[3] }));
    copyArrives(list);
    expect(scroller().scrollTop).toBe(0);
    expect(rowTop('a3')).toBe(300);
    freshArrives(fresh(list, 8));
    expect(scroller().scrollTop).toBe(800);
    expect(rowTop('a3')).toBe(300);
  });

  // Relecture du lot (m2) : la ligne n'est tenue que si la liste à jour la ferait
  // sortir de la vue ; sinon les nouveautés restent visibles (REG-371).
  it('trois nouveautés, la ligne resterait visible : rien n’est retenu, les nouveautés restent en vue', () => {
    const list = rows(100);
    useFeedStore.setState({ articles: [], loading: true, revalidating: true });
    render(<ArticleList />);
    act(() => useFeedStore.setState({ selectedArticle: list[3] }));
    copyArrives(list);
    freshArrives(fresh(list, 3));
    expect(scroller().scrollTop).toBe(0);
    expect(rowTop('a3')).toBe(600);
  });

  it('cinq nouveautés, la ligne passerait sous le bord du bas : elle est retenue', () => {
    const list = rows(100);
    useFeedStore.setState({ articles: [], loading: true, revalidating: true });
    render(<ArticleList />);
    act(() => useFeedStore.setState({ selectedArticle: list[3] }));
    copyArrives(list);
    freshArrives(fresh(list, 5));
    expect(scroller().scrollTop).toBe(500);
    expect(rowTop('a3')).toBe(300);
  });

  it('vue retrouvée à sa position, liste à jour sans l’article (lu sous Non lus) : l’article du haut reprend sa place', () => {
    const feedA = useFeedStore.getState().selectedFeed;
    const list = rows(100);
    useFeedStore.setState({ articles: list });
    render(<ArticleList />);
    scroller().scrollTop = 3000;
    fireEvent.scroll(scroller());
    act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never, articles: rows(100, 'b') }));
    act(() => useFeedStore.setState({ selectedFeed: feedA, articles: [], loading: true, revalidating: true }));
    act(() => useFeedStore.setState({ selectedArticle: list[33] }));
    copyArrives(list);
    expect(scroller().scrollTop).toBe(3000);
    freshArrives(fresh(list.filter((a) => a.id !== 'a33'), 3));
    expect(scroller().scrollTop).toBe(3300);
    expect(rowTop('a30')).toBe(0);
  });

  it('sans nouveauté, rien ne bouge', () => {
    const list = rows(100);
    useFeedStore.setState({ articles: [], loading: true, revalidating: true });
    render(<ArticleList />);
    act(() => useFeedStore.setState({ selectedArticle: list[3] }));
    copyArrives(list);
    freshArrives([...list]);
    expect(scroller().scrollTop).toBe(0);
  });

  it('le lecteur a défilé entre les deux : sa position gagne', () => {
    const list = rows(100);
    useFeedStore.setState({ articles: [], loading: true, revalidating: true });
    render(<ArticleList />);
    act(() => useFeedStore.setState({ selectedArticle: list[3] }));
    copyArrives(list);
    scroller().scrollTop = 200;
    fireEvent.scroll(scroller());
    freshArrives(fresh(list, 8));
    expect(scroller().scrollTop).toBe(200);
  });

  it('la liste arrive déjà à jour (aucune relecture en vol) : rien n’est retenu, une liste changée ensuite ne recale rien', () => {
    const list = rows(100);
    useFeedStore.setState({ articles: [], loading: true });
    render(<ArticleList />);
    act(() => useFeedStore.setState({ selectedArticle: list[3] }));
    act(() => useFeedStore.setState({ articles: list, loading: false }));
    expect(scroller().scrollTop).toBe(0);
    act(() => useFeedStore.setState({ articles: fresh(list, 8) }));
    expect(scroller().scrollTop).toBe(0);
  });

  it('sans article ouvert, la vue laissée en haut montre toujours les nouveautés (REG-371)', () => {
    const list = rows(100);
    useFeedStore.setState({ articles: [], loading: true, revalidating: true });
    render(<ArticleList />);
    copyArrives(list);
    freshArrives(fresh(list, 8));
    expect(scroller().scrollTop).toBe(0);
  });

  it('l’article refermé avant la liste à jour : les nouveautés restent visibles en haut', () => {
    const list = rows(100);
    useFeedStore.setState({ articles: [], loading: true, revalidating: true });
    render(<ArticleList />);
    act(() => useFeedStore.setState({ selectedArticle: list[3] }));
    act(() => useFeedStore.setState({ selectedArticle: null }));
    copyArrives(list);
    freshArrives(fresh(list, 8));
    expect(scroller().scrollTop).toBe(0);
  });

  it('une autre vue ouverte avant l’arrivée : rien n’est retenu pour elle', () => {
    const list = rows(100);
    useFeedStore.setState({ articles: [], loading: true, revalidating: true });
    render(<ArticleList />);
    act(() => useFeedStore.setState({ selectedArticle: list[3] }));
    act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never }));
    copyArrives(list);
    freshArrives(fresh(list, 8));
    expect(scroller().scrollTop).toBe(0);
  });

  it('une vue retrouvée à sa position, la ligne visible là : la liste à jour la garde à sa place aussi', () => {
    const feedA = useFeedStore.getState().selectedFeed;
    const list = rows(100);
    useFeedStore.setState({ articles: list });
    render(<ArticleList />);
    scroller().scrollTop = 3000;
    fireEvent.scroll(scroller());
    act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never, articles: rows(100, 'b') }));
    act(() => useFeedStore.setState({ selectedFeed: feedA, articles: [], loading: true, revalidating: true }));
    act(() => useFeedStore.setState({ selectedArticle: list[33] }));
    copyArrives(list);
    expect(scroller().scrollTop).toBe(3000);
    freshArrives(fresh(list, 3));
    expect(scroller().scrollTop).toBe(3300);
    expect(rowTop('a33')).toBe(300);
  });
});

describe('l’article ouvert est signalé (aria-current)', () => {
  it('en liste', () => {
    const list = rows(10);
    useFeedStore.setState({ articles: list, selectedArticle: list[5] });
    const { container } = render(<ArticleList />);
    expect(container.querySelector('[data-article-id="a5"]')!.getAttribute('aria-current')).toBe('true');
    expect(container.querySelectorAll('[aria-current]')).toHaveLength(1);
  });

  it('en grille', () => {
    useUiStore.setState({ panelLayout: 'grid' } as never);
    const list = rows(10);
    useFeedStore.setState({ articles: list, selectedArticle: list[5] });
    const { container } = render(<ArticleList />);
    expect(container.querySelector('[data-article-id="a5"]')!.getAttribute('aria-current')).toBe('true');
    expect(container.querySelectorAll('[aria-current]')).toHaveLength(1);
  });
});

describe('la position de défilement appartient à la vue (L-09)', () => {
  it('un autre flux s’ouvre en haut, pas à la position du précédent', () => {
    useFeedStore.setState({ articles: rows(100) });
    render(<ArticleList />);
    scroller().scrollTop = 3000;
    fireEvent.scroll(scroller());
    act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never, articles: rows(100, 'b') }));
    expect(scroller().scrollTop).toBe(0);
  });

  it('revenir sur un flux retrouve sa position', () => {
    const feedA = useFeedStore.getState().selectedFeed;
    useFeedStore.setState({ articles: rows(100) });
    render(<ArticleList />);
    scroller().scrollTop = 3000;
    fireEvent.scroll(scroller());
    act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never, articles: rows(100, 'b') }));
    act(() => useFeedStore.setState({ selectedFeed: feedA, articles: rows(100) }));
    expect(scroller().scrollTop).toBe(3000);
  });

  it('une vue vide entre-temps ne fait pas perdre la position du flux', () => {
    // Flux sans non-lus, chargement en échec, recherche sans résultat : la
    // restauration n'a rien à faire, mais le retour sur A doit la refaire.
    const feedA = useFeedStore.getState().selectedFeed;
    useFeedStore.setState({ articles: rows(100) });
    render(<ArticleList />);
    scroller().scrollTop = 3000;
    fireEvent.scroll(scroller());
    act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'Vide' } as never, articles: [] }));
    // Le navigateur ramène une liste vide en haut.
    scroller().scrollTop = 0;
    fireEvent.scroll(scroller());
    act(() => useFeedStore.setState({ selectedFeed: feedA, articles: rows(100) }));
    expect(scroller().scrollTop).toBe(3000);
    // Et le défilement suivant écrit bien la position de A.
    scroller().scrollTop = 3100;
    fireEvent.scroll(scroller());
    act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never, articles: rows(100, 'b') }));
    act(() => useFeedStore.setState({ selectedFeed: feedA, articles: rows(100) }));
    expect(scroller().scrollTop).toBe(3100);
  });

  // Campagne 1.11.5-r2, anomalie 9 : la clé de position n'avait pas le serveur.
  // Revue de code r3 (R3C-5) : la garde « même vue vidée en chargement » n'était
  // tenue par aucun test depuis celle de la liste de l'ancien serveur. Elle sert
  // encore sur le même serveur : rouvrir la vue affichée sans copie en mémoire
  // (`selectView` pose `articles: []` et `loading`, par exemple après « Tout
  // lu » sous Non lus, qui jette la copie, ou une copie évincée du cache).
  describe('la même vue qui repart vide en chargement (R3C-5)', () => {
    /** Le navigateur ramène à 0 une liste qui n'a plus de contenu, et le dit par un `scroll`. */
    const emptyWhileLoading = () => {
      act(() => useFeedStore.setState({ articles: [], loading: true }));
      scroller().scrollTop = 0;
      fireEvent.scroll(scroller());
    };

    it('sa liste revenue, elle rouvre à sa position, pas en haut', () => {
      const list = rows(100);
      useFeedStore.setState({ articles: list });
      render(<ArticleList />);
      scroller().scrollTop = 1500;
      fireEvent.scroll(scroller());
      emptyWhileLoading();
      act(() => useFeedStore.setState({ articles: list, loading: false }));
      expect(scroller().scrollTop).toBe(1500);
    });

    it('revenue avec des nouveautés en tête : l’article du haut reprend sa place', () => {
      const list = rows(100);
      useFeedStore.setState({ articles: list });
      render(<ArticleList />);
      scroller().scrollTop = 1500;
      fireEvent.scroll(scroller());
      emptyWhileLoading();
      act(() => useFeedStore.setState({ articles: [...rows(2, 'n'), ...list], loading: false }));
      expect(scroller().scrollTop).toBe(1700);
    });

    it('laissée en haut, elle rouvre en haut et montre les nouveautés', () => {
      const list = rows(100);
      useFeedStore.setState({ articles: list });
      render(<ArticleList />);
      emptyWhileLoading();
      act(() => useFeedStore.setState({ articles: [...rows(2, 'n'), ...list], loading: false }));
      expect(scroller().scrollTop).toBe(0);
    });

    it('revenue vide : rien à restaurer, et le défilement suivant de sa liste écrit sa position', () => {
      const list = rows(100);
      useFeedStore.setState({ articles: list });
      render(<ArticleList />);
      scroller().scrollTop = 1500;
      fireEvent.scroll(scroller());
      emptyWhileLoading();
      act(() => useFeedStore.setState({ loading: false }));
      expect(scroller().scrollTop).toBe(0);
      act(() => useFeedStore.setState({ articles: list }));
      expect(scroller().scrollTop).toBe(1500);
    });
  });

  describe('un autre serveur FreshRSS', () => {
    const ALL = { id: 'user/-/state/com.google/reading-list', title: 'Tous' } as never;
    /** Le changement de serveur : la vue repart vide, puis la liste du serveur arrive. */
    const switchTo = (serverId: number, list: Article[]) => {
      act(() => {
        useAuthStore.setState({ activeServerId: serverId } as never);
        useFeedStore.setState({ articles: [], loading: true });
      });
      act(() => useFeedStore.setState({ articles: list, loading: false }));
    };
    beforeEach(() => { useAuthStore.setState({ activeServerId: 1 } as never); });
    afterEach(() => { useAuthStore.setState({ activeServerId: null } as never); });

    it('« Tous les flux » s’ouvre en haut, pas à la position de l’autre serveur', () => {
      useFeedStore.setState({ selectedFeed: ALL, articles: rows(100) });
      render(<ArticleList />);
      scroller().scrollTop = 3000;
      fireEvent.scroll(scroller());
      switchTo(2, rows(100, 'b'));
      expect(scroller().scrollTop).toBe(0);
    });

    it('revenir au premier serveur retrouve sa position', () => {
      useFeedStore.setState({ selectedFeed: ALL, articles: rows(100) });
      render(<ArticleList />);
      scroller().scrollTop = 3000;
      fireEvent.scroll(scroller());
      switchTo(2, rows(100, 'b'));
      switchTo(1, rows(100));
      expect(scroller().scrollTop).toBe(3000);
    });

    it('la tranche montée sur l’autre serveur ne suit pas', () => {
      useFeedStore.setState({ selectedFeed: ALL, articles: rows(300) });
      render(<ArticleList />);
      for (let i = 0; i < 3; i++) {
        scroller().scrollTop = contentHeight() - metrics.clientHeight;
        fireEvent.scroll(scroller());
      }
      expect(document.querySelectorAll('[data-article-id]').length).toBeGreaterThan(100);
      switchTo(2, rows(300, 'b'));
      expect(document.querySelectorAll('[data-article-id]').length).toBe(50);
    });

    it('le même flux sur le même serveur garde sa position (rien ne change sans changer de serveur)', () => {
      const feedA = useFeedStore.getState().selectedFeed;
      useFeedStore.setState({ articles: rows(100) });
      render(<ArticleList />);
      scroller().scrollTop = 2500;
      fireEvent.scroll(scroller());
      act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never, articles: rows(100, 'b') }));
      act(() => useFeedStore.setState({ selectedFeed: feedA, articles: rows(100) }));
      expect(scroller().scrollTop).toBe(2500);
    });
  });

  // Fermer une recherche rend la vue AVANT sa liste : les résultats restent à
  // l'écran le temps de la relecture. La position était rendue sur ces
  // résultats ; le navigateur gardait ensuite un résultat à sa place quand la
  // liste arrivait (ancrage du défilement), et l'on se retrouvait 40 articles
  // plus bas. Vu en tournant l'iPhone dans un article, mais la rotation ne
  // faisait que descendre la liste de quelques lignes.
  describe('fermer une recherche rend la place d’où elle a été lancée', () => {
    const full = rows(100);
    const hits = [0, 9, 18, 27, 36, 45, 54, 63, 72, 81, 90, 99].map((i) => full[i]);
    const search = (list: Article[] = hits) => {
      act(() => useFeedStore.setState({ searchQuery: 'nas', articles: list }));
    };
    /** `clearSearch` : la vue revient, les résultats restent, la relecture part. */
    const close = () => act(() => useFeedStore.setState({ searchQuery: '', revalidating: true }));
    const answer = (list: Article[] = full) => act(() => useFeedStore.setState({ articles: list, revalidating: false }));
    /** Un défilement qui n'est pas de l'app : l'ancrage du navigateur, ou le lecteur. */
    const moveTo = (top: number) => { scroller().scrollTop = top; fireEvent.scroll(scroller()); };
    const start = (top: number) => {
      useFeedStore.setState({ articles: full });
      render(<ArticleList />);
      moveTo(top);
    };

    it('l’ancrage du navigateur sur un résultat ne déplace pas la liste', () => {
      start(730);
      search();
      close();
      moveTo(4500);
      answer();
      expect(scroller().scrollTop).toBe(730);
    });

    it('autant de résultats que d’articles dans la liste : pareil', () => {
      start(730);
      search(rows(100, 'r'));
      close();
      moveTo(4500);
      answer();
      expect(scroller().scrollTop).toBe(730);
    });

    it('la place relevée pendant l’attente (résultats défilés) n’écrase pas celle de la vue', () => {
      const feedA = useFeedStore.getState().selectedFeed;
      start(730);
      search();
      close();
      moveTo(200);
      act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never, articles: rows(100, 'b') }));
      expect(scroller().scrollTop).toBe(0);
      act(() => useFeedStore.setState({ selectedFeed: feedA, articles: full }));
      expect(scroller().scrollTop).toBe(730);
    });

    it('deux nouveautés arrivées pendant la recherche : l’article du haut reprend sa place', () => {
      start(730);
      search();
      close();
      answer([...rows(2, 'n'), ...full]);
      expect(scroller().scrollTop).toBe(930);
    });

    it('recherche lancée d’en haut : la liste revient en haut', () => {
      start(0);
      search();
      moveTo(300);
      close();
      answer();
      expect(scroller().scrollTop).toBe(0);
    });

    it('les résultats s’ouvrent en haut, pas à la place de la vue ; une autre recherche aussi', () => {
      start(3000);
      search(rows(60, 'r'));
      expect(scroller().scrollTop).toBe(0);
      moveTo(1200);
      act(() => useFeedStore.setState({ searchQuery: 'lune', articles: rows(60, 'q') }));
      expect(scroller().scrollTop).toBe(0);
    });

    it('la requête posée avant ses résultats (résultats gardés en mémoire) : ils s’ouvrent en haut', () => {
      start(3000);
      act(() => useFeedStore.setState({ searchQuery: 'nas' }));
      act(() => useFeedStore.setState({ articles: rows(60, 'r') }));
      expect(scroller().scrollTop).toBe(0);
    });

    it('la liste remontée pendant la recherche (appareil tourné) : la fermer rend encore la place', () => {
      start(730);
      search();
      cleanup();
      render(<ArticleList />);
      close();
      moveTo(4500);
      answer();
      expect(scroller().scrollTop).toBe(730);
    });

    // Campagne 1.12.0-r5, relecture V, M1 : la liste prenait les résultats
    // encore affichés pour celle de la vue dès que quelque chose changeait
    // pendant l'attente.
    const turn = () => { cleanup(); render(<ArticleList />); };

    it('appareil tourné pendant la fermeture (liste remontée sur les résultats) : la place est rendue', () => {
      start(730);
      search();
      close();
      turn();
      expect(scroller().scrollTop).toBe(0);
      moveTo(4500);
      answer();
      expect(scroller().scrollTop).toBe(730);
    });

    it('tourné deux fois, et un résultat marqué lu entre les deux : pareil', () => {
      start(730);
      search();
      close();
      turn();
      act(() => useFeedStore.setState((s) => ({ articles: s.articles.map((a) => (a.id === hits[1].id ? { ...a, read: true } : a)) })));
      turn();
      moveTo(4500);
      answer();
      expect(scroller().scrollTop).toBe(730);
    });

    it.each([
      ['marqué lu', (list: Article[]) => list.map((a) => (a.id === hits[1].id ? { ...a, read: true } : a))],
      ['coché, sorti de la liste', (list: Article[]) => list.filter((a) => a.id !== hits[1].id)],
    ])('un résultat %s pendant l’attente ne fait pas passer les résultats pour la liste', (_what, change) => {
      start(730);
      search();
      close();
      act(() => useFeedStore.setState((s) => ({ articles: change(s.articles) })));
      moveTo(4500);
      answer();
      expect(scroller().scrollTop).toBe(730);
    });

    it('la recherche trouvait toute la liste : la liste relue est bien celle de la vue', () => {
      start(730);
      search([...full]);
      close();
      answer([...full]);
      expect(scroller().scrollTop).toBe(730);
      moveTo(1500);
      turn();
      expect(scroller().scrollTop).toBe(1500);
    });

    it('un autre flux ouvert depuis les résultats, sa liste gardée tout entière parmi eux : elle s’ouvre à sa place', () => {
      start(730);
      search();
      moveTo(300);
      act(() => useFeedStore.setState({ searchQuery: '', selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never, articles: hits.slice(0, 11), revalidating: true }));
      expect(scroller().scrollTop).toBe(0);
      moveTo(200);
      answer([...hits.slice(0, 11)]);
      expect(scroller().scrollTop).toBe(200);
    });

    it('le flux affiché rouvert depuis une recherche qui trouvait toute sa liste : sa place tout de suite, puis le lecteur garde la main', () => {
      start(2000);
      search(rows(100));
      moveTo(300);
      // La barre latérale : la recherche se ferme et la liste gardée la remplace d'un coup.
      act(() => useFeedStore.setState({ searchQuery: '', articles: rows(100), revalidating: true }));
      expect(scroller().scrollTop).toBe(2000);
      moveTo(600);
      answer(rows(100));
      expect(scroller().scrollTop).toBe(600);
    });

    it('tourné sans recherche : la place de la vue est rendue au montage, comme avant', () => {
      start(730);
      act(() => useFeedStore.setState({ revalidating: true }));
      turn();
      expect(scroller().scrollTop).toBe(730);
    });

    it('le défilement d’après s’enregistre de nouveau pour la vue', () => {
      const feedA = useFeedStore.getState().selectedFeed;
      start(730);
      search();
      close();
      answer();
      moveTo(1500);
      act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never, articles: rows(100, 'b') }));
      act(() => useFeedStore.setState({ selectedFeed: feedA, articles: full }));
      expect(scroller().scrollTop).toBe(1500);
    });
  });

  // La liste se remonte quand on tourne un téléphone (une colonne ↔ deux), et
  // la ligne de l'article ouvert y est amenée au montage. Le `scroll` de ce
  // déplacement part avant la première image, donc avant les effets différés :
  // personne ne l'écoutait encore, et la vue gardait la place de l'autre sens.
  it('la place prise au montage est retenue, son `scroll` partant avant la première image', () => {
    const feedA = useFeedStore.getState().selectedFeed;
    const list = rows(100);
    useFeedStore.setState({ articles: list, selectedArticle: list[20] });
    const FirstFrame = () => { useLayoutEffect(() => { fireEvent.scroll(scroller()); }, []); return <ArticleList />; };
    render(<FirstFrame />);
    expect(scroller().scrollTop).toBe(1300);
    act(() => useFeedStore.setState({ selectedFeed: { id: `feed/s${++view}`, title: 'G' } as never, articles: rows(100, 'b'), selectedArticle: null }));
    act(() => useFeedStore.setState({ selectedFeed: feedA, articles: list }));
    expect(scroller().scrollTop).toBe(1300);
  });

  it('la relecture finie en bas de la liste charge la suite, une seule fois', () => {
    const loadMore = vi.fn();
    useFeedStore.setState({ articles: rows(50), continuation: 'c', revalidating: true, loadMore } as never);
    render(<ArticleList />);
    // Position héritée ou ramenée en bas pendant la relecture, sans `scroll`
    // que le store aurait accepté.
    scroller().scrollTop = contentHeight() - metrics.clientHeight;
    act(() => useFeedStore.setState({ revalidating: false }));
    expect(loadMore).toHaveBeenCalledTimes(1);
    // Ni l'échec ni le retour de `loadingMore` ne la relancent.
    act(() => useFeedStore.setState({ loadingMore: true }));
    act(() => useFeedStore.setState({ loadingMore: false }));
    expect(loadMore).toHaveBeenCalledTimes(1);
  });

  // N-1 (campagne 1.9.0) : retour sur l'onglet pendant que la suite charge.
  // La relecture finit avec `loadMore` en vol : la vérification est refusée
  // (`loadingMore`). Puis `loadMore` jette sa page — la relecture a remplacé
  // la suite (REG-120) — et repose `loadingMore: false` sans rien relancer :
  // la liste restait bloquée en bas de sa première page.
  it('la relecture finie pendant le chargement de la suite vérifie le bas quand il se termine, une seule fois', () => {
    const loadMore = vi.fn();
    useFeedStore.setState({ articles: rows(50), continuation: 'c', revalidating: true, loadingMore: true, loadMore } as never);
    render(<ArticleList />);
    scroller().scrollTop = contentHeight() - metrics.clientHeight;
    act(() => useFeedStore.setState({ revalidating: false, continuation: 'c2' }));
    expect(loadMore).not.toHaveBeenCalled();
    // La page en vol est jetée : plus rien n'est en cours.
    act(() => useFeedStore.setState({ loadingMore: false }));
    expect(loadMore).toHaveBeenCalledTimes(1);
    // Pas d'emballement : un nouveau tour de `loadingMore` ne relance rien.
    act(() => useFeedStore.setState({ loadingMore: true }));
    act(() => useFeedStore.setState({ loadingMore: false }));
    expect(loadMore).toHaveBeenCalledTimes(1);
  });

  it('…et ne charge rien si la liste n’est plus en bas', () => {
    const loadMore = vi.fn();
    useFeedStore.setState({ articles: rows(50), continuation: 'c', revalidating: true, loadingMore: true, loadMore } as never);
    render(<ArticleList />);
    act(() => useFeedStore.setState({ revalidating: false, continuation: 'c2' }));
    act(() => useFeedStore.setState({ loadingMore: false }));
    expect(loadMore).not.toHaveBeenCalled();
  });

  // M-02 (second round 1.9.0) : le même retour d'onglet, de bout en bout,
  // avec le vrai store. `silentRefresh` (chemin du retour sur l'onglet et du
  // tirer-pour-rafraîchir) ne posait pas `revalidating` : la marque ci-dessus
  // n'était jamais armée, `loadMore` jetait sa page et rien ne la redemandait.
  it('retour sur l’onglet pendant le chargement de la suite : la page jetée est redemandée avec la nouvelle suite (M-02)', async () => {
    const raw = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => ({
      id: `${prefix}${i}`, title: `T${i}`, published: 1_700_000_000 - i,
      origin: { streamId: 'feed/1', title: 'F' }, categories: [], alternate: [{ href: `https://example.com/${prefix}${i}` }],
    }));
    let release!: (v: unknown) => void;
    const inFlight = new Promise((r) => { release = r; });
    const stream = vi.mocked(feedsApi.getStreamContents);
    stream.mockReset();
    stream.mockImplementationOnce(() => inFlight as never);
    useFeedStore.setState({ articles: rows(50), continuation: 'c', loadMore: realLoadMore } as never);
    render(<ArticleList />);
    scroller().scrollTop = contentHeight() - metrics.clientHeight;
    fireEvent.scroll(scroller());
    expect(useFeedStore.getState().loadingMore).toBe(true);
    // Retour sur l'onglet : la première page relue n'a rien en commun avec la
    // liste affichée, elle la remplace avec sa propre suite.
    stream.mockResolvedValueOnce({ items: raw(50, 'n'), continuation: 'c-new' } as never);
    stream.mockResolvedValue({ items: [], continuation: null } as never);
    await act(async () => { await useFeedStore.getState().silentRefresh(); });
    expect(useFeedStore.getState().continuation).toBe('c-new');
    // La page de l'ancienne suite arrive : jetée (REG-120)…
    await act(async () => { release({ items: raw(50, 'o'), continuation: 'c-older' }); await new Promise((r) => setTimeout(r, 0)); });
    // … et redemandée avec la suite de la nouvelle première page.
    expect(stream.mock.calls.map((c) => c[2])).toEqual(['c', null, 'c-new']);
  });

  it('la relecture finie loin du bas ne charge rien', () => {
    const loadMore = vi.fn();
    useFeedStore.setState({ articles: rows(50), continuation: 'c', revalidating: true, loadMore } as never);
    render(<ArticleList />);
    act(() => useFeedStore.setState({ revalidating: false }));
    expect(loadMore).not.toHaveBeenCalled();
  });
});

describe('liste → grille garde l’article en haut, pas le décalage en pixels', () => {
  it('l’article 47 reste celui du haut', () => {
    useFeedStore.setState({ articles: rows(100) });
    render(<ArticleList />);
    scroller().scrollTop = 4750;
    fireEvent.scroll(scroller());
    act(() => useUiStore.setState({ panelLayout: 'grid' } as never));
    // Carte 47 : rangée 15 de la grille (1 500 px), toujours 50 px au-dessus du bord.
    expect(scroller().scrollTop).toBe(1550);
  });

  it('et dans l’autre sens', () => {
    useUiStore.setState({ panelLayout: 'grid' } as never);
    useFeedStore.setState({ articles: rows(100) });
    render(<ArticleList />);
    scroller().scrollTop = 1550;
    fireEvent.scroll(scroller());
    act(() => useUiStore.setState({ panelLayout: '3' } as never));
    expect(scroller().scrollTop).toBe(4550);
  });
});

// Campagne 1.12.0-r5, A9 iOS et A5 Android : changer la densité ne gardait que
// les pixels, et l'on se retrouvait des dizaines d'articles plus loin.
describe('changer la densité garde l’article en haut', () => {
  const heights: Record<string, number> = { preview: 120, simple: 80, compact: 40 };
  /** Les hauteurs changent avec les lignes rendues, pas avec le réglage : le store parle avant. */
  function Heights() {
    const mode = useUiStore((s) => s.viewMode);
    useLayoutEffect(() => { metrics.rowHeight = heights[mode]; }, [mode]);
    return null;
  }
  const density = (mode: string) => act(() => useUiStore.getState().setViewMode(mode));
  const open = (mode: string, top: number) => {
    useUiStore.setState({ viewMode: mode } as never);
    useFeedStore.setState({ articles: rows(100) });
    render(<><Heights /><ArticleList /></>);
    scroller().scrollTop = top;
    fireEvent.scroll(scroller());
  };
  const topRow = () => [...document.querySelectorAll<HTMLElement>('[data-article-id]')].find((r) => r.getBoundingClientRect().bottom > 0)!.dataset.articleId;

  it.each([['preview', 'compact'], ['compact', 'preview'], ['preview', 'simple'], ['simple', 'compact']])('%s → %s', (from, to) => {
    open(from, 40 * heights[from] + 20);
    expect(topRow()).toBe('a40');
    density(to);
    expect(topRow()).toBe('a40');
    expect(scroller().scrollTop).toBe(40 * heights[to] + 20);
  });

  it('une ligne presque sortie, plus haute que la nouvelle : elle reste la première, entière', () => {
    open('preview', 40 * 120 + 100);
    density('compact');
    expect(topRow()).toBe('a40');
    expect(scroller().scrollTop).toBe(1600);
  });

  // Mesuré dans Chromium : la ligne recouverte par la bande de date servait de
  // repère, et celle qu'on lisait descendait d'une hauteur de ligne.
  it('avec les bandes de date : la première ligne visible sous la bande', () => {
    const real = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.classList.contains('date-separator') ? 28 : 0; } });
    try {
      useUiStore.setState({ showDateSeparators: true } as never);
      // a40 : 2 px dépassent du haut, sous la bande ; a41 est la première qu'on lit.
      open('compact', 41 * 40 - 2);
      density('preview');
      const top = document.querySelector('[data-article-id="a41"]')!.getBoundingClientRect().top;
      expect(top).toBe(2);
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', real);
    }
  });

  it('tout en haut, la liste reste en haut', () => {
    open('preview', 0);
    density('compact');
    expect(scroller().scrollTop).toBe(0);
  });

  it('la place suit : la vue quittée puis rouverte dans la nouvelle densité', () => {
    open('preview', 40 * 120 + 20);
    const feed = useFeedStore.getState().selectedFeed;
    density('compact');
    fireEvent.scroll(scroller());
    act(() => useFeedStore.setState({ selectedFeed: { id: 'feed/ailleurs', title: 'G' } as never, articles: rows(100, 'b') }));
    act(() => useFeedStore.setState({ selectedFeed: feed, articles: rows(100) }));
    expect(topRow()).toBe('a40');
  });

  it('plus bas que la première tranche montée', () => {
    useFeedStore.setState({ articles: rows(200) });
    render(<><Heights /><ArticleList /></>);
    act(() => useFeedStore.setState({ selectedArticle: rows(200)[150] }));
    const top = topRow();
    density('compact');
    expect(topRow()).toBe(top);
  }, 30_000);

  // Sans l'aide du navigateur (WebKit) : la relecture attendue tenait l'ancienne place.
  it.each([[40 * 120 + 20, 'a40', 45 * 40 + 20], [0, 'n0', 0]])('pendant une relecture (vue rouverte à %i px), cinq nouveautés arrivent : %s en haut', (top, first, after) => {
    open('preview', top);
    const feed = useFeedStore.getState().selectedFeed;
    act(() => useFeedStore.setState({ selectedFeed: { id: 'feed/ailleurs', title: 'G' } as never, articles: rows(100, 'b') }));
    act(() => useFeedStore.setState({ selectedFeed: feed, articles: rows(100), revalidating: true }));
    density('compact');
    fireEvent.scroll(scroller());
    act(() => useFeedStore.setState({ articles: [...rows(5, 'n'), ...rows(100)], revalidating: false }));
    expect(topRow()).toBe(first);
    expect(scroller().scrollTop).toBe(after);
  });

  it('un autre réglage d’affichage ne fait rien bouger', () => {
    open('preview', 1000);
    act(() => useUiStore.setState({ showSourceInAll: !useUiStore.getState().showSourceInAll } as never));
    expect(scroller().scrollTop).toBe(1000);
  });
});
