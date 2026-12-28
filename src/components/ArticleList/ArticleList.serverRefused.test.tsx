// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';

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

function show(state: Record<string, unknown>) {
  useFeedStore.setState({
    articles: [], filter: 'unread', selectedFeed: null, searchQuery: '', randomView: false, randomDraw: 0,
    loading: false, revalidating: false, continuation: null, listFailed: true, serverRefused: false, searchResults: [],
    searchScan: { running: false, scanned: 0, done: true, stopped: false, error: null },
    ...state,
  } as never);
  return render(<ArticleList />);
}

beforeEach(() => { vi.clearAllMocks(); useUiStore.setState({ showDateSeparators: true } as never); });
afterEach(cleanup);

/* Campagne 1.11.2, m3 : un mot de passe d'API changé donnait le message
 * générique « Impossible de charger les articles ». */
describe('liste en échec — FreshRSS refuse le mot de passe d’API', () => {
  it('le dit, et dit où le changer', () => {
    const c = show({ serverRefused: true });
    expect(c.queryByText('emptyState.serverRefused')).not.toBeNull();
    expect(c.queryByText('emptyState.serverRefusedHint')).not.toBeNull();
    expect(c.queryByText('emptyState.loadFailed')).toBeNull();
  });

  it('une autre panne garde le message générique', () => {
    const c = show({ serverRefused: false });
    expect(c.queryByText('emptyState.loadFailed')).not.toBeNull();
    expect(c.queryByText('emptyState.serverRefused')).toBeNull();
  });

  it('« Réessayer » reste proposé', () => {
    const c = show({ serverRefused: true });
    expect(c.queryByText('emptyState.loadFailedAction')).not.toBeNull();
  });

  // Première ouverture ratée : la barre latérale est vide elle aussi.
  it.each([[[], 1], [[{ id: 'feed/1', title: 'Un' }], 0]])('« Réessayer » relit aussi les flux quand il n’y en a aucun (%j)', (subscriptions, times) => {
    const loadArticles = vi.fn(async () => {});
    const loadSubscriptions = vi.fn(async () => {});
    const c = show({ subscriptions, loadArticles, loadSubscriptions });
    fireEvent.click(c.getByText('emptyState.loadFailedAction'));
    expect(loadArticles).toHaveBeenCalledTimes(1);
    expect(loadSubscriptions).toHaveBeenCalledTimes(times);
  });
});
