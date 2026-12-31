// @vitest-environment jsdom
//
// La question de « Tout lu » annonce ce qui sera marqué : 3, pas 7, quand 4
// articles sont arrivés depuis l'affichage de la liste.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { count?: number }) => (o?.count === undefined ? k : `${k}:${o.count}`) }),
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

const rows = (n: number): Article[] => Array.from({ length: n }, (_, i) => ({
  id: `a${i}`, title: `Article ${i}`, summary: 'S', source: 'Src', sourceId: 'feed/1', content: '', author: '',
  url: `https://example.com/${i}`, published: 1_700_000_000_000 - i * 1000, read: false, starred: false, labels: [], tags: [],
}));

const feed = { id: 'feed/1', title: 'Un' };
function ask(state: { markAllCount: number | null; newInView: number }) {
  useFeedStore.setState({
    articles: rows(3), filter: 'all', selectedFeed: feed, subscriptions: [feed], searchQuery: '', randomView: false,
    loading: false, revalidating: false, continuation: null, listFailed: false, unreadCounts: { 'feed/1': 7 },
    prepareMarkAllUndo: vi.fn(), loadArticles: vi.fn(async () => {}), ...state,
  } as never);
  const c = render(<ArticleList />);
  fireEvent.click(c.getAllByRole('button', { name: 'articleList.markAllRead' })[0]);
  return c.getByRole('dialog').textContent;
}

beforeEach(() => { useUiStore.setState({ confirmMarkAllRead: true } as never); });
afterEach(cleanup);

describe('le compte de la question « Tout lu »', () => {
  it('celui du relevé, pas le compteur de la vue', () => {
    expect(ask({ markAllCount: 3, newInView: 0 })).toContain('dialog.markAllTitle:3');
  });

  it('en attendant le relevé : le compteur moins les arrivées annoncées', () => {
    expect(ask({ markAllCount: null, newInView: 4 })).toContain('dialog.markAllTitle:3');
  });

  it('rien de compté : la question reste sans chiffre', () => {
    expect(ask({ markAllCount: 0, newInView: 4 })).toContain('dialog.markAllTitleAll');
  });
});

describe('« Tout lu » : tous, ou seulement les anciens', () => {
  const older = { 1: 3, 3: 2, 7: 0 };
  const open = (confirm: boolean, name: string, over: object = {}) => {
    const markAllAsRead = vi.fn(async () => {});
    useUiStore.setState({ confirmMarkAllRead: confirm } as never);
    useFeedStore.setState({
      articles: rows(3), filter: 'all', selectedFeed: feed, subscriptions: [feed], searchQuery: '', randomView: false,
      loading: false, revalidating: false, continuation: null, listFailed: false, unreadCounts: { 'feed/1': 5 }, newInView: 0,
      prepareMarkAllUndo: vi.fn(), loadArticles: vi.fn(async () => {}), markAllAsRead, markAllCount: 5, markAllOlder: older, ...over,
    } as never);
    const c = render(<ArticleList />);
    fireEvent.click(c.getAllByRole('button', { name })[0]);
    return { c, markAllAsRead };
  };

  it('la question donne le nombre de chaque choix, et marque celui qui est coché', async () => {
    const { c, markAllAsRead } = open(true, 'articleList.markAllRead');
    expect(c.getAllByRole('radio').map((r) => [r.closest('label')!.textContent, (r as HTMLInputElement).checked])).toEqual([
      ['dialog.markAllEvery5', true], ['dialog.olderThan13', false], ['dialog.olderThan32', false], ['dialog.olderThan70', false],
    ]);
    fireEvent.click(c.getAllByRole('radio')[2]);
    expect(c.getByRole('dialog').textContent).toContain('dialog.markAllTitle:2');
    await vi.waitFor(() => { expect(c.getByRole('button', { name: 'dialog.markAllConfirm' }).getAttribute('aria-disabled')).toBeNull(); });
    fireEvent.click(c.getByRole('button', { name: 'dialog.markAllConfirm' }));
    expect(markAllAsRead).toHaveBeenCalledWith(3);
  });

  it('dans une catégorie : pas de zéro en attendant, et l’avertissement quand rien ne s’annulera', () => {
    const { c } = open(true, 'articleList.markAllRead', { selectedFeed: { id: 'user/-/label/Presse', title: 'Presse' } });
    act(() => useFeedStore.setState({ markAllCount: null, markAllOlder: null, markAllUnsure: null } as never));
    const texts = () => c.getAllByRole('radio').map((r) => r.closest('label')!.textContent);
    expect(texts()).toEqual(['dialog.markAllEvery…', 'dialog.olderThan1…', 'dialog.olderThan3…', 'dialog.olderThan7…']);
    expect(c.getByRole('dialog').textContent).not.toContain('dialog.markAllNoUndo');
    act(() => useFeedStore.setState({ markAllUnsure: 'capped' }));
    expect(texts()).toEqual(['dialog.markAllEvery', 'dialog.olderThan1', 'dialog.olderThan3', 'dialog.olderThan7']);
    expect(c.getByRole('dialog').textContent).toContain('dialog.markAllNoUndo');
  });

  it('confirmation éteinte : « Tout lu » agit aussitôt, la flèche pose la question', () => {
    const { c, markAllAsRead } = open(false, 'articleList.markAllRead');
    expect(markAllAsRead).toHaveBeenCalledTimes(1);
    expect(c.queryByRole('dialog')).toBeNull();
    fireEvent.click(c.getAllByRole('button', { name: 'articleList.markOlder' })[0]);
    expect((c.getAllByRole('radio')[1] as HTMLInputElement).checked).toBe(true);
    expect(markAllAsRead).toHaveBeenCalledTimes(1);
  });

  it('confirmation allumée : pas de flèche, le choix est dans la question', () => {
    const { c } = open(true, 'articleList.markAllRead');
    expect(c.queryByRole('button', { name: 'articleList.markOlder' })).toBeNull();
  });

  // Elle portait le nom du nouveau flux et le nombre de l'ancien : « 3 articles »
  // pour un flux de 70, et valider en marquait 70.
  it.each([
    ['un autre flux', { selectedFeed: { id: 'feed/2', title: 'Deux' } }],
    ['un autre filtre', { filter: 'unread' }],
  ])('%s ouvert sous la question : elle se referme', (_n, change) => {
    const { c, markAllAsRead } = open(true, 'articleList.markAllRead');
    expect(c.queryByRole('dialog')).not.toBeNull();
    act(() => useFeedStore.setState(change as never));
    expect(c.queryByRole('dialog')).toBeNull();
    expect(markAllAsRead).not.toHaveBeenCalled();
  });

  it('un article qui arrive ou un compteur qui bouge la laisse ouverte', () => {
    const { c } = open(true, 'articleList.markAllRead');
    act(() => useFeedStore.setState({ articles: rows(4), newInView: 1, unreadCounts: { 'feed/1': 6 } } as never));
    expect(c.queryByRole('dialog')).not.toBeNull();
  });
});
