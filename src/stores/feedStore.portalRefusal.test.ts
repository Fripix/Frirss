// @vitest-environment jsdom
//
// La session d'un portail d'accès (Cloudflare Access…) expire : au second refus,
// l'app disait « Article introuvable » et conseillait de changer le mot de
// passe d'API de FreshRSS, qui était bon. FreshRSS n'avait rien reçu.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Subscription } from '../types';

vi.mock('../api/feeds', () => ({
  getSubscriptionList: vi.fn(),
  getUnreadCounts: vi.fn(),
  getStreamContents: vi.fn(),
  getStarredItems: vi.fn(),
  markAsRead: vi.fn(() => Promise.resolve()),
  markAsUnread: vi.fn(() => Promise.resolve()),
  markAsStarred: vi.fn(() => Promise.resolve()),
  removeStarred: vi.fn(() => Promise.resolve()),
  markAllAsRead: vi.fn(() => Promise.resolve()),
  fetchStreamPage: vi.fn(),
  subscribeFeed: vi.fn(),
  editFeed: vi.fn(),
  unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(),
  setArticleLabel: vi.fn(),
  renameTag: vi.fn(),
  deleteTag: vi.fn(),
  clearWriteToken: vi.fn(),
  getItemsByIds: vi.fn(),
  getStreamIdsSince: vi.fn(),
  getStreamItemCount: vi.fn(async () => 0),
}));
vi.mock('../lib/offlineStore', () => ({
  articleFind: vi.fn(async () => undefined),
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(() => Promise.resolve(undefined)),
  listPut: vi.fn(() => Promise.resolve()),
  listEvictOlderThan: vi.fn(() => Promise.resolve()),
  subsGet: vi.fn(() => Promise.resolve(undefined)),
  subsPut: vi.fn(() => Promise.resolve()),
  queueGet: vi.fn(() => Promise.resolve([])),
  queuePut: vi.fn(() => Promise.resolve()),
  clearOfflineViews: vi.fn(() => Promise.resolve()),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));


import { useFeedStore } from './feedStore';
import * as api from '../api/feeds';
import { useAuthStore } from './authStore';
import { useUiStore } from './uiStore';
import { listGet, queuePut } from '../lib/offlineStore';
import { noteProxyAnswer, __resetUpstreamMarkForTests } from '../lib/upstreamMark';
import { PortalPageError } from '../lib/outerAuth';

// Flux propre au fichier : le cache mémoire du store survit d'un test à l'autre.
const feed = { id: 'feed/91', title: 'Panne' } as Subscription;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  __resetUpstreamMarkForTests();
  vi.mocked(listGet).mockResolvedValue(undefined);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useFeedStore.setState({ selectedFeed: feed, filter: 'unread', articles: [], continuation: null, searchQuery: '', listFailed: false, serverRefused: false, randomView: false, selectedArticle: null });
  useUiStore.setState({ toasts: [] });
});

/** Le portail : 401 sans marque. FreshRSS : 401 marqué par le serveur. */
const portal = () => Object.assign(new Error('401'), { response: { status: 401, data: '<html>', headers: {} } });
const freshrss = () => Object.assign(new Error('401'), { response: { status: 401, data: 'Unauthorized!', headers: { 'x-frirss-upstream': '1' } } });
/** Ce serveur a déjà marqué une réponse, avant le rechargement. */
const known = () => { noteProxyAnswer({ status: 200, headers: { 'x-frirss-upstream': '1' } }); __resetUpstreamMarkForTests(); };
const messages = () => useUiStore.getState().toasts.map((t) => t.message);
const quiet = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };

describe('un portail devant FriRSS refuse : ce n’est pas le mot de passe d’API', () => {
  it('liste sans secours : un échec ordinaire', async () => {
    known();
    vi.mocked(api.getStreamContents).mockRejectedValue(portal());
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().listFailed).toBe(true);
    expect(useFeedStore.getState().serverRefused).toBe(false);
  });

  it('liste gardée hors ligne : elle s’affiche, sans le conseil du mot de passe', async () => {
    known();
    useFeedStore.setState({ filter: 'all' });
    vi.mocked(listGet).mockResolvedValue({ articles: [{ id: 'a1', read: false, sourceId: feed.id }], continuation: null, cachedAt: 1 } as never);
    vi.mocked(api.getStreamContents).mockRejectedValue(portal());
    await useFeedStore.getState().loadArticles();
    await quiet();
    expect(useFeedStore.getState().articles).toHaveLength(1);
    expect(useFeedStore.getState().serverRefused).toBe(false);
    expect(messages()).not.toContain('emptyState.serverRefusedHint');
  });

  it('un vrai changement de mot de passe d’API se dit toujours', async () => {
    known();
    vi.mocked(api.getStreamContents).mockRejectedValue(freshrss());
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().serverRefused).toBe(true);
  });

  it('serveur plus ancien, sans marque : comme avant', async () => {
    vi.mocked(api.getStreamContents).mockRejectedValue(portal());
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().serverRefused).toBe(true);
  });

  it('tirage au hasard : même règle', async () => {
    known();
    vi.mocked(api.getStreamIdsSince).mockRejectedValue(portal());
    useFeedStore.setState({ filter: 'all', randomView: true });
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().listFailed).toBe(true);
    expect(useFeedStore.getState().serverRefused).toBe(false);
    vi.mocked(api.getStreamIdsSince).mockRejectedValue(freshrss());
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().serverRefused).toBe(true);
  });

  it('lien d’article : « impossible de l’ouvrir », pas « introuvable »', async () => {
    known();
    vi.mocked(api.getItemsByIds).mockRejectedValue(portal());
    expect(await useFeedStore.getState().openArticleById('123')).toBe('failed');
    // Relayé (`1`) : un proxy inverse devant FreshRSS, dont l'API n'envoie jamais de 404.
    vi.mocked(api.getItemsByIds).mockRejectedValue(Object.assign(new Error('404'), { response: { status: 404, headers: { 'x-frirss-upstream': '1' } } }));
    expect(await useFeedStore.getState().openArticleById('123')).toBe('failed');
    vi.mocked(api.getItemsByIds).mockRejectedValue(Object.assign(new Error('404'), { response: { status: 404, headers: { 'x-frirss-upstream': '0' } } }));
    expect(await useFeedStore.getState().openArticleById('123')).toBe('notFound');
  });

  it('lien d’article, trop de demandes (429) ou proxy inverse sans route (404 sans marque) : « impossible de l’ouvrir » aussi', async () => {
    known();
    vi.mocked(api.getItemsByIds).mockRejectedValue(Object.assign(new Error('429'), { response: { status: 429, headers: { 'x-frirss-upstream': '0' } } }));
    expect(await useFeedStore.getState().openArticleById('123')).toBe('failed');
    vi.mocked(api.getItemsByIds).mockRejectedValue(Object.assign(new Error('404'), { response: { status: 404, headers: {} } }));
    expect(await useFeedStore.getState().openArticleById('123')).toBe('failed');
  });

  it('lien d’article, serveur plus ancien : comme avant', async () => {
    vi.mocked(api.getItemsByIds).mockRejectedValue(portal());
    expect(await useFeedStore.getState().openArticleById('123')).toBe('notFound');
  });

  it('rejeu de la file : tout reste en attente, sans accuser FreshRSS', async () => {
    vi.mocked(api.markAsRead).mockRejectedValue(new Error('Network Error'));
    useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
    await quiet();
    for (const id of ['x', 'y']) await useFeedStore.getState().toggleRead({ id, read: false, starred: false, labels: [], sourceId: feed.id } as never);
    expect(useFeedStore.getState().pendingActions).toBe(2);
    known();
    vi.mocked(api.markAsRead).mockClear();
    vi.mocked(api.markAsRead).mockRejectedValue(portal());
    await useFeedStore.getState().replayQueue();
    expect(api.markAsRead).toHaveBeenCalledTimes(1); // arrêté au premier
    expect(useFeedStore.getState().pendingActions).toBe(2);
    expect(useFeedStore.getState().replayRefusedByServer).toBe(false);
    expect(useFeedStore.getState().failedActions).toBe(0);
    const kept = vi.mocked(queuePut).mock.calls.at(-1)![0];
    expect(kept.map((a) => a.attempts)).toEqual([0, 0]);
    // FreshRSS, lui, se dit.
    vi.mocked(api.markAsRead).mockRejectedValue(freshrss());
    await useFeedStore.getState().replayQueue();
    expect(useFeedStore.getState().pendingActions).toBe(2);
    expect(useFeedStore.getState().replayRefusedByServer).toBe(true);
  });
});

// Le même portail, quand il rend sa page de connexion en 200 (`PortalPageError`,
// levée par `api/client.ts`) : la file passait de 3 à 0 sans que FreshRSS ait rien reçu.
describe('un portail répond par sa page de connexion en 200', () => {
  const session = () => useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
  const art = (id: string) => ({ id, read: false, starred: false, labels: [], sourceId: feed.id }) as never;
  const kept = () => vi.mocked(queuePut).mock.calls.at(-1)![0];
  const empty = async () => {
    for (const f of [api.markAsRead, api.markAsStarred, api.setArticleLabel]) vi.mocked(f).mockResolvedValue(undefined);
    await useFeedStore.getState().replayQueue();
    expect(useFeedStore.getState().pendingActions).toBe(0);
  };

  it('500 gestes en attente : un seul essai par rejeu, aucune tentative consommée, tout part ensuite', async () => {
    session();
    await quiet();
    await empty();
    vi.mocked(api.markAsRead).mockRejectedValue(new Error('Network Error'));
    vi.mocked(api.markAsStarred).mockRejectedValue(new Error('Network Error'));
    for (let i = 0; i < 499; i++) await useFeedStore.getState().toggleRead(art(`p${i}`));
    await useFeedStore.getState().toggleStar(art('p0'));
    expect(useFeedStore.getState().pendingActions).toBe(500);
    vi.mocked(api.markAsRead).mockClear();
    vi.mocked(api.markAsStarred).mockClear();
    vi.mocked(api.markAsRead).mockRejectedValue(new PortalPageError());
    for (let i = 0; i < 5; i++) await useFeedStore.getState().replayQueue(); // au-delà de MAX_ATTEMPTS
    expect(api.markAsRead).toHaveBeenCalledTimes(5);
    expect(api.markAsStarred).not.toHaveBeenCalled();
    expect(useFeedStore.getState().pendingActions).toBe(500);
    expect(useFeedStore.getState().failedActions).toBe(0);
    expect(useFeedStore.getState().replayRefusedByServer).toBe(false);
    expect(new Set(kept().map((a) => a.attempts))).toEqual(new Set([0]));
    vi.mocked(api.markAsRead).mockClear();
    await empty();
    expect(api.markAsRead).toHaveBeenCalledTimes(499);
    expect(api.markAsStarred).toHaveBeenCalledTimes(1);
  });

  it('au milieu du rejeu : ce qui est passé sort de la file, le reste attend', async () => {
    session();
    await quiet();
    await empty();
    vi.mocked(api.markAsRead).mockRejectedValue(new Error('Network Error'));
    for (const id of ['m1', 'm2', 'm3']) await useFeedStore.getState().toggleRead(art(id));
    vi.mocked(api.markAsRead).mockReset();
    vi.mocked(api.markAsRead).mockResolvedValueOnce(undefined).mockRejectedValue(new PortalPageError());
    await useFeedStore.getState().replayQueue();
    expect(kept().map((a) => a.articleId)).toEqual(['m2', 'm3']);
    await empty();
  });

  it('geste direct : gardé à l’écran et mis en attente, pas défait', async () => {
    session();
    await quiet();
    await empty();
    useFeedStore.setState({ articles: [art('d1')] });
    vi.mocked(api.markAsStarred).mockRejectedValue(new PortalPageError());
    await useFeedStore.getState().toggleStar(art('d1'));
    expect(useFeedStore.getState().articles[0].starred).toBe(true);
    expect(useFeedStore.getState().pendingActions).toBe(1);
    await empty();
  });

  // Une vraie panne garde sa règle : trois essais, puis l'échec se dit.
  it('FreshRSS en panne (502) : les tentatives comptent toujours', async () => {
    session();
    await quiet();
    await empty();
    vi.mocked(api.markAsRead).mockRejectedValue(Object.assign(new Error('502'), { response: { status: 502 } }));
    await useFeedStore.getState().toggleRead(art('q1'));
    for (let i = 0; i < 3; i++) await useFeedStore.getState().replayQueue();
    expect(useFeedStore.getState().pendingActions).toBe(0);
    expect(useFeedStore.getState().failedActions).toBe(1);
  });
});
