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
import { ALL_LABELS_STREAM } from '../../lib/allLabelsStream';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';


beforeEach(() => { vi.clearAllMocks(); useUiStore.setState({ showDateSeparators: true } as never); });
afterEach(cleanup);

/*
 * Le titre d'une vue que FriRSS nomme lui-même (« Toutes les étiquettes ») se
 * traduit à l'affichage. Il était traduit au clic et gardé dans `selectedFeed`
 * (et dans la dernière vue enregistrée) : après un changement de langue, la
 * liste gardait l'ancien nom jusqu'au prochain changement de vue.
 */
describe('titre de la vue après un changement de langue', () => {
  function show(selectedFeed: { id: string; title: string }) {
    useFeedStore.setState({
      articles: [], filter: 'all', selectedFeed, searchQuery: '', randomView: false, randomDraw: 0,
      loading: false, revalidating: false, continuation: null, listFailed: false, searchResults: [],
    } as never);
    return render(<ArticleList />);
  }

  it('« Toutes les étiquettes » suit la langue, pas le titre gardé au clic', () => {
    const c = show({ id: ALL_LABELS_STREAM, title: 'Toutes les étiquettes' });
    expect(c.getAllByRole('heading').map((h) => h.textContent)).toContain('sidebar.allLabels');
    expect(c.queryByText('Toutes les étiquettes')).toBeNull();
  });

  it('le nom d’un flux reste celui du flux', () => {
    const c = show({ id: 'feed/1', title: 'Clubic' });
    expect(c.getAllByRole('heading').map((h) => h.textContent)).toContain('Clubic');
  });

  it('un nom arabe coupé garde son début : le titre suit son propre sens de lecture', () => {
    const c = show({ id: 'feed/1', title: 'العربية' });
    expect(c.getAllByText('العربية').filter((h) => h.tagName === 'H2').map((h) => h.getAttribute('dir'))).toEqual(['auto']);
  });
});
