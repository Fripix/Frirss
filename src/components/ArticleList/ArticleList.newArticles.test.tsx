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
 * Issue #44 : « plus anciens d'abord », le clic sur « ↑ N nouveaux articles »
 * remontait en haut, où rien n'est nouveau.
 */
const rows = (n: number, from = 0): Article[] => Array.from({ length: n }, (_, i) => ({
  id: `a${from + i}`, title: `Article ${from + i}`, summary: 'S', source: 'Src', sourceId: 'feed/1', content: '', author: '',
  url: `https://example.com/${from + i}`, published: 1_700_000_000_000 + (from + i) * 1000, read: false, starred: false, labels: [], tags: [],
}));
const ROW = 100;
const VIEW = 800;
const scroller = () => document.querySelector<HTMLElement>('[data-article-scroll]')!;
const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
const realRect = Element.prototype.getBoundingClientRect;
const { loadNewArticles, dismissNewArticles, appendNewArticles, loadMore, toggleRead } = useFeedStore.getState();
let view = 0;
let calls: { load: ReturnType<typeof vi.fn>; append: ReturnType<typeof vi.fn> };
const scrollTo = vi.fn();

/** Observateur simulé : il rapporte l'état de toutes les lignes à la demande. */
let observers: { cb: IntersectionObserverCallback; nodes: Element[] }[] = [];
const report = () => {
  const last = observers.at(-1)!;
  last.cb(last.nodes.map((target) => {
    const r = target.getBoundingClientRect();
    return { target, isIntersecting: r.bottom > 0 && r.top < VIEW, boundingClientRect: r, rootBounds: box(0, VIEW) } as unknown as IntersectionObserverEntry;
  }), {} as IntersectionObserver);
};

beforeEach(() => {
  observers = [];
  scrollTo.mockClear();
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => document.querySelectorAll('[data-article-id]').length * ROW });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => VIEW });
  Element.prototype.scrollTo = scrollTo as never;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.hasAttribute('data-article-scroll')) return box(0, VIEW);
    if (this.hasAttribute('data-article-id')) {
      const top = [...document.querySelectorAll('[data-article-id]')].indexOf(this) * ROW - (scroller()?.scrollTop ?? 0);
      return box(top, top + ROW);
    }
    return box(0, 0);
  };
  localStorage.clear();
  calls = {
    load: vi.fn(async () => {}),
    append: vi.fn(async () => {
      const { articles } = useFeedStore.getState();
      useFeedStore.setState({ articles: [...articles, ...rows(20, articles.length)], newInView: 0 });
      return `a${articles.length}`;
    }),
  };
  useUiStore.setState({
    panelLayout: '3', viewMode: 'preview', layoutMode: 'desktop', showDateSeparators: false, articleOrder: 'oldest',
    articleSort: 'received', feedSettings: {}, showNewArticlesPill: true, markReadOnScroll: false,
  } as never);
  useFeedStore.setState({
    articles: rows(30), selectedArticle: null, selectedFeed: { id: `feed/w${++view}`, title: 'F' } as never, filter: 'unread',
    continuation: null, loading: false, loadingMore: false, revalidating: false, searchQuery: '', searchResults: [], listFailed: false,
    randomView: false, newInView: 9, loadNewArticles: calls.load, appendNewArticles: calls.append, loadMore: vi.fn(async () => {}),
  } as never);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Element.prototype.getBoundingClientRect = realRect;
  useFeedStore.setState({ loadNewArticles, dismissNewArticles, appendNewArticles, loadMore, toggleRead });
});
/** La flèche est `aria-hidden` : elle se lit dans le texte, pas dans le nom accessible. */
const banner = () => document.querySelector<HTMLElement>('.new-articles-banner__load')!;
const click = async (text: RegExp) => {
  expect(banner().textContent).toMatch(text);
  await act(async () => { fireEvent.click(banner()); });
};

describe('bandeau « nouveaux articles » selon le sens de lecture (issue #44)', () => {
  it('liste finie, plus anciens d’abord : les nouveaux s’ajoutent et la liste descend au premier', async () => {
    render(<ArticleList />);
    await click(/↓.*refresh\.newArticles$/);
    expect(calls.append).toHaveBeenCalledTimes(1);
    expect(calls.load).not.toHaveBeenCalled();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(scroller().scrollTop).toBe(3000); // la ligne 30, première nouvelle, en haut
    expect(document.activeElement).toBe(scroller());
  });

  it('…même quand la liste est plus longue que la tranche montée', async () => {
    useFeedStore.setState({ articles: rows(250) });
    render(<ArticleList />);
    await click(/↓/);
    expect(scroller().scrollTop).toBe(25_000);
  });

  it('liste pas encore chargée jusqu’au bout : le bandeau le dit, le clic le ferme sans bouger', async () => {
    useFeedStore.setState({ continuation: 'c1' });
    render(<ArticleList />);
    scroller().scrollTop = 400;
    await click(/↓.*refresh\.newArticlesAtEnd/);
    expect(useFeedStore.getState().newInView).toBe(0);
    expect(calls.append).not.toHaveBeenCalled();
    expect(calls.load).not.toHaveBeenCalled();
    expect(scroller().scrollTop).toBe(400);
  });

  it('plus récents d’abord : rien ne change, la liste se recharge et remonte', async () => {
    useUiStore.setState({ articleOrder: 'newest' } as never);
    render(<ArticleList />);
    await click(/↑.*refresh\.newArticles$/);
    expect(calls.load).toHaveBeenCalledTimes(1);
    expect(calls.append).not.toHaveBeenCalled();
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
  });

  it('suit l’ordre propre au flux, pas seulement l’ordre global', () => {
    useUiStore.setState({ articleOrder: 'newest' } as never);
    useUiStore.getState().setFeedArticleOrder(`feed/w${view}`, 'oldest');
    render(<ArticleList />);
    expect(banner().textContent).toContain('↓');
  });

  it('descendre ainsi ne marque rien comme lu, même avec « Marquer lu au défilement »', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('IntersectionObserver', class {
      nodes: Element[] = [];
      constructor(public cb: IntersectionObserverCallback) { observers.push(this); }
      observe(n: Element) { this.nodes.push(n); }
      unobserve() {}
      disconnect() { this.nodes = []; }
    });
    const marked = vi.fn(async () => {});
    useFeedStore.setState({ toggleRead: marked } as never);
    useUiStore.setState({ markReadOnScroll: true } as never);
    render(<ArticleList />);
    act(() => report()); // les huit premières lignes ont été vues
    await click(/↓/);
    act(() => report());
    act(() => { vi.advanceTimersByTime(MARK_READ_DELAY_MS + 50); });
    expect(marked).not.toHaveBeenCalled();
  });
});

/*
 * Campagne 1.11.5-r3, anomalie 6 (= r2 #5) : dans Safari (WebKit), le clic sur
 * « ↑ N nouveaux articles » laissait la liste vers 1 000 px. Tracé au banc : le
 * défilement doux part de 900, la liste relue arrive avec les nouveautés en
 * tête, le moteur garde la ligne vue à sa place (+3 lignes), et WebKit
 * abandonne alors le défilement doux (613 → 994 px, aucune écriture de l'app).
 * Ici, `scrollTo` ne fait rien : c'est le défilement abandonné.
 */
describe('bandeau « ↑ nouveaux articles » : la liste finit en haut même si le défilement doux est abandonné (r3 #6)', () => {
  const fresh = () => [...rows(3, 100), ...rows(30)];
  beforeEach(() => {
    useUiStore.setState({ articleOrder: 'newest' } as never);
    calls.load.mockImplementation(async () => { useFeedStore.setState({ newInView: 0, revalidating: true }); });
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const clickAt = async (top: number) => {
    render(<ArticleList />);
    scroller().scrollTop = top;
    fireEvent.scroll(scroller());
    await click(/↑/);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    // Le moteur a gardé la ligne vue à sa place, et le défilement doux s'est arrêté.
    scroller().scrollTop = top + 300;
  };
  const arrives = () => act(() => { useFeedStore.setState({ articles: fresh(), revalidating: false }); });

  it('la liste relue arrive : la liste repart en haut', async () => {
    await clickAt(900);
    arrives();
    expect(scrollTo).toHaveBeenCalledTimes(2);
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 0, behavior: 'smooth' }));
  });

  it('mouvement réduit : en haut d’un coup, à l’arrivée aussi', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
    await clickAt(900);
    arrives();
    expect(scrollTo).toHaveBeenCalledTimes(2);
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 0, behavior: 'auto' }));
  });

  it('le lecteur reprend la molette pendant la relecture : sa position gagne', async () => {
    await clickAt(900);
    fireEvent.wheel(scroller(), { deltaY: 120 });
    arrives();
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('…ou le doigt (téléphone, tablette)', async () => {
    await clickAt(900);
    fireEvent.touchStart(scroller(), { touches: [{ clientX: 10, clientY: 10 }] });
    arrives();
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('…ou le clavier (Page suivante, ↓)', async () => {
    await clickAt(900);
    fireEvent.keyDown(scroller(), { key: 'PageDown' });
    arrives();
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('…ou la barre de défilement, ou un clic dans la liste', async () => {
    await clickAt(900);
    fireEvent.pointerDown(scroller());
    arrives();
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  // Relecture du lot (m1) : un article choisi hors de la liste (bouton « suivant »
  // du volet, balayage, palette) amène sa ligne ; la remontée l'en chassait.
  it('…ou un article choisi hors de la liste (volet, palette) : sa ligne reste montrée', async () => {
    await clickAt(900);
    act(() => { useFeedStore.setState({ selectedArticle: useFeedStore.getState().articles[25] }); });
    const rowTop = () => document.querySelector('[data-article-id="a25"]')!.getBoundingClientRect().top;
    const at = rowTop();
    arrives();
    expect(scrollTo).toHaveBeenCalledTimes(1);
    // La ligne reste où elle a été amenée, les nouveautés au-dessus (N7, m1).
    expect(rowTop()).toBe(at);
  });

  it('…même en mouvement réduit', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
    await clickAt(900);
    act(() => { useFeedStore.setState({ selectedArticle: useFeedStore.getState().articles[2] }); });
    arrives();
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('l’article ouvert avant le clic, inchangé : la liste remonte quand même', async () => {
    useFeedStore.setState({ selectedArticle: rows(30)[5] });
    await clickAt(900);
    arrives();
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  it('une autre vue ouverte avant l’arrivée : sa position n’est pas touchée', async () => {
    await clickAt(900);
    act(() => { useFeedStore.setState({ selectedFeed: { id: `feed/w${++view}`, title: 'G' } as never, articles: rows(40, 500) }); });
    scroller().scrollTop = 1500;
    fireEvent.scroll(scroller());
    act(() => { useFeedStore.setState({ articles: rows(40, 500), revalidating: false }); });
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scroller().scrollTop).toBe(1500);
  });

  it('la relecture échoue (hors ligne) : rien ne bouge, ni plus tard quand la liste change', async () => {
    await clickAt(900);
    act(() => { useFeedStore.setState({ revalidating: false }); });
    act(() => { useFeedStore.setState({ articles: fresh() }); });
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('déjà en haut quand la liste arrive (Chromium, Firefox, réseau lent) : rien de plus', async () => {
    render(<ArticleList />);
    scroller().scrollTop = 900;
    fireEvent.scroll(scroller());
    await click(/↑/);
    scroller().scrollTop = 0;
    arrives();
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('une ligne cochée pendant la relecture ne compte pas pour l’arrivée : la liste relue, elle, remonte', async () => {
    await clickAt(900);
    act(() => { useFeedStore.setState({ articles: useFeedStore.getState().articles.map((a, i) => (i === 12 ? { ...a, read: true } : a)) }); });
    expect(scrollTo).toHaveBeenCalledTimes(1);
    arrives();
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  it('remonter ainsi ne marque rien comme lu, avec « Marquer lu au défilement »', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('IntersectionObserver', class {
      nodes: Element[] = [];
      constructor(public cb: IntersectionObserverCallback) { observers.push(this); }
      observe(n: Element) { this.nodes.push(n); }
      unobserve() {}
      disconnect() { this.nodes = []; }
    });
    const marked = vi.fn(async () => {});
    useFeedStore.setState({ toggleRead: marked } as never);
    useUiStore.setState({ markReadOnScroll: true } as never);
    await clickAt(900);
    act(() => report());
    arrives();
    scroller().scrollTop = 0;
    fireEvent.scroll(scroller());
    act(() => report());
    act(() => { vi.advanceTimersByTime(MARK_READ_DELAY_MS + 50); });
    expect(marked).not.toHaveBeenCalled();
  });
});
