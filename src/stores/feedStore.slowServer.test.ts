// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { GReaderItem, Subscription } from '../types';

/*
 * Serveur joignable mais muet au démarrage : 50 à 75 s sans un article, alors
 * que la liste était gardée sur l'appareil. L'attente le dit au bout de
 * quelques secondes et propose cette liste ; la réponse, quand elle vient, ne
 * se mêle jamais à elle.
 *
 * Un FreshRSS en mémoire, dont chaque réponse part quand le test le décide.
 */
type Row = { n: number; read: boolean; starred: boolean };
type Kind = 'liste' | 'suite' | 'cache' | 'releve' | 'ecriture' | 'autre';
interface Held { kind: Kind; ok: () => void; fail: (e?: unknown) => void }

const net = vi.hoisted(() => ({
  rows: [] as { n: number; read: boolean; starred: boolean }[],
  held: [] as unknown[],
  disk: new Map<string, unknown>(),
  puts: [] as { key: string; ids: number[]; next: string | null }[],
  toasts: [] as string[],
  page: 50,
  auto: new Set<string>(),
  epoch: 0,
  queue: [] as { articleId: string; type: string; value: boolean }[],
  kept: { subs: undefined as unknown, labels: undefined as unknown, counts: {} as Record<string, unknown> },
}));
const held = () => net.held as Held[];

const USEC = 1_700_000_000_000_000;
const idOf = (n: number) => `tag:google.com,2005:reader/item/${(BigInt(USEC) + BigInt(n) * 1_000_000n).toString(16).padStart(16, '0')}`;
const numOf = (id: string) => Number((BigInt(`0x${id.slice(id.lastIndexOf('/') + 1)}`) - BigInt(USEC)) / 1_000_000n);
/** La suite de FreshRSS : l'identifiant du dernier article envoyé, en décimal. */
const nextOf = (n: number) => String(BigInt(USEC) + BigInt(n) * 1_000_000n);
const fromNext = (next: string) => numOf(`/${BigInt(next).toString(16)}`);
const itemOf = (r: Row): GReaderItem => ({
  id: idOf(r.n), title: `Article ${r.n}`, published: 1_700_000_000 + r.n, origin: { streamId: 'feed/1', title: 'Flux' },
  categories: [...(r.read ? ['user/-/state/com.google/read'] : []), ...(r.starred ? ['user/-/state/com.google/starred'] : [])],
  canonical: [{ href: `https://x.example/${r.n}` }], summary: { content: `<p>${r.n}</p>` },
} as unknown as GReaderItem);

vi.mock('../api/feeds', () => {
  const hold = <T,>(kind: string, make: () => T): Promise<T> => {
    if (net.auto.has(kind)) return Promise.resolve().then(make);
    const epoch = net.epoch;
    return new Promise<T>((res, rej) => {
      net.held.push({ kind, ok: () => { if (epoch === net.epoch) res(make()); }, fail: (e: unknown = new Error('Network Error')) => { if (epoch === net.epoch) rej(e); } });
    });
  };
  const write = (apply: (r: Row) => void) => (ids: string | string[]) => hold('ecriture', () => {
    const wanted = new Set([ids].flat().map((i) => numOf(i)));
    net.rows.forEach((r) => { if (wanted.has(r.n)) apply(r); });
  });
  return {
    getSubscriptionList: vi.fn(() => hold('autre', () => [])),
    getUnreadCounts: vi.fn(() => hold('releve', () => [])),
    getStreamContents: vi.fn((stream: string, count: number, c: string | null, exclude: string | null, o: { cacheOnly?: boolean; order?: string } = {}) => {
      if (o.cacheOnly) return hold('cache', () => null);
      return hold(c === null ? 'liste' : 'suite', () => {
        const older = o.order === 'oldest';
        const all = net.rows.filter((r) => stream !== 'feed/2' && (!exclude || !r.read)).sort((a, b) => (older ? a.n - b.n : b.n - a.n))
          .filter((r) => c === null || (older ? r.n > fromNext(c) : r.n < fromNext(c)));
        const page = all.slice(0, net.page);
        return { items: page.map(itemOf), continuation: all.length > page.length ? nextOf(page[page.length - 1].n) : null };
      });
    }),
    getStarredItems: vi.fn(() => hold('liste', () => ({ items: [], continuation: null }))),
    markAsRead: vi.fn(write((r) => { r.read = true; })),
    markAsUnread: vi.fn(write((r) => { r.read = false; })),
    markAsStarred: vi.fn(write((r) => { r.starred = true; })),
    removeStarred: vi.fn(write((r) => { r.starred = false; })),
    markAllAsRead: vi.fn(async () => { net.rows.forEach((r) => { r.read = true; }); }),
    getUnreadItemIds: vi.fn(async () => ({ ids: [], complete: true })),
    fetchStreamPage: vi.fn(() => hold('autre', () => ({ items: [], continuation: null }))),
    getStreamIdsSince: vi.fn(() => hold('tirage', () => net.rows.slice(0, 5).map((r) => String(BigInt(USEC) + BigInt(r.n) * 1_000_000n)))),
    getItemsByIds: vi.fn(async (ids: string[]) => net.rows.filter((r) => ids.includes(String(BigInt(USEC) + BigInt(r.n) * 1_000_000n))).map(itemOf)),
    itemIdsNewerThanEntry: vi.fn(async () => []), newestItemId: vi.fn(async () => null),
    getStreamItemCount: vi.fn(async () => 0), getTagList: vi.fn(async () => []),
    subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(), setArticleLabel: vi.fn(async () => {}),
    renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), COUNT_CAP: 1000,
  };
});
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async (k: string) => structuredClone(net.disk.get(k))),
  listPut: vi.fn(async (key: string, articles: { id: string }[], continuation: string | null) => {
    net.disk.set(key, structuredClone({ key, articles, continuation, cachedAt: Date.now() }));
    net.puts.push({ key, ids: articles.map((a) => numOf(a.id)), next: continuation });
  }),
  listEvictOlderThan: vi.fn(async () => {}), listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => net.kept.subs), subsPut: vi.fn(async () => {}),
  countsGet: vi.fn(async (k: string) => net.kept.counts[k.includes('unreadCounts') ? 'unread' : 'totals']), countsPut: vi.fn(async () => {}),
  labelsGet: vi.fn(async () => net.kept.labels), labelsPut: vi.fn(async () => {}),
  queueGet: vi.fn(async () => structuredClone(net.queue)), queuePut: vi.fn(async (q: typeof net.queue) => { net.queue = structuredClone(q); }), clearOfflineViews: vi.fn(async () => {}),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../utils/extractContent', async (orig) => ({ ...(await orig<object>()), prefetchFullContent: vi.fn(async () => {}) }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

type Store = typeof import('./feedStore').useFeedStore;
let store: Store;
let SLOW = 5000;
const feed = { id: 'feed/1', title: 'Flux', categories: [] } as unknown as Subscription;
const other = { id: 'feed/2', title: 'Autre', categories: [] } as unknown as Subscription;
const st = () => store.getState();
const shown = () => st().articles.map((a) => numOf(a.id));
const flush = () => vi.advanceTimersByTimeAsync(0);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Fait partir les réponses en attente, de ce genre ou toutes. */
async function answer(kind?: Kind, how: 'ok' | 'fail' = 'ok'): Promise<void> {
  const mine = held().filter((h) => !kind || h.kind === kind);
  net.held = held().filter((h) => !mine.includes(h));
  mine.forEach((h) => (how === 'ok' ? h.ok() : h.fail()));
  await flush();
}
const arrive = (count: number) => {
  const top = net.rows.reduce((m, r) => Math.max(m, r.n), 0);
  for (let i = 1; i <= count; i++) net.rows.push({ n: top + i, read: false, starred: false });
};

/** Une page neuve : mémoire vide, l'appareil garde ce qu'il avait. */
async function start(opts: { order?: 'newest' | 'oldest'; filter?: 'unread' | 'all'; random?: boolean } = {}): Promise<void> {
  net.epoch++; net.held = []; vi.clearAllTimers(); vi.resetModules();
  const mod = await import('./feedStore');
  store = mod.useFeedStore;
  SLOW = (mod as { SLOW_ANSWER_MS?: number }).SLOW_ANSWER_MS ?? 5000;
  const { useAuthStore } = await import('./authStore');
  const { useUiStore } = await import('./uiStore');
  useAuthStore.setState({ activeServerId: '1', serverUrl: 'https://rss.example', backendToken: 'jwt', backendUser: { id: 7, username: 'u', role: 'user' }, isAuthenticated: true } as never);
  useUiStore.setState({ articleOrder: opts.order ?? 'newest', pushToast: (m: string) => { net.toasts.push(m); return 0; } } as never);
  store.setState({ selectedFeed: feed, filter: opts.filter ?? 'unread', subscriptions: [feed, other], articles: [], randomView: opts.random ?? false });
  void st().loadArticles();
  await flush();
}
/** Une première visite réussie, puis l'app rouverte devant un serveur muet. */
async function muteStart(opts: Parameters<typeof start>[0] = {}, late = 0): Promise<void> {
  await start({ ...opts, random: false }); await answer(); await pass(0);
  net.puts = [];
  arrive(late);
  await start(opts);
}
const clickSaved = async () => { await (st() as { showSavedList?: () => Promise<void> }).showSavedList?.(); await flush(); };

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  Object.assign(net, { rows: [], held: [], puts: [], toasts: [], page: 50, auto: new Set(['ecriture']), queue: [], kept: { subs: undefined, labels: undefined, counts: {} } });
  net.disk.clear(); localStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  arrive(20);
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('serveur muet — quand l’attente le dit', () => {
  it('rien avant le délai, puis le message et la liste gardée ; jamais peinte d’elle-même', async () => {
    await muteStart();
    await pass(SLOW - 1);
    expect(st().serverSlow).toBeNull();
    await pass(1);
    expect(st().serverSlow).toBe('kept');
    await pass(40_000);
    expect(shown()).toEqual([]);
    expect(st().loading).toBe(true);
  });

  it('un serveur qui répond juste avant le délai : jamais de message', async () => {
    await muteStart();
    await pass(SLOW - 1); await answer(); await pass(10_000);
    expect(st().serverSlow).toBeNull();
    expect(shown()).toHaveLength(20);
  });

  it('aucune liste gardée, ou gardée vide : le message sans la proposition', async () => {
    await start(); await pass(SLOW);
    expect(st().serverSlow).toBe('none');
    await clickSaved();
    expect(st()).toMatchObject({ loading: true, savedList: null, articles: [] });
    net.rows = []; await answer(); await start(); await pass(SLOW);
    expect(st().serverSlow).toBe('none');
  });

  it('une vue déjà en mémoire, une recherche : pas de message', async () => {
    await start(); await answer();
    st().selectView(other, 'unread'); await flush(); await answer();
    st().selectView(feed, 'unread'); await flush(); await pass(SLOW * 2);
    expect(shown()).toHaveLength(20);
    expect(st().serverSlow).toBeNull();
    void st().search('zz'); await pass(SLOW * 2);
    expect(st().serverSlow).toBeNull();
  });

  it('une vue quittée avant le délai ne parle pas pour la suivante', async () => {
    await muteStart();
    await pass(SLOW - 1000);
    st().selectView(other, 'unread'); await flush(); await pass(1500);
    expect(st().serverSlow).toBeNull();
    await pass(SLOW);
    expect(st().serverSlow).toBe('none');
  });
});

describe('serveur muet — la liste gardée, demandée', () => {
  const saved = async (opts: Parameters<typeof start>[0] = {}, late = 0) => {
    await muteStart(opts, late); await pass(SLOW); await clickSaved();
  };

  it('s’affiche comme après la panne, la demande reste en route', async () => {
    await saved({}, 5);
    expect(shown()).toEqual(Array.from({ length: 20 }, (_, i) => 20 - i));
    expect(st()).toMatchObject({ loading: false, savedList: 'waiting', serverSlow: null });
    expect(held().some((h) => h.kind === 'liste')).toBe(true);
  });

  it('la réponse ne bouge rien à l’écran, se range seule, et attend un geste', async () => {
    await saved({}, 60);
    const before = st().articles;
    await answer('liste');
    expect(st().articles).toBe(before);
    expect(st().savedList).toBe('answered');
    expect(net.puts.at(-1)!.ids).toEqual(Array.from({ length: 50 }, (_, i) => 80 - i));
    void st().loadNewArticles(); await flush();
    expect(shown()).toEqual(Array.from({ length: 50 }, (_, i) => 80 - i));
    expect(st().savedList).toBeNull();
    await answer(); void st().loadMore(); await flush(); await answer();
    expect(shown()).toHaveLength(80);
  });

  it('rien de nouveau : la liste est confirmée, sans rien proposer', async () => {
    await saved(); await answer('liste');
    expect(st()).toMatchObject({ savedList: null, loading: false, revalidating: false });
    expect(shown()).toHaveLength(20);
  });

  it('la réponse juste avant le clic : la liste à jour est là, le clic ne fait rien', async () => {
    await muteStart({}, 3); await pass(SLOW);
    held().find((h) => h.kind === 'liste')!.ok(); await flush();
    await clickSaved();
    expect(shown()).toHaveLength(23);
    expect(st().savedList).toBeNull();
  });

  it('la réponse pendant le clic : une seule des deux listes, jamais un mélange', async () => {
    await muteStart({}, 3); await pass(SLOW);
    const click = (st() as { showSavedList: () => Promise<void> }).showSavedList();
    held().find((h) => h.kind === 'liste')!.ok(); await click; await flush();
    if (st().savedList) expect(shown()).toHaveLength(20);
    else expect(shown()).toHaveLength(23);
    void st().loadNewArticles(); await flush(); await answer();
    expect(shown()).toHaveLength(23);
  });

  it('deux démarrages lents de suite, 70 articles entre-temps : aucun non-lu perdu', async () => {
    await saved({}, 70);
    // Lu sur la liste gardée, puis l'app se referme sans que rien n'ait répondu.
    await st().selectArticle(st().articles[3]); await flush();
    arrive(5); await start(); await pass(SLOW); await clickSaved();
    expect(Math.max(...shown())).toBe(20);
    await answer('liste'); void st().loadNewArticles(); await flush(); await answer();
    for (let i = 0; i < 4 && st().continuation; i++) { void st().loadMore(); await flush(); await answer(); }
    const missing = net.rows.filter((r) => !r.read && !shown().includes(r.n));
    expect(missing).toEqual([]);
  });

  it('changer de vue puis revenir : pas de liste gardée prise pour la vraie', async () => {
    await saved({}, 5);
    st().selectView(other, 'unread'); await flush();
    expect(st().savedList).toBeNull();
    st().selectView(feed, 'unread'); await flush();
    expect(st()).toMatchObject({ loading: true, savedList: null });
    expect(shown()).toEqual([]);
    await answer();
    expect(shown()).toHaveLength(25);
  });

  it('changer de filtre, chercher : la liste gardée s’en va avec son message', async () => {
    await saved(); st().setFilter('all'); await flush();
    expect(st().savedList).toBeNull();
    await saved(); void st().search('zz'); await flush();
    expect(st().savedList).toBeNull();
  });

  it('se déconnecter, changer de serveur : rien ne reste, la réponse de l’ancien n’entre pas', async () => {
    await saved({}, 5);
    const { useAuthStore } = await import('./authStore');
    useAuthStore.setState({ activeServerId: '2' }); void (st() as unknown as { resetAndReload: () => Promise<void> }).resetAndReload(); await flush();
    expect(st().savedList).toBeNull();
    expect(shown()).toEqual([]);
    await saved({}, 5); const auth = (await import('./authStore')).useAuthStore;
    auth.getState().logout(); await flush();
    expect(st()).toMatchObject({ savedList: null, serverSlow: null });
  });

  it('lire et mettre en favori : gardés dans la file, affichés après la réponse, puis envoyés', async () => {
    await saved({}, 3);
    const row = st().articles[2]; const n = numOf(row.id);
    await st().selectArticle(row); await flush(); await st().toggleStar(st().articles[2]); await flush();
    expect(net.queue.map((a) => `${a.type}:${a.value}`).sort()).toEqual(['read:true', 'star:true']);
    expect(net.rows.find((r) => r.n === n)).toMatchObject({ read: false, starred: false });
    await answer('liste');
    expect(st().articles[2]).toMatchObject({ read: true, starred: true });
    // Rangée sans les anciennes lignes : la page du serveur, le geste compris.
    await st().toggleStar(st().articles[5]); await flush();
    expect(Math.max(...net.puts.at(-1)!.ids)).toBe(23);
    void st().syncCounts(); await flush(); await answer(); await answer();
    expect(net.rows.find((r) => r.n === n)).toMatchObject({ read: true, starred: true });
    expect(net.queue).toEqual([]);
  });

  // Une écriture vers un serveur muet n'échoue qu'au bout de 75 s : l'app fermée
  // avant, l'article lu revenait non lu.
  it('lire puis fermer l’app avant toute réponse : l’article reste lu', async () => {
    net.auto.clear(); await saved({}, 3);
    const n = numOf(st().articles[2].id);
    void st().selectArticle(st().articles[2]); await flush();
    await start(); await pass(SLOW); await clickSaved();
    expect(st().articles.find((a) => numOf(a.id) === n)?.read ?? true).toBe(true);
    void st().syncCounts(); await flush(); for (let i = 0; i < 4; i++) await answer();
    expect(net.rows.find((r) => r.n === n)!.read).toBe(true);
  });

  it('« Tout lu » et les plages : refusés, dits, rien d’envoyé', async () => {
    const api = await import('../api/feeds');
    await saved({}, 30);
    vi.mocked(api.markAllAsRead).mockClear();
    await st().markAllAsRead(); await st().markReadRelative(st().articles[5], 'above'); await st().markReadRelative(st().articles[5], 'below');
    expect(net.toasts).toEqual(['toast.markAllOffline', 'toast.markAllOffline', 'toast.markAllOffline']);
    await answer('liste'); await st().markAllAsRead();
    expect(net.toasts.at(-1)).toBe('toast.markAllSavedList');
    expect(net.rows.some((r) => r.read)).toBe(false);
  });

  it('la demande échoue enfin : la liste reste, telle quelle ; le relevé suivant propose la vraie', async () => {
    await saved({}, 4);
    const before = st().articles;
    await answer('liste', 'fail');
    expect(st().articles).toBe(before);
    expect(st()).toMatchObject({ savedList: 'waiting', listFailed: false });
    void st().syncCounts(); await flush(); await answer('releve');
    expect(st().savedList).toBe('answered');
    void st().loadNewArticles(); await flush();
    expect(st().articles).toBe(before); // toujours lisible pendant la lecture
    await answer('liste');
    expect(shown()).toHaveLength(24);
    expect(st()).toMatchObject({ savedList: null, revalidating: false });
  });

  it('la relecture du retour sur l’onglet ne remplace pas la liste', async () => {
    await saved({}, 4); const before = st().articles;
    void st().silentRefresh(); await flush(); await answer('releve'); await answer('liste');
    expect(st().articles).toBe(before);
    expect(st()).toMatchObject({ savedList: 'answered', revalidating: false });
  });

  it('les plus anciens d’abord : les arrivées sont au bout, le geste les amène', async () => {
    await saved({ order: 'oldest' }, 5);
    expect(shown()[0]).toBe(1);
    await answer('liste');
    expect(shown()).toHaveLength(20);
    void st().appendNewArticles(); await flush(); await answer();
    expect(shown()).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
  });

  it('un tirage qui tarde : la vue normale et sa liste gardée, le réglage reste ; le tirage n’entre plus', async () => {
    await muteStart({ random: true }, 2);
    expect(st().randomView).toBe(true);
    await pass(SLOW); expect(st().serverSlow).toBe('kept');
    await clickSaved();
    expect(st()).toMatchObject({ randomView: false, savedList: 'waiting' });
    expect(shown()).toHaveLength(20);
    held().filter((h) => (h.kind as string) === 'tirage').forEach((h) => h.ok()); await flush();
    expect(shown()).toHaveLength(20);
  });

  it('la suite d’une longue liste gardée se charge, sans toucher à la page rangée', async () => {
    arrive(130); await saved({}, 60);
    expect(shown()).toHaveLength(50);
    void st().loadMore(); await flush(); await answer('suite');
    expect(shown()).toEqual(Array.from({ length: 100 }, (_, i) => 150 - i));
    await answer('liste');
    const stored = net.puts.at(-1)!;
    void st().loadMore(); await flush(); await answer('suite');
    expect(net.puts.at(-1)).toBe(stored);
    expect(st().savedList).toBe('answered');
  });
});

describe('serveur muet — un geste sur la liste gardée ne parle pas pour rien', () => {
  const status = (code: number, headers = {}) => Object.assign(new Error(String(code)), { response: { status: code, data: '', headers } });
  const failWrites = async (e: unknown) => { net.held.filter((h) => (h as Held).kind === 'ecriture').forEach((h) => (h as Held).fail(e)); net.held = held().filter((h) => h.kind !== 'ecriture'); await flush(); };
  const saved = async (opts: Parameters<typeof start>[0] = {}) => { await muteStart(opts, 3); await pass(SLOW); await clickSaved(); net.auto.clear(); };

  it('un ✓ : en file, la ligne part, aucun message', async () => {
    await saved();
    await st().toggleRead(st().articles[2]); await flush();
    expect(net.queue.map((a) => `${a.type}:${a.value}`)).toEqual(['read:true']);
    expect(shown()).toHaveLength(19);
    expect(net.toasts).toEqual([]);
  });

  it('quatorze lignes lues au défilement : aucun message, quatorze gestes gardés', async () => {
    await saved({ filter: 'all' });
    for (const row of st().articles.slice(0, 14)) await st().toggleRead(row);
    await flush();
    expect(net.queue).toHaveLength(14);
    expect(net.toasts).toEqual([]);
  });

  it('« Marquer non lu », et une demande qui a déjà échoué : silence aussi', async () => {
    net.rows.forEach((r) => { r.read = r.n > 15; });
    await saved({ filter: 'all' }); await answer('liste', 'fail');
    await st().toggleRead(st().articles[0]); await flush();
    expect(net.queue.map((a) => `${a.type}:${a.value}`)).toEqual(['read:false']);
    expect(net.toasts).toEqual([]);
  });

  it('le serveur répond de nouveau, l’envoi échoue vraiment : dit', async () => {
    await saved({ filter: 'all' }); await answer('liste');
    expect(st().savedList).toBe('answered');
    void st().toggleRead(st().articles[0]); await flush(); await failWrites(status(503));
    expect(net.toasts).toEqual(['toast.markQueued']);
    void st().toggleRead(st().articles[1]); await flush(); await failWrites(status(403));
    expect(net.toasts).toEqual(['toast.markQueued', 'toast.markFailed']);
  });

  it('hors de la liste gardée, un envoi sans réponse se dit toujours', async () => {
    await start({ filter: 'all' }); await answer(); net.auto.clear();
    void st().toggleRead(st().articles[0]); await flush(); await failWrites(new Error('Network Error'));
    expect(net.toasts).toEqual(['toast.markQueued']);
  });
});

/* Ce que disent les autres pannes quand la liste gardée est à l'écran. */
describe('serveur muet — refus, panne, portail et « Rafraîchir » sur la liste gardée', () => {
  const refusal = () => Object.assign(new Error('401'), { response: { status: 401, data: 'Unauthorized!', headers: { 'x-frirss-upstream': '1' } } });
  const portal = () => Object.assign(new Error('401'), { response: { status: 401, data: '<html>', headers: {} } });
  const down = () => Object.assign(new Error('503'), { response: { status: 503, data: '', headers: { 'x-frirss-upstream': '1' } } });
  const failAll = async (kind: Kind, e: unknown) => { const mine = held().filter((h) => h.kind === kind); net.held = held().filter((h) => !mine.includes(h)); mine.forEach((h) => h.fail(e)); await flush(); };
  const saved = async () => { localStorage.setItem('frirss_upstreamMark', '1'); await muteStart({}, 4); await pass(SLOW); await clickSaved(); };
  /** « Rafraîchir » : les compteurs répondent, puis la liste, comme voulu. */
  const refresh = async (list: () => Promise<void>) => {
    void st().refresh(); await flush(); await answer('autre'); await answer('releve'); await flush(); await list(); await flush();
  };

  it('les compteurs répondent, la liste non : l’avis ne dit pas « À jour »', async () => {
    await saved(); const before = st().articles;
    await refresh(() => answer('liste', 'fail'));
    expect(st().articles).toBe(before);
    expect(st()).toMatchObject({ refreshPhase: 'timeout', savedList: 'waiting', listFailed: false });
  });

  it('un 5xx ou un portail sur la liste : pareil, et rien n’accuse le mot de passe', async () => {
    for (const e of [down, portal]) {
      net.toasts = []; await saved(); const before = st().articles;
      await refresh(() => failAll('liste', e()));
      expect(st().articles).toBe(before);
      expect(st()).toMatchObject({ refreshPhase: 'timeout', serverRefused: false });
      expect(net.toasts).toEqual([]);
    }
  });

  it('un refus : dit une fois par appui, sans « À jour »', async () => {
    await saved(); await failAll('liste', refusal());
    expect(net.toasts).toEqual(['emptyState.serverRefusedHint']);
    await refresh(() => failAll('liste', refusal()));
    expect(net.toasts).toEqual(['emptyState.serverRefusedHint', 'emptyState.serverRefusedHint']);
    expect(st()).toMatchObject({ refreshPhase: 'idle', refreshResult: null, serverRefused: true });
  });

  it('« Rafraîchir » qui aboutit remplace la liste gardée', async () => {
    await saved(); await refresh(() => answer('liste'));
    expect(shown()).toHaveLength(24);
    expect(st()).toMatchObject({ savedList: null, refreshPhase: 'idle' });
    expect(st().refreshResult).not.toBeNull();
  });

  it('mot de passe réparé, ici ou ailleurs : la liste ne bouge pas, la vraie est proposée', async () => {
    for (const repair of [() => st().reloadAfterRepair(1), () => st().syncCounts({ recover: true })]) {
      await saved(); await failAll('liste', refusal()); const before = st().articles;
      expect(st()).toMatchObject({ savedList: 'waiting', serverRefused: true });
      void repair(); await flush(); for (let i = 0; i < 4; i++) await answer();
      expect(st().articles).toBe(before);
      expect(st()).toMatchObject({ savedList: 'answered', serverRefused: false });
      void st().loadNewArticles(); await flush(); for (let i = 0; i < 2; i++) await answer();
      expect(shown()).toHaveLength(net.rows.length);
    }
  });

  it('une étiquette supprimée ailleurs, posée sur la liste gardée : recréée à l’envoi, et dite', async () => {
    const api = await import('../api/feeds'); const label = 'user/-/label/Partie';
    await saved(); store.setState({ labels: [{ id: label, type: 'tag' }] as never });
    const tags = ['user/-/state/com.google/starred'];
    vi.mocked(api.getTagList).mockImplementation(async () => tags.map((id) => ({ id, type: 'tag' })) as never);
    vi.mocked(api.setArticleLabel).mockClear().mockImplementation(async () => { tags.push(label); });
    await st().toggleArticleLabel(st().articles[0], label); await flush();
    expect(api.setArticleLabel).not.toHaveBeenCalled();
    expect(net.toasts).toEqual([]);
    void st().syncCounts(); await flush(); for (let i = 0; i < 4; i++) await answer();
    expect(api.setArticleLabel).toHaveBeenCalledTimes(1);
    await vi.dynamicImportSettled(); await flush();
    expect(net.toasts).toEqual(['toast.labelRecreated']);
    vi.mocked(api.getTagList).mockImplementation(async () => []);
  });
});

/*
 * Suites au hasard : à chaque pas, ni la liste gardée affichée, ni celle qui la
 * remplace, ni une copie rangée n'a de trou ; à la fin, tout non-lu que le serveur connaît est à l'écran ou à un
 * geste annoncé.
 */
const SEQUENCES = Number(process.env.SLOW_SEQUENCES ?? 120);
const FROM = Number(process.env.SLOW_FROM ?? 1);
const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
describe('serveur muet — suites au hasard', () => {
  it(`aucun non-lu caché sur ${SEQUENCES} suites`, async () => {
    let clicks = 0; let answered = 0; let pages = 0;
    for (let seed = FROM; seed < FROM + SEQUENCES; seed++) {
      const r = rng(seed * 7919); const pick = (n: number) => Math.floor(r() * n);
      const order = r() < 0.35 ? 'oldest' as const : 'newest' as const; const filter = r() < 0.8 ? 'unread' as const : 'all' as const;
      net.rows = []; net.queue = []; net.disk.clear(); net.puts = []; net.page = [5, 50][pick(2)]; net.auto = new Set(r() < 0.5 ? ['ecriture'] : []); arrive(1 + pick(90));
      const touched = new Set<number>(); const log: string[] = [];
      const hole = (ids: number[], next: string | null) => {
        if (!ids.length && next === null) return [];
        const max = Math.max(...ids); const min = next === null ? 0 : fromNext(next);
        return net.rows.filter((a) => !a.read && !touched.has(a.n) && !ids.includes(a.n)
          && (order === 'newest' ? a.n <= max && a.n >= min : a.n <= (next === null ? max : fromNext(next)))).map((a) => a.n);
      };
      const check = () => {
        const where = `suite ${seed} (${order}, ${filter}, page ${net.page}) : ${log.join(' ')}`;
        if (st().articles.length && (st().savedList || log.at(-1) === 'geste' || log.at(-1) === 'fin')) expect(hole(shown(), st().continuation), `écran, ${where}`).toEqual([]);
        for (const p of net.puts.splice(0)) if (p.key.includes('feed/1')) expect(hole(p.ids, p.next), `copie, ${where}`).toEqual([]);
        expect(new Set(shown()).size, `doublon, ${where}`).toBe(shown().length);
      };
      await start({ order, filter }); await answer(); check();
      for (let step = 0; step < 26; step++) {
        const a = pick(14); const savedBefore = st().savedList; const ids = shown().join();
        if (a === 0) { log.push('redemarre'); arrive(pick(70)); await start({ order, filter }); }
        else if (a <= 2) { log.push('attend'); await pass(1000 + pick(6000)); }
        else if (a <= 4) { log.push('garde'); if (st().loading) await pass(5000); if (st().loading && st().serverSlow === 'kept') { await clickSaved(); if (st().savedList) clicks++; } }
        else if (a <= 7 && held().length) {
          const h = held()[pick(held().length)]; net.held = held().filter((x) => x !== h); const ok = r() < 0.8;
          log.push(`${ok ? 'repond' : 'echoue'}:${h.kind}`); if (ok) h.ok(); else h.fail(); await flush();
          if (h.kind === 'suite' && savedBefore) pages++;
          if (savedBefore && st().savedList && h.kind !== 'suite') { expect(shown().join(), `déplacé, suite ${seed} : ${log.join(' ')}`).toBe(ids); if (st().savedList === 'answered') answered++; }
        } else if (a === 8) { log.push('arrive'); arrive(1 + pick(60)); }
        else if (a === 9 && st().articles.length) { const x = st().articles[pick(st().articles.length)]; log.push(`ouvre:${numOf(x.id)}`); touched.add(numOf(x.id)); void st().selectArticle(x); await flush(); }
        else if (a === 10 && st().articles.length) { const x = st().articles[pick(st().articles.length)]; log.push('favori'); void st().toggleStar(x); await flush(); }
        else if (a === 11) { log.push('suite'); void st().loadMore(); await flush(); }
        else if (a === 12) { const w = pick(3); log.push(['retour', 'rafraichit', 'geste'][w]); if (w === 0) void st().silentRefresh(); else if (w === 1) void st().loadArticles(); else if (savedBefore === 'answered') void st().loadNewArticles(); await flush(); }
        else if (a === 13) { log.push('ailleurs'); st().selectView(other, filter); await flush(); if (r() < 0.5) await answer(); st().selectView(feed, filter); await flush(); }
        check();
      }
      // Le serveur va bien : tout répond, le relevé passe, le geste annoncé est fait.
      log.push('fin'); for (let i = 0; i < 6; i++) await answer();
      if (st().savedList === 'waiting') { void st().syncCounts(); await flush(); await answer(); }
      expect(st().savedList, `sans issue, suite ${seed} : ${log.join(' ')}`).not.toBe('waiting');
      void st().loadNewArticles(); await flush(); for (let i = 0; i < 3; i++) await answer();
      for (let i = 0; i < 1000 && st().continuation; i++) { void st().loadMore(); await flush(); await answer(); }
      check();
      const missing = net.rows.filter((x) => !x.read && !touched.has(x.n) && !shown().includes(x.n)).map((x) => x.n);
      expect(missing, `caché, suite ${seed} (${order}, ${filter}, page ${net.page}) : ${log.join(' ')}`).toEqual([]);
      expect(st().savedList ?? null).toBeNull();
      expect(st()).toMatchObject({ loading: false, revalidating: false });
    }
    // Les suites passent bien par là : liste demandée, réponse derrière elle, page suivante.
    expect([clicks > 0, answered > 0, pages > 0]).toEqual([true, true, true]);
  }, 600_000);
});

/*
 * La liste gardée s'affichait seule : sans compteurs ni étiquettes, et la
 * catégorie du flux passait pour une étiquette de l'article (« Étiquettes (1) »).
 */
describe('serveur muet — autour de la liste gardée', () => {
  const TECH = 'user/-/label/Tech';
  const CUISINE = { id: 'user/-/label/Cuisine', type: 'tag' };
  const inTech = { ...feed, categories: [{ id: TECH, label: 'Tech' }] };
  async function savedWithKept(): Promise<void> {
    await start({ filter: 'all' }); await answer();
    net.kept = {
      subs: [inTech], labels: { labels: [CUISINE], folderIds: [TECH], labelUnreadServer: null },
      counts: { unread: { 'feed/1': 7 } },
    };
    await start({ filter: 'all' });
    store.setState({ subscriptions: [], labels: [], folderIds: [], categoryIds: [], unreadCounts: {} });
    void st().loadSubscriptions(); await flush();
    await pass(SLOW);
  }

  it('les catégories des flux gardés sont connues avant la réponse', async () => {
    await savedWithKept();
    expect(st().subscriptions).toEqual([inTech]);
    expect(st().categoryIds).toEqual([TECH]);
  });

  it('les compteurs et les étiquettes gardés viennent avec elle, gestes compris', async () => {
    await savedWithKept();
    expect(st().labels).toEqual([]);
    await clickSaved();
    expect(st().savedList).toBe('waiting');
    expect(st().labels).toEqual([CUISINE]);
    expect(st().folderIds).toEqual([TECH]);
    expect(st().unreadCounts['feed/1']).toBe(7);
    await st().toggleRead(st().articles[0]); await flush();
    expect(st().unreadCounts['feed/1']).toBe(6);
  });

  it('la réponse les remplace, et n’annonce pas la différence comme des arrivées', async () => {
    await savedWithKept();
    const { getUnreadCounts, getSubscriptionList, getTagList } = await import('../api/feeds');
    vi.mocked(getUnreadCounts).mockResolvedValueOnce([{ id: 'feed/1', count: 20 }] as never);
    vi.mocked(getSubscriptionList).mockResolvedValueOnce([inTech] as never);
    vi.mocked(getTagList).mockResolvedValueOnce([{ id: TECH, type: 'folder' }, { id: 'user/-/label/Sport', type: 'tag' }] as never);
    await clickSaved();
    await st().loadSubscriptions(); await flush();
    expect(st().unreadCounts['feed/1']).toBe(20);
    expect(st().labels.map((l) => l.id)).toEqual(['user/-/label/Sport']);
    expect(st().newInView).toBe(0);
  });

  it('étiquettes déjà reçues, même aucune : la copie ne revient pas dessus', async () => {
    await savedWithKept();
    await st().loadLabels();
    expect(st().labels).toEqual([]);
    await clickSaved();
    expect(st().labels).toEqual([]);
  });
});
