// @vitest-environment jsdom
//
// Ouverte après un changement de tri ou d'ordre fait sur un autre appareil, la
// liste restait en squelette (ou dans l'ancien ordre) : la lecture des
// préférences au démarrage les appliquait sans recharger la liste, et la
// lecture partie avec l'ancien réglage était jugée périmée, sans que personne
// ne relève ses drapeaux.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Subscription } from '../types';

vi.mock('../api/backend', () => ({
  getPreferences: vi.fn(), savePreferences: vi.fn(async () => {}),
  startActualize: vi.fn(), getActualizeStatus: vi.fn(),
}));
vi.mock('../api/feeds', () => ({
  newestItemId: vi.fn(() => new Promise(() => {})), // jamais de réponse : sa minuterie déborderait sur l'essai suivant
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []), getStreamContents: vi.fn(),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}),
  markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}), markAllAsRead: vi.fn(async () => {}),
  fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(async () => []), setArticleLabel: vi.fn(), renameTag: vi.fn(), deleteTag: vi.fn(),
  clearWriteToken: vi.fn(), getStreamItemCount: vi.fn(async () => 0),
}));
vi.mock('./offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}), listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  countsGet: vi.fn(async () => undefined), countsPut: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}), clearOfflineViews: vi.fn(async () => {}),
}));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { getPreferences } from '../api/backend';
import * as api from '../api/feeds';
import { hydratePrefs, stopSync } from './prefsSync';
import { useUiStore } from '../stores/uiStore';
import { useFeedStore } from '../stores/feedStore';
import { useAuthStore } from '../stores/authStore';

const b64url = (v: string) => btoa(v).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function signIn(userId: number): void {
  const token = `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ userId, jti: `j${userId}` }))}.sig`;
  localStorage.setItem('frirss_backendToken', token);
  useAuthStore.setState({ backendToken: token, backendUser: null });
}

let feedNo = 500;
const nextFeed = () => ({ id: `feed/${++feedNo}`, title: `F${feedNo}` } as Subscription);
const item = (feed: Subscription, n: number) =>
  ({ id: `tag:google.com,2005:reader/item/${n.toString(16).padStart(16, '0')}`, title: `T${n}`, published: n, origin: { streamId: feed.id }, categories: [] });

/** Les lectures en direct de la liste, chacune avec l'ordre demandé, à servir à la main. */
type Pending = { order: string; resolve: (page: unknown) => void };
let live: Pending[] = [];
const pageFor = (feed: Subscription, order: string) => ({
  items: order === 'oldest' ? [item(feed, 1), item(feed, 2)] : [item(feed, 2), item(feed, 1)],
  continuation: null,
});
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };
const shown = () => useFeedStore.getState().articles.map((a) => a.title);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  live = [];
  signIn(1);
  vi.mocked(api.getStreamContents).mockImplementation(((_id: string, _n: number, _c: unknown, _x: unknown, opts?: { cacheOnly?: boolean; order?: string }) => {
    // Pas de cache serveur : seule la lecture en direct peint la liste.
    if (opts?.cacheOnly) return Promise.reject(new Error('no cache'));
    return new Promise((resolve) => live.push({ order: opts?.order ?? 'newest', resolve }));
  }) as never);
  useUiStore.setState({ articleOrder: 'newest', articleSort: 'received', feedSettings: {} });
  useFeedStore.setState({
    selectedFeed: null, filter: 'all', articles: [], continuation: null, searchQuery: '', selectedArticle: null,
    randomView: false, loading: false, revalidating: false, newInView: 0,
  });
});
afterEach(() => stopSync());

/** La vue de démarrage est choisie : sa lecture part avec le réglage du localStorage. */
function openView(feed: Subscription): void {
  useFeedStore.setState({ selectedFeed: feed, filter: 'all' });
  void useFeedStore.getState().loadArticles();
}
const serverSays = (prefs: Record<string, unknown>) => vi.mocked(getPreferences).mockResolvedValue(prefs as never);

describe('démarrage : réglages d’un autre appareil appliqués pendant la lecture de la liste', () => {
  it('ordre changé pendant que la liste est en route : elle est relue dans le nouvel ordre, sans rester en squelette', async () => {
    const feed = nextFeed();
    openView(feed);
    serverSays({ articleOrder: 'oldest', articleSort: 'received' });
    await hydratePrefs();
    live[0].resolve(pageFor(feed, 'newest'));
    await flush();
    expect(live.map((l) => l.order)).toEqual(['newest', 'oldest']);
    live[1].resolve(pageFor(feed, 'oldest'));
    await flush();
    expect(useFeedStore.getState().loading).toBe(false);
    expect(useFeedStore.getState().revalidating).toBe(false);
    expect(shown()).toEqual(['T1', 'T2']);
  });

  it('liste déjà affichée dans l’ancien ordre : elle est relue dans le nouveau', async () => {
    const feed = nextFeed();
    openView(feed);
    live[0].resolve(pageFor(feed, 'newest'));
    await flush();
    expect(shown()).toEqual(['T2', 'T1']);
    serverSays({ articleOrder: 'oldest', articleSort: 'received' });
    await hydratePrefs();
    await flush();
    live[1].resolve(pageFor(feed, 'oldest'));
    await flush();
    expect(shown()).toEqual(['T1', 'T2']);
  });

  // Le compte précédent de ce navigateur lisait du plus ancien au plus récent.
  it('compte neuf après un autre : la liste ouverte dans l’ordre du précédent est relue dans l’ordre d’usine', async () => {
    const feed = nextFeed();
    localStorage.setItem('frirss_prefsLastAccount', '9');
    useUiStore.setState({ articleOrder: 'oldest' });
    openView(feed);
    live[0].resolve(pageFor(feed, 'oldest'));
    await flush();
    serverSays({});
    await hydratePrefs();
    await flush();
    live[1].resolve(pageFor(feed, 'newest'));
    await flush();
    expect(live.map((l) => l.order)).toEqual(['oldest', 'newest']);
    expect(shown()).toEqual(['T2', 'T1']);
  });

  it('critère de tri changé : la liste repart comme depuis les Préférences, avec le nouveau critère', async () => {
    const feed = nextFeed();
    openView(feed);
    live[0].resolve(pageFor(feed, 'newest'));
    await flush();
    const reloadForSort = vi.spyOn(useFeedStore.getState(), 'reloadForSort');
    serverSays({ articleOrder: 'newest', articleSort: 'published' });
    await hydratePrefs();
    await flush();
    expect(reloadForSort).toHaveBeenCalledTimes(1);
    expect(live.map((l) => l.order)).toEqual(['newest', 'published']);
    reloadForSort.mockRestore();
  });

  it('réglages identiques : aucune lecture de plus', async () => {
    const feed = nextFeed();
    openView(feed);
    serverSays({ articleOrder: 'newest', articleSort: 'received' });
    await hydratePrefs();
    live[0].resolve(pageFor(feed, 'newest'));
    await flush();
    expect(live).toHaveLength(1);
    expect(useFeedStore.getState().loading).toBe(false);
  });

  it('réglages arrivés avant le choix de la vue : rien n’est chargé pour rien, la vue part dans le nouvel ordre', async () => {
    serverSays({ articleOrder: 'oldest', articleSort: 'received' });
    await hydratePrefs();
    await flush();
    expect(live).toHaveLength(0);
    openView(nextFeed());
    expect(live.map((l) => l.order)).toEqual(['oldest']);
  });

  it('un tirage affiché n’est pas rechargé', async () => {
    const feed = nextFeed();
    useFeedStore.setState({ selectedFeed: feed, randomView: true, articles: [{ id: 'r1', title: 'R' }] as never });
    const loadArticles = vi.spyOn(useFeedStore.getState(), 'loadArticles');
    serverSays({ articleOrder: 'oldest', articleSort: 'received' });
    await hydratePrefs();
    await flush();
    expect(loadArticles).not.toHaveBeenCalled();
    expect(live).toHaveLength(0);
    loadArticles.mockRestore();
  });

  it('un ordre changé ici pendant la lecture des préférences l’emporte, sans relecture de plus', async () => {
    const feed = nextFeed();
    openView(feed);
    live[0].resolve(pageFor(feed, 'newest'));
    await flush();
    let answer!: (p: unknown) => void;
    vi.mocked(getPreferences).mockImplementation(() => new Promise((r) => { answer = r; }) as never);
    const reading = hydratePrefs();
    // L'utilisateur change l'ordre ici (les Préférences rechargent elles-mêmes).
    useUiStore.getState().setArticleOrder('oldest');
    void useFeedStore.getState().loadArticles();
    answer({ articleOrder: 'newest', articleSort: 'received' });
    await reading;
    await flush();
    expect(useUiStore.getState().articleOrder).toBe('oldest');
    expect(live.map((l) => l.order)).toEqual(['newest', 'oldest']);
  });

  it('un flux à l’ordre propre ne se recharge pas quand seul l’ordre global change', async () => {
    const feed = nextFeed();
    useUiStore.setState({ feedSettings: { [feed.id]: { order: 'oldest' } } });
    openView(feed);
    expect(live.map((l) => l.order)).toEqual(['oldest']);
    serverSays({ articleOrder: 'oldest', articleSort: 'received', feedSettings: useUiStore.getState().feedSettings });
    await hydratePrefs();
    live[0].resolve(pageFor(feed, 'oldest'));
    await flush();
    expect(live).toHaveLength(1);
    expect(shown()).toEqual(['T1', 'T2']);
  });
});
