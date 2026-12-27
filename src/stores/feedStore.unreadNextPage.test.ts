// @vitest-environment jsdom
//
// Campagne 1.12.0-r5, B1-6 : sous « Non lus », « Charger la suite » sautait un
// non-lu quand le dernier article affiché avait été lu. Jusqu'à la 1.31.0,
// FreshRSS jette toujours le premier article d'une suite, sans vérifier que
// c'est la borne. Le faux serveur ci-dessous rejoue sa règle (`greader.php`,
// `EntryDAO::sqlListEntriesWhere`), l'ancienne et celle de la 1.31.1.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GReaderItem, Subscription } from '../types';

vi.mock('../api/feeds', () => ({
  getSubscriptionList: vi.fn(async () => []), getUnreadCounts: vi.fn(async () => []), getStreamContents: vi.fn(), getStarredItems: vi.fn(),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}), markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), fetchStreamPage: vi.fn(), getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(async () => 0),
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
import { useUiStore } from './uiStore';
import * as api from '../api/feeds';

const PAGE = 50;
// Des identifiants à la taille des vrais : des microsecondes, 16 chiffres.
const BASE = 1_798_369_241_765_000n;
const idOf = (n: number) => `tag:google.com,2005:reader/item/${(BASE + BigInt(n)).toString(16).padStart(16, '0')}`;
const numOf = (id: string) => Number(BigInt(`0x${id.slice(-16)}`) - BASE);
const item = (n: number) => ({ id: idOf(n), title: `A${n}`, published: n, categories: [], origin: { streamId: 'feed/1', title: 'F' }, summary: { content: '' } } as unknown as GReaderItem);

let unread: Set<number>;
let version: '1.31.0' | '1.31.1';
/** `streamContents` de FreshRSS, sous `xt=read`. */
function serve(count: number, c: string | null, order: string) {
  const asc = order === 'oldest';
  let ids = [...unread].sort((a, b) => (asc ? a - b : b - a));
  if (c !== null) {
    ids = ids.filter((n) => (asc ? BASE + BigInt(n) >= BigInt(c) : BASE + BigInt(n) <= BigInt(c))).slice(0, count + 1);
    if (version === '1.31.0' || (ids.length && (BASE + BigInt(ids[0])).toString() === c)) ids.shift();
  }
  ids = ids.slice(0, count);
  return { items: ids.map(item), continuation: ids.length >= count ? (BASE + BigInt(ids[ids.length - 1])).toString() : null };
}

const st = () => useFeedStore.getState();
const nums = () => st().articles.map((a) => numOf(a.id));
const asked = () => vi.mocked(api.getStreamContents).mock.calls.map((c) => c[2]);
/** Lus des deux côtés : la ligne reste à l'écran (lecture implicite, ou plage). */
const readBoth = (ns: number[]) => {
  ns.forEach((n) => unread.delete(n));
  useFeedStore.setState((s) => ({ articles: s.articles.map((a) => (ns.includes(numOf(a.id)) ? { ...a, read: true } : a)) }));
};
const down = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => from - i);
let n = 900;

describe.each(['1.31.0', '1.31.1'] as const)('« Non lus » : la suite ne saute aucun non-lu — FreshRSS %s', (v) => {
  describe.each(['newest', 'oldest'] as const)('ordre %s', (order) => {
    // La liste entière dans l'ordre de la vue : la première page est la tête.
    const all = order === 'newest' ? down(1130, 1001) : down(1130, 1001).reverse();
    const first = all.slice(0, PAGE);
    const last = first[PAGE - 1];

    beforeEach(async () => {
      vi.clearAllMocks(); localStorage.clear();
      version = v; unread = new Set(all);
      useUiStore.setState({ articleOrder: order, articleSort: 'received' } as never);
      vi.mocked(api.getStreamContents).mockImplementation((async (_s: string, count: number, c: string | null, _x: unknown, o: { order: string }) => serve(count, c, o.order)) as never);
      useFeedStore.setState({ selectedFeed: { id: `feed/${++n}`, title: 'Vue' } as Subscription, filter: 'unread', articles: [], selectedArticle: null, continuation: null, searchQuery: '', randomView: false, loading: false, revalidating: false, loadingMore: false, newInView: 0, savedList: null });
      await st().loadArticles();
      expect(nums()).toEqual(first);
      vi.mocked(api.getStreamContents).mockClear();
    });

    it('rien n’a été lu : la suite de FreshRSS, telle quelle', async () => {
      await st().loadMore();
      expect(nums()).toEqual(all.slice(0, 2 * PAGE));
      expect(asked()).toEqual([(BASE + BigInt(last)).toString()]);
    });

    it('le dernier article affiché est lu', async () => {
      readBoth([last]);
      await st().loadMore();
      expect(nums()).toEqual(all.slice(0, 2 * PAGE));
      expect(asked()).toHaveLength(1);
    });

    it('le dernier article affiché, coché lu, a quitté la liste', async () => {
      unread.delete(last);
      useFeedStore.setState((s) => ({ articles: s.articles.slice(0, -1) }));
      await st().loadMore();
      expect(nums()).toEqual(all.slice(0, 2 * PAGE).filter((x) => x !== last));
    });

    it('tout ce qui est affiché est lu', async () => {
      readBoth(first);
      await st().loadMore();
      expect(nums()).toEqual(all.slice(0, 2 * PAGE));
      expect(asked()).toEqual([null]);
    });

    it('tout est lu, page après page, jusqu’au bout', async () => {
      readBoth(first);
      await st().loadMore();
      readBoth(nums());
      await st().loadMore();
      expect(nums()).toEqual(all);
      expect(st().continuation).toBeNull();
    });

    it('tout est lu et des articles sont arrivés : ils ne se glissent pas sous la liste', async () => {
      readBoth(first);
      [1131, 1132, 1133].forEach((x) => unread.add(x));
      await st().loadMore();
      const older = order === 'newest' ? all.slice(0, 2 * PAGE - 3) : all.slice(0, 2 * PAGE);
      expect(nums()).toEqual(older);
      await st().loadMore();
      expect(new Set(nums())).toEqual(new Set(order === 'newest' ? all : [...all, 1131, 1132, 1133]));
    });

    it('tout est lu et plus d’une page est arrivée : la suite se charge quand même', async () => {
      readBoth(first);
      down(1190, 1131).forEach((x) => unread.add(x));
      await st().loadMore();
      // Une page d'arrivées passée, la suivante en porte encore dix.
      expect(nums()).toEqual(all.slice(0, order === 'newest' ? 2 * PAGE - 10 : 2 * PAGE));
      expect(st().loadingMore).toBe(false);
      await st().loadMore();
      expect(nums().slice(0, all.length)).toEqual(all);
    });

    it('plus de dix pages arrivées : au plus onze demandes, et la suite se charge', async () => {
      readBoth(first);
      down(1130 + 12 * PAGE, 1131).forEach((x) => unread.add(x));
      vi.mocked(api.getStreamContents).mockClear();
      await st().loadMore();
      expect(vi.mocked(api.getStreamContents).mock.calls).toHaveLength(order === 'newest' ? 11 : 1);
      expect(nums().length).toBeGreaterThan(PAGE);
      expect(st().loadingMore).toBe(false);
    });

    it('la vue quittée pendant qu’on passe les arrivées : plus rien n’est demandé', async () => {
      if (order === 'oldest') return; // les arrivées sont en fin de liste : une seule page
      readBoth(first);
      down(1390, 1131).forEach((x) => unread.add(x));
      const more = st().loadMore();
      st().selectView({ id: 'feed/ailleurs', title: 'G' } as Subscription, 'unread');
      await more;
      expect(vi.mocked(api.getStreamContents).mock.calls.filter((c) => c[0] !== 'feed/ailleurs')).toHaveLength(1);
    });

    it('une lecture que FreshRSS n’a pas encore reçue ne bloque pas la suite', async () => {
      // Marqués lus ici seulement (écriture en vol, ou gardée pour plus tard).
      useFeedStore.setState((s) => ({ articles: s.articles.map((a) => ({ ...a, read: true })) }));
      await st().loadMore();
      expect(nums()).toEqual(all.slice(0, 2 * PAGE));
      expect(st().loadingMore).toBe(false);
    });

    it('tout est lu et rien ne suit : la liste est finie', async () => {
      unread = new Set();
      readBoth(first);
      await st().loadMore();
      expect(nums()).toEqual(first);
      expect(st().continuation).toBeNull();
    });
  });
});

describe('les autres listes gardent leur suite', () => {
  beforeEach(() => {
    vi.clearAllMocks(); localStorage.clear();
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
  });
  const rows = () => [1002, 1001].map((x) => ({ id: idOf(x), title: '', read: true, starred: true, labels: [], tags: [], published: x, sourceId: 'feed/1' }));
  const open = (over: Record<string, unknown>) => useFeedStore.setState({
    selectedFeed: { id: `feed/${++n}`, title: 'Vue' } as Subscription, filter: 'all', articles: rows(), selectedArticle: null,
    continuation: (BASE + 1001n).toString(), searchQuery: '', randomView: false, loading: false, revalidating: false, loadingMore: false, newInView: 0, savedList: null, ...over,
  } as never);

  it('« Tous » : un article lu est toujours dans le flux', async () => {
    useUiStore.setState({ articleOrder: 'newest', articleSort: 'received' } as never);
    open({});
    await st().loadMore();
    expect(asked()).toEqual([(BASE + 1001n).toString()]);
  });

  it('triée par publication, même quand elle a renoncé au tri', async () => {
    useUiStore.setState({ articleOrder: 'newest', articleSort: 'published' } as never);
    open({ filter: 'unread' });
    await st().loadMore();
    expect(asked()).toEqual([(BASE + 1001n).toString()]);
  });
});
