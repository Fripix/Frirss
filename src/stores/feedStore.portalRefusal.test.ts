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
    vi.mocked(api.getItemsByIds).mockRejectedValue(Object.assign(new Error('404'), { response: { status: 404, headers: { 'x-frirss-upstream': '1' } } }));
    expect(await useFeedStore.getState().openArticleById('123')).toBe('notFound');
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
