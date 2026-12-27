// @vitest-environment jsdom
//
// « À jour » s'affichait à côté du refus de FreshRSS, et hors ligne : rien
// n'avait pourtant été lu.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const idb = vi.hoisted(() => ({ list: undefined as unknown, counts: undefined as unknown }));
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => idb.list), listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}), listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => [{ id: 'feed/1', title: 'Un', categories: [] }]), subsPut: vi.fn(async () => {}),
  countsGet: vi.fn(async () => idb.counts), countsPut: vi.fn(async () => {}),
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
  getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(async () => 0), setArticleLabel: vi.fn(async () => {}),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(async () => []),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

const REFUSED = 'emptyState.serverRefusedHint';
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
const answered = (status: number, mark: string | null) => () => Object.assign(new Error(String(status)), { response: { status, data: '', headers: mark ? { 'x-frirss-upstream': mark } : {} } });
const refusal = answered(401, '1');
const offline = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
const item = (n: number) => ({ id: `tag:google.com,2005:reader/item/${(1_700_000_000_000_000 + n).toString(16).padStart(16, '0')}`, title: `T${n}`, published: n, origin: { streamId: 'feed/1', title: 'Un' }, categories: [], summary: { content: '' } });

/** L'app ouverte ; `fail` : ce que tout répond déjà, sinon elle est à jour. */
async function start(fail: (() => unknown) | null = null) {
  vi.resetModules();
  localStorage.setItem('frirss_upstreamMark', '1');
  const api = await import('../api/feeds');
  const backend = await import('../api/backend');
  const server = { counts: fail, list: fail, unread: 3 };
  vi.mocked(api.getSubscriptionList).mockReset().mockImplementation(async () => { if (server.counts) throw server.counts(); return [{ id: 'feed/1', title: 'Un', categories: [] }] as never; });
  vi.mocked(api.getUnreadCounts).mockReset().mockImplementation(async () => { if (server.counts) throw server.counts(); return [{ id: 'feed/1', count: server.unread, newestItemTimestampUsec: '0' }] as never; });
  vi.mocked(api.getStreamContents).mockReset().mockImplementation(async () => { if (server.list) throw server.list(); return { items: [3, 2, 1].map(item), continuation: null } as never; });
  vi.mocked(api.getStreamIdsSince).mockReset().mockImplementation(async () => { throw server.list?.() ?? new Error('?'); });
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  const { useUiStore } = await import('./uiStore');
  useUiStore.setState({ showLabelCounts: false, showSpecialTotals: false, showSpecialUnread: false, toasts: [] } as never);
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
  useFeedStore.setState({ selectedFeed: { id: 'feed/1', title: 'Un' } as never, filter: 'all', randomView: false });
  await Promise.all([useFeedStore.getState().loadSubscriptions(), useFeedStore.getState().loadArticles()]);
  await flush();
  const down = (err: (() => unknown) | null) => { server.counts = err; server.list = err; };
  const s = () => useFeedStore.getState();
  const refresh = async () => { await s().refresh(); await flush(); };
  const messages = () => useUiStore.getState().toasts.map((t) => t.message);
  return { api, backend, server, down, s, refresh, messages, useFeedStore, useAuthStore, useUiStore };
}
const KEPT = { articles: [{ id: item(1).id, title: 'T1', read: false, starred: false, labels: [], tags: [], sourceId: 'feed/1', published: 1 }], continuation: null, at: 1 };

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  localStorage.clear(); idb.list = undefined; idb.counts = undefined;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('Rafraîchir : « À jour » seulement si tout a été lu', () => {
  it('rien de nouveau : « À jour »', async () => {
    const w = await start();
    await w.refresh();
    expect(w.s()).toMatchObject({ refreshPhase: 'idle', refreshResult: { totalNew: 0 } });
    expect(w.messages()).toEqual([]);
  });

  it('deux nouveaux : le bandeau les compte', async () => {
    const w = await start();
    w.server.unread = 5;
    await w.refresh();
    expect(w.s()).toMatchObject({ refreshPhase: 'idle', refreshResult: { totalNew: 2 } });
  });

  it('FreshRSS refuse, liste gardée à l’écran : le refus seul, redit à chaque appui', async () => {
    idb.list = KEPT;
    const w = await start();
    w.down(refusal);
    await w.refresh();
    expect(w.s().refreshResult).toBeNull();
    expect(w.messages()).toEqual([REFUSED]);
    w.useUiStore.setState({ toasts: [] });
    await w.refresh(); // sans « À jour », un second appui muet ne dirait plus rien
    expect(w.s().refreshResult).toBeNull();
    expect(w.messages()).toEqual([REFUSED]);
  });

  it('FreshRSS refuse, rien de gardé : l’écran vide le dit, sans message de plus', async () => {
    const w = await start(refusal);
    for (let i = 0; i < 2; i++) {
      await w.refresh();
      expect(w.s()).toMatchObject({ refreshResult: null, listFailed: true, serverRefused: true });
      expect(w.messages()).toEqual([]);
    }
  });

  it.each([
    ['hors ligne', offline],
    ['portail (401 sans marque)', answered(401, null)],
    ['FreshRSS en panne (503)', answered(503, '1')],
    ['FriRSS arrêté derrière son proxy inverse (502)', answered(502, null)],
  ])('%s : « La relève a échoué », jamais « À jour »', async (_name, err) => {
    idb.list = KEPT;
    const w = await start();
    w.down(err);
    await w.refresh();
    expect(w.s()).toMatchObject({ refreshPhase: 'failed', refreshResult: { totalNew: 0, newByFeed: {} } });
    expect(w.messages()).not.toContain(REFUSED);
    w.down(null);
    await w.refresh();
    expect(w.s()).toMatchObject({ refreshPhase: 'idle', refreshResult: { totalNew: 0 } });
  });

  it('compteurs lus, liste de ce flux en erreur : inachevée ; les nouveaux se comptent quand même', async () => {
    const w = await start();
    w.server.list = answered(500, '1');
    await w.refresh();
    expect(w.s()).toMatchObject({ refreshPhase: 'timeout', refreshResult: { totalNew: 0 } });
    w.server.unread = 7;
    await w.refresh();
    expect(w.s().refreshResult?.totalNew).toBe(4);
  });

  it('liste lue, compteurs en erreur : inachevée', async () => {
    const w = await start();
    w.server.counts = answered(500, '1');
    await w.refresh();
    expect(w.s()).toMatchObject({ refreshPhase: 'timeout', refreshResult: { totalNew: 0 } });
    expect(w.s().articles).toHaveLength(3);
  });

  it('compteurs gardés rendus par le repli : pas annoncés comme des arrivées', async () => {
    idb.list = KEPT; idb.counts = { 'feed/1': 12 };
    const w = await start();
    w.down(offline);
    w.useAuthStore.setState({ activeServerId: '2' } as never); // compteurs encore jamais lus ici
    w.useFeedStore.setState({ unreadCounts: {} });
    await w.refresh();
    expect(w.s().refreshResult).toEqual({ totalNew: 0, newByFeed: {} });
  });

  it('appuis répétés pendant un refus : un seul message à l’écran, renouvelé', async () => {
    idb.list = KEPT;
    const w = await start();
    w.down(refusal);
    await w.refresh();
    const first = w.useUiStore.getState().toasts[0].id;
    await w.refresh(); await w.refresh();
    expect(w.messages()).toEqual([REFUSED]);
    expect(w.useUiStore.getState().toasts[0].id).not.toBe(first);
  });

  it('pendant une recherche, sans réseau : la relève a échoué', async () => {
    const w = await start();
    vi.mocked(w.api.fetchStreamPage).mockResolvedValue({ items: [item(1)], continuation: null } as never);
    await w.s().search('T1');
    w.down(offline);
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    await w.refresh();
    expect(w.s().refreshPhase).toBe('failed');
    expect(w.s().searchQuery).toBe('T1');
  });

  it('pendant une recherche : le refus se dit par un message', async () => {
    const w = await start();
    w.useFeedStore.setState({ searchQuery: 'x' });
    w.down(refusal);
    await w.refresh();
    expect(w.s().refreshResult).toBeNull();
    expect(w.messages()).toEqual([REFUSED]);
  });

  it('tirage au hasard refusé : l’écran le dit, pas « À jour »', async () => {
    const w = await start();
    w.useFeedStore.setState({ randomView: true });
    w.down(refusal);
    await w.refresh();
    expect(w.s()).toMatchObject({ refreshResult: null, listFailed: true, serverRefused: true });
    expect(w.messages()).toEqual([]);
  });

  it('serveur changé pendant la lecture : l’échec du précédent ne se dit pas sur le suivant', async () => {
    const w = await start();
    let fail!: (e: unknown) => void;
    vi.mocked(w.api.getUnreadCounts).mockReturnValueOnce(new Promise((_, no) => { fail = no; }) as never);
    const run = w.s().refresh();
    w.useAuthStore.setState({ activeServerId: '2' } as never);
    fail(offline());
    await run;
    await flush();
    expect(w.s().refreshPhase).toBe('idle');
    expect(w.s().refreshResult).toBeNull();
  });

  it('tirer la liste, retour sur l’onglet : rien n’annonce « À jour »', async () => {
    const w = await start();
    w.down(refusal);
    await w.s().silentRefresh();
    await flush();
    expect(w.s().refreshResult).toBeNull();
  });
});

describe('vraie relève (jeton maître)', () => {
  async function job(w: Awaited<ReturnType<typeof start>>, status: string, during: () => void) {
    vi.useFakeTimers();
    try {
      w.useFeedStore.setState({ hasRefreshToken: true });
      vi.mocked(w.backend.startActualize).mockResolvedValue({ status: 'running', startedAt: Date.now() } as never);
      vi.mocked(w.backend.getActualizeStatus).mockImplementation(async () => { during(); return { status, startedAt: Date.now() } as never; });
      const run = w.s().refresh();
      await vi.advanceTimersByTimeAsync(3_500);
      await run;
    } finally { vi.useRealTimers(); }
    await flush();
  }

  it('finie, déjà lancée ailleurs ou non, et tout relu : « À jour »', async () => {
    const w = await start();
    await job(w, 'done', () => {});
    expect(w.s()).toMatchObject({ refreshPhase: 'done', refreshResult: { totalNew: 0 } });
  });

  it('finie, mais la relecture est refusée : le refus seul', async () => {
    const w = await start();
    await job(w, 'done', () => w.down(refusal));
    expect(w.s()).toMatchObject({ refreshPhase: 'idle', refreshResult: null, serverRefused: true });
  });

  it('finie, mais la relecture échoue : inachevée, avec ce que le sondage avait compté', async () => {
    const w = await start();
    w.server.unread = 4;
    await job(w, 'done', () => w.down(offline));
    expect(w.s()).toMatchObject({ refreshPhase: 'timeout', refreshResult: { totalNew: 1 } });
  });

  it('en échec chez FreshRSS : l’échec se dit, comme avant', async () => {
    const w = await start();
    await job(w, 'failed', () => {});
    expect(w.s().refreshPhase).toBe('failed');
  });
});
