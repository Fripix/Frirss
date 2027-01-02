// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../api/feeds', async () => {
  const actual = await vi.importActual<typeof import('../api/feeds')>('../api/feeds');
  return {
    ...actual,
    getSubscriptionList: vi.fn(async () => []),
    getTagList: vi.fn(async () => []),
    getStreamItemCount: vi.fn(async () => 0),
    getUnreadCounts: vi.fn(async () => []),
    getStreamContents: vi.fn(),
    newestItemId: vi.fn(),
    itemIdsNewerThanEntry: vi.fn(),
    getItemsByIds: vi.fn(),
    fetchStreamPage: vi.fn(),
    markAsRead: vi.fn(async () => undefined),
    markAsUnread: vi.fn(async () => undefined),
    markAsStarred: vi.fn(async () => undefined),
  };
});
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { useFeedStore, READ_LATER_LABEL, __resetMutedForTests } from './feedStore';
import { useAuthStore } from './authStore';
import { useUiStore } from './uiStore';
import { greaderEntryId } from '../lib/entryId';
import * as api from '../api/feeds';
import { publishListCanScroll, resetListCanScroll } from '../lib/listOverflow';

const FEED = { id: 'feed/1', title: 'Un', categories: [] } as never;
const gid = (n: number) => greaderEntryId(String(n));
const item = (n: number, title: string, categories: string[] = []) => ({
  id: gid(n), title, published: 1_700_000_000, categories, origin: { streamId: 'feed/1', title: 'Un' }, summary: { content: '' },
}) as never;
const order: string[] = [];
const sync = () => useFeedStore.getState().syncCounts();
const upTo = () => useUiStore.getState().mutedUpTo['1'];

/** Ce que FreshRSS a reçu depuis, du plus récent au plus ancien comme lui. */
function received(items: { id: string }[]): void {
  const dec = items.map((i) => BigInt(`0x${i.id.split('/').pop()}`).toString()).sort((a, b) => Number(BigInt(b) - BigInt(a)));
  vi.mocked(api.newestItemId).mockResolvedValue(dec[0] ?? null);
  vi.mocked(api.itemIdsNewerThanEntry).mockImplementation(async (_s, stop) => dec.filter((d) => BigInt(d) > BigInt(stop)));
  vi.mocked(api.getItemsByIds).mockImplementation(async (ids) => items.filter((i) => ids.includes(BigInt(`0x${i.id.split('/').pop()}`).toString())) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetMutedForTests();
  received([]);
  order.length = 0;
  vi.mocked(api.markAsRead).mockImplementation(async () => { order.push('lu'); });
  vi.mocked(api.getUnreadCounts).mockImplementation(async () => { order.push('compteurs'); return []; });
  useAuthStore.setState({ activeServerId: '1', backendToken: 'x', backendUser: { id: 1 } as never });
  useUiStore.setState({ mutedWords: ['foot'], mutedWhere: 'title', mutedUpTo: { 1: '100' } });
  useFeedStore.setState({
    subscriptions: [FEED], selectedFeed: null, filter: 'unread', articles: [], selectedArticle: null, searchQuery: '', randomView: false,
    unreadCounts: {}, continuation: null, savedList: null, refreshPhase: 'idle', loading: false, revalidating: false,
  });
});

describe('mots masqués : les articles qui arrivent', () => {
  it('marque lus ceux qui contiennent le mot, avant de lire les compteurs', async () => {
    received([item(101, 'Foot ce soir'), item(102, 'Météo')]);
    await sync();
    expect(api.markAsRead).toHaveBeenCalledExactlyOnceWith([gid(101)]);
    expect(order).toEqual(['lu', 'compteurs']);
    expect(upTo()).toBe('102');
  });

  it('un article déjà examiné ne l’est plus : remis en non lu, il le reste', async () => {
    received([item(99, 'Foot hier'), item(101, 'Foot ce soir')]);
    await sync();
    await sync();
    expect(api.markAsRead).toHaveBeenCalledExactlyOnceWith([gid(101)]);
  });

  it('sans mot : aucune requête de plus', async () => {
    useUiStore.setState({ mutedWords: [] });
    await sync();
    expect(api.newestItemId).not.toHaveBeenCalled();
    expect(order).toEqual(['compteurs']);
  });

  it('première fois sur ce serveur : part de maintenant, ne touche pas au stock', async () => {
    useUiStore.setState({ mutedUpTo: {} });
    received([item(101, 'Foot ce soir')]);
    await sync();
    expect(api.markAsRead).not.toHaveBeenCalled();
    expect(upTo()).toBe('101');
  });

  it('favoris et « À lire plus tard » restent', async () => {
    received([item(101, 'Foot', ['user/-/state/com.google/starred']), item(102, 'Foot', [READ_LATER_LABEL])]);
    await sync();
    expect(api.markAsRead).not.toHaveBeenCalled();
    expect(upTo()).toBe('102');
  });

  it('FreshRSS refuse ou ne répond pas : les compteurs se lisent quand même, et on recommence', async () => {
    received([item(101, 'Foot ce soir')]);
    vi.mocked(api.markAsRead).mockRejectedValueOnce(new Error('502'));
    await sync();
    expect(order).toEqual(['compteurs']);
    expect(upTo()).toBe('100');
    await sync();
    expect(upTo()).toBe('101');
  });

  it('une lecture qui traîne ne retient pas les compteurs ; ils se relisent après', async () => {
    vi.useFakeTimers();
    try {
      received([item(101, 'Foot ce soir')]);
      let answer = () => {};
      vi.mocked(api.newestItemId).mockImplementationOnce(() => new Promise((r) => { answer = () => r('101'); }));
      const first = sync();
      await vi.advanceTimersByTimeAsync(5_000);
      await first;
      expect(order).toEqual(['compteurs']);
      answer();
      await vi.advanceTimersByTimeAsync(10);
      expect(order).toEqual(['compteurs', 'lu', 'compteurs']);
    } finally { vi.useRealTimers(); }
  });

  it('serveur changé en route : rien n’est marqué sur le nouveau', async () => {
    received([item(101, 'Foot ce soir')]);
    const items = vi.mocked(api.getItemsByIds).getMockImplementation()!;
    vi.mocked(api.getItemsByIds).mockImplementation(async (ids) => { useAuthStore.setState({ activeServerId: '2' }); return items(ids); });
    await sync();
    expect(api.markAsRead).not.toHaveBeenCalled();
    expect(useUiStore.getState().mutedUpTo).toEqual({ 1: '100' });
  });

  it('la ligne quitte « Non lus », sauf l’article ouvert', async () => {
    const row = (n: number) => ({ id: gid(n), title: 'Foot', sourceId: 'feed/1', read: false, labels: [], tags: [] }) as never;
    useFeedStore.setState({ articles: [row(102), row(101)], selectedArticle: row(102) });
    received([item(101, 'Foot'), item(102, 'Foot')]);
    await sync();
    expect(useFeedStore.getState().articles.map((a) => [a.id, a.read])).toEqual([[gid(102), true]]);
  });

  it('les réglages relus en route, sans changement, n’annulent rien', async () => {
    received([item(101, 'Foot ce soir')]);
    const items = vi.mocked(api.getItemsByIds).getMockImplementation()!;
    vi.mocked(api.getItemsByIds).mockImplementation(async (ids) => { useUiStore.setState({ mutedWords: ['foot'] }); return items(ids); });
    await sync();
    expect(order).toEqual(['lu', 'compteurs']);
  });

  it('mots changés en route : l’examen repart avec les nouveaux, avant les compteurs', async () => {
    received([item(101, 'Foot ce soir'), item(102, 'Météo')]);
    const items = vi.mocked(api.getItemsByIds).getMockImplementation()!;
    vi.mocked(api.getItemsByIds).mockImplementationOnce(async (ids) => { useUiStore.setState({ mutedWords: ['météo'] }); return items(ids); });
    await sync();
    expect(api.markAsRead).toHaveBeenCalledExactlyOnceWith([gid(102)]);
    expect(order).toEqual(['lu', 'compteurs']);
  });

  it('un examen de l’autre serveur encore en vol : celui-ci a quand même le sien', async () => {
    received([item(101, 'Foot ce soir')]);
    let answer = () => {};
    vi.mocked(api.newestItemId).mockImplementationOnce(() => new Promise((r) => { answer = () => r('101'); }));
    const first = sync();
    await vi.waitFor(() => expect(api.newestItemId).toHaveBeenCalled());
    useAuthStore.setState({ activeServerId: '2' });
    useUiStore.setState({ mutedUpTo: { 1: '100', 2: '100' } });
    const second = sync();
    answer();
    await Promise.all([first, second]);
    expect(api.markAsRead).toHaveBeenCalledExactlyOnceWith([gid(101)]);
    expect(useUiStore.getState().mutedUpTo).toEqual({ 1: '100', 2: '101' });
  });

  it.each([['premier mot', {}], ['repère « 0 » d’une version antérieure', { 1: '0' }]])(
    '%s pendant que FreshRSS rend une liste vide : l’ancien reste non lu, seul ce qui arrive ensuite est marqué', async (_n, marks) => {
      useUiStore.setState({ mutedUpTo: marks });
      await sync();
      expect(upTo()).toBe((marks as Record<string, string>)['1']);
      received([item(50, 'Foot ancien'), item(60, 'Foot ancien aussi')]);
      await sync();
      expect(api.markAsRead).not.toHaveBeenCalled();
      expect(upTo()).toBe('60');
      received([item(50, 'Foot ancien'), item(70, 'Foot ce soir')]);
      await sync();
      expect(api.markAsRead).toHaveBeenCalledExactlyOnceWith([gid(70)]);
    });

  it('lu ailleurs avant l’examen, puis remis en non lu : il le reste', async () => {
    received([item(101, 'Foot ce soir')]);
    vi.mocked(api.itemIdsNewerThanEntry).mockResolvedValueOnce([]);
    await sync();
    expect(upTo()).toBe('101');
    await sync();
    expect(api.markAsRead).not.toHaveBeenCalled();
  });

  it('une liste lue avant l’examen ne montre pas l’article un instant', async () => {
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [item(102, 'Météo'), item(101, 'Foot ce soir'), item(99, 'Foot hier')], continuation: null } as never);
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().articles.map((a) => a.title)).toEqual(['Météo', 'Foot hier']);
  });
});

describe('mots masqués : un geste fait pendant l’examen', () => {
  const row = (n: number, title = 'Foot ce soir') => ({ id: gid(n), title, sourceId: 'feed/1', read: false, starred: false, labels: [], tags: [] }) as never;
  const s = () => useFeedStore.getState();
  /** L'examen a lu ses articles et n'a encore rien marqué ; `go` le laisse finir. */
  async function examining(): Promise<{ go: () => void; done: Promise<void> }> {
    const items = vi.mocked(api.getItemsByIds).getMockImplementation()!;
    let go = () => {};
    vi.mocked(api.getItemsByIds).mockImplementationOnce(async (ids) => { const r = await items(ids); await new Promise<void>((ok) => { go = ok; }); return r; });
    const done = sync();
    await vi.waitFor(() => expect(api.getItemsByIds).toHaveBeenCalled());
    return { go: () => go(), done };
  }
  // Chaque test a ses numéros : le registre des gestes vit aussi longtemps que la page.
  let n = 1000;
  beforeEach(() => {
    n += 10;
    received([item(n, 'Foot ce soir'), item(n + 1, 'Foot demain')]);
    useUiStore.setState({ mutedUpTo: { 1: String(n - 1) } });
    useFeedStore.setState({ filter: 'all', articles: [row(n + 1, 'Foot demain'), row(n)] });
  });
  const shownRead = (id: string) => s().articles.find((a) => a.id === id)?.read;

  it('remis en non lu : il le reste, l’autre est marqué, et le repère avance', async () => {
    const pass = await examining();
    await s().toggleRead({ ...s().articles[1], read: true });
    pass.go(); await pass.done;
    expect(api.markAsRead).toHaveBeenCalledExactlyOnceWith([gid(n + 1)]);
    expect([shownRead(gid(n)), shownRead(gid(n + 1))]).toEqual([false, true]);
    expect(upTo()).toBe(String(n + 1));
  });

  it('FreshRSS refuse l’examen, l’article est remis en non lu : le suivant l’épargne, la liste relue aussi', async () => {
    vi.mocked(api.markAsRead).mockRejectedValueOnce(new Error('503'));
    await sync();
    await s().toggleRead({ ...s().articles[1], read: true });
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [item(n + 1, 'Foot demain'), item(n, 'Foot ce soir')], continuation: null } as never);
    await s().loadArticles();
    expect([shownRead(gid(n)), shownRead(gid(n + 1))]).toEqual([false, true]);
    vi.mocked(api.markAsRead).mockClear();
    await sync();
    expect(api.markAsRead).toHaveBeenCalledExactlyOnceWith([gid(n + 1)]);
  });

  it('mis en favori : il n’est plus touché', async () => {
    const pass = await examining();
    await s().toggleStar(s().articles[1]);
    pass.go(); await pass.done;
    expect(api.markAsRead).toHaveBeenCalledExactlyOnceWith([gid(n + 1)]);
  });

  it('lu puis remis en non lu d’affilée : le dernier geste compte', async () => {
    const pass = await examining();
    void s().toggleRead(s().articles[1]);
    const back = s().toggleRead(s().articles.find((a) => a.id === gid(n))!);
    pass.go(); await Promise.all([pass.done, back]);
    expect(vi.mocked(api.markAsRead).mock.calls.map((c) => [c[0]].flat())).not.toContainEqual([gid(n + 1), gid(n)]);
    expect(shownRead(gid(n))).toBe(false);
  });

  it('remis en non lu pendant l’écriture elle-même : ce geste part après elle, et l’écran le garde', async () => {
    let answer = () => {};
    const sent: string[] = [];
    vi.mocked(api.markAsRead).mockImplementationOnce(async () => { sent.push('lu'); await new Promise<void>((ok) => { answer = ok; }); });
    vi.mocked(api.markAsUnread).mockImplementationOnce(async () => { sent.push('non lu'); });
    const done = sync();
    await vi.waitFor(() => expect(sent).toEqual(['lu']));
    const back = s().toggleRead({ ...s().articles[1], read: true });
    expect(sent).toEqual(['lu']);
    answer(); await Promise.all([done, back]);
    expect(sent).toEqual(['lu', 'non lu']);
    expect([shownRead(gid(n)), shownRead(gid(n + 1))]).toEqual([false, true]);
  });

  it('« non lu » refusé par FreshRSS : l’article est masqué comme les autres', async () => {
    const pass = await examining();
    vi.mocked(api.markAsUnread).mockRejectedValueOnce(Object.assign(new Error('403'), { response: { status: 403 } }));
    await s().toggleRead({ ...s().articles[1], read: true });
    pass.go(); await pass.done;
    expect(api.markAsRead).toHaveBeenCalledExactlyOnceWith([gid(n), gid(n + 1)]);
  });

  it('« marquer les articles déjà reçus », demandé après : il marque aussi celui remis en non lu', async () => {
    await s().toggleRead({ ...s().articles[1], read: true });
    await s().markMuted([row(n)]);
    expect(api.markAsRead).toHaveBeenCalledWith([gid(n)]);
    expect(shownRead(gid(n))).toBe(true);
  });
});

describe('mots masqués : le bandeau « nouveaux articles » quand l’examen traîne', () => {
  const OTHER = { id: 'feed/2', title: 'Deux', categories: [] } as never;
  const counts = (a: number, b = 0) => [{ id: 'feed/1', count: a }, { id: 'feed/2', count: b }] as never;
  beforeEach(() => { vi.useFakeTimers(); useFeedStore.setState({ newInView: 0, subscriptions: [FEED, OTHER], unreadCounts: { 'feed/1': 5, 'feed/2': 0 } }); });
  afterEach(() => { vi.useRealTimers(); });
  /** Un relevé dont l'examen dure 4 s ; les compteurs lus avant sa fin comptent les masqués. */
  async function slowPass(before: never, after: never, meanwhile = () => {}) {
    const items = vi.mocked(api.getItemsByIds).getMockImplementation()!;
    vi.mocked(api.getItemsByIds).mockImplementationOnce(async (ids) => { await new Promise((r) => setTimeout(r, 4_000)); return items(ids); });
    let marked = false;
    vi.mocked(api.markAsRead).mockImplementation(async () => { marked = true; });
    vi.mocked(api.getUnreadCounts).mockImplementation(async () => (marked ? after : before));
    const first = sync();
    await vi.advanceTimersByTimeAsync(3_500);
    await first;
    meanwhile();
    await vi.advanceTimersByTimeAsync(60_000);
    return useFeedStore.getState().newInView;
  }

  it('trois arrivées et une masquée : il en annonce trois', async () => {
    received([item(101, 'Foot'), item(102, 'Un'), item(103, 'Deux'), item(104, 'Trois')]);
    expect(await slowPass(counts(9), counts(8))).toBe(3);
  });

  it('une seule arrivée, masquée : rien à annoncer', async () => {
    received([item(101, 'Foot')]);
    expect(await slowPass(counts(6), counts(5))).toBe(0);
  });

  it('la masquée est dans un autre flux que celui affiché : les vraies arrivées restent annoncées', async () => {
    useFeedStore.setState({ selectedFeed: OTHER });
    received([item(101, 'Foot')]);
    expect(await slowPass(counts(6, 2), counts(5, 2))).toBe(2);
  });

  it('bandeau touché entre-temps : il ne descend pas sous zéro', async () => {
    received([item(101, 'Foot')]);
    expect(await slowPass(counts(6), counts(5), () => useFeedStore.setState({ newInView: 0 }))).toBe(0);
  });

  /** FreshRSS met `ms` à répondre, à chaque demande : les compteurs partent à 3 s, l'examen finit quand il peut. */
  async function slowServer(ms: number, before: never, after: never) {
    const wait = () => new Promise((r) => setTimeout(r, ms));
    for (const f of [api.newestItemId, api.itemIdsNewerThanEntry, api.getItemsByIds] as never[]) {
      const real = vi.mocked(f as typeof api.newestItemId).getMockImplementation()!;
      vi.mocked(f as typeof api.newestItemId).mockImplementation(async (...a) => { await wait(); return real(...a); });
    }
    let marked = false;
    vi.mocked(api.markAsRead).mockImplementation(async () => { await wait(); marked = true; });
    vi.mocked(api.getUnreadCounts).mockImplementation(async () => { const now = marked ? after : before; await wait(); return now; });
    void sync();
    await vi.advanceTimersByTimeAsync(50_000);
  }

  it.each([300, 700, 800, 850, 900, 1_000, 1_500, 4_000])('FreshRSS à %i ms par demande : deux vraies arrivées, deux annoncées, compteur juste', async (ms) => {
    received([item(101, 'Foot'), item(102, 'Un'), item(103, 'Deux')]);
    await slowServer(ms, counts(8), counts(7));
    expect(useFeedStore.getState().newInView).toBe(2);
    expect(useFeedStore.getState().unreadCounts['feed/1']).toBe(7);
  });

  it('un geste pendant un examen qui n’a rien à marquer : les compteurs s’appliquent tout de suite', async () => {
    received([item(102, 'Un')]);
    const row = { ...(item(50, 'x') as object), sourceId: 'feed/2', read: false, starred: false, labels: [], tags: [] } as never;
    vi.mocked(api.newestItemId).mockImplementationOnce(() => new Promise((r) => { setTimeout(() => r('102'), 3_500); }));
    vi.mocked(api.getUnreadCounts).mockImplementation(async () => { await new Promise((r) => setTimeout(r, 200)); return counts(6); });
    void sync();
    await vi.advanceTimersByTimeAsync(3_100);
    void useFeedStore.getState().toggleRead(row);
    await vi.advanceTimersByTimeAsync(200);
    expect(useFeedStore.getState().unreadCounts['feed/1']).toBe(6);
  });

  it('un marquage lent, et refusé à chaque fois : les compteurs avancent et s’annoncent, sans relevés en boucle', async () => {
    received([item(101, 'Foot'), item(102, 'Un')]);
    vi.mocked(api.markAsRead).mockImplementation(async () => { await new Promise((r) => setTimeout(r, 4_000)); throw new Error('503'); });
    vi.mocked(api.getUnreadCounts).mockImplementation(async () => counts(7));
    void sync();
    await vi.advanceTimersByTimeAsync(50_000);
    expect(useFeedStore.getState().unreadCounts['feed/1']).toBe(7);
    expect(useFeedStore.getState().newInView).toBe(2);
    expect(api.getUnreadCounts).toHaveBeenCalledTimes(2);
    expect(api.markAsRead).toHaveBeenCalledTimes(1);
  });

  it('FreshRSS refuse l’examen : ce qui est annoncé reste, l’article est toujours non lu', async () => {
    received([item(101, 'Foot')]);
    const run = slowPass(counts(6), counts(6));
    vi.mocked(api.markAsRead).mockRejectedValue(new Error('503'));
    expect(await run).toBe(1);
  });
});

describe('mots masqués : les articles déjà reçus', () => {
  it('cherche dans les non lus, page après page, puis marque ceux qu’on confirme', async () => {
    vi.mocked(api.fetchStreamPage)
      .mockResolvedValueOnce({ items: [item(50, 'Foot'), item(49, 'Météo')], continuation: 'c' })
      .mockResolvedValueOnce({ items: [item(48, 'Le foot'), item(47, 'Foot', ['user/-/state/com.google/starred'])], continuation: null });
    const found = await useFeedStore.getState().findMuted();
    expect(found?.map((a) => a.id)).toEqual([gid(50), gid(48)]);
    expect(vi.mocked(api.fetchStreamPage).mock.calls.every((c) => c[3] === 'user/-/state/com.google/read')).toBe(true);
    expect(api.markAsRead).not.toHaveBeenCalled();
    await useFeedStore.getState().markMuted(found!);
    expect(api.markAsRead).toHaveBeenCalledExactlyOnceWith([gid(50), gid(48)]);
    expect(order).toEqual(['lu', 'compteurs']);
  });

  it('presque toute la liste part : la suite se charge', async () => {
    const loadMore = vi.fn(async () => {});
    const before = useFeedStore.getState().loadMore;
    const row = (n: number, title: string) => ({ id: gid(n), title, sourceId: 'feed/1', read: false, labels: [], tags: [] }) as never;
    useFeedStore.setState({ articles: [row(50, 'Foot'), row(49, 'Météo')], continuation: 'c', loadMore });
    publishListCanScroll(false);
    try {
      await useFeedStore.getState().markMuted([row(50, 'Foot')]);
      expect(loadMore).toHaveBeenCalledExactlyOnceWith({ once: true });
    } finally { resetListCanScroll(); useFeedStore.setState({ loadMore: before }); }
  });

  it('serveur changé pendant la recherche : pas de réponse', async () => {
    vi.mocked(api.fetchStreamPage).mockImplementation(async () => { useAuthStore.setState({ activeServerId: '2' }); return { items: [item(50, 'Foot')], continuation: null }; });
    expect(await useFeedStore.getState().findMuted()).toBeNull();
  });
});

describe('mots masqués : les réglages', () => {
  it('le dernier mot retiré oublie le repère : en remettre un repart de maintenant', () => {
    useUiStore.getState().setMutedWords([]);
    expect(useUiStore.getState().mutedUpTo).toEqual({});
  });

  it('un premier mot repart de maintenant, même si un vieux repère est revenu d’un autre appareil', () => {
    useUiStore.setState({ mutedWords: [], mutedUpTo: { 1: '5' } });
    useUiStore.getState().setMutedWords(['foot']);
    expect(useUiStore.getState().mutedUpTo).toEqual({});
  });

  it('un mot de plus ne remonte pas le temps sur les autres serveurs', () => {
    useUiStore.setState({ mutedUpTo: { 1: '100', 2: '5' } });
    useUiStore.getState().setMutedWords(['météo', 'foot']);
    expect(useUiStore.getState().mutedUpTo).toEqual({ 1: '100' });
    useUiStore.setState({ mutedUpTo: { 1: '100', 2: '5' } });
    useUiStore.getState().setMutedWords(['foot']);
    expect(useUiStore.getState().mutedUpTo).toEqual({ 1: '100', 2: '5' });
  });

  it.each([
    ['« Titre » étendu à « Partout » : pareil', 'title', 'all', { 1: '100' }],
    ['la même valeur choisie deux fois : rien', 'all', 'all', { 1: '100', 2: '5' }],
    ['retour à « Titre », plus étroit : rien', 'all', 'title', { 1: '100', 2: '5' }],
  ] as const)('%s', (_n, from, to, left) => {
    useUiStore.setState({ mutedWhere: from, mutedUpTo: { 1: '100', 2: '5' } });
    useUiStore.getState().setMutedWhere(to);
    expect(useUiStore.getState().mutedUpTo).toEqual(left);
  });
});
