// @vitest-environment jsdom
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

// Flux propre au fichier : le cache mémoire du store survit d'un test à l'autre.
const feed = { id: 'feed/91', title: 'Panne' } as Subscription;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useFeedStore.setState({ selectedFeed: feed, filter: 'unread', articles: [], continuation: null, searchQuery: '', listFailed: false });
});

// Un échec sans liste de secours laissait seulement `articles` vide : l'écran
// affichait « Tout est lu ! ». Le store doit dire que la vue a échoué.
describe('feedStore — chargement de la liste en échec', () => {
  it('lève listFailed quand le chargement échoue sans liste de secours', async () => {
    vi.mocked(api.getStreamContents).mockRejectedValue(new Error('Network Error'));
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().articles).toEqual([]);
    expect(useFeedStore.getState().listFailed).toBe(true);
  });

  it('le retombe au chargement suivant, réussi', async () => {
    vi.mocked(api.getStreamContents).mockRejectedValueOnce(new Error('Network Error'));
    await useFeedStore.getState().loadArticles();
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null });
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().listFailed).toBe(false);
  });

  // La relecture silencieuse (minuteur, retour au premier plan) réussie et
  // vide laissait « Le chargement a échoué » au lieu de « Tout est lu ».
  it('le retombe aussi à une relecture silencieuse réussie', async () => {
    useFeedStore.setState({ listFailed: true });
    vi.mocked(api.getUnreadCounts).mockResolvedValue([] as never);
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null });
    await useFeedStore.getState().silentRefresh();
    expect(useFeedStore.getState().listFailed).toBe(false);
  });
});

// L'échec de la vue nue « collait » à une recherche lancée ensuite : une
// recherche sans résultat affichait « Échec du chargement » et un Réessayer
// qui, pendant une recherche, ne recharge pas la vue.
describe('feedStore — recherche après un échec de la vue', () => {
  it('une recherche repart d’un état sans échec', async () => {
    useFeedStore.setState({ listFailed: true });
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null });
    vi.mocked(api.fetchStreamPage).mockResolvedValue({ items: [], continuation: null } as never);
    await useFeedStore.getState().search('zzz');
    expect(useFeedStore.getState().listFailed).toBe(false);
  });
});

// Garde de changement de serveur posée sur le succès seulement : un chargement
// parti sur A, qui échoue après la bascule vers B, posait les abonnements
// persistés (une seule clé pour tous les serveurs) et éteignait l'indicateur
// de synchronisation pendant que celui de B tournait encore.
describe('feedStore — abonnements : échec d’un chargement parti sur un autre serveur', () => {
  it('n’écrit rien et laisse l’indicateur au chargement en cours', async () => {
    const { useAuthStore } = await import('./authStore');
    const { subsGet } = await import('../lib/offlineStore');
    useAuthStore.setState({ activeServerId: '1' });
    useFeedStore.setState({ subscriptions: [], syncing: false });
    let fail!: (e: Error) => void;
    vi.mocked(api.getSubscriptionList).mockReturnValue(new Promise((_, r) => { fail = r; }) as never);
    vi.mocked(api.getUnreadCounts).mockResolvedValue([] as never);
    // Premier appel : l'instantané du début de chargement (avant la bascule), vide ici.
    vi.mocked(subsGet).mockResolvedValueOnce(undefined).mockResolvedValue([{ id: 'feed/1', title: 'De A', categories: [] }] as never);
    const p = useFeedStore.getState().loadSubscriptions();
    useAuthStore.setState({ activeServerId: '2' });
    useFeedStore.setState({ syncing: true });
    fail(new Error('timeout'));
    await p;
    expect(useFeedStore.getState().subscriptions).toEqual([]);
    expect(useFeedStore.getState().syncing).toBe(true);
  });
});

/*
 * Campagne 1.11.2, m3 : le mot de passe d'API de FreshRSS changé, la liste
 * disait « Impossible de charger les articles », sans rien qui oriente vers ce
 * mot de passe ; avec une liste hors ligne gardée, le refus passait inaperçu.
 */
describe('feedStore — FreshRSS refuse le mot de passe d’API', () => {
  const refused = (body: unknown = 'Unauthorized!') => Object.assign(new Error('401'), { response: { status: 401, data: body } });

  it('un 401 de FreshRSS : la vue a échoué, et c’est un refus du serveur', async () => {
    vi.mocked(api.getStreamContents).mockRejectedValue(refused());
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().listFailed).toBe(true);
    expect(useFeedStore.getState().serverRefused).toBe(true);
  });

  it('une coupure réseau n’est pas un refus', async () => {
    vi.mocked(api.getStreamContents).mockRejectedValue(new Error('Network Error'));
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().serverRefused).toBe(false);
  });

  it('un 401 de FriRSS (session expirée) n’est pas un refus de FreshRSS', async () => {
    vi.mocked(api.getStreamContents).mockRejectedValue(refused({ error: 'Session expired' }));
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().serverRefused).toBe(false);
  });

  it('une erreur 500 de FreshRSS n’est pas un refus du mot de passe', async () => {
    vi.mocked(api.getStreamContents).mockRejectedValue(Object.assign(new Error('500'), { response: { status: 500, data: '' } }));
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().serverRefused).toBe(false);
  });

  it('retombe au chargement suivant, réussi', async () => {
    vi.mocked(api.getStreamContents).mockRejectedValueOnce(refused());
    await useFeedStore.getState().loadArticles();
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null });
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().serverRefused).toBe(false);
  });

  it('avec une liste hors ligne gardée : elle s’affiche, et le refus se dit quand même', async () => {
    const { listGet } = await import('../lib/offlineStore');
    const { useUiStore } = await import('./uiStore');
    useUiStore.setState({ toasts: [] });
    const article = { id: 'tag:x/1', title: 'Gardé', read: false, starred: false, published: 1, crawled: 1, feedId: feed.id, categories: [] };
    vi.mocked(listGet).mockResolvedValue({ articles: [article], continuation: null, cachedAt: Date.now() } as never);
    useFeedStore.setState({ filter: 'all', serverRefused: false });
    vi.mocked(api.getStreamContents).mockRejectedValue(refused());
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().articles.length).toBeGreaterThan(0);
    expect(useFeedStore.getState().serverRefused).toBe(true);
    await vi.waitFor(() => expect(useUiStore.getState().toasts.map((t) => t.message)).toContain('emptyState.serverRefusedHint'));
    // Un seul message, même si la vue se recharge.
    await useFeedStore.getState().loadArticles();
    await new Promise((r) => setTimeout(r, 10));
    expect(useUiStore.getState().toasts.filter((t) => t.message === 'emptyState.serverRefusedHint')).toHaveLength(1);
  });
});

// Relecture du correctif m3 : le refus d'un serveur restait affiché après le
// passage à un autre, et une autre panne y passait pour un refus.
describe('feedStore — le refus ne survit pas à sa situation', () => {
  const refused = () => Object.assign(new Error('401'), { response: { status: 401, data: 'Unauthorized!' } });

  it('changement de serveur : plus de refus', async () => {
    vi.mocked(api.getStreamContents).mockRejectedValue(refused());
    await useFeedStore.getState().loadArticles();
    expect(useFeedStore.getState().serverRefused).toBe(true);
    vi.mocked(api.getSubscriptionList).mockResolvedValue([] as never);
    vi.mocked(api.getUnreadCounts).mockResolvedValue([] as never);
    useFeedStore.getState().resetAndReload();
    expect(useFeedStore.getState().serverRefused).toBe(false);
  });

  it('relecture silencieuse réussie : plus de refus', async () => {
    useFeedStore.setState({ serverRefused: true, listFailed: true });
    vi.mocked(api.getUnreadCounts).mockResolvedValue([] as never);
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null });
    await useFeedStore.getState().silentRefresh();
    expect(useFeedStore.getState().serverRefused).toBe(false);
  });

  it('une recherche repart sans refus', async () => {
    useFeedStore.setState({ serverRefused: true });
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null });
    vi.mocked(api.fetchStreamPage).mockResolvedValue({ items: [], continuation: null } as never);
    await useFeedStore.getState().search('zzz');
    expect(useFeedStore.getState().serverRefused).toBe(false);
  });
});
