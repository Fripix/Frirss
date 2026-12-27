// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useLayoutEffect } from 'react';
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

// Des parcours entiers (vingt crans de défilement, chacun avec sa seconde de
// grâce) : 1 à 2 s sur une machine libre, jusqu'à 11 s sous forte charge, au-delà
// des 5 s par défaut (CI). Un test qui dépasse son délai n'est pas arrêté : il
// continuait de défiler sous le test suivant et le faisait échouer.
vi.setConfig({ testTimeout: 60_000 });

/*
 * « Marquer lu au défilement » quand une LIGNE change de hauteur (campagne
 * 1.11.5-r2, anomalie 1). En densité Aperçu, une ligne marquée passe de gras à
 * normal : un titre long peut perdre une ligne, et tout ce qui est dessous
 * remonte dans la liste sans qu'on ait défilé. Les lignes alors à l'écran
 * n'étaient plus jamais marquées en sortant.
 *
 * Ici, tout est simulé comme un navigateur : l'IntersectionObserver ne rapporte
 * qu'au franchissement, le ResizeObserver seulement ce qui a changé de taille,
 * dans l'ordre du navigateur (mutations, ancrage, tailles, intersections).
 */
const rows = (prefix: string, n: number, from = 0): Article[] => Array.from({ length: n }, (_, i) => ({
  id: `${prefix}${from + i}`, title: `Article ${prefix}${from + i}`, summary: 'S', source: 'Src', sourceId: 'feed/1', content: '', author: '',
  url: `https://example.com/${prefix}${from + i}`, published: 1_700_000_000_000 - (from + i) * 1000, read: false, starred: false, labels: [], tags: [],
}));
const VIEW = 800;
const TOP = 100;
/** Ce qu'une ligne lue perd (titre en graisse normale, une ligne de moins). */
let shrink = 0;
/** Hauteur ajoutée à une ligne précise (image chargée, vignette en erreur). */
let extra = new Map<string, number>();
/** Largeur de la liste : la changer, c'est la liste qui se redimensionne. */
let listWidth = 300;
/** Lignes plus basses pour toute la liste (liste élargie : les titres prennent moins de lignes). */
let wide = 0;
/** Chromium et Firefox ancrent le défilement ; WebKit non : les lignes remontent à l'écran. */
let anchoring = false;
/**
 * L'IntersectionObserver du navigateur compte une ligne posée pile sur un bord
 * comme visible (« edge-adjacent »). Faux : le simulateur strict d'avant.
 */
let edges = false;
/**
 * L'animation d'entrée des premières lignes (`rowSettle`) : `translateY(4px)`
 * jusqu'à sa fin, sans changer la mise en page. 0 : non simulée (avant).
 */
let settle4 = 0;
/** Les lignes dont l'animation d'entrée est finie. */
let settled = new WeakSet<Element>();
const settling = (el: Element) => (settle4 && el.hasAttribute('data-stagger') && !settled.has(el) ? settle4 : 0);
/** Le style calculé d'une ligne en pleine entrée porte sa translation, comme dans le navigateur. */
const realStyle = window.getComputedStyle;
const stubEntranceStyle = () => {
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
    const style = realStyle.call(window, el, pseudo);
    const shift = settling(el);
    if (!shift) return style;
    return new Proxy(style, {
      get: (target, key) => {
        if (key === 'transform') return `matrix(1, 0, 0, 1, 0, ${shift})`;
        const value = (target as unknown as Record<string | symbol, unknown>)[key];
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
  });
};
// La densité des lignes RENDUES (`Density`) quand elle est suivie : le store
// change avant elles, et la liste relève l'article du haut entre les deux.
let rendered: string | null = null;
function Density() {
  const mode = useUiStore((s) => s.viewMode);
  useLayoutEffect(() => { rendered = mode; }, [mode]);
  return null;
}
const base = () => ((rendered ?? useUiStore.getState().viewMode) === 'compact' ? 50 : 100);
/**
 * Les articles lus, relevés une fois par liste du store (une liste n'est jamais
 * modifiée en place). Chercher l'article à chaque ligne de chaque rectangle
 * rendait chaque image cubique : sur un exécuteur lent, les tests dépassaient
 * leur délai, et un test abandonné continuait de tourner sous le suivant.
 */
let readOf: { list: readonly Article[]; ids: Set<string> } | null = null;
const isRead = (id: string) => {
  const list = useFeedStore.getState().articles;
  if (readOf?.list !== list) readOf = { list, ids: new Set(list.filter((a) => a.read).map((a) => a.id)) };
  return readOf.ids.has(id);
};
const heightOf = (el: Element) => {
  const id = (el as HTMLElement).dataset.articleId!;
  return base() - wide - (isRead(id) ? shrink : 0) + (extra.get(id) ?? 0);
};
const scroller = () => document.querySelector<HTMLElement>('[data-article-scroll]')!;
const box = (top: number, bottom: number, width = 300) => ({ top, bottom, left: 0, right: width, width: bottom > top ? width : 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
const realRect = Element.prototype.getBoundingClientRect;
const { toggleRead, loadMore } = useFeedStore.getState();
let view = 0;

/** IntersectionObserver fidèle : un rapport au franchissement, et un à l'observation. */
class FaithfulIO {
  static all: FaithfulIO[] = [];
  last = new Map<Element, boolean | undefined>();
  live = true;
  constructor(public cb: IntersectionObserverCallback) { FaithfulIO.all.push(this); }
  observe(n: Element) { if (!this.last.has(n)) this.last.set(n, undefined); }
  unobserve(n: Element) { this.last.delete(n); }
  disconnect() { this.live = false; this.last.clear(); }
  takeRecords() { return []; }
}
const reportIntersections = () => {
  for (const o of FaithfulIO.all.filter((x) => x.live)) {
    const entries: IntersectionObserverEntry[] = [];
    for (const [target, prev] of o.last) {
      const r = target.getBoundingClientRect();
      const now = target.isConnected && (edges ? r.bottom >= TOP && r.top <= TOP + VIEW : r.bottom > TOP && r.top < TOP + VIEW);
      if (prev === now) continue;
      o.last.set(target, now);
      entries.push({ target, isIntersecting: now, boundingClientRect: r, rootBounds: box(TOP, TOP + VIEW) } as unknown as IntersectionObserverEntry);
    }
    if (entries.length) o.cb(entries, o as unknown as IntersectionObserver);
  }
};

/** ResizeObserver fidèle : un rapport à l'observation, puis à chaque changement de taille. */
class FaithfulRO {
  static all: FaithfulRO[] = [];
  last = new Map<Element, string | undefined>();
  live = true;
  constructor(public cb: ResizeObserverCallback) { FaithfulRO.all.push(this); }
  observe(n: Element) { if (!this.last.has(n)) this.last.set(n, undefined); }
  unobserve(n: Element) { this.last.delete(n); }
  disconnect() { this.live = false; this.last.clear(); }
}
const reportResizes = () => {
  // Dans l'ordre de création, comme le navigateur.
  for (const o of FaithfulRO.all.filter((x) => x.live)) {
    const entries: ResizeObserverEntry[] = [];
    for (const [target, prev] of o.last) {
      if (!target.isConnected) continue;
      const r = target.getBoundingClientRect();
      const now = `${r.width}x${r.height}`;
      if (prev === now) continue;
      o.last.set(target, now);
      entries.push({ target, contentRect: r } as unknown as ResizeObserverEntry);
    }
    if (entries.length) o.cb(entries, o as unknown as ResizeObserver);
  }
};

/** L'ancrage : la première ligne visible reste à sa place à l'écran. */
let anchor: { el: Element; top: number } | null = null;
const recordAnchor = () => {
  anchor = null;
  if (!anchoring) return;
  const el = [...document.querySelectorAll('[data-article-id]')].find((r) => r.getBoundingClientRect().bottom > TOP);
  if (el) anchor = { el, top: el.getBoundingClientRect().top };
};
const applyAnchor = () => {
  if (!anchoring || !anchor || !anchor.el.isConnected) return;
  const moved = anchor.el.getBoundingClientRect().top - anchor.top;
  if (moved) scroller().scrollTop = Math.max(0, scroller().scrollTop + moved);
};

/**
 * La mise en page relevée une fois pour toute une passe des observateurs. Ils
 * ne touchent ni au DOM ni au store pendant la passe ; recalculer chaque
 * rectangle depuis `querySelectorAll` rendait chaque image quadratique, et sur
 * un exécuteur lent (CI) les tests dépassaient leur délai : un test abandonné
 * continuait alors de tourner sous le suivant et le faisait échouer.
 * Le défilement est relu à chaque rectangle (l'ancrage le change en passe).
 */
let layout: Map<Element, { offset: number; height: number }> | null = null;
const laidOut = (pass: () => void) => {
  layout = new Map();
  let offset = 0;
  for (const el of document.querySelectorAll('[data-article-id]')) {
    const height = heightOf(el);
    layout.set(el, { offset, height });
    offset += height;
  }
  try { pass(); } finally { layout = null; }
};

/** Une image du navigateur : mutations (micro-tâches), mise en page et ancrage, tailles, intersections. */
const frame = async () => {
  await act(async () => { await Promise.resolve(); });
  act(() => laidOut(() => { applyAnchor(); reportResizes(); reportIntersections(); }));
  recordAnchor();
};

let marked: ReturnType<typeof vi.fn>;
const markedIds = () => marked.mock.calls.map(([a]) => (a as Article).id);
/** Une image, puis la seconde de grâce, puis l'image où les lignes marquées ont changé de hauteur. */
const settle = async () => {
  await frame();
  act(() => { vi.advanceTimersByTime(MARK_READ_DELAY_MS + 50); });
  await frame();
};
const scrollTo = async (top: number) => {
  await act(async () => { scroller().scrollTop = top; fireEvent.scroll(scroller()); });
  recordAnchor();
  await settle();
};
const scrollDown = async (to: number, step = 100) => {
  for (let y = scroller().scrollTop + step; y <= to; y += step) await scrollTo(y);
};
/** Les lignes entièrement au-dessus de la liste. */
const above = () => [...document.querySelectorAll<HTMLElement>('[data-article-id]')]
  .filter((el) => el.getBoundingClientRect().bottom <= TOP).map((el) => el.dataset.articleId!);
/** Les lignes dépassées restées non lues (le relevé du banc). */
const missed = () => above().filter((id) => !isRead(id));

beforeEach(() => {
  vi.useFakeTimers();
  FaithfulIO.all = [];
  FaithfulRO.all = [];
  rendered = null;
  shrink = 0;
  extra = new Map();
  listWidth = 300;
  wide = 0;
  anchoring = false;
  edges = false;
  settle4 = 0;
  settled = new WeakSet();
  anchor = null;
  vi.stubGlobal('IntersectionObserver', FaithfulIO);
  vi.stubGlobal('ResizeObserver', FaithfulRO);
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => [...document.querySelectorAll('[data-article-id]')].reduce((s, el) => s + heightOf(el), 0) });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => VIEW });
  Element.prototype.scrollTo = vi.fn() as never;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.hasAttribute('data-article-scroll')) return box(TOP, TOP + VIEW, listWidth);
    if (this.hasAttribute('data-article-id')) {
      if (!this.isConnected) return box(0, 0);
      const placed = layout?.get(this);
      if (placed) {
        const top = TOP + placed.offset - (scroller()?.scrollTop ?? 0) + settling(this);
        return box(top, top + placed.height, listWidth);
      }
      let top = TOP - (scroller()?.scrollTop ?? 0) + settling(this);
      for (const el of document.querySelectorAll('[data-article-id]')) { if (el === this) break; top += heightOf(el); }
      return box(top, top + heightOf(this), listWidth);
    }
    return box(0, 0);
  };
  localStorage.clear();
  marked = vi.fn(async (a: Article) => {
    useFeedStore.setState((s) => ({ articles: s.articles.map((x) => (x.id === a.id ? { ...x, read: true } : x)) }));
  });
  useUiStore.setState({
    panelLayout: '3', viewMode: 'preview', layoutMode: 'desktop', showDateSeparators: false, gridDateSeparators: false,
    articleOrder: 'newest', articleSort: 'received', feedSettings: {}, showNewArticlesPill: false, markReadOnScroll: true,
  } as never);
  useFeedStore.setState({
    articles: rows('a', 40), selectedArticle: null, selectedFeed: { id: `feed/r${++view}`, title: 'A' } as never, filter: 'unread',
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

describe('Marquer lu au défilement — une ligne lue raccourcit (campagne 1.11.5-r2, anomalie 1)', () => {
  it('témoin : les lignes gardent leur hauteur, tout ce qui est dépassé est marqué', async () => {
    render(<ArticleList />);
    await settle();
    await scrollDown(2000);
    expect(above().length).toBeGreaterThan(15);
    expect(missed()).toEqual([]);
  });

  it('une ligne lue perd une ligne de titre (WebKit, sans ancrage) : toutes les lignes dépassées sont marquées', async () => {
    shrink = 20;
    render(<ArticleList />);
    await settle();
    await scrollDown(2000);
    expect(above().length).toBeGreaterThan(15);
    expect(missed()).toEqual([]);
  });

  it('…et avec l’ancrage du défilement (Chromium, Firefox)', async () => {
    shrink = 20;
    anchoring = true;
    render(<ArticleList />);
    await settle();
    await scrollDown(2000);
    expect(above().length).toBeGreaterThan(15);
    expect(missed()).toEqual([]);
  });

  it('défilement fin (molette, élan) et titres qui perdent beaucoup : rien d’oublié, rien de trop', async () => {
    shrink = 45;
    render(<ArticleList />);
    await settle();
    await scrollDown(1500, 53);
    expect(missed()).toEqual([]);
    // Rien de ce qui est encore à l'écran, ou dessous, n'est marqué.
    expect(markedIds().filter((id) => !above().includes(id))).toEqual([]);
  }, 30_000);

  it('densité compacte (le titre tient sur une ligne) : tout ce qui est dépassé est marqué', async () => {
    useUiStore.setState({ viewMode: 'compact' } as never);
    render(<ArticleList />);
    await settle();
    await scrollDown(1500, 50);
    expect(above().length).toBeGreaterThan(20);
    expect(missed()).toEqual([]);
  });

  it('téléphone (une colonne, WebKit) : une ligne lue qui raccourcit n’empêche rien', async () => {
    useUiStore.setState({ layoutMode: 'mobile' } as never);
    shrink = 20;
    render(<ArticleList />);
    await settle();
    await scrollDown(1500);
    expect(above().length).toBeGreaterThan(10);
    expect(missed()).toEqual([]);
  });

  it('grille : les cartes dépassées sont marquées', async () => {
    useUiStore.setState({ panelLayout: 'grid' } as never);
    shrink = 20;
    render(<ArticleList />);
    await settle();
    expect(document.querySelector('.article-card')).not.toBeNull();
    await scrollDown(1500);
    expect(missed()).toEqual([]);
  });

  it('une ligne ouverte au clic raccourcit : les lignes dessous remontent, et défiler les marque', async () => {
    shrink = 20;
    render(<ArticleList />);
    await settle();
    // Ouvrir a1 la marque lue : son titre perd une ligne, a2…a8 remontent de 20 px.
    await act(async () => {
      useFeedStore.setState((s) => ({ articles: s.articles.map((x) => (x.id === 'a1' ? { ...x, read: true } : x)) }));
    });
    await settle();
    expect(marked).not.toHaveBeenCalled();
    await scrollDown(1500);
    expect(missed()).toEqual([]);
  });

  it('remonter après qu’une ligne a raccourci ne marque rien', async () => {
    shrink = 20;
    render(<ArticleList />);
    await settle();
    await scrollDown(1000);
    marked.mockClear();
    for (let y = 900; y >= 0; y -= 100) await scrollTo(y);
    expect(marked).not.toHaveBeenCalled();
  });
});

/*
 * Relecture du lot : la ligne qui raccourcit et un changement de la liste plus
 * bas (page suivante, indicateur de chargement) tombent dans la même image. Le
 * MutationObserver passe avant le ResizeObserver et voyait déjà la ligne du bord
 * poussée au-dessus : il l'oubliait comme si la liste l'avait déplacée.
 */
describe('Marquer lu au défilement — raccourcissement et changement de la liste dans la même image', () => {
  /** a0 sortie, a1 presque dépassée (10 px à l'écran) ; la seconde de grâce de a0 n'est pas écoulée. */
  const atEdge = async () => {
    shrink = 20;
    render(<ArticleList />);
    await settle();
    await act(async () => { scroller().scrollTop = 190; fireEvent.scroll(scroller()); });
    await frame();
    expect(isRead('a0')).toBe(false);
  };

  it('la page suivante arrive quand a0 raccourcit : a1, poussée au-dessus, est marquée', async () => {
    await atEdge();
    await act(async () => {
      vi.advanceTimersByTime(MARK_READ_DELAY_MS + 50); // a0 lue : elle perd 20 px, a1 passe au-dessus
      useFeedStore.setState((st) => ({ articles: [...st.articles, ...rows('a', 5, 40)] }));
    });
    await settle();
    expect(above()).toContain('a1');
    expect(missed()).toEqual([]);
  });

  it('l’indicateur de chargement apparaît sous la liste dans la même image : pareil', async () => {
    await atEdge();
    await act(async () => {
      vi.advanceTimersByTime(MARK_READ_DELAY_MS + 50);
      useFeedStore.setState({ loadingMore: true });
    });
    await settle();
    expect(above()).toContain('a1');
    expect(missed()).toEqual([]);
  });

  it('…mais des lignes retirées au-dessus dans la même image : rien de ce qu’elles font remonter n’est marqué', async () => {
    await atEdge();
    marked.mockClear();
    await act(async () => {
      vi.advanceTimersByTime(MARK_READ_DELAY_MS + 50);
      // La relecture de Non lus retire a0 (lue) au-dessus : tout remonte de 80 px.
      useFeedStore.setState((st) => ({ articles: st.articles.filter((a) => a.id !== 'a0') }));
    });
    await settle();
    expect(markedIds().filter((id) => id !== 'a0')).toEqual([]);
  });
});

describe('Marquer lu au défilement — une ligne change de hauteur sans défilement : rien n’est marqué', () => {
  it('une image se charge au-dessus (la ligne grandit) : rien n’est marqué, et défiler marque ce qui est dépassé', async () => {
    render(<ArticleList />);
    await settle();
    await scrollDown(1000); // a10…a17 à l'écran
    marked.mockClear();
    extra.set('a5', 150);
    await settle();
    expect(marked).not.toHaveBeenCalled();
    await scrollDown(1800);
    expect(missed()).toEqual([]);
    expect(markedIds().filter((id) => !above().includes(id))).toEqual([]);
  });

  it('une vignette en erreur au-dessus, liste immobile : les lignes poussées au-dessus ne sont pas marquées', async () => {
    render(<ArticleList />);
    await settle();
    await scrollDown(1000);
    await settle(); // la liste est immobile
    marked.mockClear();
    // La ligne a5 perd sa vignette : a10, en haut de l'écran, passe au-dessus.
    extra.set('a5', -180);
    await settle();
    expect(above()).toContain('a10');
    expect(marked).not.toHaveBeenCalled();
  });

  it('la liste s’élargit et ses lignes raccourcissent dans la même image : rien n’est marqué', async () => {
    render(<ArticleList />);
    await settle();
    await scrollTo(300);
    await scrollTo(690); // a6 presque dépassée (10 px à l'écran), a7…a14 dessous
    marked.mockClear();
    listWidth = 500;
    wide = 50;
    await settle();
    expect(above()).toContain('a11');
    expect(marked).not.toHaveBeenCalled();
  });

  it('Non lus relue (lignes du haut retirées), lignes qui changent de taille ensuite : rien n’est marqué', async () => {
    shrink = 20;
    render(<ArticleList />);
    await settle();
    await scrollTo(1000);
    marked.mockClear();
    await act(async () => { useFeedStore.setState((st) => ({ articles: [...st.articles.slice(10), ...rows('a', 10, 40)] })); });
    extra.set('a12', 40);
    await settle();
    expect(marked).not.toHaveBeenCalled();
  });

  it('fermer une recherche rend la liste à sa place : les résultats vus et passés au-dessus ne sont pas marqués', async () => {
    const list = rows('a', 40);
    render(<ArticleList />);
    await settle();
    await act(async () => { useFeedStore.setState({ articles: list }); });
    await scrollTo(2500);
    await act(async () => { useFeedStore.setState({ searchQuery: 'nas', articles: [0, 3, 6, 9, 12, 30].map((i) => list[i]) }); });
    await settle();
    marked.mockClear();
    await act(async () => { useFeedStore.setState({ searchQuery: '', revalidating: true }); });
    await settle();
    await act(async () => { useFeedStore.setState({ articles: list, revalidating: false }); });
    await settle();
    expect(scroller().scrollTop).toBe(2500);
    expect(marked).not.toHaveBeenCalled();
    // Et le défilement d'après marque de nouveau ce qui est dépassé.
    await scrollTo(2800);
    expect(markedIds()).toEqual(['a25', 'a26', 'a27']);
  });

  it('changer l’ordre, la liste arrivant au rendu suivant : rien n’est marqué', async () => {
    shrink = 20;
    render(<ArticleList />);
    await settle();
    await act(async () => {
      useUiStore.setState({ articleOrder: 'oldest' });
      useFeedStore.setState({ articles: rows('a', 40).reverse() });
    });
    await settle();
    await scrollDown(1500);
    await act(async () => {
      useUiStore.setState({ articleOrder: 'newest' });
      useFeedStore.setState({ articles: rows('a', 40) });
    });
    await settle();
    marked.mockClear();
    await act(async () => { useUiStore.setState({ articleOrder: 'oldest' }); });
    await settle();
    await act(async () => { useFeedStore.setState({ articles: rows('a', 40).reverse().map((a) => ({ ...a, read: false })) }); });
    await settle();
    expect(marked).not.toHaveBeenCalled();
  });
});

/*
 * Campagne 1.11.5-r2, anomalie 8 : revenir à l'autre ordre ou tri rendait la
 * position en pixels sur la liste relue, qui n'a plus les lignes lues du haut
 * (Non lus) : les non-lus qu'on avait sous les yeux passaient au-dessus.
 */
// Changer la densité garde l'article du haut : la liste saute de plusieurs
// milliers de pixels, et aucune des lignes qu'elle passe n'a été dépassée.
describe('Marquer lu au défilement — changer la densité ne marque rien', () => {
  it.each([[false, 'preview', 'compact'], [false, 'compact', 'preview'], [true, 'preview', 'compact'], [true, 'compact', 'preview']])('ancrage %s, %s → %s : rien, puis défiler marque ce qui est dépassé', async (native, from, to) => {
    anchoring = native;
    useUiStore.setState({ viewMode: from } as never);
    render(<><Density /><ArticleList /></>);
    await settle();
    // D'un bond, sans rien dépasser : seules les lignes vues comptent.
    await scrollTo(10 * base());
    const before = markedIds().length;
    const top = above().length;
    await act(async () => { useUiStore.setState({ viewMode: to } as never); });
    fireEvent.scroll(scroller());
    await settle(); await settle();
    expect(markedIds()).toHaveLength(before);
    expect(above()).toHaveLength(top);
    const start = scroller().scrollTop;
    await scrollDown(start + 5 * base(), base());
    expect(above().slice(top).filter((id) => !isRead(id))).toEqual([]);
    expect(markedIds().filter((id) => !above().includes(id))).toEqual([]);
  });
});

describe('Revenir à l’autre ordre ou tri : la liste rouvre sur l’article qu’on avait en haut (anomalie 8)', () => {
  /** Les articles lus en défilant, relevés avant de changer d'ordre. */
  let readIds = new Set<string>();
  const noteRead = () => { readIds = new Set(useFeedStore.getState().articles.filter((a) => a.read).map((a) => a.id)); };
  /** Non lus relue : les lignes lues ne reviennent pas. */
  const unread = (list: Article[]) => list.filter((a) => !readIds.has(a.id));
  /** L'article tout en haut de la liste. */
  const topRow = () => [...document.querySelectorAll<HTMLElement>('[data-article-id]')]
    .find((el) => el.getBoundingClientRect().bottom > TOP)?.dataset.articleId;
  /** Préférences → Ordre : l'ordre change, la liste de cet ordre arrive au rendu suivant. */
  const order = async (o: 'newest' | 'oldest', list: () => Article[]) => {
    await act(async () => {
      useUiStore.setState({ articleOrder: o });
      useFeedStore.setState({ revalidating: true });
    });
    await settle();
    await act(async () => { useFeedStore.setState({ articles: list(), revalidating: false }); });
    await settle();
  };
  const newest = () => unread(rows('a', 40));
  const oldest = () => unread(rows('a', 40)).reverse();

  it('ordre : Récents → Anciens → Récents, l’article du haut est celui qu’on avait laissé', async () => {
    render(<ArticleList />);
    await settle();
    await scrollDown(600); // a0…a5 dépassées et lues, a6 en haut
    noteRead();
    expect(topRow()).toBe('a6');
    const before = markedIds().length;
    await order('oldest', oldest);
    await order('newest', newest);
    expect(topRow()).toBe('a6');
    expect(above().filter((id) => !isRead(id))).toEqual([]);
    expect(markedIds().length).toBe(before); // rien de marqué par les allers-retours
  });

  it('tri : Réception → Publication → Réception (liste gardée peinte d’abord, puis relue)', async () => {
    render(<ArticleList />);
    await settle();
    await scrollDown(600);
    noteRead();
    const kept = useFeedStore.getState().articles;
    const before = markedIds().length;
    await act(async () => {
      useUiStore.setState({ articleSort: 'published' });
      useFeedStore.setState({ articles: [], loading: true, revalidating: true });
    });
    await settle();
    await act(async () => { useFeedStore.setState({ articles: rows('p', 40), loading: false, revalidating: false }); });
    await settle();
    // Retour : la liste gardée (avec ses lignes lues) se peint, puis la relue arrive.
    await act(async () => {
      useUiStore.setState({ articleSort: 'received' });
      useFeedStore.setState({ articles: kept, loading: false, revalidating: true });
    });
    await settle();
    expect(topRow()).toBe('a6');
    await act(async () => { useFeedStore.setState({ articles: newest(), revalidating: false }); });
    await settle();
    expect(topRow()).toBe('a6');
    expect(markedIds().length).toBe(before);
  });

  it('de nouveaux articles arrivés en tête : l’article reste en haut, et rien n’est marqué', async () => {
    render(<ArticleList />);
    await settle();
    await scrollDown(600);
    noteRead();
    const before = markedIds().length;
    await order('oldest', oldest);
    await order('newest', () => [...rows('n', 5), ...newest()]);
    expect(topRow()).toBe('a6');
    expect(markedIds().length).toBe(before);
    // Et défiler ensuite marque ce qui est dépassé.
    const at = scroller().scrollTop;
    await scrollDown(at + 300);
    expect(markedIds()).toEqual(expect.arrayContaining(['a6', 'a7', 'a8']));
    expect(markedIds()).not.toContain('n0');
  });

  it('le saut vers l’article du haut n’est pas un défilement : rien de ce qu’il fait passer au-dessus n’est marqué', async () => {
    render(<ArticleList />);
    await settle();
    await scrollDown(600);
    noteRead();
    const kept = useFeedStore.getState().articles;
    const before = markedIds().length;
    await act(async () => {
      useUiStore.setState({ articleSort: 'published' });
      useFeedStore.setState({ articles: rows('p', 40), revalidating: false });
    });
    await settle();
    await act(async () => {
      useUiStore.setState({ articleSort: 'received' });
      useFeedStore.setState({ articles: kept, revalidating: true });
    });
    await settle(); // a6…a13 à l'écran, vues
    // La relue place dix nouveaux et a10…a13 avant a6 : la liste saute de 800 px vers le bas.
    const fresh = newest();
    const moved = fresh.filter((a) => ['a10', 'a11', 'a12', 'a13'].includes(a.id));
    await act(async () => {
      useFeedStore.setState({ articles: [...rows('n', 10), ...moved, ...fresh.filter((a) => !moved.includes(a))], revalidating: false });
    });
    await settle();
    expect(topRow()).toBe('a6');
    expect(above()).toContain('a10');
    expect(markedIds().length).toBe(before);
  });

  it('cache mémoire vide : la liste relue est la première peinte, l’article du haut y reprend sa place (relecture m-3)', async () => {
    render(<ArticleList />);
    await settle();
    await scrollDown(600);
    noteRead();
    const before = markedIds().length;
    const viaServer = async (o: 'newest' | 'oldest', list: Article[]) => {
      await act(async () => {
        useUiStore.setState({ articleOrder: o });
        useFeedStore.setState({ articles: [], loading: true, revalidating: true });
      });
      await settle();
      await act(async () => { useFeedStore.setState({ articles: list, loading: false, revalidating: false }); });
      await settle();
    };
    await viaServer('oldest', oldest());
    await viaServer('newest', newest());
    expect(topRow()).toBe('a6');
    expect(markedIds().length).toBe(before);
  });

  it('en 2 colonnes, l’ordre changé pendant la lecture d’un article (liste démontée) : pareil au retour', async () => {
    const view = render(<ArticleList />);
    await settle();
    await scrollDown(600);
    noteRead();
    await order('oldest', oldest);
    view.unmount();
    // La liste démontée derrière l'article : l'ordre revient et la relecture finit avant le remontage.
    await act(async () => { useUiStore.setState({ articleOrder: 'newest' }); useFeedStore.setState({ articles: newest() }); });
    render(<ArticleList />);
    await settle();
    expect(topRow()).toBe('a6');
  });

  it('défiler pendant la relecture : la liste reste où on l’a mise', async () => {
    render(<ArticleList />);
    await settle();
    await scrollDown(600);
    noteRead();
    await order('oldest', oldest);
    await act(async () => {
      useUiStore.setState({ articleOrder: 'newest' });
      useFeedStore.setState({ revalidating: true });
    });
    await settle();
    await scrollTo(900); // le lecteur défile avant l'arrivée
    await act(async () => { useFeedStore.setState({ articles: newest(), revalidating: false }); });
    await settle();
    expect(scroller().scrollTop).toBe(900);
  });

  it('l’article du haut n’est plus dans la liste relue : la position en pixels, comme avant', async () => {
    render(<ArticleList />);
    await settle();
    await scrollDown(600);
    noteRead();
    await order('oldest', oldest);
    await order('newest', () => newest().filter((a) => a.id !== 'a6'));
    expect(scroller().scrollTop).toBe(600);
  });

  it('sans relecture (même liste) : la position est rendue telle quelle', async () => {
    render(<ArticleList />);
    await settle();
    await scrollDown(600);
    noteRead();
    const kept = useFeedStore.getState().articles;
    await act(async () => { useUiStore.setState({ articleOrder: 'oldest' }); useFeedStore.setState({ articles: [...kept].reverse() }); });
    await settle();
    await act(async () => { useUiStore.setState({ articleOrder: 'newest' }); useFeedStore.setState({ articles: kept }); });
    await settle();
    expect(scroller().scrollTop).toBe(600);
  });
});

/*
 * Campagne 1.11.5-r3, anomalie 4 : revenir sur une vue laissée tout en haut,
 * après l'arrivée de nouveaux articles, rouvrait la liste plusieurs lignes plus
 * bas, les nouveautés cachées au-dessus et sans bandeau. La fin de chaque
 * relecture relève la vue (`handleScroll`), qui retenait l'article du haut même
 * à 0 ; au retour, il était remis à sa place au-dessus des nouveautés.
 */
describe('Revenir sur une vue laissée tout en haut : les nouveautés arrivées entre-temps restent visibles (campagne 1.11.5-r3, anomalie 4)', () => {
  const topRow = () => [...document.querySelectorAll<HTMLElement>('[data-article-id]')]
    .find((el) => el.getBoundingClientRect().bottom > TOP)?.dataset.articleId;
  /** Ouvrir la vue comme l'app : la copie gardée, puis la fin de sa relecture. */
  const visit = async () => {
    render(<ArticleList />);
    await settle();
    await act(async () => { useFeedStore.setState({ revalidating: true }); });
    await settle();
    await act(async () => { useFeedStore.setState({ revalidating: false }); });
    await settle();
  };
  /** Une autre vue, puis le retour : la copie gardée se peint, la liste relue suit. */
  const awayAndBack = async (fresh: (kept: Article[]) => Article[]) => {
    const home = useFeedStore.getState().selectedFeed;
    const kept = useFeedStore.getState().articles;
    await act(async () => { useFeedStore.setState({ selectedFeed: { id: 'feed/other', title: 'B' } as never, articles: rows('b', 40), revalidating: false }); });
    await settle();
    await act(async () => { useFeedStore.setState({ selectedFeed: home, articles: kept, revalidating: true }); });
    await settle();
    await act(async () => { useFeedStore.setState({ articles: fresh(kept), revalidating: false }); });
    await settle();
  };
  const withNew = (kept: Article[]) => [...rows('n', 5), ...kept];

  it('jamais défilée : la liste rouvre en haut, les nouveautés en tête, rien de marqué', async () => {
    await visit();
    await awayAndBack(withNew);
    expect(scroller().scrollTop).toBe(0);
    expect(topRow()).toBe('n0');
    expect(markedIds()).toEqual([]);
  });

  it('défilée puis remontée tout en haut : pareil', async () => {
    await visit();
    await scrollTo(300);
    await scrollTo(0);
    const before = markedIds().length;
    await awayAndBack(withNew);
    expect(scroller().scrollTop).toBe(0);
    expect(topRow()).toBe('n0');
    expect(markedIds().length).toBe(before);
  });

  it('laissée plus bas : l’article du haut reprend sa place, les nouveautés au-dessus comme avant, rien de marqué', async () => {
    await visit();
    await scrollDown(600); // a0…a5 dépassées et lues, a6 en haut
    const readIds = new Set(useFeedStore.getState().articles.filter((a) => a.read).map((a) => a.id));
    const before = markedIds().length;
    await awayAndBack((kept) => withNew(kept.filter((a) => !readIds.has(a.id))));
    expect(topRow()).toBe('a6');
    expect(markedIds().length).toBe(before);
  });

  it('aller-retour d’ordre depuis le haut, nouveautés en tête de la liste relue : la liste reste en haut', async () => {
    useUiStore.setState({ markReadOnScroll: false } as never);
    await visit();
    await scrollTo(300);
    await scrollTo(0);
    const order = async (o: 'newest' | 'oldest', list: Article[]) => {
      await act(async () => { useUiStore.setState({ articleOrder: o }); useFeedStore.setState({ revalidating: true }); });
      await settle();
      await act(async () => { useFeedStore.setState({ articles: list, revalidating: false }); });
      await settle();
    };
    await order('oldest', rows('a', 40).reverse());
    await order('newest', withNew(rows('a', 40)));
    expect(scroller().scrollTop).toBe(0);
    expect(topRow()).toBe('n0');
  });

  it('retour d’onglet sur la vue affichée tout en haut : la liste relue la remplace, en haut', async () => {
    await visit();
    const kept = useFeedStore.getState().articles;
    await act(async () => { useFeedStore.setState({ revalidating: true }); });
    await settle();
    await act(async () => { useFeedStore.setState({ articles: withNew(kept), revalidating: false }); });
    await settle();
    expect(scroller().scrollTop).toBe(0);
    expect(topRow()).toBe('n0');
    expect(markedIds()).toEqual([]);
  });

  it('retour d’onglet sur la vue affichée plus bas : la liste ne bouge pas (WebKit, sans ancrage)', async () => {
    useUiStore.setState({ markReadOnScroll: false } as never);
    await visit();
    await scrollDown(600);
    const kept = useFeedStore.getState().articles;
    await act(async () => { useFeedStore.setState({ revalidating: true }); });
    await settle();
    await act(async () => { useFeedStore.setState({ articles: withNew(kept), revalidating: false }); });
    await settle();
    expect(scroller().scrollTop).toBe(600);
  });

  it('un article ouvert par son adresse en revenant sur la vue laissée en haut : sa ligne est montrée et y reste (N7)', async () => {
    await visit();
    const home = useFeedStore.getState().selectedFeed;
    const kept = useFeedStore.getState().articles;
    await act(async () => { useFeedStore.setState({ selectedFeed: { id: 'feed/other', title: 'B' } as never, articles: rows('b', 40) }); });
    await settle();
    // Le lien : la vue repart vide en chargement, l'article arrive avant sa liste.
    await act(async () => { useFeedStore.setState({ selectedFeed: home, articles: [], loading: true, revalidating: true }); });
    await act(async () => { useFeedStore.setState({ selectedArticle: kept[20] }); });
    await act(async () => { useFeedStore.setState({ articles: kept, loading: false }); });
    await settle();
    const shown = () => {
      const r = document.querySelector('[data-article-id="a20"]')!.getBoundingClientRect();
      return r.top >= TOP && r.bottom <= TOP + VIEW;
    };
    expect(shown()).toBe(true);
    await act(async () => { useFeedStore.setState({ articles: withNew(kept), revalidating: false }); });
    await settle();
    expect(shown()).toBe(true);
    expect(markedIds()).toEqual([]);
  });
});

/*
 * Cycle 4 de 1.11.5-r2, N2 (WebKit 1440×900) : une ligne qui entrait d'un
 * demi-pixel par le bas se retrouvait pile sur le bord quand une ligne au-dessus
 * changeait de hauteur. L'observateur la tient encore pour visible (bord inclus)
 * et ne la rapporte plus ; la relecture des repères la jugeait sous l'écran et
 * l'oubliait : elle n'était plus jamais marquée.
 */
describe('Marquer lu au défilement — une ligne posée pile sur un bord (observateur bord inclus, N2)', () => {
  /** La dernière ligne de l'écran. */
  const bottomRow = () => [...document.querySelectorAll<HTMLElement>('[data-article-id]')]
    .find((el) => { const r = el.getBoundingClientRect(); return r.top < TOP + VIEW && r.bottom > TOP + VIEW; })!;

  it('la ligne du bas, à 1 px dans la liste, passe pile sur le bord quand une ligne au-dessus grandit : défiler la marque', async () => {
    edges = true;
    render(<ArticleList />);
    await settle();
    await scrollTo(301); // a11 : 1 px dans la liste (haut 899, bas de la liste 900)
    const edge = bottomRow().dataset.articleId!;
    expect(edge).toBe('a11');
    // Une image se charge dans a6, à l'écran : +1 px, a11 tombe pile sur le bord.
    extra.set('a6', 1);
    await settle();
    expect(document.querySelector(`[data-article-id="${edge}"]`)!.getBoundingClientRect().top).toBe(TOP + VIEW);
    await scrollDown(1601);
    // Les crans de 100 px posent chaque fois une ligne pile sur le bord du haut : sans
    // mouvement, l'observateur ne la rapporte pas encore. Un dernier demi-cran.
    await scrollTo(1650);
    expect(above()).toContain(edge);
    expect(missed()).toEqual([]);
  });

  it('…une ligne lue qui raccourcit (WebKit, sans ancrage), défilement entier : rien d’oublié, rien de trop', async () => {
    edges = true;
    shrink = 20;
    render(<ArticleList />);
    await settle();
    await scrollDown(2000, 53);
    expect(above().length).toBeGreaterThan(15);
    expect(missed()).toEqual([]);
    expect(markedIds().filter((id) => !above().includes(id))).toEqual([]);
  }, 30_000);

  it('…avec l’ancrage du défilement (Chromium, Firefox) : pareil', async () => {
    edges = true;
    shrink = 20;
    anchoring = true;
    render(<ArticleList />);
    await settle();
    await scrollDown(2000);
    expect(missed()).toEqual([]);
    expect(markedIds().filter((id) => !above().includes(id))).toEqual([]);
  });

  it('remonter jusqu’à poser une ligne pile sur le bord du bas, puis plus haut : rien n’est marqué', async () => {
    edges = true;
    render(<ArticleList />);
    await settle();
    await scrollDown(1000);
    marked.mockClear();
    for (const y of [900, 800, 700, 601, 600, 500, 300, 0]) await scrollTo(y);
    expect(marked).not.toHaveBeenCalled();
  });

  it('une ligne poussée pile sur le bord du haut par une ligne qui raccourcit, liste immobile : pas marquée', async () => {
    edges = true;
    render(<ArticleList />);
    await settle();
    await scrollDown(1000);
    await settle(); // la liste est immobile, a10 tout en haut
    marked.mockClear();
    // a5 (au-dessus) perd sa vignette : tout remonte de 100 px, le bas de a10 tombe pile sur le haut de la liste.
    extra.set('a5', -100);
    await settle();
    expect(document.querySelector('[data-article-id="a10"]')!.getBoundingClientRect().bottom).toBe(TOP);
    // a9, posée sur le bord par le dernier cran, a bien été dépassée : elle peut l'être.
    expect(markedIds().filter((id) => id !== 'a9')).toEqual([]);
  });

  it('une ligne poussée sous le bord du bas (2 px) puis ramenée par le défilement : marquée une fois dépassée', async () => {
    edges = true;
    render(<ArticleList />);
    await settle();
    await scrollTo(301); // a11 : 1 px dans la liste
    extra.set('a6', 2); // a11 passe 1 px sous le bord : l'observateur la rapporte sortie
    await settle();
    await scrollDown(1700);
    expect(above()).toContain('a11');
    expect(missed()).toEqual([]);
  });

  it('changer d’ordre, la liste arrivant au rendu suivant, une ligne sur le bord : rien n’est marqué', async () => {
    edges = true;
    render(<ArticleList />);
    await settle();
    await scrollTo(300); // a11 pile sur le bord du bas, a2 pile sur le bord du haut
    await act(async () => {
      useUiStore.setState({ articleOrder: 'oldest' });
      useFeedStore.setState({ articles: rows('a', 40).reverse() });
    });
    await settle();
    await act(async () => { useUiStore.setState({ articleOrder: 'newest' }); useFeedStore.setState({ articles: rows('a', 40) }); });
    await settle();
    expect(markedIds().filter((id) => !['a0', 'a1'].includes(id))).toEqual([]);
  });
});

/*
 * Cycle 4 de 1.11.5-r2, N3 et N5 (WebKit) : les premières lignes d'une vue
 * entrent avec une animation (`rowSettle`) qui les tient 4 px plus bas jusqu'à
 * sa fin. L'observateur les rapporte pendant ce temps : leur place « vue » est
 * 4 px trop basse, et rien ne la relit quand l'animation finit (ni la mise en
 * page ni le défilement ne bougent). Une ligne rapportée sortie moins de 2 px
 * après son vrai passage n'était alors pas jugée dépassée : oubliée. Après un
 * aller-retour d'ordre (N3), à l'ouverture d'une vue aux vignettes (N5).
 */
describe('Marquer lu au défilement — l’animation d’entrée des lignes (N3, N5)', () => {
  beforeEach(stubEntranceStyle);
  afterEach(() => { vi.restoreAllMocks(); });

  /** Fin de l'animation d'entrée de toutes les lignes qui l'ont. */
  const endEntrance = async () => {
    const rowsIn = [...document.querySelectorAll<HTMLElement>('[data-article-id][data-stagger]')];
    for (const el of rowsIn) settled.add(el);
    await act(async () => { for (const el of rowsIn) fireEvent.animationEnd(el); });
    await frame();
    return rowsIn.length;
  };

  it('ouvrir une vue (lignes rapportées pendant leur entrée), puis défiler : toutes les lignes dépassées sont marquées', async () => {
    settle4 = 4;
    render(<ArticleList />);
    await settle(); // l'observateur rapporte les lignes pendant leur animation
    expect(await endEntrance()).toBeGreaterThan(5);
    expect(marked).not.toHaveBeenCalled();
    await scrollDown(1500);
    expect(above().length).toBeGreaterThan(10);
    expect(missed()).toEqual([]);
  });

  it('aller-retour d’ordre (Récents → Anciens → Récents), les lignes rejouent leur entrée : défiler ensuite marque tout', async () => {
    render(<ArticleList />);
    await settle();
    await scrollDown(600);
    expect(missed()).toEqual([]);
    const before = markedIds().length;
    settle4 = 4; // l'entrée n'est simulée qu'à partir d'ici
    for (const o of ['oldest', 'newest'] as const) {
      settled = new WeakSet(); // une nouvelle vue : les lignes rejouent leur entrée
      await act(async () => {
        useUiStore.setState({ articleOrder: o });
        // La même liste, lues comprises, dans l'autre ordre.
        useFeedStore.setState((st) => ({ articles: [...st.articles].reverse() }));
      });
      await settle();
      await endEntrance();
    }
    expect(markedIds().length).toBe(before); // rien de marqué par l'aller-retour
    // Chaque cran s'arrête 1 px après le vrai passage d'une ligne (le rapport arrive tôt).
    for (let y = 701; y <= 1401; y += 100) await scrollTo(y);
    expect(missed()).toEqual([]);
    expect(markedIds().filter((id) => !above().includes(id))).toEqual([]);
  });

  it('la fin de l’animation, liste immobile, ne marque rien (ni à l’ouverture, ni sur une position rendue)', async () => {
    settle4 = 4;
    render(<ArticleList />);
    await settle();
    await endEntrance();
    await settle();
    expect(marked).not.toHaveBeenCalled();
  });

  it('défiler pendant l’entrée (la ligne du haut presque dépassée), l’animation finit, on continue : rien d’oublié, rien de trop', async () => {
    settle4 = 4;
    render(<ArticleList />);
    await settle();
    // a0 : il en reste 3 px à l'écran, sa fin d'animation la fait passer au-dessus.
    await act(async () => { scroller().scrollTop = 101; fireEvent.scroll(scroller()); });
    await frame();
    await endEntrance();
    await scrollDown(1300);
    expect(missed()).toEqual([]);
    expect(markedIds().filter((id) => !above().includes(id))).toEqual([]);
  });

  it('une autre animation dans une ligne (pastille, surbrillance) finit pendant le défilement : rien d’oublié, rien de trop', async () => {
    settle4 = 4;
    render(<ArticleList />);
    await settle();
    await endEntrance();
    await scrollTo(250);
    const inner = document.querySelector('[data-article-id="a5"] h3, [data-article-id="a5"] span')!;
    await act(async () => { fireEvent.animationEnd(inner); });
    await frame();
    await scrollDown(1250);
    expect(missed()).toEqual([]);
    expect(markedIds().filter((id) => !above().includes(id))).toEqual([]);
  });

  it('remonter après la fin de l’animation ne marque rien', async () => {
    settle4 = 4;
    render(<ArticleList />);
    await settle();
    await endEntrance();
    await scrollDown(900);
    marked.mockClear();
    for (let y = 800; y >= 0; y -= 100) await scrollTo(y);
    expect(marked).not.toHaveBeenCalled();
  });

  it('lignes qui raccourcissent une fois lues (WebKit) en plus de l’entrée : tout ce qui est dépassé est marqué', async () => {
    settle4 = 4;
    shrink = 20;
    render(<ArticleList />);
    await settle();
    await endEntrance();
    await scrollDown(1500, 53);
    expect(missed()).toEqual([]);
    expect(markedIds().filter((id) => !above().includes(id))).toEqual([]);
  }, 30_000);
});

/*
 * Relecture du lot F (cycle 4) : ce que l'animation d'entrée fausse encore.
 * m-1 : une ligne qui sort par le haut AVANT la fin de son entrée. m-2 : la
 * remise sur l'article du haut lit sa place pendant l'entrée (720 → 724 au banc).
 */
describe('Marquer lu au défilement — mesurer les lignes sans leur translation d’entrée (relecture m-1, m-2)', () => {
  beforeEach(stubEntranceStyle);
  afterEach(() => { vi.restoreAllMocks(); });

  it('m-1 : la ligne du haut sort pendant son entrée (1 px de translation restant), 1 px après son vrai passage : marquée', async () => {
    settle4 = 4;
    render(<ArticleList />);
    await settle(); // vue avec 4 px de translation
    settle4 = 1; // l'animation avance
    await scrollTo(101); // a0 : vrai bas à 100 (haut de la liste) - 1, bas visible à 100 : sortie
    expect(above()).toContain('a0');
    expect(missed()).toEqual([]);
    expect(markedIds().filter((id) => !above().includes(id))).toEqual([]);
  });

  it('m-1 : défiler pendant toute l’entrée, crans fins : rien d’oublié, rien de trop', async () => {
    settle4 = 4;
    render(<ArticleList />);
    await settle();
    settle4 = 2;
    for (const y of [51, 101, 151, 201, 251, 301]) await scrollTo(y);
    expect(missed()).toEqual([]);
    expect(markedIds().filter((id) => !above().includes(id))).toEqual([]);
  });

  it('m-1 : remonter pendant l’entrée ne marque rien', async () => {
    settle4 = 4;
    render(<ArticleList />);
    await settle();
    await scrollTo(450);
    marked.mockClear();
    for (const y of [350, 250, 150, 50, 0]) await scrollTo(y);
    expect(marked).not.toHaveBeenCalled();
  });

  it('m-2 : aller-retour d’ordre, les lignes rejouent leur entrée : la liste rouvre au pixel près, rien de marqué', async () => {
    render(<ArticleList />);
    await settle();
    await scrollDown(600);
    const before = markedIds().length;
    settle4 = 4;
    for (const o of ['oldest', 'newest'] as const) {
      settled = new WeakSet();
      await act(async () => {
        useUiStore.setState({ articleOrder: o });
        useFeedStore.setState((st) => ({ articles: [...st.articles].reverse() }));
      });
      await settle();
    }
    expect(scroller().scrollTop).toBe(600);
    expect(markedIds().length).toBe(before);
  });

  it('m-2 : position relevée pendant l’entrée (défilement immédiat), retour sur la vue une fois posée : au pixel près', async () => {
    settle4 = 4;
    render(<ArticleList />);
    await settle();
    await scrollTo(250); // relevé de l'article du haut pendant l'entrée
    await act(async () => {
      useUiStore.setState({ articleOrder: 'oldest' });
      useFeedStore.setState((st) => ({ articles: [...st.articles].reverse() }));
    });
    await settle();
    settle4 = 0; // la vue d'origine revient posée
    await act(async () => {
      useUiStore.setState({ articleOrder: 'newest' });
      useFeedStore.setState((st) => ({ articles: [...st.articles].reverse() }));
    });
    await settle();
    expect(scroller().scrollTop).toBe(250);
  });
});
