// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { name?: string }) => (o?.name ? `${k}:${o.name}` : k) }),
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

const cat = (n: string) => ({ id: `user/-/label/${n}`, label: n });
const subs = [
  { id: 'feed/1', title: 'Un', categories: [cat('A')] },
  { id: 'feed/2', title: 'Deux', categories: [cat('A')] },
  { id: 'feed/3', title: 'Trois', categories: [cat('B')] },
];
const selectNextUnreadFeed = vi.fn();
function show(state: Record<string, unknown> = {}) {
  useFeedStore.setState({
    articles: [], filter: 'unread', selectedFeed: subs[0], subscriptions: subs, unreadCounts: { 'feed/3': 4 }, searchQuery: '', randomView: false,
    loading: false, revalidating: false, continuation: null, listFailed: false, savedList: null, serverSlow: null, selectNextUnreadFeed,
    ...state,
  } as never);
  return render(<ArticleList />);
}
const next = (c: ReturnType<typeof render>) => c.queryByRole('button', { name: /^emptyState.nextFeedAction/ });

beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

describe('« Tout est lu » mène au flux suivant', () => {
  it('nomme le flux suivant qui a des non-lus, et l’ouvre', () => {
    const c = show();
    expect(next(c)?.textContent).toBe('emptyState.nextFeedAction:Trois');
    fireEvent.click(next(c)!);
    expect(selectNextUnreadFeed).toHaveBeenCalledTimes(1);
    expect(c.queryByRole('button', { name: 'emptyState.allReadAction' })).not.toBeNull();
  });

  it('d’une catégorie, la catégorie suivante', () => {
    expect(next(show({ selectedFeed: { id: cat('A').id, title: 'A' } }))?.textContent).toBe('emptyState.nextFeedAction:B');
  });

  it('plus rien à lire ailleurs, une recherche ou un échec : pas de bouton', () => {
    for (const s of [{ unreadCounts: {} }, { searchQuery: 'x' }, { listFailed: true }, { filter: 'starred' }]) {
      expect(next(show(s))).toBeNull();
      cleanup();
    }
  });
});
