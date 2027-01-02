// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GReaderItem, Subscription } from '../types';

/*
 * Un flux chargé jusqu'au bout et tout lu n'a plus de non-lu : son compteur
 * passe à 0, sans attendre FreshRSS, qui compte avec un temps de retard. Les
 * favoris d'un flux, eux, sont filtrés à l'arrivée : toucher ★ sur un petit
 * flux mettait son compteur à 0, avec trois non-lus dans la vue d'à côté.
 */
vi.mock('../api/feeds', () => ({
  getSubscriptionList: vi.fn(async () => []), getUnreadCounts: vi.fn(async () => []), getStreamContents: vi.fn(), getStarredItems: vi.fn(),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}), markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), fetchStreamPage: vi.fn(async () => ({ items: [], continuation: null })), getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(async () => 0),
  setArticleLabel: vi.fn(async () => {}), clearWriteToken: vi.fn(), newestItemId: vi.fn(async () => null), COUNT_CAP: 1000,
}));
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}), clearOfflineViews: vi.fn(async () => {}),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { useFeedStore } from './feedStore';
import * as api from '../api/feeds';
import { useAuthStore } from './authStore';

const item = (n: number, ...states: string[]) => ({ id: `tag:google.com,2005:reader/item/${n.toString(16).padStart(16, '0')}`, title: `A${n}`, published: n, categories: states.map((s) => `user/-/state/com.google/${s}`), origin: { streamId: 'feed/1', title: 'F' }, summary: { content: '' } } as unknown as GReaderItem);
const st = () => useFeedStore.getState();
const answers = (items: GReaderItem[], continuation: string | null = null) => vi.mocked(api.getStreamContents).mockImplementation(async () => ({ items: [...items], continuation }) as never);
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)); };
/** Le compteur après la lecture de la liste, puis après un relevé où FreshRSS dit `server`. */
async function counts(id: string, server = 3): Promise<number[]> {
  await flush();
  const shown = st().unreadCounts[id];
  vi.mocked(api.getUnreadCounts).mockResolvedValue([{ id, count: server, newestItemTimestampUsec: '0' }] as never);
  await st().syncCounts();
  return [shown, st().unreadCounts[id]];
}
let n = 0;
let feed: Subscription;
const THREE_UNREAD = [item(5), item(4), item(3), item(2, 'read'), item(1, 'read', 'starred')];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  feed = { id: `feed/${++n}`, title: 'Vue' } as Subscription; // le plancher à 0 tient 30 s : un flux par test
  useFeedStore.setState({ selectedFeed: feed, filter: 'all', articles: [], selectedArticle: null, continuation: null, searchQuery: '', randomView: false, loading: false, revalidating: false, loadingMore: false, subscriptions: [feed], unreadCounts: { [feed.id]: 3 } });
});

describe('★ sur un flux : son compteur de non-lus ne bouge pas', () => {
  it.each([
    ['un favori lu', THREE_UNREAD],
    ['aucun favori', [item(5), item(4), item(3), item(2, 'read')]],
  ])('flux court, %s : 3 non-lus restent 3, après le relevé aussi', async (_name, items) => {
    answers(items);
    st().setFilter('starred');
    expect(await counts(feed.id)).toEqual([3, 3]);
    expect(st().articles.every((a) => a.starred)).toBe(true);
  });

  it('une catégorie ou une étiquette, de même', async () => {
    const label = { id: `user/-/label/L${n}`, title: 'L' } as Subscription;
    useFeedStore.setState({ selectedFeed: label, unreadCounts: { [label.id]: 3 } });
    answers(THREE_UNREAD);
    st().setFilter('starred');
    expect(await counts(label.id)).toEqual([3, 3]);
  });

  it('un favori non lu dit au contraire qu’il en reste : le 0 tenu tombe', async () => {
    answers([item(5, 'read')]);
    st().setFilter('all');
    expect(await counts(feed.id, 1)).toEqual([0, 0]); // FreshRSS en retard : 0 tenu
    answers([item(6, 'starred'), item(5, 'read')]);
    st().setFilter('starred');
    expect((await counts(feed.id, 1))[1]).toBe(1);
  });
});

// Ce qui ne change pas : la liste montrée est bien tout le flux.
describe('flux chargé jusqu’au bout et tout lu : 0, même si FreshRSS compte encore', () => {
  it.each([
    ['Tous', 'all', [item(5, 'read'), item(4, 'read', 'starred')]],
    ['Non lus, liste vide', 'unread', []],
  ] as const)('%s', async (_name, filter, items) => {
    answers([...items]);
    st().setFilter(filter);
    expect(await counts(feed.id, 1)).toEqual([0, 0]);
  });

  it('une étiquette sans non-lu, de même', async () => {
    const label = { id: `user/-/label/L${n}`, title: 'L' } as Subscription;
    useFeedStore.setState({ selectedFeed: label, unreadCounts: { [label.id]: 1 } });
    answers([]);
    st().setFilter('unread');
    expect(await counts(label.id, 1)).toEqual([0, 0]);
  });

  it('rien de tel s’il reste une page, un non-lu, ou une recherche à l’écran', async () => {
    answers([item(5, 'read')], 'suite');
    st().setFilter('all');
    expect(await counts(feed.id)).toEqual([3, 3]);
    answers(THREE_UNREAD);
    st().setFilter('all');
    expect(await counts(feed.id)).toEqual([3, 3]);
    answers([item(5, 'read')]);
    st().setFilter('all');
    useFeedStore.setState({ searchQuery: 'x' });
    expect(await counts(feed.id)).toEqual([3, 3]);
  });

  it('« À lire plus tard » n’est pas la liste du flux', async () => {
    answers([item(5, 'read')]);
    st().setFilter('readlater');
    expect(await counts(feed.id)).toEqual([3, 3]);
  });
});

// Le 0 tenu ne disait pas de quel serveur : FreshRSS numérote ses flux à partir
// de 1, et le flux du même numéro sur l'autre serveur s'affichait à 0.
describe('un article remis en non lu : le 0 tenu tombe', () => {
  const unread = () => st().toggleRead({ ...st().articles[0], read: true, sourceId: feed.id });
  it('sur le flux', async () => {
    answers([item(5, 'read')]);
    st().setFilter('all');
    expect(await counts(feed.id, 1)).toEqual([0, 0]);
    await unread();
    expect(await counts(feed.id, 1)).toEqual([1, 1]);
  });

  it('sur une catégorie déjà vue, depuis le flux', async () => {
    const category = { id: `user/-/label/C${n}`, title: 'C' } as Subscription;
    const own = { ...feed, categories: [{ id: category.id, label: 'C' }] } as Subscription;
    useFeedStore.setState({ selectedFeed: category, subscriptions: [own], unreadCounts: {} });
    answers([item(5, 'read')]);
    st().setFilter('all');
    expect((await counts(category.id, 1))[1]).toBe(0);
    useFeedStore.setState({ selectedFeed: own });
    await unread();
    expect((await counts(category.id, 1))[1]).toBe(1);
  });

  it('un autre flux garde le sien', async () => {
    answers([item(5, 'read')]);
    st().setFilter('all');
    await flush();
    useFeedStore.setState({ selectedFeed: null });
    await st().toggleRead({ ...st().articles[0], read: true, sourceId: 'feed/ailleurs' });
    expect((await counts(feed.id, 1))[1]).toBe(0);
  });
});

describe('le 0 tenu appartient à un serveur', () => {
  it('après un changement de serveur, le flux du même numéro garde son vrai compteur ; au retour, le 0 tient', async () => {
    const on = (activeServerId: string) => useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 } as never, activeServerId, serverUrl: 'https://a.example', isAuthenticated: true });
    const relevé = async () => {
      useFeedStore.setState({ subscriptions: [feed] });
      vi.mocked(api.getUnreadCounts).mockResolvedValue([{ id: feed.id, count: 4, newestItemTimestampUsec: '0' }] as never);
      await st().syncCounts();
      return st().unreadCounts[feed.id];
    };
    on('1');
    useFeedStore.setState({ selectedFeed: feed });
    answers([item(5, 'read')]);
    st().setFilter('all');
    await flush();
    expect(await relevé()).toBe(0);
    on('2');
    expect(await relevé()).toBe(4);
    on('1');
    expect(await relevé()).toBe(0);
  });
});
