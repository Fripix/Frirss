// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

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
});
