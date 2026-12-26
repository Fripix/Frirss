// @vitest-environment jsdom
//
// Deux restes d'étiquette à l'écran : supprimée ici, elle revenait quand une
// lecture partie avant la suppression répondait après ; renommée ou supprimée
// sur un autre appareil, elle restait sur l'article ouvert sous son ancien nom.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Article } from '../types';

const idb = vi.hoisted(() => ({ labels: new Map<string, { labels: { id: string }[] }>(), queue: [] as unknown[] }));
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}), listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  countsGet: vi.fn(async () => undefined), countsPut: vi.fn(async () => {}),
  labelsGet: vi.fn(async (k: string) => idb.labels.get(k)),
  labelsPut: vi.fn(async (k: string, l: { labels: { id: string }[] }) => { idb.labels.set(k, l); }),
  clearOfflineViews: vi.fn(async () => {}), queueGet: vi.fn(async () => [...idb.queue]), queuePut: vi.fn(async (q: unknown[]) => { idb.queue = [...q]; }),
}));
vi.mock('../api/feeds', () => ({
  COUNT_CAP: 9999,
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []), getStreamContents: vi.fn(async () => ({ items: [], continuation: null })),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}), markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), getUnreadItemIds: vi.fn(async () => ({ ids: [], complete: true })),
  fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(async () => 0), setArticleLabel: vi.fn(async () => {}),
  renameTag: vi.fn(async () => {}), deleteTag: vi.fn(async () => {}), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(async () => []),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

const L = (n: string) => `user/-/label/${n}`;
const LATER = L('À lire plus tard');
const tags = (...names: string[]) => [{ id: L('Tech'), type: 'folder' }, ...names.map((n) => ({ id: L(n), type: 'tag' }))];
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
const netErr = () => Object.assign(new Error('Network Error'), { response: undefined });
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}
const art = (id: string, labels: string[]): Article =>
  ({ id, title: id, read: true, starred: false, labels, tags: [], sourceId: 'feed/1', url: '', content: '', summary: '', source: '', author: '', published: 1 }) as Article;

async function start(...names: string[]) {
  vi.resetModules();
  const api = await import('../api/feeds');
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  const { useUiStore } = await import('./uiStore');
  useUiStore.setState({ showLabelCounts: false, showSpecialTotals: false, showSpecialUnread: false } as never);
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
  vi.mocked(api.getSubscriptionList).mockResolvedValue([{ id: 'feed/1', title: 'Un', categories: [{ id: L('Tech'), label: 'Tech' }] }] as never);
  vi.mocked(api.getTagList).mockReset().mockResolvedValue(tags(...names) as never);
  vi.mocked(api.deleteTag).mockReset().mockResolvedValue(undefined as never);
  vi.mocked(api.setArticleLabel).mockReset().mockResolvedValue(undefined as never);
  await useFeedStore.getState().loadSubscriptions();
  await flush();
  const shown = () => useFeedStore.getState().labels.map((l) => l.id);
  const kept = () => idb.labels.get('7@1|labels')?.labels.map((l) => l.id);
  const open = (labels: string[]) => useFeedStore.setState({ selectedArticle: art('ouvert', labels), articles: [art('ouvert', labels), art('autre', labels)] });
  const openLabels = () => useFeedStore.getState().selectedArticle?.labels;
  return { api, useFeedStore, useAuthStore, shown, kept, open, openLabels };
}

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  localStorage.clear(); idb.labels.clear(); idb.queue = [];
});

describe('étiquette supprimée ici pendant une lecture de la liste', () => {
  it('une lecture partie avant la suppression ne la ramène pas, ni à l’écran ni hors ligne', async () => {
    const { api, useFeedStore, shown, kept } = await start('a', 'b');
    const slow = deferred<unknown>();
    vi.mocked(api.getTagList).mockReturnValueOnce(slow.promise as never);
    const opening = useFeedStore.getState().loadLabels({ newCountsOnly: true });
    expect(await useFeedStore.getState().deleteLabel(L('b'))).toBe(true);
    slow.resolve(tags('a', 'b'));
    await opening;
    expect(shown()).toEqual([L('a')]);
    expect(kept()).toEqual([L('a')]);
  });

  it('cette lecture écartée est refaite au relevé suivant, une seule fois', async () => {
    const { api, useFeedStore, shown } = await start('a', 'b');
    const slow = deferred<unknown>();
    vi.mocked(api.getTagList).mockReturnValueOnce(slow.promise as never);
    const opening = useFeedStore.getState().loadLabels({ newCountsOnly: true });
    await useFeedStore.getState().deleteLabel(L('b'));
    slow.resolve(tags('a', 'b', 'ailleurs'));
    await opening;
    vi.mocked(api.getTagList).mockResolvedValue(tags('a', 'ailleurs') as never);
    vi.mocked(api.getTagList).mockClear();
    await useFeedStore.getState().syncCounts();
    await flush();
    await useFeedStore.getState().syncCounts();
    await flush();
    expect(shown()).toEqual([L('a'), L('ailleurs')]);
    expect(api.getTagList).toHaveBeenCalledTimes(1);
  });

  it('une lecture partie après la suppression s’applique', async () => {
    const { api, useFeedStore, shown } = await start('a', 'b');
    await useFeedStore.getState().deleteLabel(L('b'));
    vi.mocked(api.getTagList).mockResolvedValue(tags('a', 'c') as never);
    await useFeedStore.getState().loadLabels();
    expect(shown()).toEqual([L('a'), L('c')]);
  });

  it('sans lecture en route, la suppression n’ajoute aucune requête', async () => {
    const { api, useFeedStore } = await start('a', 'b');
    vi.mocked(api.getTagList).mockClear();
    await useFeedStore.getState().deleteLabel(L('b'));
    await useFeedStore.getState().syncCounts();
    await flush();
    expect(api.getTagList).not.toHaveBeenCalled();
  });

  it('suppression refusée : la lecture en route s’applique normalement', async () => {
    const { api, useFeedStore, shown } = await start('a', 'b');
    const slow = deferred<unknown>();
    vi.mocked(api.getTagList).mockReturnValueOnce(slow.promise as never);
    vi.mocked(api.deleteTag).mockRejectedValueOnce(new Error('refused'));
    const opening = useFeedStore.getState().loadLabels();
    expect(await useFeedStore.getState().deleteLabel(L('b'))).toBe(false);
    slow.resolve(tags('a', 'b', 'c'));
    await opening;
    expect(shown()).toEqual([L('a'), L('b'), L('c')]);
  });

  it('serveur changé pendant la suppression : la liste du nouveau serveur n’est pas touchée', async () => {
    const { api, useFeedStore, useAuthStore, shown } = await start('a', 'b');
    const gone = deferred<void>();
    vi.mocked(api.deleteTag).mockReturnValueOnce(gone.promise as never);
    const deleting = useFeedStore.getState().deleteLabel(L('b'));
    useAuthStore.setState({ activeServerId: '2' } as never);
    const slow = deferred<unknown>();
    vi.mocked(api.getTagList).mockReturnValueOnce(slow.promise as never);
    const reading = useFeedStore.getState().loadLabels();
    gone.resolve();
    expect(await deleting).toBe(true);
    slow.resolve(tags('b', 'd'));
    await reading;
    expect(shown()).toEqual([L('b'), L('d')]);
  });
});

describe('étiquette renommée ou supprimée sur un autre appareil, article ouvert', () => {
  it('au retour sur l’onglet, l’ancien nom quitte l’article ouvert et les lignes de la liste', async () => {
    const { api, useFeedStore, open, openLabels } = await start('Vieux', 'Reste');
    open([L('Tech'), L('Vieux'), L('Reste'), LATER]);
    vi.mocked(api.getTagList).mockResolvedValue(tags('Neuf', 'Reste') as never);
    await useFeedStore.getState().loadLabels({ newCountsOnly: true });
    expect(openLabels()).toEqual([L('Tech'), L('Reste'), LATER]);
    expect(useFeedStore.getState().articles[1].labels).toEqual([L('Tech'), L('Reste'), LATER]);
  });

  it('par le vrai chemin du retour sur l’onglet', async () => {
    const { api, useFeedStore, open, openLabels } = await start('Vieux');
    open([L('Vieux')]);
    vi.mocked(api.getTagList).mockResolvedValue(tags('Neuf') as never);
    await useFeedStore.getState().silentRefresh();
    await flush();
    expect(openLabels()).toEqual([]);
  });

  it('rien ne change : l’article ouvert reste le même objet', async () => {
    const { useFeedStore, open } = await start('Vieux');
    open([L('Tech'), L('Vieux')]);
    const before = useFeedStore.getState().selectedArticle;
    await useFeedStore.getState().loadLabels({ newCountsOnly: true });
    expect(useFeedStore.getState().selectedArticle).toBe(before);
  });

  it('une étiquette que la liste n’a jamais portée reste (posée ici, encore en attente)', async () => {
    const { api, useFeedStore, open, openLabels } = await start('Vieux');
    open([L('Inédite')]);
    vi.mocked(api.getTagList).mockResolvedValue(tags('Neuf') as never);
    await useFeedStore.getState().loadLabels({ newCountsOnly: true });
    expect(openLabels()).toEqual([L('Inédite')]);
  });

  it('reposée ici et en attente d’envoi : elle reste, l’envoi la recréera', async () => {
    const { api, useFeedStore, open, openLabels } = await start('Vieux');
    open([]);
    vi.mocked(api.setArticleLabel).mockRejectedValue(netErr());
    await useFeedStore.getState().toggleArticleLabel(art('ouvert', []), L('Vieux'));
    expect(openLabels()).toEqual([L('Vieux')]);
    vi.mocked(api.getTagList).mockResolvedValue(tags('Neuf') as never);
    await useFeedStore.getState().loadLabels({ newCountsOnly: true });
    expect(openLabels()).toEqual([L('Vieux')]);
  });

  it('en cours d’envoi : elle reste aussi', async () => {
    const { api, useFeedStore, open, openLabels } = await start('Vieux');
    open([]);
    const sending = deferred<void>();
    vi.mocked(api.setArticleLabel).mockReturnValueOnce(sending.promise as never);
    const labelling = useFeedStore.getState().toggleArticleLabel(art('ouvert', []), L('Vieux'));
    vi.mocked(api.getTagList).mockResolvedValueOnce(tags('Neuf') as never);
    await useFeedStore.getState().loadLabels({ newCountsOnly: true });
    expect(openLabels()).toEqual([L('Vieux')]);
    vi.mocked(api.getTagList).mockResolvedValue(tags('Neuf', 'Vieux') as never);
    sending.resolve();
    await labelling;
    await flush();
    expect(openLabels()).toEqual([L('Vieux')]);
  });

  it('réponse vide ou en échec : rien n’est retiré', async () => {
    const { api, useFeedStore, open, openLabels } = await start('Vieux');
    open([L('Vieux')]);
    vi.mocked(api.getTagList).mockResolvedValueOnce([] as never);
    await useFeedStore.getState().loadLabels({ newCountsOnly: true });
    expect(openLabels()).toEqual([L('Vieux')]);
    vi.mocked(api.getTagList).mockRejectedValueOnce(netErr());
    await useFeedStore.getState().loadLabels({ newCountsOnly: true });
    expect(openLabels()).toEqual([L('Vieux')]);
  });

  it('devenue une catégorie (même nom) : elle n’est pas retirée', async () => {
    const { api, useFeedStore, open, openLabels } = await start('Vieux');
    open([L('Vieux')]);
    vi.mocked(api.getTagList).mockResolvedValue([...tags('Neuf'), { id: L('Vieux'), type: 'folder' }] as never);
    await useFeedStore.getState().loadLabels({ newCountsOnly: true });
    expect(openLabels()).toEqual([L('Vieux')]);
  });

  it('renommée ICI : l’article ouvert porte le nouveau nom, il ne la perd pas', async () => {
    const { api, useFeedStore, open, openLabels } = await start('Vieux');
    open([L('Vieux')]);
    vi.mocked(api.getTagList).mockResolvedValue(tags('Neuf') as never);
    expect(await useFeedStore.getState().renameLabel(L('Vieux'), 'Neuf')).toBe(true);
    expect(openLabels()).toEqual([L('Neuf')]);
  });

  it('serveur changé pendant la lecture : l’article ouvert n’est pas touché', async () => {
    const { api, useFeedStore, useAuthStore, open, openLabels } = await start('Vieux');
    open([L('Vieux')]);
    const slow = deferred<unknown>();
    vi.mocked(api.getTagList).mockReturnValueOnce(slow.promise as never);
    const reading = useFeedStore.getState().loadLabels({ newCountsOnly: true });
    useAuthStore.setState({ activeServerId: '2' } as never);
    slow.resolve(tags('Neuf'));
    await reading;
    expect(openLabels()).toEqual([L('Vieux')]);
  });
});

describe('renommage d’une étiquette pendant autre chose', () => {
  /** Un renommage dont FreshRSS n'a pas encore répondu. */
  async function renaming(labels: string[]) {
    const app = await start(...labels);
    const sent = deferred<void>();
    vi.mocked(app.api.renameTag).mockReset().mockReturnValueOnce(sent.promise as never);
    app.open([L('A')]);
    const done = app.useFeedStore.getState().renameLabel(L('A'), 'B');
    await flush();
    return { ...app, sent, done };
  }

  it('une relecture de fond répond avant lui : l’article ouvert prend le nouveau nom', async () => {
    const { api, useFeedStore, openLabels, sent, done } = await renaming(['A']);
    vi.mocked(api.getTagList).mockResolvedValue(tags('B') as never);
    await useFeedStore.getState().loadLabels({ newCountsOnly: true });
    expect(openLabels()).toEqual([L('A')]);
    sent.resolve();
    expect(await done).toBe(true);
    expect(openLabels()).toEqual([L('B')]);
  });

  it('refusé : les relectures suivantes retirent de nouveau les étiquettes parties', async () => {
    const { api, useFeedStore, open, openLabels } = await start('A');
    open([L('A')]);
    vi.mocked(api.renameTag).mockReset().mockRejectedValueOnce(new Error('400'));
    expect(await useFeedStore.getState().renameLabel(L('A'), 'B')).toBe(false);
    vi.mocked(api.getTagList).mockResolvedValue(tags('C') as never);
    await useFeedStore.getState().loadLabels({ newCountsOnly: true });
    expect(openLabels()).toEqual([]);
  });

  it('une autre étiquette supprimée pendant sa relecture : le renommage est dit réussi', async () => {
    const { api, useFeedStore, shown, openLabels, sent, done } = await renaming(['A', 'X']);
    const slow = deferred<unknown>();
    vi.mocked(api.getTagList).mockReturnValueOnce(slow.promise as never).mockResolvedValue(tags('B') as never);
    sent.resolve();
    await flush();
    await useFeedStore.getState().deleteLabel(L('X'));
    slow.resolve(tags('B', 'X'));
    expect(await done).toBe(true);
    expect(shown()).toEqual([L('B')]);
    expect(openLabels()).toEqual([L('B')]);
  });

  it('même cas, mais FreshRSS n’a rien renommé : l’échec se dit toujours', async () => {
    const { api, useFeedStore, sent, done } = await renaming(['A', 'X']);
    const slow = deferred<unknown>();
    vi.mocked(api.getTagList).mockReturnValueOnce(slow.promise as never).mockResolvedValue(tags('A') as never);
    sent.resolve();
    await flush();
    await useFeedStore.getState().deleteLabel(L('X'));
    slow.resolve(tags('A', 'X'));
    expect(await done).toBe(false);
  });
});
