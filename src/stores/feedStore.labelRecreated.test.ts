// @vitest-environment jsdom
//
// Une étiquette supprimée ou renommée ailleurs pendant qu'un geste attendait ici
// revient au rejeu : FreshRSS crée toute étiquette inconnue. Rien ne le disait.
// Le geste part quand même (ne pas l'envoyer laissait l'article sans étiquette
// après un renommage) ; la recréation se dit.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Article } from '../types';

const idb = vi.hoisted(() => ({ labels: undefined as unknown, queue: [] as Record<string, unknown>[] }));
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}), listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => [{ id: 'feed/1', title: 'Un', categories: [] }]), subsPut: vi.fn(async () => {}),
  countsGet: vi.fn(async () => undefined), countsPut: vi.fn(async () => {}),
  labelsGet: vi.fn(async () => idb.labels), labelsPut: vi.fn(async (_k: string, l: unknown) => { idb.labels = l; }),
  clearOfflineViews: vi.fn(async () => {}), queueGet: vi.fn(async () => structuredClone(idb.queue)),
  queuePut: vi.fn(async (q: Record<string, unknown>[]) => { idb.queue = structuredClone(q); }),
}));
vi.mock('../api/feeds', () => ({
  COUNT_CAP: 9999,
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []), getStreamContents: vi.fn(async () => ({ items: [], continuation: null })),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}), markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), getUnreadItemIds: vi.fn(async () => ({ ids: [], complete: true })),
  fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(), getStreamItemCount: vi.fn(async () => 0), setArticleLabel: vi.fn(),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(async () => []),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string, o?: { name?: string; names?: string; count?: number }) => [k, o?.name ?? o?.names ?? o?.count].filter((v) => v !== undefined).join(':') } }));

const L = (n: string) => `user/-/label/${n}`;
const LATER = L('À lire plus tard');
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
const netErr = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
const art = (id: string, labels: string[] = []): Article =>
  ({ id, title: id, read: true, starred: false, labels, tags: [], sourceId: 'feed/1', url: '', content: '', summary: '', source: '', author: '', published: 1 }) as unknown as Article;

/** Un FreshRSS imité : `tags`, ses étiquettes ; `on`, les articles qui les portent. Crée toute étiquette inconnue. */
async function open(server: { up: boolean; tags: string[]; folders: string[]; on: [string, string][]; tagListDown?: boolean }) {
  vi.resetModules();
  const api = await import('../api/feeds');
  const net = () => { if (!server.up) throw netErr(); };
  vi.mocked(api.getSubscriptionList).mockReset().mockImplementation(async () => { net(); return [{ id: 'feed/1', title: 'Un', categories: [] }] as never; });
  vi.mocked(api.getTagList).mockReset().mockImplementation(async () => {
    net();
    if (server.tagListDown) throw Object.assign(new Error('500'), { response: { status: 500 } });
    return [...server.folders.map((n) => ({ id: L(n), type: 'folder' })), ...server.tags.map((n) => ({ id: L(n), type: 'tag' }))] as never;
  });
  vi.mocked(api.setArticleLabel).mockReset().mockImplementation(async (id, label, add = true) => {
    net();
    const name = label.replace('user/-/label/', '');
    if (server.folders.includes(name)) return;
    if (add) { if (!server.tags.includes(name)) server.tags.push(name); server.on.push([String(id), name]); }
    else server.on = server.on.filter(([a, n]) => a !== id || n !== name);
  });
  vi.mocked(api.markAsStarred).mockReset().mockImplementation(async () => net());
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  const { useUiStore } = await import('./uiStore');
  const { useThemeStore } = await import('./themeStore');
  useUiStore.setState({ showLabelCounts: false, showSpecialTotals: false, showSpecialUnread: false, toasts: [] } as never);
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
  await useFeedStore.getState().loadSubscriptions();
  await flush();
  useFeedStore.setState({ articles: [art('a1'), art('a2')], selectedArticle: null });
  const s = () => useFeedStore.getState();
  const row = (id: string) => s().articles.find((a) => a.id === id) ?? art(id);
  const label = async (id: string, name: string) => { await s().toggleArticleLabel(row(id), L(name)); await flush(); };
  const replay = async () => { server.up = true; await s().replayQueue(); await flush(); };
  const toasts = () => useUiStore.getState().toasts;
  return { api, s, row, label, replay, toasts, useThemeStore, useAuthStore };
}
const fresh = (...tags: string[]) => ({ up: true, tags, folders: ['Tech'], on: [] as [string, string][] });
const TOLD = (n: string) => `toast.labelRecreated:${n}`;

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  localStorage.clear(); idb.labels = undefined; idb.queue = [];
});

describe('étiquette partie de FreshRSS pendant qu’un geste attendait', () => {
  it('renommée ailleurs : l’article garde son étiquette, et la recréation se dit, une fois pour deux articles', async () => {
    const server = fresh('Cuisine', 'Lecture');
    const w = await open(server);
    server.up = false;
    await w.label('a1', 'Cuisine'); await w.label('a2', 'Cuisine');
    server.tags = ['Recettes', 'Lecture'];
    await w.replay();
    expect(server.on).toEqual([['a1', 'Cuisine'], ['a2', 'Cuisine']]);
    expect(w.s().pendingActions).toBe(0);
    expect(w.toasts().map((t) => t.message)).toEqual([TOLD('Cuisine')]);
    // La barre latérale montre l'état de FreshRSS, l'ancien nom et le nouveau.
    expect(w.s().labels.map((l) => l.id)).toEqual([L('Recettes'), L('Lecture'), L('Cuisine')]);
    w.toasts()[0].action!.run();
    await flush();
    expect(w.useThemeStore.getState()).toMatchObject({ preferencesOpen: true, preferencesTab: 'labels' });
  });

  it('supprimée ailleurs, app relancée hors ligne entre-temps : dit aussi', async () => {
    const server = fresh('Cuisine');
    let w = await open(server);
    server.up = false;
    await w.label('a1', 'Cuisine');
    w = await open(server);
    server.tags = [];
    await w.replay();
    expect(server.tags).toEqual(['Cuisine']);
    expect(w.toasts().map((t) => t.message)).toEqual([TOLD('Cuisine')]);
  });
});

describe('plusieurs étiquettes recréées par le même rejeu : un seul message', () => {
  const recreate = async (names: string[]) => {
    const server = fresh('Lecture', ...names);
    const w = await open(server);
    server.up = false;
    for (const n of names) await w.label('a1', n);
    server.tags = ['Lecture'];
    await w.replay();
    expect(server.on.map(([, n]) => n).sort()).toEqual([...names].sort());
    return w;
  };

  it('deux ou trois : nommées', async () => {
    const w = await recreate(['Cuisine', 'Sport', 'Voyage']);
    expect(w.toasts().map((t) => t.message)).toEqual(['toast.labelsRecreated:Cuisine, Sport, Voyage']);
    expect(w.toasts()[0].action?.label).toBe('sidebar.manageLabels');
  });

  it('plus de trois, ou des noms trop longs : comptées', async () => {
    let w = await recreate(['A', 'B', 'C', 'D', 'E']);
    expect(w.toasts().map((t) => t.message)).toEqual(['toast.labelsRecreatedCount:5']);
    localStorage.clear(); idb.labels = undefined; idb.queue = [];
    w = await recreate(['x'.repeat(60), 'y'.repeat(60)]);
    expect(w.toasts().map((t) => t.message)).toEqual(['toast.labelsRecreatedCount:2']);
  });
});

describe('ce qui ne se dit pas', () => {
  it('l’étiquette existe toujours, ou a été recréée ailleurs : une lecture, pas de message', async () => {
    const server = fresh('Cuisine');
    const w = await open(server);
    server.up = false;
    await w.label('a1', 'Cuisine');
    vi.mocked(w.api.getTagList).mockClear();
    await w.replay();
    expect(server.on).toEqual([['a1', 'Cuisine']]);
    expect(w.api.getTagList).toHaveBeenCalledTimes(1);
    expect(w.toasts()).toEqual([]);
  });

  it('étiquette créée hors ligne, sur deux articles : créée, dans la barre sans rechargement, sans message', async () => {
    const server = fresh('Cuisine');
    const w = await open(server);
    server.up = false;
    await w.label('a1', 'Neuve'); await w.label('a2', 'Neuve');
    vi.mocked(w.api.getTagList).mockClear();
    await w.replay();
    expect(server.on).toEqual([['a1', 'Neuve'], ['a2', 'Neuve']]);
    expect(w.api.getTagList).toHaveBeenCalledTimes(1);
    expect(w.s().labels.map((l) => l.id)).toEqual([L('Cuisine'), L('Neuve')]);
    expect(w.toasts()).toEqual([]);
  });

  it('étiquette retirée hors ligne, partie ailleurs : comme avant', async () => {
    const server = fresh('Cuisine');
    server.on = [['a1', 'Cuisine']];
    const w = await open(server);
    server.up = false;
    await w.s().toggleArticleLabel(art('a1', [L('Cuisine')]), L('Cuisine')); await flush();
    server.tags = []; server.on = [];
    vi.mocked(w.api.getTagList).mockClear();
    await w.replay();
    expect(w.api.setArticleLabel).toHaveBeenLastCalledWith('a1', L('Cuisine'), false);
    expect(w.api.getTagList).not.toHaveBeenCalled();
    expect(w.toasts()).toEqual([]);
  });

  it.each([['en erreur', { tagListDown: true }], ['vide', {}]])('liste des étiquettes %s : le geste part, rien n’est affirmé', async (_n, over) => {
    const server = Object.assign(fresh('Cuisine'), { folders: [] as string[] });
    const w = await open(server);
    server.up = false;
    await w.label('a1', 'Cuisine');
    server.tags = []; Object.assign(server, over);
    await w.replay();
    expect(server.on).toEqual([['a1', 'Cuisine']]);
    expect(w.s().pendingActions).toBe(0);
    expect(w.toasts()).toEqual([]);
  });

  it('« À lire plus tard », favori et catégorie d’enregistrés : comme avant', async () => {
    const server = fresh('À lire plus tard', 'Favoris/Recettes');
    const w = await open(server);
    server.up = false;
    await w.s().toggleReadLater(w.row('a1')); await w.s().toggleStar(w.row('a1')); await w.label('a1', 'Favoris/Recettes');
    server.tags = [];
    vi.mocked(w.api.getTagList).mockClear();
    await w.replay();
    expect(w.api.setArticleLabel).toHaveBeenCalledWith('a1', LATER, true);
    expect(w.api.markAsStarred).toHaveBeenCalledWith('a1');
    expect(server.on).toContainEqual(['a1', 'Favoris/Recettes']);
    expect(w.api.getTagList).not.toHaveBeenCalled();
    expect(w.toasts()).toEqual([]);
  });

  it('le nom est devenu une catégorie : FreshRSS ne recrée rien, rien n’est dit', async () => {
    const server = fresh('Cuisine');
    const w = await open(server);
    server.up = false;
    await w.label('a1', 'Cuisine');
    server.tags = []; server.folders.push('Cuisine');
    await w.replay();
    expect(w.toasts()).toEqual([]);
  });

  it('FreshRSS range le geste sous une étiquette à la casse près : rien n’a été recréé, rien n’est dit', async () => {
    const server = fresh('Cuisine');
    const w = await open(server);
    server.up = false;
    await w.label('a1', 'Cuisine');
    server.tags = ['cuisine'];
    vi.mocked(w.api.setArticleLabel).mockResolvedValue(undefined);
    await w.replay();
    expect(w.s().pendingActions).toBe(0);
    expect(w.toasts()).toEqual([]);
  });

  it('la relecture échoue juste après l’envoi : rien n’est affirmé', async () => {
    const server = Object.assign(fresh('Cuisine'), { tagListDown: false });
    const w = await open(server);
    server.up = false;
    await w.label('a1', 'Cuisine');
    server.tags = ['cuisine'];
    vi.mocked(w.api.setArticleLabel).mockImplementation(async () => { server.tagListDown = true; });
    await w.replay();
    expect(w.s().pendingActions).toBe(0);
    expect(w.toasts()).toEqual([]);
  });

  it('action d’une version précédente (rien ne dit que l’étiquette existait) : comme avant', async () => {
    const server = fresh('Lecture');
    idb.queue = [{ key: `7@1|a1|label|${L('Cuisine')}`, articleId: 'a1', type: 'label', labelId: L('Cuisine'), value: true, at: 1, attempts: 0, scope: '7@1' }];
    server.up = false;
    const w = await open(server);
    await w.replay();
    expect(server.on).toEqual([['a1', 'Cuisine']]);
    expect(w.toasts()).toEqual([]);
  });

  it('l’envoi échoue : gardé, et rien n’est dit tant que FreshRSS ne l’a pas pris', async () => {
    const server = fresh('Cuisine');
    const w = await open(server);
    server.up = false;
    await w.label('a1', 'Cuisine');
    server.tags = ['Lecture'];
    vi.mocked(w.api.setArticleLabel).mockRejectedValueOnce(netErr());
    await w.replay();
    expect(w.s().pendingActions).toBe(1);
    expect(w.toasts()).toEqual([]);
    await w.replay();
    expect(w.toasts().map((t) => t.message)).toEqual([TOLD('Cuisine')]);
  });

  it('serveur changé pendant la lecture des étiquettes : rien ne part vers le suivant, rien n’est dit', async () => {
    const server = fresh('Cuisine');
    const w = await open(server);
    server.up = false;
    await w.label('a1', 'Cuisine');
    vi.mocked(w.api.setArticleLabel).mockClear();
    server.up = true;
    let answer!: (v: unknown) => void;
    vi.mocked(w.api.getTagList).mockReturnValueOnce(new Promise((r) => { answer = r; }) as never);
    const run = w.s().replayQueue();
    await flush();
    w.useAuthStore.setState({ activeServerId: '2' } as never);
    answer([{ id: L('Autre'), type: 'tag' }]);
    await run; await flush();
    expect(w.api.setArticleLabel).not.toHaveBeenCalled();
    expect(idb.queue).toHaveLength(1);
    expect(w.toasts()).toEqual([]);
  });
});
