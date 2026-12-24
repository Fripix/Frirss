// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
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
import { useAuthStore } from '../../stores/authStore';

const rows = (n: number): Article[] => Array.from({ length: n }, (_, i) => ({
  id: `a${i}`, title: `Article ${i}`, summary: 'S', source: 'Src', sourceId: 'feed/1', content: '', author: '',
  url: `https://example.com/${i}`, published: 1_700_000_000_000 - i * 1000, read: false, starred: false, labels: [], tags: [],
}));


function show() {
  useFeedStore.setState({
    articles: rows(3), filter: 'all', selectedFeed: null, searchQuery: '', randomView: false, randomDraw: 0,
    loading: false, revalidating: false, continuation: null, listFailed: false,
  } as never);
  return render(<ArticleList />);
}
const at = (y: number) => ({ touches: [{ clientX: 100, clientY: y }] });
const pulled = (list: Element) => (list.querySelector(':scope > div[style*="translateY"]') as HTMLElement | null);

let width: number;
beforeEach(() => {
  vi.clearAllMocks();
  width = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
  useUiStore.setState({ layoutMode: 'auto' } as never);
});
afterEach(() => {
  cleanup();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
});

/*
 * Le tirage du haut de liste n'écoutait pas `touchcancel`. Quand iOS reprend
 * le contact (bandeau de notification, centre de contrôle, geste système), le
 * `touchend` n'arrive jamais : la liste restait décalée vers le bas, sa flèche
 * affichée, jusqu'au tirage suivant.
 */
describe('tirer pour rafraîchir — geste interrompu', () => {
  it('la liste suit le doigt pendant le tirage', () => {
    const c = show();
    const list = c.container.querySelector('[data-article-scroll]')!;
    fireEvent.touchStart(list, at(100));
    fireEvent.touchMove(list, at(160));
    expect(pulled(list)?.style.transform).toBe('translateY(30px)');
  });

  it('revient à sa place quand le système reprend le contact', () => {
    const c = show();
    const list = c.container.querySelector('[data-article-scroll]')!;
    fireEvent.touchStart(list, at(100));
    fireEvent.touchMove(list, at(160));
    fireEvent.touchCancel(list);
    expect(pulled(list)).toBeNull();
  });
});

/*
 * Une liste triée par publication ne se recoud pas par le haut : la relecture
 * discrète (`silentRefresh`) n'y fait rien entrer quand la liste est défilée ou
 * qu'un article est ouvert (iPad, liste et lecteur côte à côte). Tirer y
 * recharge donc la liste depuis le haut, comme la pastille ; ailleurs, le
 * geste garde la relecture discrète.
 */
describe('tirer pour rafraîchir — liste triée par publication', () => {
  const { loadNewArticles, silentRefresh, syncCounts } = useFeedStore.getState();
  afterEach(() => {
    useUiStore.setState({ articleSort: 'received' } as never);
    useFeedStore.setState({ loadNewArticles, silentRefresh, syncCounts });
  });

  function pullAll(sort: 'received' | 'published') {
    const loadNewArticles = vi.fn(async () => {});
    const silentRefresh = vi.fn(async () => {});
    const syncCounts = vi.fn(async () => {});
    useUiStore.setState({ articleSort: sort, articleOrder: 'newest', feedSettings: {} } as never);
    useFeedStore.setState({ loadNewArticles, silentRefresh, syncCounts } as never);
    const c = show();
    const list = c.container.querySelector('[data-article-scroll]')!;
    fireEvent.touchStart(list, at(100));
    fireEvent.touchMove(list, at(260));
    fireEvent.touchEnd(list);
    return { loadNewArticles, silentRefresh };
  }

  it('vue triée par publication : le geste recharge la liste depuis le haut', async () => {
    const { loadNewArticles, silentRefresh } = pullAll('published');
    await vi.waitFor(() => expect(loadNewArticles).toHaveBeenCalledTimes(1));
    expect(silentRefresh).not.toHaveBeenCalled();
  });

  it('date de réception : le geste garde la relecture discrète', async () => {
    const { loadNewArticles, silentRefresh } = pullAll('received');
    await vi.waitFor(() => expect(silentRefresh).toHaveBeenCalledTimes(1));
    expect(loadNewArticles).not.toHaveBeenCalled();
  });
});

/*
 * Session fermée ailleurs (révoquée, expirée) : le relevé des compteurs du
 * geste reçoit le 401 et déconnecte. Le rechargement qui suivait partait quand
 * même, sans serveur ni session, vers l'origine (`/api/greader.php/…` → 404),
 * comme le retour sur l'onglet avant sa garde.
 */
describe('tirer pour rafraîchir — session fermée pendant le relevé', () => {
  const { loadNewArticles, loadArticles, syncCounts } = useFeedStore.getState();
  afterEach(() => {
    useUiStore.setState({ articleSort: 'received' } as never);
    useFeedStore.setState({ loadNewArticles, loadArticles, syncCounts, randomView: false } as never);
    useAuthStore.setState({ backendToken: null } as never);
  });

  function pull(opts: { sort: 'received' | 'published'; drawing?: boolean; sessionEnds: boolean }) {
    const reloadTop = vi.fn(async () => {});
    const redraw = vi.fn(async () => {});
    useAuthStore.setState({ backendToken: 'jwt' } as never);
    const sync = vi.fn(async () => { if (opts.sessionEnds) useAuthStore.setState({ backendToken: null } as never); });
    useUiStore.setState({ articleSort: opts.sort, articleOrder: 'newest', feedSettings: {} } as never);
    useFeedStore.setState({ loadNewArticles: reloadTop, loadArticles: redraw, syncCounts: sync } as never);
    const c = show();
    if (opts.drawing) useFeedStore.setState({ randomView: true } as never);
    const list = c.container.querySelector('[data-article-scroll]')!;
    fireEvent.touchStart(list, at(100));
    fireEvent.touchMove(list, at(260));
    fireEvent.touchEnd(list);
    return { list, sync, reloadTop, redraw };
  }

  it('vue triée par publication : rien n’est rechargé, la flèche revient', async () => {
    const { list, sync, reloadTop } = pull({ sort: 'published', sessionEnds: true });
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(pulled(list)).toBeNull());
    expect(reloadTop).not.toHaveBeenCalled();
  });

  it('tirage : il n’est pas refait', async () => {
    const { list, sync, redraw } = pull({ sort: 'received', drawing: true, sessionEnds: true });
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(pulled(list)).toBeNull());
    expect(redraw).not.toHaveBeenCalled();
  });

  it('session gardée : la vue triée par publication se recharge', async () => {
    const { reloadTop } = pull({ sort: 'published', sessionEnds: false });
    await vi.waitFor(() => expect(reloadTop).toHaveBeenCalledTimes(1));
  });

  it('session gardée : le tirage se refait', async () => {
    const { redraw } = pull({ sort: 'received', drawing: true, sessionEnds: false });
    await vi.waitFor(() => expect(redraw).toHaveBeenCalledTimes(1));
  });
});
