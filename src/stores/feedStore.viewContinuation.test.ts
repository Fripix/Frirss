// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GReaderItem, Subscription } from '../types';

/*
 * Une vue gardée en mémoire, c'est des lignes ET la suite qui les prolonge. Un
 * geste (favori, lu) y rangeait les lignes à l'écran sous la suite d'avant la
 * dernière relecture : au retour sur la vue, la page suivante sautait les
 * articles entre les deux.
 */
const disk = vi.hoisted(() => new Map<string, { articles: { id: string }[]; continuation: string | null }>());
vi.mock('../api/feeds', () => ({
  getSubscriptionList: vi.fn(async () => []), getUnreadCounts: vi.fn(async () => []), getStreamContents: vi.fn(), getStarredItems: vi.fn(),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}), markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), fetchStreamPage: vi.fn(), getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(async () => 0),
  setArticleLabel: vi.fn(async () => {}), clearWriteToken: vi.fn(), newestItemId: vi.fn(async () => null), COUNT_CAP: 1000,
}));
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined),
  listPut: vi.fn(async (k: string, articles: { id: string }[], continuation: string | null) => { disk.set(k, { articles, continuation }); }),
  listEvictOlderThan: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}), clearOfflineViews: vi.fn(async () => {}),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { useFeedStore } from './feedStore';
import { useUiStore } from './uiStore';
import * as api from '../api/feeds';

const item = (n: number) => ({ id: `tag:google.com,2005:reader/item/${n.toString(16).padStart(16, '0')}`, title: `A${n}`, published: n, categories: [], origin: { streamId: 'feed/1', title: 'F' }, summary: { content: '' } } as unknown as GReaderItem);
const range = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => item(from - i));
const page = (from: number, to: number, next: string | null) => ({ items: range(from, to), continuation: next });
const st = () => useFeedStore.getState();
const nums = () => st().articles.map((a) => parseInt(a.id.slice(-16), 16));
let feed: Subscription; let n = 700;
const other = { id: 'feed/699', title: 'Autre' } as Subscription;

/** La page 1 (65…61), puis une relecture où 50 articles sont arrivés d'un coup. */
beforeEach(async () => {
  vi.clearAllMocks(); disk.clear(); localStorage.clear();
  useUiStore.setState({ articleOrder: 'newest' } as never);
  feed = { id: `feed/${++n}`, title: 'Vue' } as Subscription;
  useFeedStore.setState({ selectedFeed: feed, filter: 'unread', articles: [], selectedArticle: null, continuation: null, searchQuery: '', randomView: false, loading: false, revalidating: false, loadingMore: false });
  vi.mocked(api.getStreamContents).mockResolvedValue(page(65, 61, 'suite-61') as never);
  await st().loadArticles();
  vi.mocked(api.getStreamContents).mockResolvedValue(page(115, 111, 'suite-111') as never);
  await st().silentRefresh();
});
const leaveAndReturn = async () => {
  vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
  st().selectView(other, 'unread'); await new Promise((r) => setTimeout(r, 0));
  vi.mocked(api.getStreamContents).mockReturnValue(new Promise(() => {}) as never); // la relecture tarde
  st().selectView(feed, 'unread');
};

describe('vue gardée en mémoire — la suite va avec ses lignes', () => {
  it('un favori après une relecture : au retour, la suite est celle des lignes affichées', async () => {
    await st().toggleStar(st().articles[1]); await leaveAndReturn();
    expect(nums()).toEqual([115, 114, 113, 112, 111]);
    expect(st().continuation).toBe('suite-111');
  });

  it('un article lu après une relecture : de même', async () => {
    await st().toggleRead(st().articles[1]); await leaveAndReturn();
    expect(st().continuation).toBe('suite-111');
  });

  it('un geste après ce retour : la copie de l’appareil n’a pas de trou non plus', async () => {
    await st().toggleStar(st().articles[1]); await leaveAndReturn(); await st().toggleStar(st().articles[2]);
    const kept = [...disk].find(([k]) => k.includes(feed.id))![1];
    expect(kept.articles).toHaveLength(5);
    expect(kept.continuation).toBe('suite-111');
  });

  it('une liste chargée jusqu’au bout reste finie', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue(page(110, 106, null) as never);
    await st().loadMore(); await st().toggleStar(st().articles[0]); await leaveAndReturn();
    expect(nums()).toHaveLength(10);
    expect(st().continuation).toBeNull();
  });

  it('une page suivante déjà chargée : ses lignes et sa suite', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue(page(110, 106, 'suite-106') as never);
    await st().loadMore(); await st().toggleStar(st().articles[7]); await leaveAndReturn();
    expect(nums()).toHaveLength(10);
    expect(st().continuation).toBe('suite-106');
  });

  it('sans geste, la vue gardée ne change pas', async () => {
    await leaveAndReturn();
    expect([nums()[0], st().continuation]).toEqual([65, 'suite-61']);
  });
});
