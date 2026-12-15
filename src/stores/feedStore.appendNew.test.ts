// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GReaderItem, Subscription } from '../types';

/*
 * Issue #44 : « plus anciens d'abord », les nouveautés sont à la FIN de la
 * liste. Le bandeau rechargeait la première page et remontait en haut, où rien
 * n'avait changé. Une liste chargée jusqu'au bout les reçoit maintenant dessous.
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
const dec = (n: number) => String(BASE + n);
const gid = (n: number) => `tag:google.com,2005:reader/item/${(BASE + n).toString(16).padStart(16, '0')}`;
const item = (n: number): GReaderItem => ({ id: gid(n), title: `T${n}`, published: 1_700_000_000 + n, categories: [], origin: { streamId: 'feed/1', title: 'Un' } } as unknown as GReaderItem);
const row = (n: number) => ({ id: gid(n), title: `T${n}`, read: false, starred: false, labels: [], tags: [], sourceId: 'feed/1', published: 0 });
const shown = () => useFeedStore.getState().articles.map((a) => a.title);

let feedNo = 0;
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useUiStore.setState({ articleOrder: 'oldest', articleSort: 'received', feedSettings: {} });
  useFeedStore.setState({
    subscriptions: [], selectedFeed: { id: `feed/n${++feedNo}`, title: 'Un' } as Subscription, filter: 'unread',
    articles: [row(1), row(2), row(3)], continuation: null, searchQuery: '', randomView: false,
    newInView: 2, loading: false, loadingMore: false, revalidating: false, selectedArticle: null,
  } as never);
  vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null });
  vi.mocked(api.getItemsByIds).mockImplementation(async (ids) => ids.map((id) => item(Number(id) - BASE)));
});
const append = () => useFeedStore.getState().appendNewArticles();

describe('appendNewArticles — plus anciens d’abord, liste chargée jusqu’au bout (issue #44)', () => {
  it('ajoute les nouveaux sous la liste, dans l’ordre, et rend le premier', async () => {
    vi.mocked(api.getStreamIdsSince).mockResolvedValue([dec(5), dec(4)]);
    vi.mocked(api.getItemsByIds).mockResolvedValue([item(5), item(4)]); // ordre du serveur quelconque
    expect(await append()).toBe(gid(4));
    expect(shown()).toEqual(['T1', 'T2', 'T3', 'T4', 'T5']);
    expect(useFeedStore.getState()).toMatchObject({ newInView: 0, continuation: null });
    // Seulement ce qui suit le dernier article, non lus sous « Non lus » ; la première page n'est pas relue.
    const [, opts] = vi.mocked(api.getStreamIdsSince).mock.calls[0];
    expect(opts).toMatchObject({ excludeRead: true, cutoffUsec: BigInt(BASE + 4) });
    expect(api.getStreamContents).not.toHaveBeenCalled();
  });

  it('sous « Tous », les articles déjà lus ailleurs comptent aussi', async () => {
    useFeedStore.setState({ filter: 'all' });
    vi.mocked(api.getStreamIdsSince).mockResolvedValue([dec(4)]);
    await append();
    expect(vi.mocked(api.getStreamIdsSince).mock.calls[0][1]).toMatchObject({ excludeRead: false });
  });

  it('après une longue absence, ajoute les plus anciens d’abord et garde le compte du reste', async () => {
    vi.mocked(api.getStreamIdsSince).mockResolvedValue(Array.from({ length: 230 }, (_, i) => dec(4 + 229 - i)));
    await append();
    expect(shown()).toHaveLength(203);
    expect(shown()[3]).toBe('T4');
    expect(shown()[202]).toBe('T203');
    expect(useFeedStore.getState().newInView).toBe(30);
  });

  it('rien au-delà (lus ailleurs entre-temps) : la liste ne bouge pas, le bandeau s’en va', async () => {
    vi.mocked(api.getStreamIdsSince).mockResolvedValue([]);
    expect(await append()).toBeNull();
    expect(shown()).toEqual(['T1', 'T2', 'T3']);
    expect(useFeedStore.getState().newInView).toBe(0);
    expect(api.getItemsByIds).not.toHaveBeenCalled();
  });

  it('en échec, la liste reste, le compte revient et l’erreur se dit', async () => {
    const pushToast = vi.fn();
    useUiStore.setState({ pushToast } as never);
    vi.mocked(api.getStreamIdsSince).mockRejectedValue(new Error('réseau'));
    expect(await append()).toBeNull();
    expect(shown()).toEqual(['T1', 'T2', 'T3']);
    expect(useFeedStore.getState().newInView).toBe(2);
    await vi.waitFor(() => expect(pushToast).toHaveBeenCalled());
  });

  it('une vue changée pendant le vol ne reçoit pas les articles de l’autre', async () => {
    let answer: (ids: string[]) => void = () => {};
    vi.mocked(api.getStreamIdsSince).mockReturnValue(new Promise((r) => { answer = r; }));
    const done = append();
    useFeedStore.setState({ selectedFeed: { id: 'feed/autre', title: 'Autre' } as Subscription, articles: [row(90)] as never, newInView: 7 });
    answer([dec(4)]);
    expect(await done).toBeNull();
    expect(shown()).toEqual(['T90']);
    expect(useFeedStore.getState().newInView).toBe(7);
  });

  it('une liste vide se recharge simplement', async () => {
    useFeedStore.setState({ articles: [] });
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [item(4)], continuation: null });
    expect(await append()).toBeNull();
    expect(shown()).toEqual(['T4']);
  });

  it('ne touche pas une liste incomplète ni une liste « plus récents d’abord »', async () => {
    useFeedStore.setState({ continuation: 'c1' });
    expect(await append()).toBeNull();
    useUiStore.setState({ articleOrder: 'newest' });
    useFeedStore.setState({ continuation: null });
    expect(await append()).toBeNull();
    expect(api.getStreamIdsSince).not.toHaveBeenCalled();
    expect(useFeedStore.getState().newInView).toBe(2);
  });
});
