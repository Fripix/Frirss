// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}(${Object.values(o).join('|')})` : k) }),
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

let breakpoint: 'desktop' | 'tablet' | 'mobile' = 'desktop';
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => breakpoint, useRawBreakpoint: () => breakpoint }));

import ArticleList from './ArticleList';
import { ALL_LABELS_STREAM } from '../../lib/allLabelsStream';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';

beforeEach(() => { vi.clearAllMocks(); useUiStore.setState({ showDateSeparators: true } as never); });
afterEach(() => { cleanup(); breakpoint = 'desktop'; });

function search(selectedFeed: { id: string; title: string } | null, filter = 'all', searchQuery = 'lune') {
  useFeedStore.setState({
    articles: [], filter, selectedFeed, searchQuery, randomView: false, randomDraw: 0,
    loading: false, revalidating: false, continuation: null, listFailed: false, searchResults: [],
    searchScan: { running: false, scanned: 3, done: true, stopped: false, error: null },
  } as never);
  const c = render(<ArticleList />);
  return { c, heading: c.container.querySelector('h2')!, results: c.container.querySelector('.search-scan-bar')! };
}
const scoped = (scope: string) => `app.labelValue(articleList.searchHeadingIn(${scope})|lune)`;
const everywhere = 'app.labelValue(articleList.searchHeading|lune)';

/* « Recherche : lune » ne disait pas qu'on ne cherchait que dans un flux. */
describe('titre d’une recherche', () => {
  it.each([
    ['un flux', { id: 'feed/1', title: 'Orbite' }, 'all', scoped('Orbite')],
    ['une catégorie', { id: 'user/-/label/Sciences', title: 'Sciences' }, 'unread', scoped('Sciences')],
    ['toutes les étiquettes', { id: ALL_LABELS_STREAM, title: 'ancien nom' }, 'all', scoped('sidebar.allLabels')],
    ['À lire plus tard', null, 'readlater', scoped('sidebar.readLater')],
    ['Favoris', null, 'starred', scoped('sidebar.starred')],
    ['tous les flux', null, 'all', everywhere],
    ['Non lus : la recherche y comprend les lus', null, 'unread', everywhere],
  ])('%s', (_name, feed, filter, expected) => {
    const { heading } = search(feed, filter);
    expect(heading.textContent).toBe(expected);
    expect(heading.title).toBe(expected);
  });

  it.each(['desktop', 'tablet', 'mobile'] as const)('%s : deux lignes au plus ; sans recherche, une seule', (format) => {
    breakpoint = format;
    expect(search({ id: 'feed/1', title: 'Orbite' }).heading.className).toContain('line-clamp-2');
    cleanup();
    const plain = search({ id: 'feed/1', title: 'Orbite' }, 'all', '').heading;
    expect(plain.textContent).toBe('Orbite');
    expect(plain.className).toContain('truncate');
    expect(plain.className).not.toContain('line-clamp');
  });

  it.each(['mobile', 'tablet'] as const)('%s : le nom entier du flux est aussi sur la ligne des résultats', (format) => {
    const long = { id: 'feed/1', title: 'Les Longs Formats de la Revue des Paysages et des Territoires' };
    breakpoint = format;
    expect(search(long).results.textContent).toBe(`articleList.scanResults(0) · ${long.title}`);
    cleanup();
    expect(search(null).results.textContent).toBe('articleList.scanResults(0)');
  });

  it('desktop : l’infobulle suffit', () => {
    const long = { id: 'feed/1', title: 'Les Longs Formats de la Revue des Paysages et des Territoires' };
    expect(search(long).results.textContent).toBe('articleList.scanResults(0)');
  });
});
