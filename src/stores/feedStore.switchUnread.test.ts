// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/*
 * Le filtre Non lus après un changement de serveur FreshRSS (N6). La vue
 * d'accueil du nouveau serveur s'ouvre comme au démarrage : filtrée si
 * `isUnreadOnly('')` le dit (la seule porte du filtre), rangée sous l'entrée
 * « Tous les flux ». Avant, `resetAndReload` posait toujours `filter: 'all'` :
 * avec « Non lus partout », le bouton s'éteignait alors que la préférence
 * restait vraie.
 */

vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined),
  listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined),
  subsPut: vi.fn(async () => {}),
  clearOfflineViews: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []),
  queuePut: vi.fn(async () => {}),
}));
vi.mock('../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(), getStreamContents: vi.fn(),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  markAsRead: vi.fn(), markAsUnread: vi.fn(), markAsStarred: vi.fn(), removeStarred: vi.fn(),
  markAllAsRead: vi.fn(), getUnreadItemIds: vi.fn(), fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(),
  editFeed: vi.fn(), unsubscribeFeed: vi.fn(), getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(),
  setArticleLabel: vi.fn(), renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { useFeedStore } from './feedStore';
import { useUiStore, isUnreadOnly } from './uiStore';
import { homeEntryActive } from '../lib/unreadScope';
import type { Subscription } from '../types';

const feedA = { id: 'feed/A', title: 'A' } as unknown as Subscription;
const loadArticles = vi.fn();

/** La bascule de serveur, chargements neutralisés. */
const switchServer = () => useFeedStore.getState().resetAndReload();
const highlighted = () => {
  const s = useFeedStore.getState();
  const view = { hasFeed: !!s.selectedFeed, filter: s.filter, scope: useUiStore.getState().unreadOnlyScope, homeEntry: s.homeEntry };
  return { all: homeEntryActive('all', view), unread: homeEntryActive('unread', view) };
};

beforeEach(() => {
  localStorage.clear();
  loadArticles.mockClear();
  useFeedStore.setState({
    loadArticles: loadArticles as never, loadSubscriptions: vi.fn(async () => {}) as never,
    selectedFeed: null, selectedArticle: null, filter: 'all', homeEntry: 'all', searchQuery: '',
  });
});
afterEach(() => {
  useUiStore.setState({ unreadOnlyScope: 'feed', unreadOnlyAll: false, unreadOnlyByFeed: {} });
});

describe('changer de serveur : le filtre Non lus de la vue d’accueil (N6)', () => {
  it('« Non lus partout » allumé : le nouveau serveur s’ouvre sur ses non-lus, la préférence intacte', () => {
    useUiStore.setState({ unreadOnlyScope: 'all', unreadOnlyAll: true, unreadOnlyByFeed: {} });
    useFeedStore.getState().selectHomeAll();
    expect(useFeedStore.getState().filter).toBe('unread');
    switchServer();
    expect(useFeedStore.getState().filter).toBe('unread');
    expect(useFeedStore.getState().selectedFeed).toBeNull();
    expect(useUiStore.getState().unreadOnlyAll).toBe(true);
    expect(loadArticles).toHaveBeenCalled();
  });

  it('« Non lus partout » éteint : le nouveau serveur montre tout', () => {
    useUiStore.setState({ unreadOnlyScope: 'all', unreadOnlyAll: false, unreadOnlyByFeed: { '': true } });
    switchServer();
    expect(useFeedStore.getState().filter).toBe('all');
  });

  it('par flux, accueil sans filtre : le nouveau serveur montre tout, comme avant', () => {
    useUiStore.setState({ unreadOnlyScope: 'feed', unreadOnlyAll: false, unreadOnlyByFeed: { 'feed/A': true } });
    useFeedStore.getState().selectView(feedA);
    expect(useFeedStore.getState().filter).toBe('unread');
    switchServer();
    expect(useFeedStore.getState().filter).toBe('all');
    expect(useFeedStore.getState().selectedFeed).toBeNull();
  });

  it('la vue d’accueil s’ouvre comme au démarrage, pour chaque réglage (même porte : isUnreadOnly(\'\'))', () => {
    const cases = [
      { unreadOnlyScope: 'feed', unreadOnlyAll: false, unreadOnlyByFeed: {} },
      { unreadOnlyScope: 'feed', unreadOnlyAll: false, unreadOnlyByFeed: { '': true } },
      { unreadOnlyScope: 'feed', unreadOnlyAll: false, unreadOnlyByFeed: { '': false } },
      { unreadOnlyScope: 'all', unreadOnlyAll: true, unreadOnlyByFeed: { '': false } },
      { unreadOnlyScope: 'all', unreadOnlyAll: false, unreadOnlyByFeed: { '': true } },
    ] as const;
    for (const prefs of cases) {
      useUiStore.setState({ ...prefs, unreadOnlyByFeed: { ...prefs.unreadOnlyByFeed } });
      useFeedStore.setState({ filter: 'starred', selectedFeed: feedA as never });
      switchServer();
      expect(useFeedStore.getState().filter, JSON.stringify(prefs)).toBe(isUnreadOnly('') ? 'unread' : 'all');
    }
  });

  it('« Tout est lu » (filtre éteint partout) puis changement de serveur : tout, et la préférence reste éteinte', () => {
    useUiStore.setState({ unreadOnlyScope: 'all', unreadOnlyAll: true, unreadOnlyByFeed: {} });
    useFeedStore.getState().selectHomeAll();
    // Le bouton de l'état vide « Tout est lu ».
    useFeedStore.getState().setUnreadFilter(false);
    expect(useUiStore.getState().unreadOnlyAll).toBe(false);
    switchServer();
    expect(useFeedStore.getState().filter).toBe('all');
    expect(useUiStore.getState().unreadOnlyAll).toBe(false);
  });

  it('l’entrée « Tous les flux » reste surlignée après la bascule, même venue de l’entrée « Non lus »', () => {
    useUiStore.setState({ unreadOnlyScope: 'all', unreadOnlyAll: true, unreadOnlyByFeed: {} });
    useFeedStore.getState().selectView(null, 'unread');
    expect(highlighted()).toEqual({ all: false, unread: true });
    switchServer();
    expect(useFeedStore.getState().homeEntry).toBe('all');
    expect(highlighted()).toEqual({ all: true, unread: false });
    // Puis « Tous les flux » cliqué : même vue, même surlignage.
    useFeedStore.getState().selectHomeAll();
    expect(useFeedStore.getState().filter).toBe('unread');
    expect(highlighted()).toEqual({ all: true, unread: false });
  });

  it('par flux : le surlignage après la bascule suit le filtre, comme avant', () => {
    useUiStore.setState({ unreadOnlyScope: 'feed', unreadOnlyAll: false, unreadOnlyByFeed: {} });
    useFeedStore.getState().selectView(null, 'unread');
    switchServer();
    expect(highlighted()).toEqual({ all: true, unread: false });
  });

  it('les vues spéciales ne prennent pas de filtre Non lus, avant comme après la bascule', () => {
    useUiStore.setState({ unreadOnlyScope: 'all', unreadOnlyAll: true, unreadOnlyByFeed: {} });
    useFeedStore.getState().selectView(null, 'starred');
    expect(useFeedStore.getState().filter).toBe('starred');
    switchServer();
    // La bascule ouvre l'accueil du nouveau serveur, pas ses favoris.
    expect(useFeedStore.getState().filter).toBe('unread');
    useFeedStore.getState().selectView(null, 'starred');
    expect(useFeedStore.getState().filter).toBe('starred');
    useFeedStore.getState().selectView(null, 'readlater');
    expect(useFeedStore.getState().filter).toBe('readlater');
  });
});
