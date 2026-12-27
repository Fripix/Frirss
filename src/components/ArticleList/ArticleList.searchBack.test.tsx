// @vitest-environment jsdom
//
// Campagne 1.12.0-r5, A6 : sur Android, le retour avec la recherche ouverte
// quittait FriRSS au lieu de fermer la recherche. L'historique du navigateur
// est rejoué ici : une pile d'entrées, `popstate` livré plus tard.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useState } from 'react';
import { render, cleanup, fireEvent, act, screen } from '@testing-library/react';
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
  fetchStreamPage: vi.fn(async () => ({ items: [], continuation: null })), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(), setArticleLabel: vi.fn(async () => {}),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(async () => []),
}));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));

import ArticleList from './ArticleList';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { fixedBackLayers } from '../../lib/historyLayers';
import { resetBackLayers, useAndroidBack, useBackLayer } from '../../hooks/useAndroidBack';

const ANDROID = 'Mozilla/5.0 (Linux; Android 17; Pixel) AppleWebKit/537.36 Chrome/145.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 Safari/605.1.15';

const rows: Article[] = Array.from({ length: 5 }, (_, i) => ({
  id: `a${i}`, title: `Article ${i}`, summary: 'S', source: 'Src', sourceId: 'feed/1', content: '', author: '',
  url: `https://example.com/${i}`, published: 1_700_000_000_000 - i * 1000, read: true, starred: false, labels: [], tags: [],
}));

let ua = ANDROID;
let entries: unknown[] = [];
let at = 0;
let left = false; // un retour sans entrée à nous : l'app est quittée
let sheet = false;
let setSheet: (open: boolean) => void = () => {};

/** Ce qu'`App.tsx` branche : la liste cède sa place à l'article en 2 colonnes (`replaced`). */
function Shell({ replaced = false }: { replaced?: boolean }) {
  const searching = useFeedStore((s) => !!s.searchQuery);
  const article = useFeedStore((s) => s.selectedArticle !== null);
  const sidebarVisible = useUiStore((s) => s.sidebarVisible);
  useAndroidBack(fixedBackLayers('mobile', { searching, article, readingFocus: false, sidebarVisible, preferencesOpen: false }), {
    search: () => useFeedStore.getState().clearSearch(),
    article: () => useFeedStore.setState({ selectedArticle: null }),
    focus: () => {}, drawer: () => useUiStore.setState({ sidebarVisible: false }), prefs: () => {},
  });
  return <>{!(replaced && article) && <ArticleList />}<Sheet /></>;
}
function Sheet() {
  const [open, setOpen] = useState(false);
  sheet = open;
  setSheet = setOpen;
  useBackLayer(open, () => setSheet(false));
  return null;
}

const settle = () => act(async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)); });
const back = async () => {
  if (at === 0) { left = true; return; }
  act(() => { at--; window.dispatchEvent(new PopStateEvent('popstate', { state: entries[at] })); });
  await settle();
};
const st = () => useFeedStore.getState();
const field = () => document.querySelector<HTMLInputElement>('[data-search-input]');
const openSearch = async () => { act(() => { window.dispatchEvent(new CustomEvent('frirss:open-search')); }); await settle(); };
const submit = async (words: string) => {
  fireEvent.change(field()!, { target: { value: words } });
  fireEvent.submit(field()!.closest('form')!);
  await settle();
  act(() => useFeedStore.setState({ articles: rows, searchResults: rows }));
};
const openArticle = async () => { act(() => useFeedStore.setState({ selectedArticle: rows[1] })); await settle(); };
const start = async (props = {}) => { const view = render(<Shell {...props} />); await settle(); return view; };

beforeEach(() => {
  ua = ANDROID; entries = [null]; at = 0; left = false;
  vi.spyOn(navigator, 'userAgent', 'get').mockImplementation(() => ua);
  vi.spyOn(window.history, 'state', 'get').mockImplementation(() => entries[at]);
  vi.spyOn(window.history, 'pushState').mockImplementation((state) => { entries = [...entries.slice(0, at + 1), state]; at++; });
  vi.spyOn(window.history, 'go').mockImplementation((delta = 0) => {
    setTimeout(() => { at = Math.max(0, at + delta); window.dispatchEvent(new PopStateEvent('popstate', { state: entries[at] })); }, 0);
  });
  resetBackLayers();
  localStorage.clear();
  useUiStore.setState({ layoutMode: 'mobile', sidebarVisible: false } as never);
  useFeedStore.setState({
    articles: rows, selectedArticle: null, selectedFeed: { id: 'feed/1', title: 'F' } as never, filter: 'all', continuation: null,
    loading: false, loadingMore: false, revalidating: false, searchQuery: '', searchResults: [], listFailed: false, randomView: false, randomDraw: 0,
  } as never);
});
afterEach(() => { cleanup(); resetBackLayers(); vi.restoreAllMocks(); });

describe('Retour Android — la recherche se ferme avant l’app', () => {
  it('barre ouverte, rien de cherché : le retour la ferme, le suivant quitte', async () => {
    await start();
    await openSearch();
    await back();
    expect(field()).toBeNull();
    expect(left).toBe(false);
    await back();
    expect(left).toBe(true);
  });

  it('résultats affichés : un seul retour ferme la barre et les résultats', async () => {
    await start();
    await openSearch(); await submit('debian');
    expect(at).toBe(1); // envoyer ne pousse rien de plus
    await back();
    expect([field(), st().searchQuery, at, left]).toEqual([null, '', 0, false]);
    // Rouverte, la barre est vide.
    await openSearch();
    expect(field()!.value).toBe('');
  });

  it('article ouvert depuis les résultats : retour aux résultats, puis fin de la recherche, puis sortie', async () => {
    await start();
    await openSearch(); await submit('debian'); await openArticle();
    await back();
    expect([st().selectedArticle, st().searchQuery]).toEqual([null, 'debian']);
    expect(field()!.value).toBe('debian');
    await back();
    expect([st().searchQuery, left]).toEqual(['', false]);
    await back();
    expect(left).toBe(true);
  });

  it('en 2 colonnes, l’article remplace la liste : pareil, et aucune entrée n’est refaite', async () => {
    await start({ replaced: true });
    await openSearch(); await submit('debian'); await openArticle();
    const pushed = vi.mocked(window.history.pushState).mock.calls.length;
    await back();
    expect([st().selectedArticle, st().searchQuery, at]).toEqual([null, 'debian', 1]);
    await back();
    expect([st().searchQuery, at, left]).toEqual(['', 0, false]);
    expect(pushed).toBe(2);
    expect(window.history.pushState).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['sa croix', () => fireEvent.click(screen.getByRole('button', { name: 'articleList.closeSearch' }))],
    ['Échap', () => fireEvent.keyDown(field()!, { key: 'Escape' })],
    ['un changement de flux', () => act(() => st().selectView({ id: 'feed/2', title: 'G' } as never, 'all'))],
  ])('fermée par %s : son entrée est rendue, le retour suivant quitte', async (_how, close) => {
    await start();
    await openSearch(); await submit('debian');
    close();
    await settle();
    expect([field(), st().searchQuery, at]).toEqual([null, '', 0]);
    await back();
    expect(left).toBe(true);
  });

  it('une nouvelle recherche garde la même entrée', async () => {
    await start();
    await openSearch(); await submit('debian'); await submit('linux');
    expect(at).toBe(1);
    await back();
    expect([st().searchQuery, at]).toEqual(['', 0]);
  });

  it('le tiroir ou une feuille ouverts par-dessus se ferment d’abord, eux seuls', async () => {
    await start();
    await openSearch(); await submit('debian');
    act(() => useUiStore.setState({ sidebarVisible: true })); await settle();
    act(() => setSheet(true)); await settle();
    await back();
    expect([sheet, useUiStore.getState().sidebarVisible, st().searchQuery]).toEqual([false, true, 'debian']);
    await back();
    expect([useUiStore.getState().sidebarVisible, st().searchQuery]).toEqual([false, 'debian']);
    await back();
    expect([st().searchQuery, left]).toEqual(['', false]);
  });

  it('un flux choisi dans le tiroir pendant une recherche : les deux entrées sont rendues d’un coup', async () => {
    await start();
    await openSearch(); await submit('debian');
    act(() => useUiStore.setState({ sidebarVisible: true })); await settle();
    act(() => { useUiStore.setState({ sidebarVisible: false }); st().selectView({ id: 'feed/2', title: 'G' } as never, 'all'); });
    await settle();
    expect(window.history.go).toHaveBeenCalledTimes(1);
    expect([st().searchQuery, at]).toEqual(['', 0]);
  });

  it.each([['iPhone', IPHONE], ['ordinateur', DESKTOP]])('%s : rien n’est écrit dans l’historique', async (_name, agent) => {
    ua = agent;
    await start();
    await openSearch(); await submit('debian'); await openArticle();
    act(() => useFeedStore.setState({ selectedArticle: null }));
    fireEvent.click(screen.getByRole('button', { name: 'articleList.closeSearch' }));
    await settle();
    expect(window.history.pushState).not.toHaveBeenCalled();
    expect(window.history.go).not.toHaveBeenCalled();
    expect([field(), st().searchQuery]).toEqual([null, '']);
  });
});
