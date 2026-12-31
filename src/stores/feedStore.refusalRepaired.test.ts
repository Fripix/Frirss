// @vitest-environment jsdom
//
// Mot de passe d'API réparé dans les Préférences : la liste disait toujours
// « FreshRSS a refusé la connexion », jusqu'à « Réessayer ».
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Article } from '../types';

const idb = vi.hoisted(() => ({ list: undefined as unknown }));
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => idb.list), listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}), listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  countsGet: vi.fn(async () => undefined), countsPut: vi.fn(async () => {}),
  labelsGet: vi.fn(async () => undefined), labelsPut: vi.fn(async () => {}),
  clearOfflineViews: vi.fn(async () => {}), queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
}));
vi.mock('../api/feeds', () => ({
  COUNT_CAP: 9999,
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(), getStreamContents: vi.fn(), getStreamIdsSince: vi.fn(), getItemsByIds: vi.fn(),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}), markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), getUnreadItemIds: vi.fn(async () => ({ ids: [], complete: true })),
  fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(), getStreamItemCount: vi.fn(async () => 0), setArticleLabel: vi.fn(async () => {}),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(async () => []),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
const refusal = () => Object.assign(new Error('401'), { response: { status: 401, data: 'Unauthorized!', headers: { 'x-frirss-upstream': '1' } } });
const portal = () => Object.assign(new Error('401'), { response: { status: 401, data: '<html>', headers: {} } });
const item = (n: number) => ({ id: `tag:google.com,2005:reader/item/${(1_700_000_000_000_000 + n).toString(16).padStart(16, '0')}`, title: `T${n}`, published: n, origin: { streamId: 'feed/1', title: 'Un' }, categories: [], summary: { content: '' } });
const row = (n: number): Article => ({ id: item(n).id, title: `T${n}`, read: false, starred: false, labels: [], tags: [], sourceId: 'feed/1', url: '', content: '', summary: '', source: '', author: '', published: n }) as unknown as Article;

/** L'app ouverte ; `fail` : ce que répond FreshRSS à tout, `null` s'il va bien. */
async function start(fail: (() => unknown) | null) {
  vi.resetModules();
  localStorage.setItem('frirss_upstreamMark', '1');
  const api = await import('../api/feeds');
  const server = { fail, items: [3, 2, 1], unread: 3 };
  const answer = <T,>(value: () => T) => async () => { if (server.fail) throw server.fail(); return value() as never; };
  vi.mocked(api.getSubscriptionList).mockReset().mockImplementation(answer(() => [{ id: 'feed/1', title: 'Un', categories: [{ id: 'user/-/label/Tech', label: 'Tech' }] }]));
  vi.mocked(api.getUnreadCounts).mockReset().mockImplementation(answer(() => [{ id: 'feed/1', count: server.unread, newestItemTimestampUsec: '0' }]));
  vi.mocked(api.getTagList).mockReset().mockImplementation(answer(() => [{ id: 'user/-/label/a', type: 'tag' }]));
  vi.mocked(api.getStreamContents).mockReset().mockImplementation(answer(() => ({ items: server.items.map(item), continuation: null })));
  vi.mocked(api.getStarredItems).mockReset().mockImplementation(answer(() => ({ items: server.items.map(item), continuation: null })));
  vi.mocked(api.getStreamIdsSince).mockReset().mockImplementation(answer(() => server.items.map((n) => item(n).id)));
  vi.mocked(api.getItemsByIds).mockReset().mockImplementation(async (ids) => { if (server.fail) throw server.fail(); return server.items.map(item).filter((i) => ids.includes(i.id)) as never; });
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  const { useUiStore } = await import('./uiStore');
  useUiStore.setState({ showLabelCounts: false, showSpecialTotals: false, showSpecialUnread: false, toasts: [] } as never);
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
  useFeedStore.setState({ selectedFeed: { id: 'feed/1', title: 'Un' } as never, filter: 'all', randomView: false });
  await Promise.all([useFeedStore.getState().loadSubscriptions(), useFeedStore.getState().loadArticles()]);
  await flush();
  const s = () => useFeedStore.getState();
  const lists = () => vi.mocked(api.getStreamContents).mock.calls.length;
  return { api, server, s, lists, useFeedStore, useAuthStore, useUiStore };
}

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  localStorage.clear(); idb.list = undefined;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('mot de passe d’API réparé : tout se recharge seul', () => {
  it('ouverte avec un mauvais mot de passe, puis réparée : liste, flux, compteurs et étiquettes', async () => {
    const w = await start(refusal);
    expect(w.s()).toMatchObject({ listFailed: true, serverRefused: true, articles: [], subscriptions: [] });
    w.server.fail = null;
    await w.s().reloadAfterRepair(1); // les Préférences donnent un nombre, le store garde une chaîne
    await flush();
    expect(w.s()).toMatchObject({ listFailed: false, serverRefused: false, loading: false });
    expect(w.s().articles).toHaveLength(3);
    expect(w.s().subscriptions).toHaveLength(1);
    expect(w.s().unreadCounts['feed/1']).toBe(3);
    expect(w.s().labels.map((l) => l.id)).toEqual(['user/-/label/a']);
    expect(w.s().newInView).toBe(0); // la liste montre déjà tout
  });

  it('réparée dans un autre onglet ou sur un autre appareil : le relevé de la minute s’en aperçoit, une fois', async () => {
    const w = await start(refusal);
    await w.s().syncCounts({ recover: true });
    await flush();
    expect(w.lists()).toBe(2); // cache et liste du départ : un relevé refusé ne relance rien
    w.server.fail = null;
    await w.s().syncCounts({ recover: true });
    await flush();
    expect(w.s().articles).toHaveLength(3);
    expect(w.s().subscriptions).toHaveLength(1);
    expect(w.s().labels).toHaveLength(1);
    const after = w.lists();
    await w.s().syncCounts({ recover: true });
    await flush();
    expect(w.lists()).toBe(after);
  });

  it('un autre serveur que l’actif est réparé : rien ne bouge', async () => {
    const w = await start(refusal);
    w.server.fail = null;
    const before = w.lists();
    await w.s().reloadAfterRepair(2);
    await flush();
    expect(w.lists()).toBe(before);
    expect(w.s().serverRefused).toBe(true);
  });

  it('liste lue normalement : ni rechargée, ni déplacée ; les arrivées vont à la pastille', async () => {
    const w = await start(null);
    const rows = w.s().articles;
    const before = w.lists();
    w.server.items = [5, 4, 3, 2, 1]; w.server.unread = 5;
    await w.s().reloadAfterRepair('1');
    await w.s().syncCounts({ recover: true });
    await flush();
    expect(w.lists()).toBe(before);
    expect(w.s().articles).toBe(rows);
    expect(w.s().unreadCounts['feed/1']).toBe(5);
    expect(w.s().newInView).toBe(2);
  });

  it('liste gardée affichée sous le refus : complétée comme au retour sur l’onglet, l’article ouvert reste', async () => {
    idb.list = { articles: [row(2), row(1)], continuation: null, at: 1 };
    const w = await start(refusal);
    expect(w.s()).toMatchObject({ listFailed: false, serverRefused: true });
    expect(w.s().articles).toHaveLength(2);
    w.useFeedStore.setState({ selectedArticle: w.s().articles[1] });
    let emptied = false;
    w.useFeedStore.subscribe((s) => { if (!s.articles.length || s.loading) emptied = true; });
    w.server.fail = null;
    await w.s().reloadAfterRepair('1');
    await flush();
    expect(emptied).toBe(false); // jamais de squelette sous le lecteur
    expect(w.s().articles.map((a) => a.title)).toEqual(['T3', 'T2', 'T1']);
    expect(w.s().selectedArticle?.title).toBe('T1');
    expect(w.s().serverRefused).toBe(false);
    expect(w.s().labels).toHaveLength(1);
  });

  it('refus d’un portail : un échec ordinaire, le relevé ne recharge pas la liste à sa place', async () => {
    const w = await start(portal);
    expect(w.s()).toMatchObject({ listFailed: true, serverRefused: false });
    const before = w.lists();
    w.server.fail = null;
    await w.s().syncCounts({ recover: true });
    await flush();
    expect(w.lists()).toBe(before);
  });

  it('FreshRSS refuse encore juste après : l’écran le redit, sans boucle', async () => {
    const w = await start(refusal);
    const before = w.lists();
    await w.s().reloadAfterRepair('1');
    await flush();
    expect(w.s()).toMatchObject({ listFailed: true, serverRefused: true, loading: false });
    expect(w.lists() - before).toBeLessThanOrEqual(2);
  });

  it('les relevés ordinaires (retour sur l’onglet, tirer la liste, actualisation) n’y ajoutent rien', async () => {
    const w = await start(refusal);
    w.server.fail = null;
    const before = w.lists();
    await w.s().syncCounts();
    await flush();
    expect(w.lists()).toBe(before);
    w.useFeedStore.setState({ refreshPhase: 'running' });
    await w.s().syncCounts({ recover: true });
    await flush();
    expect(w.lists()).toBe(before);
  });

  it('serveur changé pendant le relevé : le suivant n’est pas rechargé pour le refus du précédent', async () => {
    const w = await start(refusal);
    let done!: (v: unknown) => void;
    vi.mocked(w.api.getUnreadCounts).mockReturnValueOnce(new Promise((r) => { done = r; }) as never);
    const poll = w.s().syncCounts({ recover: true });
    w.useAuthStore.setState({ activeServerId: '2' } as never);
    const before = w.lists();
    done([]);
    await poll;
    await flush();
    expect(w.lists()).toBe(before);
  });
});

/*
 * Un refus qu'une lecture réussie laissait en place faisait recharger la vue à
 * chaque relevé de la minute. Une fois réparé, le premier recharge, les autres
 * ne demandent plus que les compteurs, dans toutes les vues.
 */
describe('une fois réparé, la vue ne se recharge qu’une fois', () => {
  const feed = { id: 'feed/1', title: 'Un' };
  const KEPT = { articles: [row(1)], continuation: 'suite', at: 1 };
  const reads = (w: Awaited<ReturnType<typeof start>>) => [w.api.getSubscriptionList, w.api.getTagList, w.api.getStreamContents, w.api.getStarredItems, w.api.getStreamIdsSince]
    .reduce((n, f) => n + vi.mocked(f).mock.calls.length, 0);

  it.each([
    ['flux', { selectedFeed: feed, filter: 'all' }],
    ['accueil', { selectedFeed: null, filter: 'all' }],
    ['non lus', { selectedFeed: null, filter: 'unread' }],
    ['favoris', { selectedFeed: null, filter: 'starred' }],
    ['favoris d’un flux', { selectedFeed: feed, filter: 'starred' }],
    ['à lire plus tard', { selectedFeed: null, filter: 'readlater' }],
    ['étiquette', { selectedFeed: { id: 'user/-/label/a', title: 'a' }, filter: 'all' }],
    ['au hasard', { selectedFeed: feed, filter: 'all', randomView: true }],
  ])('%s, avec et sans liste gardée, pleine et vide', async (_name, view) => {
    for (const kept of [undefined, KEPT]) for (const items of [[3, 2, 1], []]) {
      idb.list = kept;
      const w = await start(refusal);
      w.server.items = items;
      w.useFeedStore.setState(view as never);
      await w.s().loadArticles(); await flush();
      expect(w.s().serverRefused).toBe(true);
      w.server.fail = null;
      await w.s().syncCounts({ recover: true }); await flush();
      expect(w.s().serverRefused).toBe(false);
      const before = reads(w);
      const skeletons: boolean[] = [];
      const stop = w.useFeedStore.subscribe((s) => skeletons.push(s.loading));
      for (let i = 0; i < 3; i++) { await w.s().syncCounts({ recover: true }); await flush(); }
      stop();
      expect([reads(w) - before, skeletons.includes(true)]).toEqual([0, false]);
    }
  });

  // La suite d'une liste gardée ne dit rien de son haut, jamais relu : le refus
  // reste, et le relevé suivant la complète, une fois.
  it('« charger la suite » d’une liste gardée réussit avant le relevé', async () => {
    idb.list = KEPT;
    const w = await start(refusal);
    w.server.fail = null;
    await w.s().loadMore(); await flush();
    expect(w.s().serverRefused).toBe(true);
    await w.s().syncCounts({ recover: true }); await flush();
    expect(w.s()).toMatchObject({ serverRefused: false, subscriptions: [{ id: 'feed/1' }] });
    const before = reads(w);
    await w.s().syncCounts({ recover: true }); await flush();
    expect(reads(w)).toBe(before);
  });

  it('une recherche lancée sous le refus : le relevé ne recharge pas la liste à sa place', async () => {
    const w = await start(refusal);
    w.server.fail = null;
    vi.mocked(w.api.fetchStreamPage).mockResolvedValue({ items: [item(1)], continuation: null } as never);
    await w.s().search('T1'); await flush();
    const before = w.lists();
    const found = w.s().articles;
    await w.s().syncCounts({ recover: true }); await flush();
    expect(w.lists()).toBe(before);
    expect(w.s()).toMatchObject({ searchQuery: 'T1', subscriptions: [{ id: 'feed/1' }] }); // la barre latérale, elle, revient
    expect(w.s().articles).toBe(found);
  });
});

/*
 * Première ouverture ratée (réseau, 502, 429) sur un navigateur sans copie des
 * abonnements : le réseau revenait, et la barre latérale restait vide jusqu'au
 * retour sur l'onglet. Le relevé de la minute la relit, une fois.
 */
describe('première ouverture ratée : la barre latérale revient', () => {
  const failures: [string, () => unknown][] = [
    ['réseau', () => new Error('Network Error')],
    ['502 du relais', () => Object.assign(new Error('502'), { response: { status: 502, headers: {} } })],
    ['429 du relais', () => Object.assign(new Error('429'), { response: { status: 429, headers: { 'x-frirss-upstream': '0' } } })],
  ];
  const structure = (w: Awaited<ReturnType<typeof start>>) => vi.mocked(w.api.getSubscriptionList).mock.calls.length;

  it.each(failures)('%s : au premier relevé réussi, sans recharger la liste ni la redemander ensuite', async (_name, fail) => {
    const w = await start(fail);
    expect(w.s()).toMatchObject({ subscriptions: [], listFailed: true, serverRefused: false });
    await w.s().syncCounts({ recover: true }); await flush();
    expect(structure(w)).toBe(1); // la panne dure : rien de plus
    const lists = w.lists();
    w.server.fail = null;
    await w.s().syncCounts({ recover: true }); await flush();
    expect(w.s()).toMatchObject({ subscriptions: [{ id: 'feed/1' }], unreadCounts: { 'feed/1': 3 }, newInView: 0, syncing: false });
    expect(w.s().labels.map((l) => l.id)).toEqual(['user/-/label/a']);
    expect(w.lists()).toBe(lists);
    const after = structure(w);
    await w.s().syncCounts({ recover: true }); await flush();
    expect(structure(w)).toBe(after);
  });

  it('la relecture échoue à son tour : le relevé suivant recommence', async () => {
    const w = await start(failures[0][1]);
    w.server.fail = null;
    vi.mocked(w.api.getSubscriptionList).mockRejectedValueOnce(new Error('Network Error'));
    await w.s().syncCounts({ recover: true }); await flush();
    expect(w.s().subscriptions).toEqual([]);
    await w.s().syncCounts({ recover: true }); await flush();
    expect(w.s().subscriptions).toHaveLength(1);
  });

  it('un compte sans aucun flux : pas une requête de plus par minute', async () => {
    const w = await start(null);
    vi.mocked(w.api.getSubscriptionList).mockResolvedValue([]);
    await w.s().loadSubscriptions(); await flush();
    const before = structure(w);
    for (let i = 0; i < 3; i++) { await w.s().syncCounts({ recover: true }); await flush(); }
    expect(structure(w)).toBe(before);
  });

  it('la relecture encore en route au relevé suivant : pas de seconde', async () => {
    const w = await start(failures[0][1]);
    w.server.fail = null;
    let done!: (v: unknown) => void;
    vi.mocked(w.api.getSubscriptionList).mockReturnValueOnce(new Promise((r) => { done = r; }) as never);
    await w.s().syncCounts({ recover: true }); await flush();
    const before = structure(w);
    await w.s().syncCounts({ recover: true }); await flush();
    expect(structure(w)).toBe(before);
    done([{ id: 'feed/1', title: 'Un', categories: [] }]); await flush();
    expect(w.s().subscriptions).toHaveLength(1);
  });

  it('serveur changé depuis : la panne du précédent ne fait rien relire au nouveau', async () => {
    const w = await start(failures[0][1]);
    w.server.fail = null;
    w.useAuthStore.setState({ activeServerId: '2' } as never);
    w.s().resetAndReload(); await flush();
    const before = structure(w);
    await w.s().syncCounts({ recover: true }); await flush();
    expect(structure(w)).toBe(before);
  });

  it('les arrivées d’après la relecture vont à la pastille', async () => {
    const w = await start(failures[0][1]);
    w.server.fail = null;
    await w.s().syncCounts({ recover: true }); await flush();
    w.server.unread = 5;
    await w.s().syncCounts({ recover: true }); await flush();
    expect(w.s().newInView).toBe(2);
  });
});

// Réseau revenu : la liste ratée attendait « Réessayer ».
describe('liste ratée : elle se relance seule', () => {
  const down = () => Object.assign(new Error('502'), { response: { status: 502, data: '', headers: {} } });

  it('au retour du réseau', async () => {
    const w = await start(down);
    expect(w.s()).toMatchObject({ listFailed: true, articles: [] });
    w.server.fail = null;
    await w.s().retryFailedList(); await flush();
    expect(w.s().listFailed).toBe(false);
    expect(w.s().articles).toHaveLength(3);
  });

  it('liste lue : le retour du réseau ne la touche pas', async () => {
    const w = await start(null);
    const before = w.lists();
    await w.s().retryFailedList(); await flush();
    expect(w.lists()).toBe(before);
  });
});
