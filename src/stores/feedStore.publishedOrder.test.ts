// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Article, Subscription } from '../types';

vi.mock('../api/feeds', () => ({
  newestItemId: vi.fn(() => new Promise(() => {})), // jamais de réponse : sa minuterie déborderait sur l'essai suivant
  getSubscriptionList: vi.fn(),
  getUnreadCounts: vi.fn(),
  getStreamContents: vi.fn(),
  getStarredItems: vi.fn(),
  markAsRead: vi.fn(() => Promise.resolve()),
  markAsUnread: vi.fn(() => Promise.resolve()),
  markAsStarred: vi.fn(() => Promise.resolve()),
  removeStarred: vi.fn(() => Promise.resolve()),
  markAllAsRead: vi.fn(() => Promise.resolve()),
  fetchStreamPage: vi.fn(),
  subscribeFeed: vi.fn(),
  editFeed: vi.fn(),
  unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(),
  setArticleLabel: vi.fn(),
  renameTag: vi.fn(),
  deleteTag: vi.fn(),
  clearWriteToken: vi.fn(),
}));
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(() => Promise.resolve(undefined)),
  listPut: vi.fn(() => Promise.resolve()),
  listEvictOlderThan: vi.fn(() => Promise.resolve()),
  subsGet: vi.fn(() => Promise.resolve(undefined)),
  subsPut: vi.fn(() => Promise.resolve()),
  queueGet: vi.fn(() => Promise.resolve([])),
  queuePut: vi.fn(() => Promise.resolve()),
  clearOfflineViews: vi.fn(() => Promise.resolve()),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { useFeedStore, noteListAtTop } from './feedStore';
import { useUiStore } from './uiStore';
import * as api from '../api/feeds';
import * as offline from '../lib/offlineStore';
import { encodePublishedCursor } from '../lib/publishedOrder';

/** Le cache mémoire du store survit d'un test à l'autre : un flux par test. */
let feedNo = 100;
const nextFeed = () => ({ id: `feed/${++feedNo}`, title: `F${feedNo}` } as Subscription);

/** Identifiant greader d'un article arrivé à la seconde `sec`. */
const gid = (sec: number) => `tag:google.com,2005:reader/item/${(BigInt(sec) * 1000000n).toString(16).padStart(16, '0')}`;
/** La même arrivée, en décimal : la forme des retenus dans une suite. */
const dec = (sec: number) => (BigInt(sec) * 1000000n).toString();
const item = (feed: Subscription, sec: number, published = sec) =>
  ({ id: gid(sec), title: `T${sec}`, published, origin: { streamId: feed.id, title: feed.title }, categories: [] });
const row = (feed: Subscription, sec: number, published = sec): Article =>
  ({ id: gid(sec), title: `T${sec}`, published, read: false, starred: false, sourceId: feed.id, labels: [], tags: [] } as unknown as Article);
const shownIds = () => useFeedStore.getState().articles.map((a) => a.id);
const ids = (secs: number[]) => secs.map(gid);

/** La première page de la vue répond `page` ; tout le reste, une liste vide. */
function serve(feed: Subscription, page: { items: unknown[]; continuation: string | null; receptionOrder?: true }) {
  vi.mocked(api.getStreamContents).mockImplementation((streamId: string) =>
    Promise.resolve((streamId === feed.id ? page : { items: [], continuation: null }) as never));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.mocked(api.getUnreadCounts).mockResolvedValue([]);
  vi.mocked(api.getStarredItems).mockResolvedValue({ items: [], continuation: null } as never);
  vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null });
  useUiStore.setState({ articleOrder: 'newest', articleSort: 'published', feedSettings: {} });
  useFeedStore.setState({
    selectedFeed: null, filter: 'all', articles: [], continuation: null, searchQuery: '',
    selectedArticle: null, randomView: false, newInView: 0, revalidating: false, loadingMore: false,
  });
  noteListAtTop(true);
});

describe('feedStore — liste triée par publication, retour d’onglet', () => {
  // Liste affichée triée par publication : les arrivées ne suivent pas l'ordre.
  const shownSecs = [105, 120, 100, 115, 90];
  // Relue : 130 vient d'arriver, 100 a été lu ailleurs ; 95 est en réserve.
  const rereadSecs = [130, 105, 120, 115];
  const rereadCursor = encodePublishedCursor({ c: 'x', held: [dec(95)] });

  function setUp(feed: Subscription) {
    useFeedStore.setState({
      selectedFeed: feed, filter: 'unread',
      articles: shownSecs.map((s) => row(feed, s)), continuation: 'pub1:ancienne',
    });
    serve(feed, { items: rereadSecs.map((s) => item(feed, s)), continuation: rereadCursor });
  }

  it('retour d’onglet, liste en haut, rien d’ouvert : la liste est remplacée', async () => {
    const feed = nextFeed();
    setUp(feed);
    useFeedStore.setState({ newInView: 2 });
    noteListAtTop(true);
    await useFeedStore.getState().silentRefresh();
    const s = useFeedStore.getState();
    expect(shownIds()).toEqual(ids(rereadSecs));
    expect(s.continuation).toBe(rereadCursor);
    expect(s.newInView).toBe(0);
    expect(s.listReceptionOrder).toBe(false);
  });

  it('retour d’onglet, liste défilée : aucune ligne ne change de place, les lues ailleurs partent, la suite reste', async () => {
    const feed = nextFeed();
    setUp(feed);
    noteListAtTop(false);
    await useFeedStore.getState().silentRefresh();
    // 100 est arrivé dans ce que la page couvre (jusqu'à 95) et n'y est plus :
    // il part. 90, arrivé avant, reste. 130 n'entre pas : la pastille le dira.
    expect(shownIds()).toEqual(ids([105, 120, 115, 90]));
    expect(useFeedStore.getState().continuation).toBe('pub1:ancienne');
  });

  it('retour d’onglet, article ouvert : il reste à sa place', async () => {
    const feed = nextFeed();
    setUp(feed);
    useFeedStore.setState({ selectedArticle: { ...row(feed, 100), read: true } });
    // En haut, mais un article est ouvert : rien n'est remplacé.
    noteListAtTop(true);
    await useFeedStore.getState().silentRefresh();
    expect(shownIds()).toEqual(ids([105, 120, 100, 115, 90]));
    expect(useFeedStore.getState().selectedArticle?.id).toBe(gid(100));
    expect(useFeedStore.getState().continuation).toBe('pub1:ancienne');
  });

  it('retour d’onglet, liste défilée, page relue vide et finie : les lues ailleurs partent toutes, sauf l’article ouvert', async () => {
    const feed = nextFeed();
    useFeedStore.setState({
      selectedFeed: feed, filter: 'unread',
      articles: shownSecs.map((s) => row(feed, s)), continuation: 'pub1:ancienne',
      selectedArticle: { ...row(feed, 115), read: true },
    });
    // Tout a été lu ailleurs : « Non lus » relu est vide, sans suite.
    serve(feed, { items: [], continuation: null });
    noteListAtTop(false);
    await useFeedStore.getState().silentRefresh();
    expect(shownIds()).toEqual(ids([115]));
  });

  it('la pastille n’est pas remise à zéro quand la liste n’a pas été rechargée', async () => {
    const feed = nextFeed();
    setUp(feed);
    useFeedStore.setState({ newInView: 3 });
    noteListAtTop(false);
    await useFeedStore.getState().silentRefresh();
    expect(useFeedStore.getState().newInView).toBe(3);
  });

  it('page relue en ordre de réception (renoncement) : fusion ordinaire', async () => {
    const feed = nextFeed();
    useFeedStore.setState({ selectedFeed: feed, filter: 'all', articles: [130, 120].map((s) => row(feed, s)), continuation: 'c1' });
    serve(feed, { items: [140, 130, 120].map((s) => item(feed, s)), continuation: 'c2', receptionOrder: true });
    noteListAtTop(false);
    await useFeedStore.getState().silentRefresh();
    expect(shownIds()).toEqual(ids([140, 130, 120]));
    expect(useFeedStore.getState().listReceptionOrder).toBe(true);
  });
});

describe('feedStore — état « ordre de réception » de la liste', () => {
  it('renoncement : listReceptionOrder vrai, gardé en mémoire et relu au retour sur la vue', async () => {
    const feed = nextFeed();
    const other = nextFeed();
    serve(feed, { items: [130, 120].map((s) => item(feed, s)), continuation: 'plain', receptionOrder: true });
    useFeedStore.getState().selectView(feed, 'all');
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().listReceptionOrder).toBe(true);
    // Rangé hors ligne avec la liste.
    const put = vi.mocked(offline.listPut).mock.calls.filter((c) => String(c[0]).endsWith(`${feed.id}:all:published`));
    expect(put.at(-1)?.[4]).toBe(true);

    // Une autre vue, triée : l'état suit la liste affichée.
    serve(other, { items: [110].map((s) => item(other, s)), continuation: null });
    useFeedStore.getState().selectView(other, 'all');
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().listReceptionOrder).toBe(false);

    // Retour : la liste peinte depuis la mémoire dit tout de suite qu'elle n'est pas triée.
    vi.mocked(api.getStreamContents).mockImplementation(() => new Promise(() => {}));
    useFeedStore.getState().selectView(feed, 'all');
    expect(shownIds()).toEqual(ids([130, 120]));
    expect(useFeedStore.getState().listReceptionOrder).toBe(true);
  });

  it('« Plus anciens d’abord » avec articleSort published : listReceptionOrder vrai, requêtes d’avant', async () => {
    const feed = nextFeed();
    useUiStore.getState().setFeedArticleOrder(feed.id, 'oldest');
    useFeedStore.setState({ selectedFeed: feed });
    await useFeedStore.getState().loadArticles();
    const calls = vi.mocked(api.getStreamContents).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call[4]).toMatchObject({ order: 'oldest' });
    expect(useFeedStore.getState().listReceptionOrder).toBe(true);

    // Avec la date de réception, jamais.
    useUiStore.getState().setArticleSort('received');
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().listReceptionOrder).toBe(false);
  });

  it('recherche et tirage : listReceptionOrder faux', async () => {
    const feed = nextFeed();
    useUiStore.getState().setFeedArticleOrder(feed.id, 'oldest');
    useFeedStore.setState({ selectedFeed: feed });
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().listReceptionOrder).toBe(true);
    void useFeedStore.getState().search('mot');
    expect(useFeedStore.getState().listReceptionOrder).toBe(false);
  });

  it('réglage basculé : la liste gardée sous l’autre critère n’est pas reprise', async () => {
    const feed = nextFeed();
    useUiStore.getState().setArticleSort('received');
    serve(feed, { items: [130, 120].map((s) => item(feed, s, 10)), continuation: null });
    useFeedStore.getState().selectView(feed, 'all');
    await useFeedStore.getState().loadArticles();
    expect(shownIds()).toEqual(ids([130, 120]));

    // Sous l'autre critère, rien à peindre d'avance : la liste repart du serveur.
    useUiStore.getState().setArticleSort('published');
    vi.mocked(api.getStreamContents).mockImplementation(() => new Promise(() => {}));
    useFeedStore.getState().selectView(feed, 'all');
    expect(shownIds()).toEqual([]);
    expect(useFeedStore.getState().loading).toBe(true);

    // Et inversement : la liste « réception » est toujours là pour son critère.
    useUiStore.getState().setArticleSort('received');
    useFeedStore.getState().selectView(feed, 'all');
    expect(shownIds()).toEqual(ids([130, 120]));
  });
});

describe('feedStore — bascule du critère de tri', () => {
  it('hors connexion : la liste et sa suite `pub1:` ne restent pas, rien n’est rangé sous l’autre critère', async () => {
    const feed = nextFeed();
    const cursor = encodePublishedCursor({ c: 'x', held: [dec(95)] });
    serve(feed, { items: [130, 120].map((s) => item(feed, s, 10)), continuation: cursor });
    useFeedStore.getState().selectView(feed, 'all');
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().continuation).toBe(cursor);

    // Plus de réseau, puis le critère passe à la date de réception.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(api.getStreamContents).mockRejectedValue(new Error('hors connexion'));
    vi.mocked(offline.listPut).mockClear();
    useUiStore.getState().setArticleSort('received');
    useFeedStore.getState().reloadForSort();
    // Rien à peindre sous le nouveau critère : la liste est vidée avant le chargement.
    expect(shownIds()).toEqual([]);
    expect(useFeedStore.getState().continuation).toBeNull();
    await vi.waitFor(() => expect(useFeedStore.getState().loading).toBe(false));
    expect(shownIds()).toEqual([]);
    expect(useFeedStore.getState().continuation).toBeNull();

    // Un geste qui range la liste (« lu ») et un défilement : ni la liste
    // triée ni sa suite ne partent sous la clé de l'autre critère, ni vers FreshRSS.
    await useFeedStore.getState().loadMore();
    for (const call of vi.mocked(offline.listPut).mock.calls) expect(String(call[2] ?? '')).not.toMatch(/^pub1:/);
    for (const call of vi.mocked(api.getStreamContents).mock.calls) expect(String(call[2] ?? '')).not.toMatch(/^pub1:/);
    quiet.mockRestore();
  });

  it('une liste gardée en mémoire sous le nouveau critère s’affiche tout de suite', async () => {
    const feed = nextFeed();
    useUiStore.getState().setArticleSort('received');
    serve(feed, { items: [130, 120].map((s) => item(feed, s, 10)), continuation: 'plain' });
    useFeedStore.getState().selectView(feed, 'all');
    await useFeedStore.getState().loadArticles();

    useUiStore.getState().setArticleSort('published');
    serve(feed, { items: [120, 130].map((s) => item(feed, s, 10)), continuation: encodePublishedCursor({ c: 'x', held: [] }) });
    useFeedStore.getState().reloadForSort();
    await vi.waitFor(() => expect(useFeedStore.getState().loading).toBe(false));
    expect(useFeedStore.getState().continuation).toMatch(/^pub1:/);

    // Retour à la date de réception : la liste de ce critère est en mémoire.
    vi.mocked(api.getStreamContents).mockImplementation(() => new Promise(() => {}));
    useUiStore.getState().setArticleSort('received');
    useFeedStore.getState().reloadForSort();
    expect(shownIds()).toEqual(ids([130, 120]));
    expect(useFeedStore.getState().continuation).toBe('plain');
  });

  it('un tirage ne se recharge pas', () => {
    useFeedStore.setState({ randomView: true });
    useUiStore.getState().setArticleSort('received');
    useFeedStore.getState().reloadForSort();
    expect(api.getStreamContents).not.toHaveBeenCalled();
  });

  it('« Plus anciens d’abord » : la ligne « Ordre de réception » suit le réglage, sans rechargement', async () => {
    const feed = nextFeed();
    useUiStore.getState().setArticleSort('received');
    useUiStore.getState().setFeedArticleOrder(feed.id, 'oldest');
    useFeedStore.getState().selectView(feed, 'all');
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().listReceptionOrder).toBe(false);
    vi.mocked(api.getStreamContents).mockClear();

    // Le réglage arrive d'un autre appareil : la vue garde sa liste (même ordre).
    useUiStore.setState({ articleSort: 'published' });
    expect(useFeedStore.getState().listReceptionOrder).toBe(true);
    useUiStore.setState({ articleSort: 'received' });
    expect(useFeedStore.getState().listReceptionOrder).toBe(false);
    expect(api.getStreamContents).not.toHaveBeenCalled();
  });
});

describe('feedStore — défilement d’une liste triée par publication', () => {
  const putsFor = (feed: Subscription) =>
    vi.mocked(offline.listPut).mock.calls.filter((c) => String(c[0]).endsWith(`${feed.id}:all:published`));

  async function open(feed: Subscription, secs: number[], continuation: string) {
    serve(feed, { items: secs.map((s) => item(feed, s)), continuation });
    useFeedStore.getState().selectView(feed, 'all');
    await useFeedStore.getState().loadArticles();
  }

  it('une suite `pub1:` : la page s’ajoute, la suite avance, la liste reste triée', async () => {
    const feed = nextFeed();
    const c1 = encodePublishedCursor({ c: 'x1', held: [dec(95)] });
    const c2 = encodePublishedCursor({ c: 'x2', held: [] });
    await open(feed, [120, 110], c1);
    vi.mocked(api.getStreamContents).mockResolvedValueOnce({ items: [100, 95].map((s) => item(feed, s)), continuation: c2 } as never);

    await useFeedStore.getState().loadMore();

    const call = vi.mocked(api.getStreamContents).mock.calls.at(-1)!;
    expect(call[2]).toBe(c1);
    expect(call[4]).toMatchObject({ order: 'published' });
    expect(shownIds()).toEqual(ids([120, 110, 100, 95]));
    expect(useFeedStore.getState().continuation).toBe(c2);
    expect(useFeedStore.getState().listReceptionOrder).toBe(false);
    expect(putsFor(feed).at(-1)?.slice(1, 3)).toEqual([useFeedStore.getState().articles, c2]);
    expect(putsFor(feed).at(-1)?.[4]).toBe(false);
  });

  it('renoncement pendant le défilement : le drapeau vaut pour toute la liste, gardé par `finish()` et par `persistCurrentView`', async () => {
    const feed = nextFeed();
    await open(feed, [120, 110], encodePublishedCursor({ c: 'x1', held: [dec(140)] }));
    expect(useFeedStore.getState().listReceptionOrder).toBe(false);

    // La lecture triée renonce : tout ce qui était en main, en ordre de réception, suite sans préfixe.
    vi.mocked(api.getStreamContents).mockResolvedValueOnce({
      items: [140, 100].map((s) => item(feed, s)), continuation: 'plain', receptionOrder: true,
    } as never);
    await useFeedStore.getState().loadMore();
    expect(shownIds()).toEqual(ids([120, 110, 140, 100]));
    expect(useFeedStore.getState().listReceptionOrder).toBe(true);
    expect(putsFor(feed).at(-1)?.[4]).toBe(true);

    // Un geste sur une ligne range la liste : l'état suit.
    vi.mocked(offline.listPut).mockClear();
    await useFeedStore.getState().toggleStar(useFeedStore.getState().articles[0]);
    expect(putsFor(feed).at(-1)?.[4]).toBe(true);

    // Deux pages de doublons sur la même suite : la liste se dit finie (`finish()`), état compris.
    vi.mocked(offline.listPut).mockClear();
    vi.mocked(api.getStreamContents)
      .mockResolvedValueOnce({ items: [100].map((s) => item(feed, s)), continuation: 'plain2', receptionOrder: true } as never)
      .mockResolvedValueOnce({ items: [100].map((s) => item(feed, s)), continuation: 'plain2', receptionOrder: true } as never);
    await useFeedStore.getState().loadMore();
    expect(useFeedStore.getState().continuation).toBeNull();
    const last = putsFor(feed).at(-1)!;
    expect(last[2]).toBeNull();
    expect(last[4]).toBe(true);
  });

  it('réglage basculé entre deux pages : la page en vol de la liste triée est jetée', async () => {
    const feed = nextFeed();
    const c1 = encodePublishedCursor({ c: 'x1', held: [] });
    await open(feed, [120, 110], c1);
    let answer: (v: never) => void = () => {};
    vi.mocked(api.getStreamContents).mockImplementationOnce(() => new Promise((r) => { answer = r as (v: never) => void; }));
    const more = useFeedStore.getState().loadMore();

    vi.mocked(api.getStreamContents).mockImplementation(() => new Promise(() => {}));
    useUiStore.getState().setArticleSort('received');
    useFeedStore.getState().reloadForSort();
    vi.mocked(offline.listPut).mockClear();
    answer({ items: [100].map((s) => item(feed, s)), continuation: encodePublishedCursor({ c: 'x2', held: [] }) } as never);
    await more;

    expect(shownIds()).toEqual([]);
    expect(useFeedStore.getState().continuation).toBeNull();
    expect(offline.listPut).not.toHaveBeenCalled();
  });

  it('« Plus anciens d’abord » : exactement les mêmes requêtes avec la date de publication et la date de réception', async () => {
    async function run(sort: 'received' | 'published') {
      const feed = nextFeed();
      useUiStore.getState().setArticleSort(sort);
      useUiStore.getState().setFeedArticleOrder(feed.id, 'oldest');
      vi.mocked(api.getStreamContents).mockClear();
      vi.mocked(api.getStreamContents).mockImplementation((_s: string, _n?: number, c?: string | null) =>
        Promise.resolve((c ? { items: [item(feed, 120)], continuation: null } : { items: [item(feed, 110)], continuation: 'c1' }) as never));
      useFeedStore.getState().selectView(feed, 'all');
      await useFeedStore.getState().loadArticles();
      await useFeedStore.getState().loadMore();
      return vi.mocked(api.getStreamContents).mock.calls.map((c) => [c[0] === feed.id ? 'FEED' : c[0], ...c.slice(1)]);
    }
    const received = await run('received');
    const published = await run('published');
    expect(received.length).toBeGreaterThan(1);
    expect(published).toStrictEqual(received);
  });
});

describe('feedStore — préchargement d’une vue triée par publication', () => {
  it('une seule lecture, jamais agrandie : le préchargement le demande', async () => {
    const feed = nextFeed();
    serve(feed, { items: [120].map((s) => item(feed, s)), continuation: null });
    await useFeedStore.getState().prefetchView(feed);
    const calls = vi.mocked(api.getStreamContents).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][4]).toMatchObject({ order: 'published', singleRead: true });
  });

  it('une vue ouverte lit comme avant, sans cette option', async () => {
    const feed = nextFeed();
    serve(feed, { items: [120].map((s) => item(feed, s)), continuation: null });
    useFeedStore.getState().selectView(feed, 'all');
    await useFeedStore.getState().loadArticles();
    for (const call of vi.mocked(api.getStreamContents).mock.calls) expect(call[4]).not.toHaveProperty('singleRead');
  });
});
