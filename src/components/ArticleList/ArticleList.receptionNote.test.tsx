// @vitest-environment jsdom
//
// La ligne « Ordre de réception » en tête de liste.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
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


const NOTE = 'articleList.receptionOrderNote';

function show(state: Record<string, unknown> = {}, ui: Record<string, unknown> = {}) {
  useUiStore.setState({ showDateSeparators: true, gridDateSeparators: true, articleSort: 'published', ...ui } as never);
  useFeedStore.setState({
    articles: rows(3), filter: 'all', selectedFeed: null, searchQuery: '', randomView: false, randomDraw: 0,
    loading: false, revalidating: false, continuation: null, listFailed: false, listReceptionOrder: true,
    ...state,
  } as never);
  return render(<ArticleList />);
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { cleanup(); useUiStore.setState({ articleSort: 'received' } as never); useFeedStore.setState({ listReceptionOrder: false } as never); });

describe('la ligne « Ordre de réception »', () => {
  it('s\'affiche quand le réglage est sur la publication et la liste en ordre de réception', () => {
    const c = show();
    const note = c.getByText(NOTE);
    expect(note.getAttribute('role')).toBeNull();
    expect(note.closest('[data-article-scroll]')).not.toBeNull();
    expect(note.closest('button, [role="alert"]')).toBeNull();
  });

  it('est avant la première bande de date', () => {
    const c = show();
    const note = c.getByText(NOTE);
    const sep = c.container.querySelector('.date-separator');
    expect(sep).not.toBeNull();
    expect(note.compareDocumentPosition(sep as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('manque quand la liste est triée par publication', () => {
    expect(show({ listReceptionOrder: false }).queryByText(NOTE)).toBeNull();
  });

  it('manque avec le tri par date de réception', () => {
    expect(show({}, { articleSort: 'received' }).queryByText(NOTE)).toBeNull();
  });

  it('manque pendant un tirage aléatoire', () => {
    expect(show({ randomView: true }).queryByText(NOTE)).toBeNull();
  });

  it('manque pendant une recherche', () => {
    expect(show({ searchQuery: 'chat', searchResults: rows(2) }).queryByText(NOTE)).toBeNull();
  });

  it('s\'affiche aussi en grille', () => {
    expect(show({}, { viewMode: 'preview', panelLayout: 'grid' }).queryByText(NOTE)).not.toBeNull();
  });
});
