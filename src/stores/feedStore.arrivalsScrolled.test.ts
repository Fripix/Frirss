// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GReaderItem, Subscription } from '../types';

/*
 * Issue #44, campagne 1.11.5 (anomalie 10) : « Plus anciens d'abord », liste
 * pas chargée jusqu'au bout. Le bandeau « ↓ N nouveaux articles en fin de
 * liste » restait affiché après que le défilement avait chargé ces articles,
 * et son clic ne faisait que le fermer.
 */
vi.mock('../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []),
  getStreamContents: vi.fn(), getStarredItems: vi.fn(),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}), markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(async () => []), setArticleLabel: vi.fn(), renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(),
  getStreamIdsSince: vi.fn(), getItemsByIds: vi.fn(), newestItemId: vi.fn(), itemIdsNewerThanEntry: vi.fn(),
}));
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}), clearOfflineViews: vi.fn(async () => {}),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { useFeedStore } from './feedStore';
import { useUiStore } from './uiStore';
import * as api from '../api/feeds';

const BASE = 1_700_000_000_000_000;
const gid = (n: number) => `tag:google.com,2005:reader/item/${(BASE + n).toString(16).padStart(16, '0')}`;
const item = (n: number): GReaderItem => ({ id: gid(n), title: `T${n}`, published: 1_700_000_000 + n, categories: [], origin: { streamId: 'feed/1', title: 'Un' } } as unknown as GReaderItem);
const row = (n: number) => ({ id: gid(n), title: `T${n}`, read: false, starred: false, labels: [], tags: [], sourceId: 'feed/1', published: 0 });
const newInView = () => useFeedStore.getState().newInView;

let feedNo = 0;
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useUiStore.setState({ articleOrder: 'oldest', articleSort: 'received', feedSettings: {} });
  useFeedStore.setState({
    subscriptions: [], selectedFeed: { id: `feed/s${++feedNo}`, title: 'Un' } as Subscription, filter: 'unread',
    articles: [row(1), row(2), row(3)], continuation: 'c1', searchQuery: '', randomView: false,
    newInView: 3, loading: false, loadingMore: false, revalidating: false, selectedArticle: null,
  } as never);
});
const loadMore = () => useFeedStore.getState().loadMore();
const countedDuringRead = () => vi.mocked(api.getStreamContents).mockImplementation(async () => {
  useFeedStore.setState((s) => ({ newInView: s.newInView + 1 }));
  return { items: [item(4), item(5), item(6)], continuation: null };
});

describe('loadMore — « Plus anciens d’abord » : les nouveautés chargées en défilant éteignent le bandeau', () => {
  it('la dernière page (sans suite) les apporte : le bandeau s’en va', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [item(4), item(5), item(6)], continuation: null });
    await loadMore();
    expect(useFeedStore.getState().articles).toHaveLength(6);
    expect(newInView()).toBe(0);
  });

  it('une page intermédiaire : les nouveautés sont encore plus loin, le bandeau reste', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [item(4), item(5)], continuation: 'c2' });
    await loadMore();
    expect(newInView()).toBe(3);
  });

  it('un article arrivé pendant la lecture de la dernière page garde son bandeau', async () => {
    vi.mocked(api.newestItemId).mockResolvedValue(String(BASE + 7)); // il suit la page reçue
    vi.mocked(api.getStreamContents).mockImplementation(async () => {
      useFeedStore.setState((s) => ({ newInView: s.newInView + 1 }));
      return { items: [item(4), item(5), item(6)], continuation: null };
    });
    await loadMore();
    expect(newInView()).toBe(1);
  });

  it('plus récents d’abord : la page du bas n’a rien de nouveau, le bandeau (en haut) reste', async () => {
    useUiStore.setState({ articleOrder: 'newest' });
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [item(0)], continuation: null });
    await loadMore();
    expect(newInView()).toBe(3);
  });

  it('une queue relue en doublon puis dite finie (rien au-delà) : le bandeau s’en va aussi', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [item(2), item(3)], continuation: 'c2' });
    vi.mocked(api.newestItemId).mockResolvedValue(String(BASE + 3));
    await loadMore();
    expect(useFeedStore.getState().continuation).toBeNull();
    expect(newInView()).toBe(0);
  });

  it('compté pendant la lecture, mais déjà dans la page reçue : le bandeau s’en va aussi (relecture, m-1)', async () => {
    // Le relevé des compteurs traîne derrière le serveur : l'article était arrivé
    // avant la demande, il est dans la page, et il n'est compté qu'après.
    vi.mocked(api.newestItemId).mockResolvedValue(String(BASE + 6));
    countedDuringRead();
    await loadMore();
    expect(newInView()).toBe(0);
  });

  it('la vérification échoue : le compte reste, le clic ira voir', async () => {
    vi.mocked(api.newestItemId).mockRejectedValue(new Error('réseau'));
    countedDuringRead();
    await loadMore();
    expect(newInView()).toBe(1);
  });

  it('rien compté pendant la lecture : aucune vérification de plus', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [item(4), item(5), item(6)], continuation: null });
    await loadMore();
    expect(api.newestItemId).not.toHaveBeenCalled();
  });
});
