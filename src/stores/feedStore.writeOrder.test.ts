// @vitest-environment jsdom
//
// M-12 (second round 1.9.0) : deux écritures du même attribut d'un même
// article partent dans l'ordre des gestes. « Lu » puis « non lu » aussitôt sur
// un réseau lent : FreshRSS recevait parfois le second avant le premier et
// gardait « lu » quand l'écran disait « non lu ».
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined),
  listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined),
  subsPut: vi.fn(async () => {}),
  clearOfflineViews: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []),
  queuePut: vi.fn(async () => {}),
}));
vi.mock('../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []), getStreamContents: vi.fn(),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}),
  markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), getUnreadItemIds: vi.fn(async () => ({ ids: [], complete: true })),
  fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(), setArticleLabel: vi.fn(async () => {}),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(async () => []),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../lib/extractCache', () => ({
  peekExtract: vi.fn(() => undefined), getExtract: vi.fn(async () => undefined), putExtract: vi.fn(async () => {}),
  pinExtract: vi.fn(async () => {}), unpinExtractsExcept: vi.fn(async () => {}),
}));
vi.mock('../utils/extractContent', () => ({ extractFullContent: vi.fn(async () => { throw new Error('no'); }) }));

async function load() {
  vi.resetModules();
  const api = await import('../api/feeds');
  const { useFeedStore, READ_LATER_LABEL } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
  vi.mocked(api.getStreamContents).mockResolvedValue({ items: [item(2), item(1)], continuation: null } as never);
  useFeedStore.getState().selectView({ id: 'feed/1', title: 'F1', categories: [] } as never, 'all');
  await settled();
  return { api, useFeedStore, READ_LATER_LABEL };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => { resolve = res; });
  return { promise, resolve };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const settled = async () => { for (let i = 0; i < 6; i++) await flush(); };
const hex = (n: number) => `tag:google.com,2005:reader/item/${n.toString(16).padStart(16, '0')}`;
const item = (n: number) => ({
  id: hex(n), title: `T${n}`, published: Math.floor(Date.now() / 1000) - n,
  origin: { streamId: 'feed/1', title: 'F' }, categories: [], alternate: [{ href: `https://example.com/${n}` }],
});

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  localStorage.clear();
  vi.clearAllMocks();
});

describe('écritures d’un même article mises en série (M-12)', () => {
  it('« lu » puis « non lu » aussitôt : « non lu » part après la réponse à « lu »', async () => {
    const { api, useFeedStore } = await load();
    const order: string[] = [];
    const slow = deferred();
    vi.mocked(api.markAsRead).mockImplementation(async () => { order.push('lu'); await slow.promise; order.push('lu ✓'); });
    vi.mocked(api.markAsUnread).mockImplementation(async () => { order.push('non lu'); });
    const a = useFeedStore.getState().articles[0];
    const p1 = useFeedStore.getState().toggleRead(a);
    const p2 = useFeedStore.getState().toggleRead({ ...a, read: true });
    await settled();
    expect(order).toEqual(['lu']);
    slow.resolve();
    await p1; await p2; await settled();
    expect(order).toEqual(['lu', 'lu ✓', 'non lu']);
    expect(useFeedStore.getState().articles[0].read).toBe(false);
  });

  it('l’ouverture marque lu, « non lu » aussitôt attend sa réponse', async () => {
    const { api, useFeedStore } = await load();
    const order: string[] = [];
    const slow = deferred();
    vi.mocked(api.markAsRead).mockImplementation(async () => { order.push('lu'); await slow.promise; });
    vi.mocked(api.markAsUnread).mockImplementation(async () => { order.push('non lu'); });
    const a = useFeedStore.getState().articles[0];
    useFeedStore.getState().selectArticle(a);
    const p = useFeedStore.getState().toggleRead(useFeedStore.getState().selectedArticle!);
    await settled();
    expect(order).toEqual(['lu']);
    slow.resolve();
    await p; await settled();
    expect(order).toEqual(['lu', 'non lu']);
  });

  it('un refus de la première n’empêche pas la seconde de partir', async () => {
    const { api, useFeedStore } = await load();
    const order: string[] = [];
    vi.mocked(api.markAsRead).mockImplementation(async () => { order.push('lu'); throw Object.assign(new Error('refus'), { response: { status: 400 } }); });
    vi.mocked(api.markAsUnread).mockImplementation(async () => { order.push('non lu'); });
    const a = useFeedStore.getState().articles[0];
    const p1 = useFeedStore.getState().toggleRead(a);
    const p2 = useFeedStore.getState().toggleRead({ ...a, read: true });
    await p1; await p2; await settled();
    expect(order).toEqual(['lu', 'non lu']);
  });

  it('favori : le retrait attend la réponse à l’ajout', async () => {
    const { api, useFeedStore } = await load();
    const order: string[] = [];
    const slow = deferred();
    vi.mocked(api.markAsStarred).mockImplementation(async () => { order.push('favori'); await slow.promise; });
    vi.mocked(api.removeStarred).mockImplementation(async () => { order.push('retrait'); });
    const a = useFeedStore.getState().articles[0];
    const p1 = useFeedStore.getState().toggleStar(a);
    const p2 = useFeedStore.getState().toggleStar({ ...a, starred: true });
    await settled();
    expect(order).toEqual(['favori']);
    slow.resolve();
    await p1; await p2;
    expect(order).toEqual(['favori', 'retrait']);
  });

  it('« Plus tard » : le retrait attend la réponse à l’ajout', async () => {
    const { api, useFeedStore, READ_LATER_LABEL } = await load();
    const order: boolean[] = [];
    const slow = deferred();
    vi.mocked(api.setArticleLabel).mockImplementation(async (_id: string | string[], _label: string, on?: boolean) => {
      order.push(!!on);
      if (on) await slow.promise;
    });
    const a = useFeedStore.getState().articles[0];
    const p1 = useFeedStore.getState().toggleReadLater(a);
    const p2 = useFeedStore.getState().toggleReadLater({ ...a, labels: [READ_LATER_LABEL] });
    await settled();
    expect(order).toEqual([true]);
    slow.resolve();
    await p1; await p2;
    expect(order).toEqual([true, false]);
  });

  it('deux articles différents ne s’attendent pas', async () => {
    const { api, useFeedStore } = await load();
    const order: string[] = [];
    vi.mocked(api.markAsRead).mockImplementation(async (id: string | string[]) => { order.push(String(id)); await new Promise(() => {}); });
    const [a, b] = useFeedStore.getState().articles;
    void useFeedStore.getState().toggleRead(a);
    void useFeedStore.getState().toggleRead(b);
    await settled();
    expect(order).toEqual([a.id, b.id]);
  });
});

// Relecture du second round 1.9.0 (R2) : trois chemins d'écriture restaient
// hors de la mise en série — le rejeu de la file hors ligne, les étiquettes
// ordinaires et les écritures groupées.
const netErr = () => Object.assign(new Error('Network Error'), { response: undefined });

describe('écritures hors série rattrapées (relecture R2)', () => {
  it('rejeu : un « non lu » direct pendant l’envoi rejoué de « lu » attend son règlement', async () => {
    const { api, useFeedStore } = await load();
    const a = useFeedStore.getState().articles[0];
    // « Lu » hors ligne : l'action entre en file.
    vi.mocked(api.markAsRead).mockRejectedValueOnce(netErr());
    await useFeedStore.getState().toggleRead(a);
    expect(useFeedStore.getState().pendingActions).toBe(1);
    const order: string[] = [];
    const slow = deferred();
    vi.mocked(api.markAsRead).mockImplementation(async () => { order.push('lu'); await slow.promise; order.push('lu ✓'); });
    vi.mocked(api.markAsUnread).mockImplementation(async () => { order.push('non lu'); });
    const replay = useFeedStore.getState().replayQueue();
    await settled();
    expect(order).toEqual(['lu']);
    const p = useFeedStore.getState().toggleRead({ ...a, read: true });
    await settled();
    expect(order, 'le geste direct attend l’envoi rejoué').toEqual(['lu']);
    slow.resolve();
    await replay; await p; await settled();
    expect(order).toEqual(['lu', 'lu ✓', 'non lu']);
  });

  it('rejeu qui attend un geste direct plus récent : il ne renvoie pas l’ancienne intention', async () => {
    const { api, useFeedStore } = await load();
    const a = useFeedStore.getState().articles[0];
    vi.mocked(api.markAsRead).mockRejectedValueOnce(netErr());
    await useFeedStore.getState().toggleRead(a); // « lu » en file
    const order: string[] = [];
    const slow = deferred();
    vi.mocked(api.markAsUnread).mockImplementation(async () => { order.push('non lu'); await slow.promise; order.push('non lu ✓'); });
    vi.mocked(api.markAsRead).mockImplementation(async () => { order.push('lu rejoué'); });
    const p = useFeedStore.getState().toggleRead({ ...a, read: true }); // « non lu » direct, lent
    await settled();
    const replay = useFeedStore.getState().replayQueue();
    await settled();
    slow.resolve();
    await p; await replay; await settled();
    expect(order).toEqual(['non lu', 'non lu ✓']);
    expect(useFeedStore.getState().pendingActions).toBe(0);
  });

  it('étiquette ordinaire : le retrait attend la réponse à la pose, une autre étiquette n’attend pas', async () => {
    const { api, useFeedStore } = await load();
    const order: string[] = [];
    const slow = deferred();
    vi.mocked(api.setArticleLabel).mockImplementation(async (_id: string | string[], label: string, on?: boolean) => {
      order.push(`${label}:${on}`);
      if (label === 'user/-/label/A' && on) await slow.promise;
    });
    const a = useFeedStore.getState().articles[0];
    const p1 = useFeedStore.getState().toggleArticleLabel(a, 'user/-/label/A');
    const p2 = useFeedStore.getState().toggleArticleLabel({ ...a, labels: ['user/-/label/A'] }, 'user/-/label/A');
    const p3 = useFeedStore.getState().toggleArticleLabel(a, 'user/-/label/B');
    await settled();
    expect(order).toEqual(['user/-/label/A:true', 'user/-/label/B:true']);
    slow.resolve();
    await p1; await p2; await p3;
    expect(order).toEqual(['user/-/label/A:true', 'user/-/label/B:true', 'user/-/label/A:false']);
  });

  it('plage « au-dessus » : le lot attend l’écriture « non lu » en vol d’un article qu’il contient', async () => {
    const { api, useFeedStore } = await load();
    const [recent, older] = useFeedStore.getState().articles; // item(2), item(1)
    const order: string[] = [];
    const slow = deferred();
    vi.mocked(api.markAsUnread).mockImplementation(async () => { order.push('non lu'); await slow.promise; order.push('non lu ✓'); });
    vi.mocked(api.markAsRead).mockImplementation(async () => { order.push('lot lu'); });
    // Identifiants décimaux de `stream/items/ids`, quand les lignes portent la forme greader.
    vi.mocked(api.itemIdsNewerThanEntry).mockResolvedValue(['2']);
    const p1 = useFeedStore.getState().toggleRead({ ...recent, read: true });
    const p2 = useFeedStore.getState().markReadRelative(older, 'above');
    await settled();
    expect(order).toEqual(['non lu']);
    slow.resolve();
    await p1; await p2;
    expect(order).toEqual(['non lu', 'non lu ✓', 'lot lu']);
  });

  it('plage « au-dessus » : un lot dont aucun article n’est en vol n’attend pas', async () => {
    const { api, useFeedStore } = await load();
    const [recent, older] = useFeedStore.getState().articles;
    const order: string[] = [];
    vi.mocked(api.markAsUnread).mockImplementation(async () => { order.push('autre'); await new Promise(() => {}); });
    vi.mocked(api.markAsRead).mockImplementation(async () => { order.push('lot lu'); });
    vi.mocked(api.itemIdsNewerThanEntry).mockResolvedValue(['2']);
    void useFeedStore.getState().toggleRead({ ...older, read: true }); // en vol, hors du lot
    await useFeedStore.getState().markReadRelative(older, 'above');
    expect(order).toEqual(['autre', 'lot lu']);
    expect(recent.id).toBeTruthy();
  });

  it('retour en arrière de « tout lu » : le lot « non lu » attend l’écriture « lu » en vol d’un article qu’il contient', async () => {
    const { api, useFeedStore } = await load();
    const { useUiStore } = await import('./uiStore');
    useUiStore.setState({ toasts: [] } as never);
    const a = useFeedStore.getState().articles[0]; // item(2)
    const order: string[] = [];
    const slow = deferred();
    vi.mocked(api.markAsRead).mockImplementation(async () => { order.push('lu'); await slow.promise; order.push('lu ✓'); });
    vi.mocked(api.markAsUnread).mockImplementation(async () => { order.push('lot non lu'); });
    vi.mocked(api.getUnreadItemIds).mockResolvedValue({ ids: ['2', '1'], complete: true } as never);
    await useFeedStore.getState().markAllAsRead();
    // « Lu » lent touché APRÈS « tout lu » (qui, lui, attend les écritures
    // « lu » en vol de la portée), juste avant le retour en arrière.
    const p1 = useFeedStore.getState().toggleRead({ ...a, read: false });
    const undo = useUiStore.getState().toasts.at(-1)!.action!.run();
    await settled();
    expect(order).toEqual(['lu']);
    slow.resolve();
    await p1; await undo;
    expect(order).toEqual(['lu', 'lu ✓', 'lot non lu']);
  });
});

// Limites restantes du second round : « tout marquer comme lu » et le
// marquage « en dessous » envoient une borne (`mark-all-as-read`), pas une
// liste d'articles. Ils passaient hors série : un « non lu » encore en vol
// pouvait arriver chez FreshRSS APRÈS la borne et laisser l'article non lu
// là-bas, lu à l'écran.
describe('écritures à borne mises en série (« tout lu », « en dessous »)', () => {
  it('« tout lu » attend le règlement d’un « non lu » en vol', async () => {
    const { api, useFeedStore } = await load();
    const a = useFeedStore.getState().articles[0];
    const order: string[] = [];
    const slow = deferred();
    vi.mocked(api.markAsUnread).mockImplementation(async () => { order.push('non lu'); await slow.promise; order.push('non lu ✓'); });
    vi.mocked(api.markAllAsRead).mockImplementation(async () => { order.push('tout lu'); });
    const p1 = useFeedStore.getState().toggleRead({ ...a, read: true });
    const p2 = useFeedStore.getState().markAllAsRead();
    await settled();
    expect(order).toEqual(['non lu']);
    slow.resolve();
    await p1; await p2;
    expect(order).toEqual(['non lu', 'non lu ✓', 'tout lu']);
  });

  it('« tout lu » n’attend pas une écriture d’un autre attribut', async () => {
    const { api, useFeedStore } = await load();
    const a = useFeedStore.getState().articles[0];
    vi.mocked(api.markAsStarred).mockImplementation(async () => { await new Promise(() => {}); });
    void useFeedStore.getState().toggleStar(a);
    await useFeedStore.getState().markAllAsRead();
    expect(api.markAllAsRead).toHaveBeenCalledTimes(1);
  });

  it('un « lu » lancé pendant « tout lu » attend son règlement', async () => {
    const { api, useFeedStore } = await load();
    const a = useFeedStore.getState().articles[0];
    const order: string[] = [];
    const slow = deferred();
    vi.mocked(api.markAllAsRead).mockImplementation(async () => { order.push('tout lu'); await slow.promise; order.push('tout lu ✓'); });
    vi.mocked(api.markAsUnread).mockImplementation(async () => { order.push('non lu'); });
    const p1 = useFeedStore.getState().markAllAsRead();
    await settled();
    expect(order).toEqual(['tout lu']);
    const p2 = useFeedStore.getState().toggleRead({ ...a, read: true });
    await settled();
    expect(order, 'le geste attend la borne').toEqual(['tout lu']);
    slow.resolve();
    await p1; await p2;
    expect(order).toEqual(['tout lu', 'tout lu ✓', 'non lu']);
  });

  it('« tout lu » revoit le serveur après l’attente : rien ne part vers un autre serveur', async () => {
    const { api, useFeedStore } = await load();
    const { useAuthStore } = await import('./authStore');
    const a = useFeedStore.getState().articles[0];
    const slow = deferred();
    vi.mocked(api.markAsUnread).mockImplementation(async () => { await slow.promise; });
    const p1 = useFeedStore.getState().toggleRead({ ...a, read: true });
    const p2 = useFeedStore.getState().markAllAsRead();
    await settled();
    useAuthStore.setState({ activeServerId: '2' } as never);
    slow.resolve();
    await p1; await p2;
    expect(api.markAllAsRead).not.toHaveBeenCalled();
  });

  it('« en dessous » attend le règlement d’un « non lu » en vol', async () => {
    const { api, useFeedStore } = await load();
    const [recent, older] = useFeedStore.getState().articles; // item(2), item(1)
    const order: string[] = [];
    const slow = deferred();
    vi.mocked(api.markAsUnread).mockImplementation(async () => { order.push('non lu'); await slow.promise; order.push('non lu ✓'); });
    vi.mocked(api.markAllAsRead).mockImplementation(async () => { order.push('en dessous'); });
    const p1 = useFeedStore.getState().toggleRead({ ...older, read: true });
    const p2 = useFeedStore.getState().markReadRelative(recent, 'below');
    await settled();
    expect(order).toEqual(['non lu']);
    slow.resolve();
    await p1; await p2;
    expect(order).toEqual(['non lu', 'non lu ✓', 'en dessous']);
  });

  it('« en dessous » sans écriture « lu » en vol part au clic', async () => {
    const { api, useFeedStore } = await load();
    const [recent] = useFeedStore.getState().articles;
    void useFeedStore.getState().markReadRelative(recent, 'below');
    expect(api.markAllAsRead).toHaveBeenCalledTimes(1);
  });

  it('un « non lu » lancé pendant « en dessous » attend son règlement', async () => {
    const { api, useFeedStore } = await load();
    const [recent, older] = useFeedStore.getState().articles;
    const order: string[] = [];
    const slow = deferred();
    vi.mocked(api.markAllAsRead).mockImplementation(async () => { order.push('en dessous'); await slow.promise; order.push('en dessous ✓'); });
    vi.mocked(api.markAsUnread).mockImplementation(async () => { order.push('non lu'); });
    const p1 = useFeedStore.getState().markReadRelative(recent, 'below');
    await settled();
    const p2 = useFeedStore.getState().toggleRead({ ...older, read: true });
    await settled();
    expect(order).toEqual(['en dessous']);
    slow.resolve();
    await p1; await p2;
    expect(order).toEqual(['en dessous', 'en dessous ✓', 'non lu']);
  });
});

// Troisième round 1.9.0 (R3-01, R3-02) : une écriture qui a attendu son tour
// dans la série revoit son contexte avant de partir. Le client envoie au
// serveur ACTIF au moment de la requête : après une bascule pendant l'attente,
// le geste partait vers l'autre serveur, et le premier ne le recevait jamais.
describe('écriture en attente dans la série : contexte revu avant de partir (R3-01, R3-02)', () => {
  async function queued() {
    const store = await import('../lib/offlineStore');
    const calls = vi.mocked(store.queuePut).mock.calls;
    return (calls.at(-1)?.[0] ?? []) as { scope?: string; type: string; value: boolean; attempts: number }[];
  }

  it('un « non lu » qui attendait « tout lu » ne part pas vers le serveur suivant : il est rangé dans la file du premier, et y part à son retour', async () => {
    const { api, useFeedStore } = await load();
    const { useAuthStore } = await import('./authStore');
    const { useUiStore } = await import('./uiStore');
    const a = useFeedStore.getState().articles[0];
    const slow = deferred();
    const seen: string[] = [];
    vi.mocked(api.markAllAsRead).mockImplementation(async () => { seen.push('tout lu@' + useAuthStore.getState().activeServerId); await slow.promise; });
    vi.mocked(api.markAsUnread).mockImplementation(async () => { seen.push('non lu@' + useAuthStore.getState().activeServerId); });
    const p1 = useFeedStore.getState().markAllAsRead();
    await settled();
    const p2 = useFeedStore.getState().toggleRead({ ...a, read: true });
    await settled();
    useAuthStore.setState({ activeServerId: '2', serverUrl: 'https://b.example' } as never);
    slow.resolve();
    await p1.catch(() => {}); await p2; await settled();
    expect(seen, 'rien ne part vers le serveur 2').toEqual(['tout lu@1']);
    expect(await queued(), 'le geste attend le serveur 1').toEqual([
      expect.objectContaining({ scope: '7@1', type: 'read', value: false, attempts: 0 }),
    ]);
    expect(useUiStore.getState().toasts, 'aucun message d’échec sur le serveur 2').toEqual([]);
    useAuthStore.setState({ activeServerId: '1', serverUrl: 'https://a.example' } as never);
    await settled();
    expect(seen, 'le geste part au retour du serveur 1').toEqual(['tout lu@1', 'non lu@1']);
  });

  it('un retrait de favori qui attendait l’ajout ne part pas vers le serveur suivant', async () => {
    const { api, useFeedStore } = await load();
    const { useAuthStore } = await import('./authStore');
    const a = useFeedStore.getState().articles[0];
    const slow = deferred();
    vi.mocked(api.markAsStarred).mockImplementation(async () => { await slow.promise; });
    const p1 = useFeedStore.getState().toggleStar(a);
    const p2 = useFeedStore.getState().toggleStar({ ...a, starred: true });
    await settled();
    useAuthStore.setState({ activeServerId: '2', serverUrl: 'https://b.example' } as never);
    slow.resolve();
    await p1; await p2; await settled();
    expect(api.removeStarred).not.toHaveBeenCalled();
    expect(await queued()).toEqual([expect.objectContaining({ scope: '7@1', type: 'star', value: false })]);
  });

  it('l’ouverture qui attendait un « non lu » ne marque pas lu sur le serveur suivant', async () => {
    const { api, useFeedStore } = await load();
    const { useAuthStore } = await import('./authStore');
    const a = useFeedStore.getState().articles[0];
    const slow = deferred();
    vi.mocked(api.markAsUnread).mockImplementation(async () => { await slow.promise; });
    const p1 = useFeedStore.getState().toggleRead({ ...a, read: true });
    useFeedStore.getState().selectArticle({ ...a, read: false });
    await settled();
    useAuthStore.setState({ activeServerId: '2', serverUrl: 'https://b.example' } as never);
    slow.resolve();
    await p1; await settled();
    expect(api.markAsRead).not.toHaveBeenCalled();
    expect(await queued()).toEqual([expect.objectContaining({ scope: '7@1', type: 'read', value: true })]);
  });

  it('rejeu qui attendait « tout lu » : l’action ne part pas vers le serveur suivant, elle reste entière pour le premier', async () => {
    const { api, useFeedStore } = await load();
    const { useAuthStore } = await import('./authStore');
    const a = useFeedStore.getState().articles[0];
    vi.mocked(api.markAsRead).mockRejectedValueOnce(netErr());
    await useFeedStore.getState().toggleRead(a); // « lu » en file
    expect(useFeedStore.getState().pendingActions).toBe(1);
    const slow = deferred();
    const seen: string[] = [];
    vi.mocked(api.markAllAsRead).mockImplementation(async () => { seen.push('tout lu@' + useAuthStore.getState().activeServerId); await slow.promise; });
    vi.mocked(api.markAsRead).mockImplementation(async () => { seen.push('lu rejoué@' + useAuthStore.getState().activeServerId); });
    const p1 = useFeedStore.getState().markAllAsRead();
    await settled();
    const replay = useFeedStore.getState().replayQueue();
    await settled();
    useAuthStore.setState({ activeServerId: '2', serverUrl: 'https://b.example' } as never);
    slow.resolve();
    await p1.catch(() => {}); await replay; await settled();
    expect(seen, 'rien ne part vers le serveur 2').toEqual(['tout lu@1']);
    expect(await queued(), 'l’action reste, sans tentative comptée').toEqual([
      expect.objectContaining({ scope: '7@1', type: 'read', value: true, attempts: 0 }),
    ]);
    useAuthStore.setState({ activeServerId: '1', serverUrl: 'https://a.example' } as never);
    await settled();
    expect(seen, 'elle part au retour du serveur 1').toEqual(['tout lu@1', 'lu rejoué@1']);
  });
});

/*
 * Serveur changé (ou session fermée) pendant un marquage de plage : ses lignes
 * restaient « en vol » dans le registre des écritures locales. Au retour, elles
 * s'affichaient lues, donc absentes de Non lus, et refaire le geste les sautait.
 */
describe('plage quittée en route : au retour, la liste dit ce que le serveur a gardé', () => {
  const many = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => item(from - i));
  type Loaded = Awaited<ReturnType<typeof load>>;
  const leave = {
    serveur: async () => {
      const { useAuthStore } = await import('./authStore');
      useAuthStore.setState({ activeServerId: '2', serverUrl: 'https://b.example' } as never);
      return () => useAuthStore.setState({ activeServerId: '1', serverUrl: 'https://a.example' } as never);
    },
    session: async () => {
      const { useAuthStore } = await import('./authStore');
      useAuthStore.setState({ backendToken: '', backendUser: null, activeServerId: null, isAuthenticated: false } as never);
      return () => useAuthStore.setState({ backendToken: 'jwt2', backendUser: { id: 7 }, activeServerId: '1', isAuthenticated: true } as never);
    },
  };
  /** La liste relue après le retour : les numéros des lignes non lues. */
  const unreadBack = async ({ api, useFeedStore }: Loaded, items: ReturnType<typeof item>[]) => {
    vi.mocked(api.getStreamContents).mockResolvedValue({ items, continuation: null } as never);
    await useFeedStore.getState().loadArticles();
    await settled();
    return useFeedStore.getState().articles.filter((a) => !a.read).map((a) => Number(a.title.slice(1)));
  };
  const read = (i: ReturnType<typeof item>) => ({ ...i, categories: ['user/-/state/com.google/read'] as never[] });

  for (const how of ['serveur', 'session'] as const) {
    it(`${how} : « en dessous » en route, réponse perdue`, async () => {
      const w = await load();
      vi.mocked(w.api.getStreamContents).mockResolvedValue({ items: many(4, 1), continuation: null } as never);
      await w.useFeedStore.getState().loadArticles();
      let fail!: (e: Error) => void;
      vi.mocked(w.api.markAllAsRead).mockReturnValueOnce(new Promise<never>((_, rej) => { fail = rej; }));
      const p = w.useFeedStore.getState().markReadRelative(w.useFeedStore.getState().articles[0], 'below');
      const back = await leave[how]();
      fail(new Error('Network Error'));
      await p;
      back();
      expect(await unreadBack(w, many(4, 1))).toEqual([4, 3, 2, 1]);
      // Refait, le geste reprend toutes les lignes.
      await w.useFeedStore.getState().markReadRelative(w.useFeedStore.getState().articles[0], 'below');
      expect(w.useFeedStore.getState().articles.map((a) => a.read)).toEqual([false, true, true, true]);
    });

    it(`${how} : « en dessous » qui attendait une écriture, jamais parti`, async () => {
      const w = await load();
      const slow = deferred();
      vi.mocked(w.api.markAsRead).mockImplementationOnce(() => slow.promise);
      const [two] = w.useFeedStore.getState().articles;
      void w.useFeedStore.getState().toggleRead(two);
      const p = w.useFeedStore.getState().markReadRelative(two, 'below');
      const back = await leave[how]();
      slow.resolve();
      await p; await settled();
      expect(w.api.markAllAsRead).not.toHaveBeenCalled();
      back();
      expect(await unreadBack(w, [read(item(2)), item(1)])).toEqual([1]);
    });

    it(`${how} : « au-dessus », premier lot reçu, second jamais parti`, async () => {
      const w = await load();
      vi.mocked(w.api.getStreamContents).mockResolvedValue({ items: many(151, 1), continuation: null } as never);
      await w.useFeedStore.getState().loadArticles();
      vi.mocked(w.api.itemIdsNewerThanEntry).mockResolvedValue(Array.from({ length: 150 }, (_, i) => String(151 - i)));
      const slow = deferred();
      vi.mocked(w.api.markAsRead).mockImplementationOnce(() => slow.promise);
      const p = w.useFeedStore.getState().markReadRelative(w.useFeedStore.getState().articles[150], 'above');
      await settled();
      const back = await leave[how]();
      slow.resolve();
      await p;
      expect(w.api.markAsRead).toHaveBeenCalledTimes(1);
      back();
      const left = await unreadBack(w, [...many(151, 52).map(read), ...many(51, 1)]);
      expect(left).toEqual(many(51, 1).map((i) => Number(i.title.slice(1))));
    });

    it(`${how} : marquage reçu pendant l’absence, la relecture au retour a le dernier mot`, async () => {
      const w = await load();
      const slow = deferred();
      vi.mocked(w.api.markAllAsRead).mockImplementationOnce(() => slow.promise as never);
      const p = w.useFeedStore.getState().markReadRelative(w.useFeedStore.getState().articles[0], 'below');
      const back = await leave[how]();
      slow.resolve();
      await p;
      back();
      expect(await unreadBack(w, [item(2), read(item(1))])).toEqual([2]);
      expect(await unreadBack(w, [item(2), item(1)])).toEqual([2, 1]); // rendu non lu sur un autre appareil
    });
  }

  it('l’article de même numéro du serveur suivant garde son propre geste en vol', async () => {
    const w = await load();
    const slow = deferred();
    vi.mocked(w.api.markAllAsRead).mockImplementationOnce(() => slow.promise as never);
    const range = w.useFeedStore.getState().markReadRelative(w.useFeedStore.getState().articles[0], 'below');
    await leave.serveur();
    expect(await unreadBack(w, [item(2), item(1)])).toEqual([2, 1]);
    const mine = deferred();
    vi.mocked(w.api.markAsRead).mockImplementationOnce(() => mine.promise);
    const g = w.useFeedStore.getState().toggleRead(w.useFeedStore.getState().articles[1]);
    slow.resolve();
    await range;
    expect(await unreadBack(w, [item(2), item(1)])).toEqual([2]); // toujours en vol : l'écran garde le geste
    mine.resolve();
    await g;
  });
});

it('« lu » en file renvoyé, « non lu » touché pendant cet envoi : une relecture garde le dernier geste', async () => {
  const { api, useFeedStore } = await load();
  const first = () => useFeedStore.getState().articles[0];
  vi.mocked(api.markAsRead).mockRejectedValueOnce(Object.assign(new Error('Network Error'), { response: undefined }));
  await useFeedStore.getState().toggleRead(first());
  const read = deferred();
  const unread = deferred();
  vi.mocked(api.markAsRead).mockReturnValueOnce(read.promise);
  vi.mocked(api.markAsUnread).mockReturnValueOnce(unread.promise);
  const replay = useFeedStore.getState().replayQueue();
  await settled();
  const g = useFeedStore.getState().toggleRead(first());
  read.resolve();
  await settled();
  // FreshRSS n'a encore reçu que « lu ».
  vi.mocked(api.getStreamContents).mockResolvedValue({ items: [{ ...item(2), categories: ['user/-/state/com.google/read'] }, item(1)], continuation: null } as never);
  await useFeedStore.getState().loadArticles();
  expect(first().read).toBe(false);
  unread.resolve();
  await Promise.all([g, replay]);
});

/*
 * Le relevé des non-lus précède l'envoi du « tout lu » : une requête par millier
 * d'articles. Un article remis en non lu pendant ce temps partait AVANT le « tout
 * lu », qui l'emportait : il finissait lu, à l'écran et chez FreshRSS.
 */
describe('« non lu » touché pendant la préparation de « tout lu » : il l’emporte', () => {
  async function during(filter: 'all' | 'unread', act: (w: Awaited<ReturnType<typeof load>>) => unknown, answer?: () => Promise<void>, start: object = {}) {
    const w = await load();
    const order: string[] = [];
    vi.mocked(w.api.markAsRead).mockImplementation(async (id) => { order.push(`lu ${id}`); });
    vi.mocked(w.api.markAsUnread).mockImplementation(async (id) => { order.push(`non lu ${id}`); });
    vi.mocked(w.api.markAllAsRead).mockImplementation(async () => { order.push('tout lu'); await answer?.(); });
    w.useFeedStore.setState((s) => ({ filter, articles: s.articles.map((a) => ({ ...a, read: a.id === hex(2) })), unreadCounts: { 'feed/1': 1 }, ...start }));
    let release!: (v: unknown) => void;
    vi.mocked(w.api.getUnreadItemIds).mockReturnValueOnce(new Promise((r) => { release = r; }) as never);
    const p = w.useFeedStore.getState().markAllAsRead();
    await act(w);
    await settled();
    release({ ids: ['1'], complete: true });
    await p; await settled();
    const s = w.useFeedStore.getState();
    return { ...w, order, count: s.unreadCounts['feed/1'], rows: s.articles.map((a) => `${a.title} ${a.read ? 'lu' : 'non lu'}`) };
  }
  const flip = (i: number) => ({ useFeedStore }: Awaited<ReturnType<typeof load>>) =>
    useFeedStore.getState().toggleRead(useFeedStore.getState().articles[i]);

  it('dans Tous : seul cet article reste non lu, son compteur aussi', async () => {
    const r = await during('all', flip(0));
    expect(r.order).toEqual([`non lu ${hex(2)}`, 'tout lu', `non lu ${hex(2)}`]);
    expect(r.rows).toEqual(['T2 non lu', 'T1 lu']);
    expect(r.count).toBe(1);
  });

  it('dans Non lus : la liste vidée garde sa ligne', async () => {
    const r = await during('unread', flip(0));
    expect(r.order.at(-1)).toBe(`non lu ${hex(2)}`);
    expect(r.rows).toEqual(['T2 non lu']);
    expect(r.count).toBe(1);
  });

  it('remis en non lu puis relu : rien de plus ne part', async () => {
    const r = await during('all', async (w) => { await flip(0)(w); await flip(0)(w); });
    expect(r.order).toEqual([`non lu ${hex(2)}`, `lu ${hex(2)}`, 'tout lu']);
    expect(r.rows).toEqual(['T2 lu', 'T1 lu']);
    expect(r.count).toBe(0);
  });

  it('remis en non lu puis ouvert : rien de plus ne part', async () => {
    const r = await during('all', async (w) => { await flip(0)(w); void w.useFeedStore.getState().selectArticle(w.useFeedStore.getState().articles[0]); });
    expect(r.order.at(-1)).toBe('tout lu');
    expect(r.rows).toEqual(['T2 lu', 'T1 lu']);
  });

  it('un « lu » refusé pendant ce temps n’est pas un « non lu » demandé', async () => {
    const r = await during('all', async (w) => {
      vi.mocked(w.api.markAsRead).mockImplementationOnce(async () => { throw Object.assign(new Error('refus'), { response: { status: 400 } }); });
      await flip(1)(w);
    });
    expect(r.order).toEqual(['tout lu']);
    expect(r.rows).toEqual(['T2 lu', 'T1 lu']);
  });

  it('« tout lu » refusé : rien n’est renvoyé, les lignes restent', async () => {
    const r = await during('all', flip(0), async () => { throw Object.assign(new Error('refus'), { response: { status: 500 } }); });
    expect(r.order).toEqual([`non lu ${hex(2)}`, 'tout lu']);
    expect(r.rows).toEqual(['T2 non lu', 'T1 non lu']);
  });

  // Deux « tout lu » pendant que FreshRSS traîne : le premier relevé finit d'abord.
  async function twice(after?: (w: Awaited<ReturnType<typeof load>>) => Promise<void>) {
    let second!: Promise<void>;
    let release!: () => void;
    const r = await during('all', async (w) => {
      vi.mocked(w.api.getUnreadItemIds).mockReturnValueOnce(new Promise((ok) => { release = () => ok({ ids: ['1', '2'], complete: true }); }) as never);
      await flip(0)(w);
      second = w.useFeedStore.getState().markAllAsRead();
      await after?.(w);
    });
    release();
    await second; await settled();
    const s = r.useFeedStore.getState();
    return { order: r.order, rows: s.articles.map((a) => `${a.title} ${a.read ? 'lu' : 'non lu'}`), count: s.unreadCounts['feed/1'] };
  }

  it('« tout lu » touché de nouveau après lui : le dernier geste l’emporte, tout est lu', async () => {
    expect(await twice()).toEqual({ order: [`non lu ${hex(2)}`, 'tout lu', 'tout lu'], rows: ['T2 lu', 'T1 lu'], count: 0 });
  });

  it('… puis remis en non lu une seconde fois : il le reste', async () => {
    const r = await twice(async (w) => { await flip(0)(w); await flip(0)(w); });
    expect(r.order.at(-1)).toBe(`non lu ${hex(2)}`);
    expect(r).toMatchObject({ rows: ['T2 non lu', 'T1 lu'], count: 1 });
  });

  it('« tout lu » d’un AUTRE flux entre-temps, puis retour : l’article reste non lu', async () => {
    const r = await during('all', async (w) => {
      await flip(0)(w);
      const { selectedFeed } = w.useFeedStore.getState();
      w.useFeedStore.setState({ selectedFeed: { id: 'feed/2', title: 'F2' } as never });
      vi.mocked(w.api.getUnreadItemIds).mockReturnValueOnce(new Promise(() => {}) as never);
      void w.useFeedStore.getState().markAllAsRead();
      w.useFeedStore.setState({ selectedFeed });
    });
    expect(r.rows).toEqual(['T2 non lu', 'T1 lu']);
  });

  // La liste affichée peut être remplacée pendant ce temps : l'article n'y est plus, le geste vaut encore.
  const other = (w: Awaited<ReturnType<typeof load>>) =>
    w.useFeedStore.setState((s) => ({ articles: s.articles.filter((a) => a.id !== hex(2)) }));

  it.each(['all', 'unread'] as const)('liste remplacée depuis (ordre changé, tirage), vue %s : il reste non lu', async (filter) => {
    const r = await during(filter, async (w) => { await flip(0)(w); other(w); });
    expect(r.order).toEqual([`non lu ${hex(2)}`, 'tout lu', `non lu ${hex(2)}`]);
    expect(r.count).toBe(1);
    expect(r.rows).toEqual(filter === 'all' ? ['T1 lu'] : ['T2 non lu']);
  });

  it('accueil marqué avant que la barre latérale soit lue, puis un flux ouvert : il reste non lu', async () => {
    const r = await during('all', async (w) => {
      await flip(0)(w);
      w.useFeedStore.setState({ selectedFeed: { id: 'feed/2', title: 'F2' } as never, articles: [] });
    }, undefined, { selectedFeed: null, subscriptions: [] });
    expect(r.order.at(-1)).toBe(`non lu ${hex(2)}`);
  });

  it('liste remplacée, puis article marqué lu avec les autres de la liste : rien de plus ne part', async () => {
    const r = await during('all', async (w) => {
      await flip(0)(w);
      await w.useFeedStore.getState().markReadRelative(w.useFeedStore.getState().articles[1], 'above');
      other(w);
    });
    expect(r.order.at(-1)).toBe('tout lu');
  });

  it('un « non lu » fait sur un autre serveur pendant ce temps n’est pas renvoyé à celui-ci', async () => {
    const r = await during('all', async (w) => {
      const { useAuthStore } = await import('./authStore');
      const rows = w.useFeedStore.getState().articles;
      useAuthStore.setState({ activeServerId: '2' } as never);
      await w.useFeedStore.getState().toggleRead(rows[0]);
      useAuthStore.setState({ activeServerId: '1' } as never);
      w.useFeedStore.setState({ articles: rows });
    });
    expect(r.order.at(-1)).toBe('tout lu');
  });

  it('remis en non lu AVANT le clic : « tout lu » l’emporte', async () => {
    const w = await load();
    vi.mocked(w.api.markAllAsRead).mockImplementation(async () => {});
    w.useFeedStore.setState((s) => ({ articles: s.articles.map((a) => ({ ...a, read: true })) }));
    await w.useFeedStore.getState().toggleRead(w.useFeedStore.getState().articles[0]);
    await w.useFeedStore.getState().markAllAsRead(); await settled();
    expect(w.api.markAsUnread).toHaveBeenCalledTimes(1);
    expect(w.useFeedStore.getState().articles.every((a) => a.read)).toBe(true);
  });
});
