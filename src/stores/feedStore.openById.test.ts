// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GReaderItem, Subscription } from '../types';

/* Liens d'article (#45) : ouvrir un article par son numéro FreshRSS. */
vi.mock('../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []),
  getStreamContents: vi.fn(), getStarredItems: vi.fn(),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}), markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(async () => []), setArticleLabel: vi.fn(), renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(),
  getStreamIdsSince: vi.fn(), getItemsByIds: vi.fn(), newestItemId: vi.fn(), itemIdsNewerThanEntry: vi.fn(),
}));
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}), articleFind: vi.fn(async () => undefined),
  listEvictOlderThan: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}), clearOfflineViews: vi.fn(async () => {}),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { abandonOpenById, useFeedStore } from './feedStore';
import * as api from '../api/feeds';
import { articleFind } from '../lib/offlineStore';
import { useAuthStore } from './authStore';

const DEC = '1765872000123456';
const LONG = 'tag:google.com,2005:reader/item/0006460d1d494240';
const other = { id: 'tag:google.com,2005:reader/item/0006460d1d494241', title: 'Autre', read: false, starred: false, labels: [], tags: [], sourceId: 'feed/1', published: 0 };
const inList = { ...other, id: LONG, title: 'Dans la liste' };
const item = { id: LONG, title: 'Distant', published: 1_700_000_000, categories: ['user/-/state/com.google/read'], origin: { streamId: 'feed/1', title: 'Un' } } as unknown as GReaderItem;
const open = () => useFeedStore.getState().openArticleById(DEC);

beforeEach(() => {
  vi.clearAllMocks();
  useFeedStore.setState({
    subscriptions: [], selectedFeed: { id: 'feed/1', title: 'Un' } as Subscription, filter: 'unread',
    articles: [other], continuation: null, searchQuery: '', randomView: false,
    loading: false, loadingMore: false, revalidating: false, selectedArticle: null,
  } as never);
});

describe('openArticleById', () => {
  it('opens an article of the list without asking the server', async () => {
    useFeedStore.setState({ articles: [other, inList] } as never);
    expect(await open()).toBe('opened');
    expect(api.getItemsByIds).not.toHaveBeenCalled();
    expect(useFeedStore.getState().selectedArticle?.id).toBe(LONG);
  });

  // Page rechargée sur un article remis en non lu : il redevenait lu, ici et dans FreshRSS.
  it('gardé non lu : ouvert sans être marqué lu, dans la liste ou demandé au serveur', async () => {
    useFeedStore.setState({ articles: [other, inList] } as never);
    expect(await useFeedStore.getState().openArticleById(DEC, { keepUnread: true })).toBe('opened');
    expect(useFeedStore.getState().selectedArticle).toMatchObject({ id: LONG, read: false });
    useFeedStore.setState({ articles: [other], selectedArticle: null } as never);
    vi.mocked(api.getItemsByIds).mockResolvedValue([{ ...item, categories: [] }]);
    expect(await useFeedStore.getState().openArticleById(DEC, { keepUnread: true })).toBe('opened');
    expect(useFeedStore.getState().selectedArticle).toMatchObject({ id: LONG, read: false });
    expect(api.markAsRead).not.toHaveBeenCalled();
  });

  it('gardé non lu, mais lu sur un autre appareil depuis : FreshRSS a le dernier mot', async () => {
    vi.mocked(api.getItemsByIds).mockResolvedValue([item]);
    await useFeedStore.getState().openArticleById(DEC, { keepUnread: true });
    expect(useFeedStore.getState().selectedArticle).toMatchObject({ id: LONG, read: true });
  });

  it('gardé non lu, mais quitté pendant que la file se lit : rien ne s’ouvre', async () => {
    for (const back of [true, false]) {
      vi.resetModules();
      const fresh = await import('./feedStore');
      const store = await import('../lib/offlineStore');
      let ready!: (v: never[]) => void;
      vi.mocked(store.queueGet).mockReturnValueOnce(new Promise((r) => { ready = r; }));
      fresh.useFeedStore.setState({ articles: [other, inList], selectedArticle: null } as never);
      const opening = fresh.useFeedStore.getState().openArticleById(DEC, { keepUnread: true });
      if (back) fresh.abandonOpenById(); else fresh.useFeedStore.setState({ selectedArticle: other } as never);
      await vi.waitFor(() => expect(ready).toBeDefined());
      ready([]);
      expect(await opening).toBe('abandoned');
      expect(fresh.useFeedStore.getState().selectedArticle?.id).not.toBe(LONG);
    }
  });

  it('gardé non lu, le geste encore en attente d’envoi : montré non lu', async () => {
    const { queueGet } = await import('../lib/offlineStore');
    useAuthStore.setState({ activeServerId: '1' } as never);
    vi.resetModules();
    vi.mocked(queueGet).mockResolvedValue([{ key: `|read|${LONG}`, articleId: LONG, type: 'read', value: false, at: 1, attempts: 0 }] as never);
    const fresh = await import('./feedStore');
    const { getItemsByIds } = await import('../api/feeds');
    const store = await import('../lib/offlineStore');
    vi.mocked(store.queueGet).mockResolvedValue([{ key: `|read|${LONG}`, articleId: LONG, type: 'read', value: false, at: 1, attempts: 0 }] as never);
    vi.mocked(getItemsByIds).mockResolvedValue([item]);
    await fresh.useFeedStore.getState().openArticleById(DEC, { keepUnread: true });
    expect(fresh.useFeedStore.getState().selectedArticle).toMatchObject({ id: LONG, read: false });
  });

  it('fetches an article missing from the list, and leaves the list alone', async () => {
    vi.mocked(api.getItemsByIds).mockResolvedValue([item]);
    const before = useFeedStore.getState().articles;
    expect(await open()).toBe('opened');
    expect(api.getItemsByIds).toHaveBeenCalledWith([DEC]);
    expect(useFeedStore.getState().selectedArticle?.id).toBe(LONG);
    expect(useFeedStore.getState().articles).toEqual(before);
  });

  it('says notFound on an empty answer', async () => {
    vi.mocked(api.getItemsByIds).mockResolvedValue([]);
    expect(await open()).toBe('notFound');
    expect(useFeedStore.getState().selectedArticle).toBeNull();
  });

  it('says notFound on a server refusal', async () => {
    vi.mocked(api.getItemsByIds).mockRejectedValue(Object.assign(new Error('refus'), { response: { status: 404 } }));
    expect(await open()).toBe('notFound');
    expect(useFeedStore.getState().selectedArticle).toBeNull();
  });

  it('says failed on a network failure', async () => {
    vi.mocked(api.getItemsByIds).mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await open()).toBe('failed');
    expect(useFeedStore.getState().selectedArticle).toBeNull();
  });

  it('abandons when the reader opened another article meanwhile', async () => {
    let answer: (v: GReaderItem[]) => void = () => {};
    vi.mocked(api.getItemsByIds).mockReturnValue(new Promise((r) => { answer = r; }));
    const pending = open();
    useFeedStore.getState().selectArticle(other as never);
    answer([item]);
    expect(await pending).toBe('abandoned');
    expect(useFeedStore.getState().selectedArticle?.id).toBe(other.id);
  });

  it('abandons when the view changed meanwhile', async () => {
    let answer: (v: GReaderItem[]) => void = () => {};
    vi.mocked(api.getItemsByIds).mockReturnValue(new Promise((r) => { answer = r; }));
    const pending = open();
    useFeedStore.setState({ selectedFeed: { id: 'feed/2', title: 'Deux' } as Subscription });
    answer([item]);
    expect(await pending).toBe('abandoned');
    expect(useFeedStore.getState().selectedArticle).toBeNull();
  });

  it('says notFound when the server answers a different article', async () => {
    vi.mocked(api.getItemsByIds).mockResolvedValue([{ ...item, id: other.id }]);
    expect(await open()).toBe('notFound');
    expect(useFeedStore.getState().selectedArticle).toBeNull();
  });

  it('opens the next article asked for after one was given up', async () => {
    abandonOpenById();
    vi.mocked(api.getItemsByIds).mockResolvedValue([item]);
    expect(await open()).toBe('opened');
  });

  describe.each([
    ['the server changed', () => useAuthStore.setState({ activeServerId: 'autre' } as never)],
    ['a search was typed', () => useFeedStore.setState({ searchQuery: 'chat' })],
    ['random mode was toggled', () => useFeedStore.setState({ randomView: true })],
    ['the reader pressed Back', () => abandonOpenById()],
  ])('abandons when %s meanwhile', (_n, change) => {
    it('selects nothing', async () => {
      let answer: (v: GReaderItem[]) => void = () => {};
      vi.mocked(api.getItemsByIds).mockReturnValue(new Promise((r) => { answer = r; }));
      const pending = open();
      change();
      answer([item]);
      expect(await pending).toBe('abandoned');
      expect(useFeedStore.getState().selectedArticle).toBeNull();
    });
  });
});

/*
 * Hors ligne, l'adresse d'un article gardé (rechargement avec un article
 * ouvert, favori du navigateur) disait « impossible de l'ouvrir », alors qu'il
 * se lisait depuis la liste.
 */
describe('openArticleById, sans réponse de FreshRSS', () => {
  const offline = () => vi.mocked(api.getItemsByIds).mockRejectedValue(Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }));
  const refused = (status: number) => vi.mocked(api.getItemsByIds).mockRejectedValue(Object.assign(new Error('refus'), { response: { status, headers: { 'x-frirss-upstream': '1' }, data: {} } }));
  const kept = { ...inList, title: 'Gardé', read: true };
  const keep = (...list: unknown[]) => vi.mocked(articleFind).mockImplementation(async (_scope, is) => (list as never[]).find(is));

  beforeEach(() => {
    useAuthStore.setState({ backendToken: null, backendUser: { id: 7 }, activeServerId: 3 } as never);
    vi.mocked(articleFind).mockReset().mockResolvedValue(undefined);
  });

  it('ouvre la copie gardée, cherchée sous ce compte et ce serveur seulement', async () => {
    offline(); keep(other, kept);
    expect(await open()).toBe('opened');
    expect(useFeedStore.getState().selectedArticle?.title).toBe('Gardé');
    expect(vi.mocked(articleFind).mock.calls.map(([prefix]) => prefix)).toEqual(['7@3|']);
  });

  it('serveur en panne (5xx) : la copie aussi', async () => {
    refused(503); keep(kept);
    expect(await open()).toBe('opened');
  });

  it('article pas gardé : le message ne change pas', async () => {
    offline(); keep(other);
    expect(await open()).toBe('failed');
    expect(useFeedStore.getState().selectedArticle).toBeNull();
  });

  it('FreshRSS dit qu’il n’existe plus : la copie ne le contredit pas', async () => {
    refused(400); keep(kept);
    expect(await open()).toBe('notFound');
    vi.mocked(api.getItemsByIds).mockResolvedValue([]);
    expect(await open()).toBe('notFound');
    expect(articleFind).not.toHaveBeenCalled();
  });

  it('FreshRSS répond, même tard : c’est sa version qui s’ouvre', async () => {
    keep(kept);
    vi.mocked(api.getItemsByIds).mockImplementation(() => new Promise((r) => { setTimeout(() => r([item]), 30); }));
    expect(await open()).toBe('opened');
    expect(useFeedStore.getState().selectedArticle?.title).toBe('Distant');
  });

  it('la liste arrivée entre-temps sert quand le stockage n’a rien', async () => {
    vi.mocked(api.getItemsByIds).mockImplementation(async () => {
      useFeedStore.setState({ articles: [other, inList] } as never);
      throw Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
    });
    expect(await open()).toBe('opened');
    expect(useFeedStore.getState().selectedArticle?.title).toBe('Dans la liste');
  });

  it('une vieille liste d’accueil à l’écran ne cache pas une copie plus récente', async () => {
    useFeedStore.setState({ unreadCounts: { 'feed/1': 5 } });
    keep({ ...kept, starred: true }); // le flux, relu depuis : lu et favori
    vi.mocked(api.getItemsByIds).mockImplementation(async () => {
      useFeedStore.setState({ articles: [other, inList] } as never); // non lu, sans étoile
      throw Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
    });
    expect(await open()).toBe('opened');
    expect(useFeedStore.getState().selectedArticle).toMatchObject({ title: 'Gardé', starred: true });
    expect(useFeedStore.getState().unreadCounts['feed/1']).toBe(5);
  });

  it('le lecteur ouvre autre chose pendant la recherche : elle cède', async () => {
    offline();
    vi.mocked(articleFind).mockImplementation(async () => {
      useFeedStore.getState().selectArticle({ ...other, read: true } as never);
      return kept as never;
    });
    expect(await open()).toBe('abandoned');
    expect(useFeedStore.getState().selectedArticle?.id).toBe(other.id);
  });

  it('un geste hors ligne en attente se voit sur la copie', async () => {
    offline(); keep({ ...kept, read: false, starred: false });
    await useFeedStore.getState().openArticleById(DEC); // la lecture, sans réseau
    vi.mocked(api.markAsStarred).mockRejectedValueOnce(Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }));
    await useFeedStore.getState().toggleStar(useFeedStore.getState().selectedArticle!);
    await new Promise((r) => { setTimeout(r, 10); });
    useFeedStore.setState({ selectedArticle: null });
    expect(await open()).toBe('opened');
    expect(useFeedStore.getState().selectedArticle?.starred).toBe(true);
  });
});
