// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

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
    articles: [], filter: 'all', selectedFeed: null, searchQuery: 'introuvable', randomView: false, randomDraw: 0,
    loading: false, revalidating: false, continuation: null, listFailed: false, searchResults: [], searchScan: { running: false, scanned: 10, done: true, stopped: false, error: null },
    ...state,
  } as never);
  return render(<ArticleList />);
}
const widen = (c: ReturnType<typeof render>) => c.queryByRole('button', { name: 'emptyState.noResultsAction' });

beforeEach(() => { vi.clearAllMocks(); useUiStore.setState({ showDateSeparators: true } as never); });
afterEach(cleanup);

/*
 * « Aucun résultat » propose « Chercher dans tous les flux ». Quand la
 * recherche portait déjà sur tous les flux — aucun flux choisi, filtre Tous ou
 * Non lus (qui ne restreint pas une recherche) — le bouton relançait la même
 * recherche : une sortie qui ne mène nulle part.
 */
describe('recherche sans résultat — élargir à tous les flux', () => {
  it('est proposé depuis un flux', () => {
    expect(widen(show({ selectedFeed: { id: 'feed/1', title: 'Clubic' } }))).not.toBeNull();
  });

  it.each(['starred', 'readlater'])('est proposé depuis la vue %s', (filter) => {
    expect(widen(show({ filter }))).not.toBeNull();
  });

  it.each(['all', 'unread'])('n’est pas proposé quand on cherche déjà partout (%s)', (filter) => {
    const c = show({ filter });
    expect(c.queryByText('emptyState.noResults')).not.toBeNull();
    expect(widen(c)).toBeNull();
  });
});
