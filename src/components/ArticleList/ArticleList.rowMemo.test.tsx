// @vitest-environment jsdom
//
// MIN-5 (campagne 1.11.5-r3) : avec « Marquer lu au défilement » et un millier
// de lignes montées, chaque marquage coûtait 150 à 440 ms par image dans
// Safari. Le marquage ne change qu'UNE ligne, mais toutes se rendaient à
// nouveau : aucune n'était mémoïsée, et chacune recevait une dizaine de
// rappels recréés à chaque rendu de la liste.
//
// Ces tests tiennent les deux moitiés du correctif :
// - un changement d'article ne rend que sa ligne (ou sa carte) ;
// - tout ce qu'une ligne montre la rend à nouveau quand il change ;
// - les gestes d'une ligne qui ne s'est pas rendue agissent sur l'état du
//   moment (article, vue, disposition), jamais sur celui de son dernier rendu.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import type { Article } from '../../types';

// Un rendu de ligne ou de carte = un appel à `timeAgo` pour son heure : le
// compteur est rangé par date de publication, unique par article ici.
const renders = vi.hoisted(() => new Map<number, number>());
vi.mock('../../lib/timeAgo', () => ({
  timeAgo: (ts: number) => { renders.set(ts, (renders.get(ts) ?? 0) + 1); return `t${ts}`; },
}));
vi.mock('react-i18next', () => {
  const t = (k: string) => k;
  return { useTranslation: () => ({ t, i18n: { language: 'fr' } }), initReactI18next: { type: '3rdParty', init: () => {} } };
});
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
vi.mock('./SavedCategoryPicker', () => ({ default: () => null }));
const bp = vi.hoisted(() => ({ value: 'desktop' as 'desktop' | 'tablet' | 'mobile' }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => bp.value }));
vi.mock('../../lib/viewTransition', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/viewTransition')>();
  return { ...real, canMorph: vi.fn(() => false) };
});

vi.mock('../../utils/dates', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../utils/dates')>();
  return { ...real, groupByDate: vi.fn(real.groupByDate) };
});
vi.mock('../../lib/orphanSeparators', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/orphanSeparators')>();
  return { ...real, markOrphanSeparators: vi.fn(real.markOrphanSeparators) };
});

import ArticleList from './ArticleList';
import { groupByDate } from '../../utils/dates';
import { markOrphanSeparators } from '../../lib/orphanSeparators';
import { useFeedStore, READ_LATER_LABEL } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { canMorph } from '../../lib/viewTransition';
import { DEFAULT_ROW_ACTIONS } from '../../lib/rowActions';

const NOW = new Date('2026-12-20T12:00:30Z').getTime();
const N = 12;
const published = (i: number) => NOW - (i + 1) * 3_600_000;
const rows = (n = N): Article[] => Array.from({ length: n }, (_, i) => ({
  id: `a${i}`, title: `Article ${i}`, summary: `Résumé ${i}`, source: 'Src', sourceId: 'feed/1', content: '', author: '',
  url: `https://example.com/${i}`, published: published(i), read: false, starred: false, labels: [], tags: [],
}));
const FEED = { id: 'feed/1', title: 'Flux' };

type Layout = 'preview' | 'normal' | 'compact' | 'grid' | 'mobile';
function show(layout: Layout = 'preview', state: Record<string, unknown> = {}) {
  bp.value = layout === 'mobile' ? 'mobile' : 'desktop';
  useUiStore.setState({
    panelLayout: layout === 'grid' ? 'grid' : '3',
    viewMode: layout === 'grid' || layout === 'mobile' ? 'preview' : layout,
    rowActions: DEFAULT_ROW_ACTIONS,
  } as never);
  useFeedStore.setState({
    articles: rows(), filter: 'all', selectedFeed: FEED, selectedArticle: null, subscriptions: [FEED], unreadCounts: { 'feed/1': N },
    searchQuery: '', randomView: false, randomDraw: 0,
    loading: false, revalidating: false, continuation: null, listFailed: false,
    ...state,
  } as never);
  const c = render(<ArticleList />);
  renders.clear();
  return c;
}
const rowEl = (c: ReturnType<typeof render>, i: number) => c.container.querySelector<HTMLElement>(`[data-article-id="a${i}"]`)!;
const inRow = (c: ReturnType<typeof render>, i: number, label: string) =>
  rowEl(c, i).querySelector<HTMLElement>(`button[aria-label="${label}"]`)!;
const article = (i: number) => useFeedStore.getState().articles.find((a) => a.id === `a${i}`)!;
/** Les lignes rendues depuis le dernier `renders.clear()`. */
const rendered = () => rows().map((_, i) => i).filter((i) => (renders.get(published(i)) ?? 0) > 0);
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  renders.clear();
  localStorage.clear();
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  useUiStore.setState({ confirmMarkAllRead: false, showDateSeparators: true, gridDateSeparators: false, showListFavicons: false, showSourceInFeed: false, markReadOnScroll: false } as never);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const LAYOUTS: Layout[] = ['preview', 'normal', 'compact', 'grid', 'mobile'];

describe('un marquage ne rend que la ligne marquée (MIN-5)', () => {
  for (const layout of LAYOUTS) {
    it(`${layout} : marquer lu au défilement (implicite) ne rend que sa ligne`, async () => {
      const c = show(layout);
      await act(async () => { await useFeedStore.getState().toggleRead(article(4), { implicit: true }); });
      await settle();
      expect(rendered()).toEqual([4]);
      expect(rowEl(c, 4).querySelector('button[aria-label="articleRow.markUnread"]')).not.toBeNull();
    });

    it(`${layout} : le ✓ de la ligne ne rend que sa ligne`, async () => {
      const c = show(layout);
      await act(async () => { fireEvent.click(inRow(c, 2, 'articleRow.markRead')); });
      await settle();
      expect(article(2).read).toBe(true);
      expect(rendered()).toEqual([2]);
    });

    it(`${layout} : l’étoile d’une ligne ne rend que sa ligne`, async () => {
      const c = show(layout);
      await act(async () => { fireEvent.click(inRow(c, 7, 'readingPane.star')); });
      await settle();
      expect(article(7).starred).toBe(true);
      expect(rendered()).toEqual([7]);
    });
  }

  it('ouvrir un article ne rend que la ligne qui le devient et celle qui ne l’est plus', async () => {
    const c = show('preview', { selectedArticle: rows()[1] });
    await act(async () => { fireEvent.click(rowEl(c, 5)); });
    await settle();
    expect(useFeedStore.getState().selectedArticle?.id).toBe('a5');
    expect(rendered()).toEqual([1, 5]);
    expect(rowEl(c, 5).getAttribute('aria-current')).toBe('true');
    expect(rowEl(c, 1).getAttribute('aria-current')).toBeNull();
  });

  it('un relevé des compteurs (rien d’affiché par les lignes) ne rend aucune ligne', async () => {
    show('preview');
    act(() => { useFeedStore.setState({ unreadCounts: { 'feed/1': 3 } } as never); });
    expect(rendered()).toEqual([]);
  });
});

describe('une ligne se rend quand ce qu’elle montre change', () => {
  it('l’article change ailleurs (volet, raccourci) : titre, lu, favori, À lire plus tard, étiquettes', async () => {
    const c = show('preview');
    act(() => {
      useFeedStore.setState((s) => ({
        articles: s.articles.map((a) => (a.id === 'a3'
          ? { ...a, title: 'Nouveau titre', read: true, starred: true, labels: [READ_LATER_LABEL] }
          : a)),
      }));
    });
    expect(rendered()).toEqual([3]);
    const row = rowEl(c, 3);
    expect(row.textContent).toContain('Nouveau titre');
    expect(row.hasAttribute('data-unread')).toBe(false);
    expect(row.querySelector('button[aria-label="readingPane.star"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(row.querySelector('button[aria-label="sidebar.readLater"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(row.querySelector('button[aria-label="articleRow.markUnread"]')).not.toBeNull();
  });

  it('la densité change : toutes les lignes', () => {
    const c = show('preview');
    act(() => { useUiStore.setState({ viewMode: 'compact' } as never); });
    expect(rendered()).toHaveLength(N);
    expect(rowEl(c, 0).querySelector('h3')).toBeNull();
  });

  it('la source affichée, les icônes des flux et les boutons de ligne : toutes les lignes', () => {
    const c = show('preview');
    act(() => { useUiStore.setState({ showSourceInFeed: true } as never); });
    expect(rendered()).toHaveLength(N);
    expect(rowEl(c, 0).querySelector('[data-theme="list-source"]')).not.toBeNull();
    renders.clear();
    act(() => { useUiStore.setState({ showListFavicons: true } as never); });
    expect(rendered()).toHaveLength(N);
    renders.clear();
    act(() => { useUiStore.setState({ rowActions: { ...DEFAULT_ROW_ACTIONS, star: false } } as never); });
    expect(rendered()).toHaveLength(N);
    expect(rowEl(c, 0).querySelector('button[aria-label="readingPane.star"]')).toBeNull();
  });

  it('une recherche marque son terme dans chaque ligne', () => {
    const c = show('preview');
    act(() => { useFeedStore.setState({ searchQuery: 'Article' } as never); });
    expect(rowEl(c, 0).querySelector('mark')?.textContent).toBe('Article');
  });

  it('une minute passe : l’heure relative suit au rendu suivant de la liste', () => {
    show('preview');
    vi.setSystemTime(NOW + 60_000);
    act(() => { useFeedStore.setState({ unreadCounts: { 'feed/1': 3 } } as never); });
    expect(rendered()).toHaveLength(N);
  });
});

describe('les gestes d’une ligne lisent l’état du moment', () => {
  for (const layout of LAYOUTS) {
    it(`${layout} : ✓ sur un article marqué lu ailleurs le remet en non lu`, async () => {
      const c = show(layout);
      await act(async () => { await useFeedStore.getState().toggleRead(article(3), { implicit: true }); });
      await act(async () => { fireEvent.click(inRow(c, 3, 'articleRow.markUnread')); });
      expect(article(3).read).toBe(false);
    });

    it(`${layout} : l’étoile et À lire plus tard changés ailleurs s’inversent depuis la ligne`, async () => {
      const c = show(layout);
      await act(async () => { await useFeedStore.getState().toggleStar(article(1)); });
      await act(async () => { await useFeedStore.getState().toggleReadLater(article(1)); });
      expect(article(1).starred).toBe(true);
      expect(article(1).labels).toContain(READ_LATER_LABEL);
      await act(async () => { fireEvent.click(inRow(c, 1, 'readingPane.star')); });
      await act(async () => { fireEvent.click(inRow(c, 1, 'sidebar.readLater')); });
      expect(article(1).starred).toBe(false);
      expect(article(1).labels).not.toContain(READ_LATER_LABEL);
    });

    it(`${layout} : le menu ouvert après un changement de vue (sans rendu de la ligne) s’affiche`, () => {
      const c = show(layout);
      // La vue change, la liste reste : aucune ligne ne se rend.
      act(() => { useFeedStore.setState({ filter: 'unread' } as never); });
      expect(rendered()).toEqual([]);
      fireEvent.contextMenu(rowEl(c, 2), { clientX: 10, clientY: 10 });
      expect(c.queryByText('articleRow.copyLink')).not.toBeNull();
    });

    it(`${layout} : le clic ouvre l’article tel qu’il est maintenant`, async () => {
      const c = show(layout);
      await act(async () => { await useFeedStore.getState().toggleStar(article(6)); });
      await act(async () => { fireEvent.click(rowEl(c, 6)); });
      expect(useFeedStore.getState().selectedArticle).toMatchObject({ id: 'a6', starred: true });
    });
  }

  it('Entrée sur la ligne ouvre l’article tel qu’il est maintenant', async () => {
    const c = show('preview');
    await act(async () => { await useFeedStore.getState().toggleStar(article(6)); });
    await act(async () => { fireEvent.keyDown(rowEl(c, 6), { key: 'Enter' }); });
    expect(useFeedStore.getState().selectedArticle).toMatchObject({ id: 'a6', starred: true });
  });

  it('le clic suit la disposition du moment (morphing du titre)', async () => {
    const c = show('preview');
    act(() => { useUiStore.setState({ panelLayout: '2' } as never); });
    vi.mocked(canMorph).mockClear();
    await act(async () => { fireEvent.click(rowEl(c, 2)); });
    expect(vi.mocked(canMorph)).toHaveBeenCalledWith(expect.objectContaining({ listIsReplaced: true }));
  });

  it('« Ouvrir à la source » sélectionne l’article tel qu’il est maintenant', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const c = show('preview');
    await act(async () => { await useFeedStore.getState().toggleStar(article(5)); });
    await act(async () => { fireEvent.click(rowEl(c, 5).querySelector('[aria-label="articleRow.openSource"]')!); });
    expect(open).toHaveBeenCalled();
    expect(useFeedStore.getState().selectedArticle).toMatchObject({ id: 'a5', starred: true });
    open.mockRestore();
  });

  it('titre ouvert en arrière-plan : marque lu l’article remis en non lu ailleurs', async () => {
    const c = show('preview', { articles: rows().map((a) => (a.id === 'a4' ? { ...a, read: true } : a)) });
    await act(async () => { await useFeedStore.getState().toggleRead(article(4)); });
    expect(article(4).read).toBe(false);
    await act(async () => {
      rowEl(c, 4).querySelector('a.article-title-link')!.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    });
    expect(article(4).read).toBe(true);
  });

  it('le glisser vers la barre latérale emporte l’article tel qu’il est maintenant', async () => {
    const c = show('preview');
    await act(async () => { await useFeedStore.getState().toggleStar(article(8)); });
    const data = new Map<string, string>();
    const dataTransfer = { setData: (k: string, v: string) => data.set(k, v), setDragImage: () => {}, effectAllowed: 'all' };
    fireEvent.dragStart(rowEl(c, 8), { dataTransfer });
    expect(JSON.parse(data.get('application/frirss-article-json')!)).toMatchObject({ id: 'a8', starred: true });
  });

  it('« Tout lu au-dessus » et « en dessous » du menu partent de l’article du menu', async () => {
    const markReadRelative = vi.fn(async () => {});
    const c = show('preview', { markReadRelative });
    act(() => { useFeedStore.setState({ filter: 'unread' } as never); });
    fireEvent.contextMenu(rowEl(c, 5), { clientX: 10, clientY: 10 });
    await act(async () => { fireEvent.click(c.getByText('articleRow.markAboveRead')); });
    fireEvent.contextMenu(rowEl(c, 5), { clientX: 10, clientY: 10 });
    await act(async () => { fireEvent.click(c.getByText('articleRow.markBelowRead')); });
    expect(markReadRelative).toHaveBeenCalledTimes(2);
    expect(markReadRelative.mock.calls.map((call) => (call as unknown as [Article])[0].id)).toEqual(['a5', 'a5']);
  });

  describe('balayage (téléphone)', () => {
    const at = (x: number) => ({ touches: [{ clientX: x, clientY: 100 }] });
    const swipe = (el: Element, toX: number) => {
      fireEvent.touchStart(el, at(100));
      for (let i = 1; i <= 10; i++) fireEvent.touchMove(el, at(100 + ((toX - 100) * i) / 10));
      fireEvent.touchEnd(el);
    };

    it('vers la gauche sur un article marqué lu ailleurs : le remet en non lu', async () => {
      const c = show('mobile');
      await act(async () => { await useFeedStore.getState().toggleRead(article(2), { implicit: true }); });
      swipe(rowEl(c, 2), 0);
      await settle();
      expect(article(2).read).toBe(false);
    });

    it('vers la droite sur un article mis à lire plus tard ailleurs : l’en retire', async () => {
      const c = show('mobile');
      await act(async () => { await useFeedStore.getState().toggleReadLater(article(2)); });
      expect(article(2).labels).toContain(READ_LATER_LABEL);
      swipe(rowEl(c, 2), 200);
      await settle();
      expect(article(2).labels).not.toContain(READ_LATER_LABEL);
    });
  });
});

describe('ce qu’un marquage ne refait plus (MIN-5)', () => {
  it('les bandes de dates ne sont pas regroupées : mêmes jours, mêmes comptes', async () => {
    const c = show('preview');
    const bands = () => [...c.container.querySelectorAll('.date-separator')].map((b) => b.textContent);
    const before = bands();
    vi.mocked(groupByDate).mockClear();
    await act(async () => { await useFeedStore.getState().toggleRead(article(4), { implicit: true }); });
    await settle();
    expect(vi.mocked(groupByDate)).not.toHaveBeenCalled();
    expect(bands()).toEqual(before);
    expect(rowEl(c, 4).hasAttribute('data-unread')).toBe(false);
  });

  it('une ligne retirée (✓ sous Non lus) : les bandes sont regroupées', async () => {
    const c = show('preview', { filter: 'unread' });
    vi.mocked(groupByDate).mockClear();
    await act(async () => { fireEvent.click(inRow(c, 4, 'articleRow.markRead')); });
    await settle();
    expect(rowEl(c, 4)).toBeNull();
    expect(vi.mocked(groupByDate)).toHaveBeenCalled();
  });

  it('minuit passé : les bandes sont regroupées au rendu suivant', () => {
    show('preview');
    vi.mocked(groupByDate).mockClear();
    vi.setSystemTime(NOW + 86_400_000);
    act(() => { useFeedStore.setState({ unreadCounts: { 'feed/1': 3 } } as never); });
    expect(vi.mocked(groupByDate)).toHaveBeenCalled();
  });

  it('la barre de la liste ne se remesure que si le compte change de nombre de chiffres', () => {
    useUiStore.setState({ topbarVisible: true } as never);
    show('preview');
    act(() => { useFeedStore.setState({ unreadCounts: { 'feed/1': 11 } } as never); });
    vi.mocked(markOrphanSeparators).mockClear();
    act(() => { useFeedStore.setState({ unreadCounts: { 'feed/1': 10 } } as never); });
    expect(vi.mocked(markOrphanSeparators)).not.toHaveBeenCalled();
    act(() => { useFeedStore.setState({ unreadCounts: { 'feed/1': 9 } } as never); });
    expect(vi.mocked(markOrphanSeparators)).toHaveBeenCalled();
    vi.mocked(markOrphanSeparators).mockClear();
    act(() => { useFeedStore.setState({ unreadCounts: { 'feed/1': 0 } } as never); });
    expect(vi.mocked(markOrphanSeparators)).toHaveBeenCalled();
  });
});

describe('suite de la relecture du lot F', () => {
  it('m1 : l’heure relative d’une ligne suit son âge, même sans changement de minute de l’horloge', () => {
    // Publié 40 s avant le rendu (« à l'instant »), puis 25 s plus tard la liste
    // se rend dans la même minute d'horloge : l'article a passé 1 min.
    const fresh = { ...rows()[0], id: 'fresh', published: NOW - 40_000 };
    const c = show('preview', { articles: [fresh, ...rows().slice(1)] });
    expect(c.container.querySelector('[data-article-id="fresh"]')).not.toBeNull();
    vi.setSystemTime(NOW + 25_000);
    act(() => { useFeedStore.setState({ unreadCounts: { 'feed/1': 3 } } as never); });
    expect(renders.get(NOW - 40_000) ?? 0).toBeGreaterThan(0);
    // Les autres, dont l'âge en minutes n'a pas bougé, ne se rendent pas.
    expect(rendered()).toEqual([]);
  });

  it('m2 : tablette, tiroir refermé : la barre de la liste se remesure (bouton de la barre latérale revenu)', () => {
    useUiStore.setState({ sidebarVisible: true } as never);
    show('preview');
    bp.value = 'tablet';
    act(() => { useUiStore.setState({ panelLayout: '2' } as never); });
    vi.mocked(markOrphanSeparators).mockClear();
    act(() => { useUiStore.setState({ sidebarVisible: false } as never); });
    expect(vi.mocked(markOrphanSeparators)).toHaveBeenCalled();
  });
});
