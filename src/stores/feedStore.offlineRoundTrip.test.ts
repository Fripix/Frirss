// @vitest-environment jsdom
//
// Hors ligne, poser puis retirer « À lire plus tard » (ou lu, favori, une
// étiquette) ne laisse rien en file : rejouée, l'action nulle effaçait ce
// qu'un autre appareil avait posé entre-temps. Pas quand un envoi a pu
// atteindre FreshRSS (5xx, délai dépassé, rejeu en vol) : il faut alors
// renvoyer l'état final.
import { describe, it, expect, vi, beforeEach } from 'vitest';

// La file rangée (IndexedDB) survit à une relance de l'app, comme en vrai.
const stored = vi.hoisted(() => ({ q: [] as unknown[] }));

vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined),
  listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined),
  subsPut: vi.fn(async () => {}),
  clearOfflineViews: vi.fn(async () => {}),
  queueGet: vi.fn(async () => JSON.parse(JSON.stringify(stored.q))),
  queuePut: vi.fn(async (q: unknown[]) => { stored.q = JSON.parse(JSON.stringify(q)); }),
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

let online = true;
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
const netErr = () => Object.assign(new Error('Network Error'), { response: undefined });
const err502 = () => Object.assign(new Error('Bad Gateway'), { response: { status: 502 } });

beforeEach(() => {
  stored.q = [];
  online = true;
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  localStorage.clear();
  vi.clearAllMocks();
});

describe('aller-retour hors ligne : rien à rejouer', () => {
  it('« À lire plus tard » posé puis retiré hors ligne : file vide, rien ne part au retour', async () => {
    const { api, useFeedStore, READ_LATER_LABEL } = await load();
    const a = useFeedStore.getState().articles[0];
    online = false;
    vi.mocked(api.setArticleLabel).mockRejectedValue(netErr());
    await useFeedStore.getState().toggleReadLater(a);
    expect(useFeedStore.getState().pendingActions).toBe(1);
    await useFeedStore.getState().toggleReadLater(useFeedStore.getState().articles[0]);
    expect(useFeedStore.getState().pendingActions).toBe(0);
    expect(useFeedStore.getState().articles[0].labels).not.toContain(READ_LATER_LABEL);
    online = true;
    vi.mocked(api.setArticleLabel).mockReset().mockResolvedValue(undefined as never);
    await useFeedStore.getState().replayQueue();
    expect(api.setArticleLabel).not.toHaveBeenCalled();
  });

  it('lu puis non lu hors ligne : file vide', async () => {
    const { api, useFeedStore } = await load();
    const a = useFeedStore.getState().articles[0];
    online = false;
    vi.mocked(api.markAsRead).mockRejectedValue(netErr());
    vi.mocked(api.markAsUnread).mockRejectedValue(netErr());
    await useFeedStore.getState().toggleRead(a);
    await useFeedStore.getState().toggleRead(useFeedStore.getState().articles[0]);
    expect(useFeedStore.getState().pendingActions).toBe(0);
    expect(useFeedStore.getState().articles[0].read).toBe(false);
  });

  it('favori posé puis retiré hors ligne : file vide', async () => {
    const { api, useFeedStore } = await load();
    const a = useFeedStore.getState().articles[0];
    online = false;
    vi.mocked(api.markAsStarred).mockRejectedValue(netErr());
    vi.mocked(api.removeStarred).mockRejectedValue(netErr());
    await useFeedStore.getState().toggleStar(a);
    await useFeedStore.getState().toggleStar(useFeedStore.getState().articles[0]);
    expect(useFeedStore.getState().pendingActions).toBe(0);
  });

  it('un seul geste hors ligne reste en file et part au retour', async () => {
    const { api, useFeedStore, READ_LATER_LABEL } = await load();
    const a = useFeedStore.getState().articles[0];
    online = false;
    vi.mocked(api.setArticleLabel).mockRejectedValue(netErr());
    await useFeedStore.getState().toggleReadLater(a);
    online = true;
    vi.mocked(api.setArticleLabel).mockReset().mockResolvedValue(undefined as never);
    await useFeedStore.getState().replayQueue();
    expect(api.setArticleLabel).toHaveBeenCalledWith(a.id, READ_LATER_LABEL, true);
    expect(useFeedStore.getState().pendingActions).toBe(0);
  });

  it('premier geste en ligne tombé sur un 502 (il a pu arriver) : le retrait hors ligne est rejoué', async () => {
    const { api, useFeedStore, READ_LATER_LABEL } = await load();
    const a = useFeedStore.getState().articles[0];
    vi.mocked(api.setArticleLabel).mockRejectedValueOnce(err502());
    await useFeedStore.getState().toggleReadLater(a);
    online = false;
    vi.mocked(api.setArticleLabel).mockRejectedValueOnce(netErr());
    await useFeedStore.getState().toggleReadLater(useFeedStore.getState().articles[0]);
    expect(useFeedStore.getState().pendingActions).toBe(1);
    online = true;
    vi.mocked(api.setArticleLabel).mockReset().mockResolvedValue(undefined as never);
    await useFeedStore.getState().replayQueue();
    expect(api.setArticleLabel).toHaveBeenCalledWith(a.id, READ_LATER_LABEL, false);
  });

  it('rejeu parti puis geste contraire hors ligne avant sa fin : l’envoi a pu arriver, l’action contraire reste', async () => {
    const { api, useFeedStore, READ_LATER_LABEL } = await load();
    const [a, b] = useFeedStore.getState().articles;
    online = false;
    vi.mocked(api.setArticleLabel).mockRejectedValueOnce(netErr());
    vi.mocked(api.markAsRead).mockRejectedValueOnce(netErr());
    await useFeedStore.getState().toggleReadLater(a);
    await useFeedStore.getState().toggleRead(b);
    expect(useFeedStore.getState().pendingActions).toBe(2);
    online = true;
    // Le rejeu envoie « plus tard » (perdu en route), puis « lu » de b, lent :
    // le geste contraire sur a part et échoue pendant ce temps.
    const slow = deferred();
    vi.mocked(api.setArticleLabel).mockRejectedValueOnce(netErr());
    vi.mocked(api.markAsRead).mockImplementationOnce(async () => { await slow.promise; });
    const replay = useFeedStore.getState().replayQueue();
    await settled();
    online = false;
    vi.mocked(api.setArticleLabel).mockRejectedValueOnce(netErr());
    await useFeedStore.getState().toggleReadLater({ ...a, labels: [READ_LATER_LABEL] });
    slow.resolve();
    await replay; await settled();
    expect(useFeedStore.getState().pendingActions).toBe(1);
  });

  // Revue du lot : la marque « jamais parti » était rangée telle quelle et
  // relue à la relance. App tuée (ou PWA suspendue) pendant l'envoi rejoué,
  // relancée hors ligne : le geste contraire retirait une action que FreshRSS
  // avait déjà reçue, et rien ne repartait.
  it('rejeu parti, app tuée avant sa fin, relance hors ligne, geste contraire : l’action contraire reste et part', async () => {
    let { api, useFeedStore, READ_LATER_LABEL } = await load();
    const a = useFeedStore.getState().articles[0];
    online = false;
    vi.mocked(api.setArticleLabel).mockRejectedValue(netErr());
    await useFeedStore.getState().toggleReadLater(a);
    online = true;
    vi.mocked(api.setArticleLabel).mockReset().mockImplementation(() => new Promise(() => {})); // parti, jamais répondu
    void useFeedStore.getState().replayQueue();
    await settled();
    expect(api.setArticleLabel).toHaveBeenCalledWith(a.id, READ_LATER_LABEL, true);
    // Tuée ici. Relance hors ligne, avec la file rangée telle qu'elle est.
    online = false;
    ({ api, useFeedStore, READ_LATER_LABEL } = await load());
    vi.mocked(api.setArticleLabel).mockReset().mockRejectedValue(netErr());
    await useFeedStore.getState().toggleReadLater({ ...useFeedStore.getState().articles[0], labels: [READ_LATER_LABEL] });
    expect(useFeedStore.getState().pendingActions).toBe(1);
    online = true;
    vi.mocked(api.setArticleLabel).mockReset().mockResolvedValue(undefined as never);
    await useFeedStore.getState().replayQueue();
    expect(api.setArticleLabel).toHaveBeenCalledWith(a.id, READ_LATER_LABEL, false);
  });

  it('un aller-retour coupé par une relance est rejoué (sûr) : la marque ne survit pas au stockage', async () => {
    let { api, useFeedStore, READ_LATER_LABEL } = await load();
    const a = useFeedStore.getState().articles[0];
    online = false;
    vi.mocked(api.setArticleLabel).mockRejectedValue(netErr());
    await useFeedStore.getState().toggleReadLater(a);
    ({ api, useFeedStore, READ_LATER_LABEL } = await load());
    vi.mocked(api.setArticleLabel).mockReset().mockRejectedValue(netErr());
    await useFeedStore.getState().toggleReadLater({ ...useFeedStore.getState().articles[0], labels: [READ_LATER_LABEL] });
    expect(useFeedStore.getState().pendingActions).toBe(1);
  });
});
