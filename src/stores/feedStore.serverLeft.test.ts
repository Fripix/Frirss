// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Article, Subscription } from '../types';

vi.mock('../api/feeds', async () => {
  const actual = await vi.importActual<typeof import('../api/feeds')>('../api/feeds');
  const empty = async () => ({ items: [], continuation: null });
  return {
    ...actual,
    getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []), getTagList: vi.fn(async () => []),
    getStreamContents: vi.fn(empty), fetchStreamPage: vi.fn(empty), getStreamItemCount: vi.fn(),
    renameTag: vi.fn(), deleteTag: vi.fn(), unsubscribeFeed: vi.fn(), editFeed: vi.fn(),
    markAsStarred: vi.fn(), markAsRead: vi.fn(), setArticleLabel: vi.fn(),
    markAllAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}), getUnreadItemIds: vi.fn(async () => ({ ids: ['5', '4', '3'], complete: true })),
  };
});
const disk = vi.hoisted(() => new Map<string, Article[]>());
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined),
  listPut: vi.fn(async (key: string, rows: Article[]) => { disk.set(key, rows); }),
  listEvictOlderThan: vi.fn(async () => {}), listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  countsGet: vi.fn(async () => undefined), countsPut: vi.fn(async () => {}),
  labelsGet: vi.fn(async () => undefined), labelsPut: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
  articleFind: vi.fn(async () => undefined), clearOfflineViews: vi.fn(async () => {}),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn(async () => ({ status: 'done', startedAt: 1 })) }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import {
  getSubscriptionList, getUnreadCounts, getStreamContents, renameTag, unsubscribeFeed, editFeed, markAsStarred, markAsRead, setArticleLabel, markAsUnread,
} from '../api/feeds';
import { startActualize } from '../api/backend';
import { subsGet, subsPut } from '../lib/offlineStore';
import { useFeedStore } from './feedStore';
import { useAuthStore } from './authStore';
import { useUiStore } from './uiStore';
import { READ_LATER_LABEL } from '../lib/viewLists';

/* Ce qui revient d'un serveur quitté, ou d'avant un geste sur les flux (campagne 4 : W3-2, W3-4, W3-5, W3-6). */
const feed = (n: number, title = `f${n}`, cat = 'Sport') => ({ id: `feed/${n}`, title, categories: [{ id: `user/-/label/${cat}`, label: cat }] }) as unknown as Subscription;
const store = () => useFeedStore.getState();
const settle = () => new Promise((r) => setTimeout(r, 20));
const refused = () => Object.assign(new Error('403'), { response: { status: 403 } });
const go = (id: string) => useAuthStore.setState({ activeServerId: id });
function deferred<T>() { let ok!: (v: T) => void; let ko!: (e: unknown) => void; const p = new Promise<T>((a, b) => { ok = a; ko = b; }); return { p, ok, ko }; }

let n = 0;
beforeEach(() => {
  vi.clearAllMocks();
  disk.clear();
  n += 10;
  useAuthStore.setState({ activeServerId: `${n}`, backendToken: 'x', isAuthenticated: true } as never);
  useFeedStore.setState({
    subscriptions: [feed(1), feed(2)], unreadCounts: {}, articles: [], continuation: null, selectedFeed: null, selectedArticle: null,
    filter: 'all', searchQuery: '', labels: [], starredCount: 2, readLaterCount: 2, offlinePrep: null, loading: false,
  } as never);
});

describe('un geste sur les flux pendant « Rafraîchir »', () => {
  it('le flux désabonné ne revient pas', async () => {
    const slow = deferred<Subscription[]>();
    vi.mocked(getSubscriptionList).mockReturnValueOnce(slow.p as never).mockResolvedValue([feed(2)] as never);
    const run = store().loadSubscriptions();
    vi.mocked(unsubscribeFeed).mockResolvedValue(undefined as never);
    await store().removeFeed('feed/1');
    slow.ok([feed(1), feed(2)]);
    await run;
    expect(store().subscriptions.map((s) => s.id)).toEqual(['feed/2']);
  });

  it('l’ancien nom ne revient pas', async () => {
    const slow = deferred<Subscription[]>();
    vi.mocked(getSubscriptionList).mockReturnValueOnce(slow.p as never).mockResolvedValue([feed(1, 'Neuf'), feed(2)] as never);
    const run = store().loadSubscriptions();
    vi.mocked(editFeed).mockResolvedValue(undefined as never);
    await store().renameFeed('feed/1', 'Neuf');
    slow.ok([feed(1), feed(2)]);
    await run;
    expect(store().subscriptions[0].title).toBe('Neuf');
  });
});

describe('le serveur change pendant l’attente', () => {
  it('une catégorie renommée ne passe pas pour un échec', async () => {
    const slow = deferred<void>();
    vi.mocked(renameTag).mockReturnValueOnce(slow.p as never);
    vi.mocked(getSubscriptionList).mockResolvedValue([feed(1)] as never);
    const run = store().renameCategory('user/-/label/Sport', 'Course');
    go(`${n + 1}`);
    slow.ok();
    expect(await run).toBe(true);
  });

  describe('les réglages rangés sous l’ancien nom suivent, sur le serveur du renommage', () => {
    const OLD = 'user/-/label/Sport';
    const NEW = 'user/-/label/Course';
    const search = (server: number, id = OLD) => ({ q: 'x', server: `${server}`, view: { id, title: id.slice(13) } });
    const ui = () => useUiStore.getState();
    beforeEach(() => useUiStore.setState({
      savedSearches: [search(n), search(n + 1)], offlineExcluded: { [n]: [OLD], [n + 1]: [OLD] }, randomViews: {},
    } as never));

    it.each([
      ['une catégorie', () => store().renameCategory(OLD, 'Course'), NEW],
      ['une étiquette', () => store().renameLabel(OLD, 'Course'), OLD],
    ])('%s, serveur quitté pendant l’envoi ; le même nom sur l’autre ne bouge pas', async (what, rename, excluded) => {
      if (what === 'une étiquette') useFeedStore.setState({ subscriptions: [], labels: [{ id: OLD, name: 'Sport' }] } as never);
      const slow = deferred<void>();
      vi.mocked(renameTag).mockReturnValueOnce(slow.p as never);
      const run = rename();
      go(`${n + 1}`);
      slow.ok();
      expect(await run).toBe(true);
      expect(ui().savedSearches).toEqual([search(n, NEW), search(n + 1)]);
      expect(ui().offlineExcluded).toEqual({ [n]: [excluded], [n + 1]: [OLD] });
    });

    it('serveur quitté pendant la relecture, puis retrouvé', async () => {
      const slow = deferred<Subscription[]>();
      vi.mocked(renameTag).mockResolvedValueOnce(undefined as never);
      vi.mocked(getSubscriptionList).mockReturnValueOnce(slow.p as never).mockResolvedValue([feed(1, 'f1', 'Course')] as never);
      const run = store().renameCategory(OLD, 'Course');
      await settle();
      const here = `${n}`;
      go(`${n + 1}`); go(here);
      slow.ok([feed(1, 'f1', 'Course')]);
      expect(await run).toBe(true);
      expect(ui().savedSearches[0]).toEqual(search(n, NEW));
    });

    it('renommage refusé, sans effet, ou compte fermé entre-temps : rien ne suit', async () => {
      const before = ui().savedSearches;
      vi.mocked(renameTag).mockRejectedValueOnce(refused());
      expect(await store().renameCategory(OLD, 'Course')).toBe(false);
      vi.mocked(renameTag).mockResolvedValueOnce(undefined as never);
      vi.mocked(getSubscriptionList).mockResolvedValue([feed(1)] as never);
      expect(await store().renameCategory(OLD, 'Course')).toBe(false);
      const slow = deferred<void>();
      vi.mocked(renameTag).mockReturnValueOnce(slow.p as never);
      const run = store().renameCategory(OLD, 'Course');
      useAuthStore.setState({ backendToken: null, backendUser: { id: 2 }, activeServerId: null } as never);
      slow.ok();
      await run;
      useAuthStore.setState({ backendUser: null } as never);
      expect(ui().savedSearches).toBe(before);
    });
  });

  it.each([
    ['favori', markAsStarred, (a: Article) => store().toggleStar(a), 'starredCount'],
    ['à lire plus tard', setArticleLabel, (a: Article) => store().toggleReadLater(a), 'readLaterCount'],
  ] as const)('%s refusé : le compteur de l’autre serveur ne bouge pas', async (_n, api, act, counter) => {
    const slow = deferred<void>();
    vi.mocked(api as typeof markAsStarred).mockReturnValueOnce(slow.p as never);
    const a = { id: 'x', sourceId: 'feed/1', read: true, starred: false, labels: [] } as unknown as Article;
    useFeedStore.setState({ articles: [a] });
    const run = act(a);
    await settle();
    go(`${n + 1}`);
    await settle();
    const other = { ...a, starred: true, labels: [READ_LATER_LABEL] } as Article;
    useFeedStore.setState({ starredCount: 2, readLaterCount: 2, articles: [other] });
    slow.ko(refused());
    await run;
    expect(store()[counter]).toBe(2);
    expect(store().articles[0]).toEqual(other);
  });

  it('lu refusé : ni la ligne ni le compteur de l’autre serveur', async () => {
    const slow = deferred<void>();
    vi.mocked(markAsRead).mockReturnValueOnce(slow.p as never);
    const a = { id: 'x', sourceId: 'feed/1', read: false, starred: false, labels: [] } as unknown as Article;
    useFeedStore.setState({ articles: [a], unreadCounts: { 'feed/1': 5 } });
    const run = store().toggleRead(a);
    await settle();
    go(`${n + 1}`);
    await settle();
    useFeedStore.setState({ unreadCounts: { 'feed/1': 9 }, articles: [{ ...a, read: true }] });
    slow.ko(refused());
    await run;
    expect(store().unreadCounts['feed/1']).toBe(9);
    expect(store().articles[0].read).toBe(true);
  });

  it('préparation hors ligne, aller-retour : aucun article de l’autre serveur dans le flux', async () => {
    const here = `${n}`;
    useFeedStore.setState({ subscriptions: [feed(1)] });
    const item = (id: string) => ({ id, title: id, published: Math.floor(Date.now() / 1000), summary: { content: '' }, origin: { streamId: 'feed/1', title: 'f' }, categories: [] });
    vi.mocked(getStreamContents)
      .mockResolvedValueOnce({ items: [item('alpha')], continuation: 'c' } as never)
      .mockImplementationOnce((async () => { go(`${n + 1}`); go(here); return { items: [item('beta')], continuation: null }; }) as never);
    await store().prepareOffline({ userInitiated: true });
    await settle();
    expect([...disk.values()].flat().map((a) => a.id)).not.toContain('beta');
  });
});

/* Vérifié, puis attendu, puis écrit : le serveur a pu changer entre les deux. */
describe('le serveur change juste avant l’écriture', () => {
  const answers = [['un départ', { status: 'running', startedAt: 1 }], ['un refus faute de jeton', null]] as const;
  it.each(answers)('« Actualiser » : %s reçu de l’autre serveur ne bloque ni ne change celui-ci', async (_n, answer) => {
    const slow = deferred<unknown>();
    vi.mocked(startActualize).mockReturnValueOnce(slow.p as never);
    useFeedStore.setState({ hasRefreshToken: true } as never);
    const run = store().refresh();
    await settle();
    go('ailleurs');
    store().resetAndReload();
    useFeedStore.setState({ hasRefreshToken: true } as never);
    await settle();
    slow.ok(answer);
    await settle();
    expect([store().refreshPhase, store().hasRefreshToken]).toEqual(['idle', true]);
    await run;
  });

  it('« Annuler » qui attend son verrou ne part pas à l’autre serveur, et reste à rendre au retour', async () => {
    const slow = deferred<void>();
    const here = String(useAuthStore.getState().activeServerId);
    await store().markAllAsRead();
    const locks = { request: async (_n: string, _o: unknown, pass: (l: unknown) => unknown) => { await slow.p; return pass({}); } };
    Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
    try {
      const run = useUiStore.getState().toasts.at(-1)!.action!.run();
      go('ailleurs');
      slow.ok();
      await run;
      await settle();
      expect(markAsUnread).not.toHaveBeenCalled();
      go(here);
      await store().replayQueue();
      await settle();
      expect(vi.mocked(markAsUnread).mock.calls.flatMap(([ids]) => ids)).toEqual(['5', '4', '3']);
    } finally { delete (navigator as { locks?: unknown }).locks; }
  });

  it('serveur en panne : sa copie gardée ne remplace pas les flux du suivant', async () => {
    const slow = deferred<Subscription[]>();
    vi.mocked(getSubscriptionList).mockRejectedValueOnce(Object.assign(new Error('502'), { response: { status: 502 } }));
    vi.mocked(subsGet).mockReturnValueOnce(slow.p as never);
    const run = store().loadSubscriptions().catch(() => {});
    await settle();
    go('ailleurs');
    useFeedStore.setState({ subscriptions: [feed(1, 'd’ici')] } as never);
    slow.ok([feed(1, 'd’avant')]);
    await run;
    expect(store().subscriptions.map((s) => s.title)).toEqual(['d’ici']);
  });
});

describe('catégorie renommée, la relecture qui suit tombe en panne', () => {
  const OLD = 'user/-/label/Sport';
  const NEW = 'user/-/label/Course';
  const noms = () => store().subscriptions.map((s) => s.categories?.[0]?.id);
  const down = () => Object.assign(new Error('503'), { response: { status: 503 } });
  beforeEach(() => {
    vi.mocked(renameTag).mockReset().mockResolvedValue(undefined as never);
    vi.mocked(getSubscriptionList).mockReset().mockResolvedValue([feed(1), feed(2)] as never);
    vi.mocked(subsGet).mockResolvedValue([feed(1), feed(2)]);
    useFeedStore.setState({ selectedFeed: { id: OLD, title: 'Sport', isCategory: true }, categoryIds: new Set([OLD]) } as never);
  });

  it.each([['la liste des flux', getSubscriptionList], ['les compteurs', getUnreadCounts]])('%s : renommée, la vue et la barre latérale suivent', async (_n, read) => {
    vi.mocked(read).mockRejectedValueOnce(down());
    expect(await store().renameCategory(OLD, 'Course')).toBe(true);
    expect(store().selectedFeed).toMatchObject({ id: NEW, title: 'Course' });
    expect(noms()).toEqual([NEW, NEW]);
    expect([...store().categoryIds]).toEqual([NEW]);
    expect(vi.mocked(subsPut).mock.calls.at(-1)![1].map((s) => s.categories?.[0]?.id)).toEqual([NEW, NEW]);
  });

  it('les flux des autres catégories ne bougent pas', async () => {
    vi.mocked(subsGet).mockResolvedValue([feed(1), feed(2, 'f2', 'Tech')]);
    vi.mocked(getSubscriptionList).mockRejectedValueOnce(down());
    await store().renameCategory(OLD, 'Course');
    expect(noms()).toEqual([NEW, 'user/-/label/Tech']);
  });

  it('FreshRSS refuse le renommage : échec, rien ne change', async () => {
    vi.mocked(renameTag).mockRejectedValueOnce(refused());
    expect(await store().renameCategory(OLD, 'Course')).toBe(false);
    expect(store().selectedFeed?.id).toBe(OLD);
    expect(noms()).toEqual([OLD, OLD]);
  });

  it('« OK » sans rien changer, et la liste relue le montre : toujours un échec', async () => {
    expect(await store().renameCategory(OLD, 'Course')).toBe(false);
    expect(store().selectedFeed?.id).toBe(OLD);
  });

  it('serveur changé pendant la relecture en panne : l’autre garde la sienne', async () => {
    const slow = deferred<Subscription[]>();
    vi.mocked(getSubscriptionList).mockReturnValueOnce(slow.p as never);
    const run = store().renameCategory(OLD, 'Course');
    await settle();
    go(`${n + 1}`);
    slow.ko(down());
    expect(await run).toBe(true);
    expect(noms()).toEqual([OLD, OLD]);
    expect(store().selectedFeed?.id).toBe(OLD);
  });
});
