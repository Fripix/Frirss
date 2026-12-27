// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';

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

const row = (n: number) => ({ id: `a${n}`, title: `Titre ${n}`, summary: '', content: '', author: '', url: `https://x.example/${n}`, source: 'Flux', sourceId: 'feed/1', published: 1_700_000_000_000 - n, read: false, starred: false, labels: [], tags: [] });
const showSavedList = vi.fn(async () => {}); const loadNewArticles = vi.fn(async () => {}); const markAllAsRead = vi.fn(async () => {}); const markReadRelative = vi.fn(async () => {});
function show(state: Record<string, unknown>) {
  useFeedStore.setState({
    articles: [], filter: 'unread', selectedFeed: null, searchQuery: '', randomView: false, randomDraw: 0, newInView: 0,
    loading: false, revalidating: false, continuation: null, listFailed: false, serverRefused: false, searchResults: [], serverSlow: null, savedList: null,
    searchScan: { running: false, scanned: 0, done: true, stopped: false, error: null },
    showSavedList, loadNewArticles, markAllAsRead, markReadRelative, ...state,
  } as never);
  return render(<ArticleList />);
}
const waiting = { loading: true, revalidating: true };
const rows = { articles: [row(1), row(2)] };

beforeEach(() => { vi.clearAllMocks(); useUiStore.setState({ showDateSeparators: false, showNewArticlesPill: true, confirmMarkAllRead: true } as never); Element.prototype.scrollTo = vi.fn() as never; });
afterEach(cleanup);

/* Serveur joignable mais muet : 50 à 75 s de lignes grises, sans un mot. */
describe('liste — le serveur met du temps à répondre', () => {
  it('une attente ordinaire ne montre rien de plus, la région annoncée est là, vide', () => {
    const c = show(waiting);
    expect(c.queryByText('emptyState.serverSlow')).toBeNull();
    expect(c.queryByText('emptyState.serverSlowAction')).toBeNull();
    expect([...c.container.querySelectorAll('[role="status"]')].some((e) => e.textContent === '')).toBe(true);
  });

  it('le message arrive sans prendre le focus, dans une région déjà montée, et les lignes d’attente restent', () => {
    const c = show(waiting);
    const regions = [...c.container.querySelectorAll('[role="status"]')];
    const focused = document.activeElement;
    act(() => { useFeedStore.setState({ serverSlow: 'kept' }); });
    expect(regions.filter((e) => e.isConnected && e.textContent === 'emptyState.serverSlow')).toHaveLength(1);
    expect(document.activeElement).toBe(focused);
    expect(c.getByRole('button', { name: 'emptyState.serverSlowAction' })).toBeTruthy();
    expect(c.container.querySelector('[data-list-skeleton]')).not.toBeNull();
  });

  it('rien de gardé : le message, sans bouton', () => {
    const c = show({ ...waiting, serverSlow: 'none' });
    expect(c.getByText('emptyState.serverSlowHint')).toBeTruthy();
    expect(c.queryByText('emptyState.serverSlowAction')).toBeNull();
  });

  it('le bouton demande la liste gardée, le focus va à la liste et non au vide', () => {
    const c = show({ ...waiting, serverSlow: 'kept' });
    fireEvent.click(c.getByText('emptyState.serverSlowAction'));
    expect(showSavedList).toHaveBeenCalledTimes(1);
    expect((document.activeElement as HTMLElement).hasAttribute('data-article-scroll')).toBe(true);
  });

  it('hors d’un chargement, le message ne se montre jamais', () => {
    const c = show({ ...rows, serverSlow: 'kept' });
    expect(c.queryByText('emptyState.serverSlow')).toBeNull();
  });
});

describe('liste — la liste gardée est à l’écran', () => {
  it('le serveur a répondu : le bandeau le dit, même pastille désactivée, et charge la liste à jour', () => {
    useUiStore.setState({ showNewArticlesPill: false } as never);
    const c = show({ ...rows, savedList: 'answered' });
    const button = c.container.querySelector<HTMLElement>('.new-articles-banner__load')!;
    expect(button.textContent).toContain('articleList.savedListUpdate');
    fireEvent.click(button);
    expect(loadNewArticles).toHaveBeenCalledTimes(1);
  });

  it('bandeau fermé : le pied de la liste garde le chemin', () => {
    const c = show({ ...rows, savedList: 'answered' });
    fireEvent.click(c.container.querySelector<HTMLElement>('.new-articles-banner__dismiss')!);
    expect(c.container.querySelector('.new-articles-banner')).toBeNull();
    fireEvent.click(c.getByText('articleList.savedListUpdate'));
    expect(loadNewArticles).toHaveBeenCalledTimes(1);
  });

  it('en bas, ni « fin de la liste » ni « Tout marquer lu »', () => {
    const c = show({ ...rows, savedList: 'waiting' });
    expect(c.getByText('articleList.savedListEnd')).toBeTruthy();
    expect(c.queryByText('articleList.endOfList')).toBeNull();
    expect(c.queryByText('articleList.endOfListMarkRead')).toBeNull();
    expect(c.container.querySelector('.new-articles-banner')).toBeNull();
  });

  it('« Tout lu » de la barre : pas de question, le store refuse et le dit', () => {
    const c = show({ ...rows, savedList: 'answered' });
    const all = c.container.querySelector<HTMLElement>('[aria-label="articleList.markAllRead"]') ?? c.queryAllByText('articleList.markAllRead')[0]?.closest('button');
    expect(all).toBeTruthy();
    fireEvent.click(all!);
    expect(markAllAsRead).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
  });

  it('sans liste gardée, le bas et le bandeau restent ceux d’avant', () => {
    const c = show({ ...rows, newInView: 3 });
    expect(c.queryByText('articleList.savedListEnd')).toBeNull();
    expect(c.container.querySelector('.new-articles-banner')!.textContent).toContain('refresh.newArticles');
  });
});
