// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}), listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  clearOfflineViews: vi.fn(async () => {}), queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
}));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));

import ArticleList from './ArticleList';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { MARK_READ_DELAY_MS } from '../../lib/markReadOnScroll';

/*
 * « Marquer lu au défilement » (campagne 1.11.5, anomalies 3 et 4) : un article
 * n'est marqué que s'il a été vu à l'écran puis dépassé en défilant, dans la
 * liste et la disposition affichées. Changer de vue, d'ordre, de tri ou de
 * disposition ne marque jamais rien, et le marquage marche aussitôt après.
 */
const rows = (prefix: string, n: number, from = 0): Article[] => Array.from({ length: n }, (_, i) => ({
  id: `${prefix}${from + i}`, title: `Article ${prefix}${from + i}`, summary: 'S', source: 'Src', sourceId: 'feed/1', content: '', author: '',
  url: `https://example.com/${prefix}${from + i}`, published: 1_700_000_000_000 - (from + i) * 1000, read: false, starred: false, labels: [], tags: [],
}));
const VIEW = 800;
/** Le haut de la liste, sous la barre d'outils : jamais 0 dans l'application. */
const TOP = 100;
/** Hauteur forcée des lignes, sans rien changer aux réglages (liste élargie sur tablette). */
let forcedHeight: number | null = null;
const rowHeight = () => forcedHeight ?? (useUiStore.getState().viewMode === 'compact' ? 50 : 100);
/** Les `ResizeObserver` créés : la taille de la liste change quand on les appelle. */
let resizeCallbacks: ResizeObserverCallback[] = [];
const resizeList = () => { for (const cb of resizeCallbacks) cb([], {} as ResizeObserver); };
const scroller = () => document.querySelector<HTMLElement>('[data-article-scroll]')!;
const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: bottom > top ? 300 : 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
const realRect = Element.prototype.getBoundingClientRect;
const { toggleRead, loadMore } = useFeedStore.getState();
let view = 0;

/**
 * Observateur simulé, au plus près d'un navigateur : il suit ce qu'on lui fait
 * observer (`observe`, `unobserve`, `disconnect`) et, à la demande, rapporte
 * l'état de chacune de ces lignes. Une ligne retirée du DOM est rapportée comme
 * le fait Chromium : rectangle nul, non visible.
 */
class FakeObserver {
  static all: FakeObserver[] = [];
  targets = new Set<Element>();
  live = true;
  constructor(public cb: IntersectionObserverCallback) { FakeObserver.all.push(this); }
  observe(n: Element) { this.targets.add(n); }
  unobserve(n: Element) { this.targets.delete(n); }
  disconnect() { this.live = false; this.targets.clear(); }
  takeRecords() { return []; }
}
const report = () => {
  for (const o of FakeObserver.all.filter((x) => x.live && x.targets.size)) {
    o.cb([...o.targets].map((target) => {
      const r = target.getBoundingClientRect();
      const isIntersecting = target.isConnected && r.bottom > TOP && r.top < TOP + VIEW;
      return { target, isIntersecting, boundingClientRect: r, rootBounds: box(TOP, TOP + VIEW) } as unknown as IntersectionObserverEntry;
    }), o as unknown as IntersectionObserver);
  }
};
const observed = () => new Set(FakeObserver.all.filter((o) => o.live).flatMap((o) => [...o.targets].map((t) => (t as HTMLElement).dataset.articleId)));

let marked: ReturnType<typeof vi.fn>;
const markedIds = () => marked.mock.calls.map(([a]) => (a as Article).id).sort();
/** L'observateur rapporte, puis la seconde de grâce s'écoule. */
const settle = async () => {
  await act(async () => { await Promise.resolve(); });
  act(() => report());
  act(() => { vi.advanceTimersByTime(MARK_READ_DELAY_MS + 50); });
};
const scrollTo = async (top: number) => {
  await act(async () => {
    scroller().scrollTop = top;
    fireEvent.scroll(scroller());
  });
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  FakeObserver.all = [];
  forcedHeight = null;
  resizeCallbacks = [];
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: ResizeObserverCallback) { resizeCallbacks.push(cb); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => document.querySelectorAll('[data-article-id]').length * rowHeight() });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => VIEW });
  Element.prototype.scrollTo = vi.fn() as never;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.hasAttribute('data-article-scroll')) return box(TOP, TOP + VIEW);
    if (this.hasAttribute('data-article-id')) {
      if (!this.isConnected) return box(0, 0);
      const top = TOP + [...document.querySelectorAll('[data-article-id]')].indexOf(this) * rowHeight() - (scroller()?.scrollTop ?? 0);
      return box(top, top + rowHeight());
    }
    return box(0, 0);
  };
  localStorage.clear();
  // Comme `toggleRead` : l'article passe lu, et n'est plus jamais reprogrammé.
  marked = vi.fn(async (a: Article) => {
    useFeedStore.setState((s) => ({ articles: s.articles.map((x) => (x.id === a.id ? { ...x, read: true } : x)) }));
  });
  useUiStore.setState({
    panelLayout: '3', viewMode: 'preview', layoutMode: 'desktop', showDateSeparators: false, gridDateSeparators: false,
    articleOrder: 'newest', articleSort: 'received', feedSettings: {}, showNewArticlesPill: false, markReadOnScroll: true,
  } as never);
  useFeedStore.setState({
    articles: rows('a', 30), selectedArticle: null, selectedFeed: { id: `feed/m${++view}`, title: 'A' } as never, filter: 'unread',
    continuation: null, loading: false, loadingMore: false, revalidating: false, searchQuery: '', searchResults: [], listFailed: false,
    randomView: false, newInView: 0, loadMore: vi.fn(async () => {}), toggleRead: marked,
  } as never);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Element.prototype.getBoundingClientRect = realRect;
  useFeedStore.setState({ toggleRead, loadMore });
});

describe('Marquer lu au défilement — après un changement de vue (anomalie 3)', () => {
  it('une autre vue du même nombre d’articles : les lignes dépassées sont marquées', async () => {
    render(<ArticleList />);
    await settle();
    // Une autre vue, d'autres articles, le même nombre de lignes (50 → 50, 7 → 7).
    await act(async () => {
      useFeedStore.setState({ selectedFeed: { id: `feed/m${++view}`, title: 'B' } as never, articles: rows('b', 30) });
    });
    await settle();
    await scrollTo(300);
    expect(markedIds()).toEqual(['b0', 'b1', 'b2']);
  });

  it('même articles en tête (Non lus → Tous du même flux) : le marquage reprend', async () => {
    render(<ArticleList />);
    await settle();
    await act(async () => { useFeedStore.setState({ filter: 'all' }); });
    await settle();
    await scrollTo(300);
    expect(markedIds()).toEqual(['a0', 'a1', 'a2']);
  });

  it('la page suivante (défilement infini) : ses lignes sont observées et marquées', async () => {
    render(<ArticleList />);
    await settle();
    await scrollTo(2200);
    marked.mockClear();
    await act(async () => { useFeedStore.setState({ articles: [...useFeedStore.getState().articles, ...rows('a', 20, 30)] }); });
    await settle();
    expect(observed().has('a45')).toBe(true);
    await scrollTo(2600); // a30…a33, nouvelles, passent à l'écran
    await scrollTo(3400);
    expect(markedIds()).toEqual(['a22', 'a23', 'a24', 'a25', 'a26', 'a27', 'a28', 'a29', 'a30', 'a31', 'a32', 'a33'].sort());
  });

  it('les lignes montées plus tard (tranche agrandie) sont observées aussi', async () => {
    useFeedStore.setState({ articles: rows('a', 120) });
    render(<ArticleList />);
    await settle();
    expect(observed().has('a60')).toBe(false); // au-delà de la tranche, pas encore montée
    await scrollTo(4300); // en bas de la tranche : elle s'agrandit
    expect(observed().has('a60')).toBe(true);
  });

  it('remonter la liste ne marque rien', async () => {
    render(<ArticleList />);
    await act(async () => { scroller().scrollTop = 1000; fireEvent.scroll(scroller()); });
    await settle();
    marked.mockClear();
    await scrollTo(0);
    expect(marked).not.toHaveBeenCalled();
  });
});

describe('Marquer lu au défilement — rien ne se marque sans défilement (anomalie 4)', () => {
  it('passer en grille ne marque pas les lignes qui étaient à l’écran', async () => {
    render(<ArticleList />);
    await settle(); // les huit premières lignes ont été vues
    await act(async () => { useUiStore.setState({ panelLayout: 'grid' }); });
    await settle();
    expect(marked).not.toHaveBeenCalled();
    expect(document.querySelector('.article-card')).not.toBeNull();
  });

  it('…et dans la grille, les cartes dépassées en défilant sont marquées', async () => {
    render(<ArticleList />);
    await settle();
    await act(async () => { useUiStore.setState({ panelLayout: 'grid' }); });
    await settle();
    await scrollTo(300);
    expect(markedIds()).toEqual(['a0', 'a1', 'a2']);
  });

  it('revenir de la grille à la liste ne marque rien non plus', async () => {
    useUiStore.setState({ panelLayout: 'grid' } as never);
    render(<ArticleList />);
    await settle();
    await act(async () => { useUiStore.setState({ panelLayout: '3' }); });
    await settle();
    expect(marked).not.toHaveBeenCalled();
  });

  it('changer l’ordre ne marque pas les lignes vues dans l’autre ordre (V7)', async () => {
    render(<ArticleList />);
    await settle();
    await scrollTo(2200); // a22…a29 à l'écran, vues
    marked.mockClear();
    // « Plus anciens d'abord » : les mêmes articles, dans l'autre sens.
    await act(async () => {
      useUiStore.setState({ articleOrder: 'oldest' });
      useFeedStore.setState({ articles: rows('a', 30).reverse() });
    });
    await settle();
    expect(marked).not.toHaveBeenCalled();
  });

  it('passer en densité compacte ne marque pas les lignes remontées au-dessus', async () => {
    render(<ArticleList />);
    await act(async () => { scroller().scrollTop = 500; fireEvent.scroll(scroller()); });
    await settle(); // a5…a12 vues
    marked.mockClear();
    await act(async () => { useUiStore.setState({ viewMode: 'compact' }); });
    await settle(); // à 50 px la ligne, a5…a9 passent au-dessus sans défilement
    expect(marked).not.toHaveBeenCalled();
  });
});

describe('Position de défilement : chaque ordre a la sienne (anomalie 12, C6)', () => {
  it('changer l’ordre ouvre la nouvelle liste en haut, et revenir retrouve l’ancienne position', async () => {
    render(<ArticleList />);
    await act(async () => { scroller().scrollTop = 700; fireEvent.scroll(scroller()); });
    await act(async () => {
      useUiStore.setState({ articleOrder: 'oldest' });
      useFeedStore.setState({ articles: rows('a', 30).reverse() });
    });
    expect(scroller().scrollTop).toBe(0);
    await act(async () => {
      useUiStore.setState({ articleOrder: 'newest' });
      useFeedStore.setState({ articles: rows('a', 30) });
    });
    expect(scroller().scrollTop).toBe(700);
  });

  it('changer le tri (publication) ouvre aussi la liste en haut', async () => {
    render(<ArticleList />);
    await act(async () => { scroller().scrollTop = 700; fireEvent.scroll(scroller()); });
    await act(async () => {
      useUiStore.setState({ articleSort: 'published' });
      useFeedStore.setState({ articles: rows('p', 30) });
    });
    expect(scroller().scrollTop).toBe(0);
  });
});

/*
 * Relecture du lot (campagne 1.11.5) : une ligne n'est marquée que si la liste
 * a DÉFILÉ assez, depuis qu'elle a été vue, pour la faire sortir par le haut.
 * Une liste remplacée, réordonnée ou élargie fait remonter des lignes sans
 * aucun défilement : rien ne doit être marqué.
 */
describe('Marquer lu au défilement — des lignes qui remontent sans défilement', () => {
  it('changer l’ordre, puis recevoir la liste au rendu suivant, ne marque rien (V7 en deux temps)', async () => {
    render(<ArticleList />);
    await settle();
    // L'autre ordre a déjà été visité et défilé : sa position est gardée.
    await act(async () => {
      useUiStore.setState({ articleOrder: 'oldest' });
      useFeedStore.setState({ articles: rows('a', 30).reverse() });
    });
    await settle();
    await scrollTo(1500);
    await act(async () => {
      useUiStore.setState({ articleOrder: 'newest' });
      useFeedStore.setState({ articles: rows('a', 30) });
    });
    await settle();
    marked.mockClear();
    // Préférences, menu du flux, synchro : l'ordre change d'abord (la liste en
    // cache de l'ancien ordre reste à l'écran, à la position du nouveau)…
    await act(async () => { useUiStore.setState({ articleOrder: 'oldest' }); });
    await settle();
    // …puis la liste du nouvel ordre arrive, au même `scrollTop`.
    await act(async () => { useFeedStore.setState({ articles: rows('a', 30).reverse() }); });
    await settle();
    expect(marked).not.toHaveBeenCalled();
  });

  it('Non lus relue : les lignes lues disparaissent en haut, tout remonte, rien n’est marqué', async () => {
    render(<ArticleList />);
    await settle();
    await scrollTo(1000); // a10…a17 à l'écran
    marked.mockClear();
    // La relecture rend la vue sans les dix premières, lues entre-temps.
    await act(async () => { useFeedStore.setState((st) => ({ articles: [...st.articles.slice(10), ...rows('a', 10, 30)] })); });
    await settle();
    expect(marked).not.toHaveBeenCalled();
  });

  it('…et après ce saut, les lignes dépassées en défilant sont bien marquées', async () => {
    render(<ArticleList />);
    await settle();
    await scrollTo(1000);
    marked.mockClear();
    // Cinq lignes partent en haut : a15…a17 remontent de 500 px et restent à l'écran.
    await act(async () => { useFeedStore.setState((st) => ({ articles: [...st.articles.slice(5), ...rows('a', 5, 30)] })); });
    await settle();
    expect(markedIds()).toEqual([]);
    await scrollTo(1250);
    expect(markedIds()).toEqual(['a15', 'a16']);
  });

  it('la liste s’élargit (tablette, lecteur refermé) : les lignes raccourcissent et remontent, rien n’est marqué', async () => {
    render(<ArticleList />);
    await settle();
    await scrollTo(300); // a3…a10 à l'écran
    marked.mockClear();
    forcedHeight = 50;
    act(() => resizeList());
    await settle();
    expect(marked).not.toHaveBeenCalled();
  });

  it('…et ensuite, défiler marque ce qui est dépassé', async () => {
    render(<ArticleList />);
    await settle();
    await scrollTo(300);
    marked.mockClear();
    forcedHeight = 50;
    act(() => resizeList());
    await settle(); // a6…a21 à l'écran, à 50 px
    await scrollTo(450);
    expect(markedIds()).toEqual(['a6', 'a7', 'a8']);
  });

  it('défiler d’un rien puis voir la liste sauter ne marque pas ce que le saut a fait passer', async () => {
    render(<ArticleList />);
    await settle();
    await scrollTo(1000);
    await scrollTo(1010);
    marked.mockClear();
    await act(async () => { useFeedStore.setState((st) => ({ articles: [...st.articles.slice(10), ...rows('a', 10, 30)] })); });
    await settle();
    expect(marked).not.toHaveBeenCalled();
  });

  it('↓ au clavier fait défiler la liste : les lignes dépassées sont marquées', async () => {
    render(<ArticleList />);
    await settle();
    // La sélection au clavier pose `scrollTop` sur la liste, sans événement de l'utilisateur.
    await act(async () => { useFeedStore.setState({ selectedArticle: useFeedStore.getState().articles[10] }); });
    await settle();
    expect(scroller().scrollTop).toBeGreaterThan(0);
    expect(markedIds()).toEqual(['a0', 'a1', 'a2']);
  });
});

// Campagne 1.11.5-r2, cinquième tour, N7 : la ligne d'un article ouvert avant
// l'arrivée de sa liste (lien d'article) est amenée quand la liste arrive. Ce
// saut n'est pas un défilement du lecteur : rien au-dessus n'avait été vu.
describe('Marquer lu au défilement — un article ouvert avant l’arrivée de sa liste (N7)', () => {
  it('la ligne amenée à l’arrivée ne marque rien de ce qui est au-dessus', async () => {
    const list = useFeedStore.getState().articles;
    useFeedStore.setState({ articles: [], loading: true });
    render(<ArticleList />);
    await settle();
    await act(async () => { useFeedStore.setState({ selectedArticle: list[20] }); });
    await act(async () => { useFeedStore.setState({ articles: list, loading: false }); });
    await settle();
    expect(scroller().scrollTop).toBe(1300);
    expect(marked).not.toHaveBeenCalled();
  });

  it('…et ensuite, défiler marque ce qui est dépassé, rien de plus', async () => {
    const list = useFeedStore.getState().articles;
    useFeedStore.setState({ articles: [], loading: true });
    render(<ArticleList />);
    await settle();
    await act(async () => { useFeedStore.setState({ selectedArticle: list[20] }); });
    await act(async () => { useFeedStore.setState({ articles: list, loading: false }); });
    await settle();
    await scrollTo(1800);
    expect(markedIds()).toEqual(['a13', 'a14', 'a15', 'a16', 'a17']);
  });
});

// Relecture N7 m1 : la liste à jour remplace la copie du serveur avec des
// nouveautés en haut ; la ligne montrée est gardée à sa place par un saut, qui
// n'est pas un défilement du lecteur.
describe('Marquer lu au défilement — la ligne montrée gardée à sa place par la liste à jour (N7, relecture m1)', () => {
  it('trois nouveautés en haut après la ligne montrée : rien n’est marqué, puis défiler marque ce qui est dépassé', async () => {
    const list = useFeedStore.getState().articles;
    useFeedStore.setState({ articles: [], loading: true, revalidating: true });
    render(<ArticleList />);
    await settle();
    await act(async () => { useFeedStore.setState({ selectedArticle: list[20] }); });
    await act(async () => { useFeedStore.setState({ articles: list, loading: false }); });
    await settle();
    expect(scroller().scrollTop).toBe(1300);
    await act(async () => { useFeedStore.setState({ articles: [...rows('n', 3), ...list], revalidating: false }); });
    await settle();
    expect(scroller().scrollTop).toBe(1600);
    expect(marked).not.toHaveBeenCalled();
    await scrollTo(2100);
    expect(markedIds()).toEqual(['a13', 'a14', 'a15', 'a16', 'a17']);
  });
});

// Relecture J (campagne 1.11.5-r3), M1 : la ligne de l'article ouvert par son
// adresse, déjà visible en haut, est gardée à sa place par la liste à jour.
describe('Marquer lu au défilement — la ligne déjà visible gardée à sa place par la liste à jour (relecture J, M1)', () => {
  it('huit nouveautés en haut : rien n’est marqué par le saut, puis défiler marque ce qui est dépassé', async () => {
    const list = useFeedStore.getState().articles;
    useFeedStore.setState({ articles: [], loading: true, revalidating: true });
    render(<ArticleList />);
    await settle();
    await act(async () => { useFeedStore.setState({ selectedArticle: list[3] }); });
    await act(async () => { useFeedStore.setState({ articles: list, loading: false }); });
    await settle();
    expect(scroller().scrollTop).toBe(0);
    await act(async () => { useFeedStore.setState({ articles: [...rows('n', 8), ...list], revalidating: false }); });
    await settle();
    expect(scroller().scrollTop).toBe(800);
    expect(marked).not.toHaveBeenCalled();
    await scrollTo(1300);
    expect(markedIds()).toEqual(['a0', 'a1', 'a2', 'a3', 'a4']);
  });
});
