// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act, waitFor, cleanup } from '@testing-library/react';
import { useEffect, useRef } from 'react';

vi.mock('../api/backend', () => ({ getServers: vi.fn() }));
vi.mock('../i18n', () => ({
  default: { t: (k: string, o?: { name?: string }) => (o?.name ? `${k}:${o.name}` : k) },
}));

import { getServers } from '../api/backend';
import {
  useArticleLink, markStartupViewReady, markPrefsApplied, isArticleLinkPending, resetArticleLinkForTests,
} from './useArticleLink';
import { stashArticleLink } from '../lib/articleLink';
import { useFeedStore } from '../stores/feedStore';
import { useAuthStore } from '../stores/authStore';
import { useUiStore } from '../stores/uiStore';
import type { Article, ServerConnection } from '../types';

const LONG = '1765872000123456';
const art = (id: string) => ({ id, read: true }) as unknown as Article;
const feed = (id: string) => ({ type: 'feed', id }) as unknown as ReturnType<typeof useFeedStore.getState>['selectedFeed'];
const srv = (id: number, name?: string) => ({ id, name, url: `https://rss${id}.example` }) as ServerConnection;

type Result = 'opened' | 'notFound' | 'failed' | 'abandoned';
let order: string[];
let openArticleById: ReturnType<typeof vi.fn<(id: string) => Promise<Result>>>;
let resetAndReload: ReturnType<typeof vi.fn<() => void>>;

const realSwitchServer = useAuthStore.getState().switchServer;

function setUrl(search: string) {
  history.replaceState(null, '', '/' + search);
}
const toasts = () => useUiStore.getState().toasts.map((t) => [t.message, t.tone ?? null]);

// Reproduit l'ordre d'App : l'effet de rechargement au changement de serveur
// est déclaré AVANT `useArticleLink()`.
function Harness() {
  const activeServerId = useAuthStore((s) => s.activeServerId);
  const prev = useRef(activeServerId);
  useEffect(() => {
    if (prev.current !== activeServerId) {
      prev.current = activeServerId;
      useFeedStore.getState().resetAndReload();
    }
  }, [activeServerId]);
  useArticleLink();
  return null;
}

function mount() {
  return render(<Harness />);
}

describe("ouvrir FriRSS avec un lien d'article", () => {
  beforeEach(() => {
    resetArticleLinkForTests();
    // Les préférences du compte sont déjà là, sauf dans le test qui les attend.
    markPrefsApplied();
    sessionStorage.clear();
    setUrl('');
    order = [];
    openArticleById = vi.fn(async (id: string) => {
      order.push(`open:${id}@${useAuthStore.getState().activeServerId}`);
      return 'opened' as Result;
    });
    // Comme le vrai : la vue du serveur quitté est vidée.
    resetAndReload = vi.fn(() => {
      order.push('reset');
      useFeedStore.setState({ selectedFeed: null, selectedArticle: null, searchQuery: '' });
    });
    useFeedStore.setState({ selectedArticle: null, selectedFeed: null, searchQuery: '', openArticleById, resetAndReload });
    useAuthStore.setState({
      isAuthenticated: true, activeServerId: '1', servers: [srv(1), srv(2)], switchServer: realSwitchServer,
      sessionEnded: false, backendToken: 'jeton',
    });
    useUiStore.setState({ toasts: [] });
    vi.mocked(getServers).mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("ouvre l'article du lien une fois la vue de départ posée", async () => {
    setUrl('?article=' + LONG);
    mount();
    await act(async () => {});
    expect(openArticleById).not.toHaveBeenCalled();
    act(() => markStartupViewReady());
    await waitFor(() => expect(openArticleById).toHaveBeenCalledWith(LONG));
    expect(toasts()).toEqual([]);
  });

  it('attend aussi les préférences du compte, qui peuvent changer la vue', async () => {
    resetArticleLinkForTests();
    setUrl('?article=' + LONG);
    markStartupViewReady();
    mount();
    await act(async () => {});
    expect(openArticleById).not.toHaveBeenCalled();
    act(() => markPrefsApplied());
    await waitFor(() => expect(openArticleById).toHaveBeenCalledWith(LONG));
  });

  it("garde le lien dans l'adresse tant qu'il est en attente", async () => {
    setUrl('?article=' + LONG);
    let answer!: (r: Result) => void;
    openArticleById.mockImplementation(() => new Promise<Result>((r) => { answer = r; }));
    mount();
    expect(isArticleLinkPending()).toBe(true);
    // La vue de départ change l'article ouvert : l'adresse ne bouge pas.
    act(() => useFeedStore.setState({ selectedArticle: art('1765872000999999') }));
    act(() => useFeedStore.setState({ selectedArticle: null }));
    act(() => markStartupViewReady());
    await waitFor(() => expect(openArticleById).toHaveBeenCalled());
    expect(location.search).toBe('?article=' + LONG);
    // Refusé : l'adresse revient à la vue affichée.
    await act(async () => answer('notFound'));
    expect(isArticleLinkPending()).toBe(false);
    expect(location.pathname + location.search).toBe('/');
  });

  it("une fois l'article ouvert, l'adresse le montre", async () => {
    setUrl('?server=1&article=' + LONG);
    openArticleById.mockImplementation(async () => {
      useFeedStore.setState({ selectedArticle: art(LONG) });
      return 'opened';
    });
    mount();
    act(() => markStartupViewReady());
    await waitFor(() => expect(isArticleLinkPending()).toBe(false));
    expect(location.search).toBe('?server=1&article=' + LONG);
    // Le serveur nommé est déjà l'actif : pas de liste à demander.
    expect(getServers).not.toHaveBeenCalled();
  });

  it("bascule sur le serveur nommé, le dit, puis ouvre après le rechargement", async () => {
    setUrl('?server=2&article=' + LONG);
    vi.mocked(getServers).mockResolvedValue([srv(1), srv(2, 'Travail')]);
    const switchServer = vi.spyOn(useAuthStore.getState(), 'switchServer');
    // La vue de départ avait ouvert un flux : le rechargement le vide, ce n'est pas un geste.
    useFeedStore.setState({ selectedFeed: feed('feed/1') });
    markStartupViewReady();
    mount();
    await waitFor(() => expect(openArticleById).toHaveBeenCalled());
    expect(switchServer).toHaveBeenCalledWith({ id: 2, url: 'https://rss2.example' });
    expect(toasts()).toEqual([['toast.serverOpened:Travail', null]]);
    // `resetAndReload` (qui efface l'article ouvert) passe avant l'ouverture.
    expect(order).toEqual(['reset', `open:${LONG}@2`]);
  });

  it('ne bascule de serveur qu’une fois la vue de départ posée', async () => {
    setUrl('?server=2&article=' + LONG);
    vi.mocked(getServers).mockResolvedValue([srv(1), srv(2)]);
    const switchServer = vi.spyOn(useAuthStore.getState(), 'switchServer');
    mount();
    await act(async () => {});
    expect(getServers).not.toHaveBeenCalled();
    expect(switchServer).not.toHaveBeenCalled();
    act(() => markStartupViewReady());
    await waitFor(() => expect(order).toEqual(['reset', `open:${LONG}@2`]));
    // Sans nom, le message cite l'adresse du serveur.
    expect(toasts()).toEqual([['toast.serverOpened:https://rss2.example', null]]);
  });

  it.each([
    ['ouvre un article', () => useFeedStore.setState({ selectedArticle: art('1765872000999999') })],
    ['ouvre un flux', () => useFeedStore.setState({ selectedFeed: feed('feed/9') })],
    ['tape une recherche', () => useFeedStore.setState({ searchQuery: 'climat' })],
  ])('cède la place au lecteur qui %s avant les préférences', async (_, gesture) => {
    resetArticleLinkForTests();
    setUrl('?article=' + LONG);
    markStartupViewReady();
    mount();
    await act(async () => {});
    act(gesture);
    await waitFor(() => expect(isArticleLinkPending()).toBe(false));
    act(() => markPrefsApplied());
    await act(async () => {});
    expect(openArticleById).not.toHaveBeenCalled();
    expect(toasts()).toEqual([]);
  });

  it('cède la place au lecteur pendant la liste des serveurs, sans basculer', async () => {
    setUrl('?server=2&article=' + LONG);
    let answer!: (s: ServerConnection[]) => void;
    vi.mocked(getServers).mockImplementation(() => new Promise((r) => { answer = r; }));
    const switchServer = vi.spyOn(useAuthStore.getState(), 'switchServer');
    markStartupViewReady();
    mount();
    await waitFor(() => expect(getServers).toHaveBeenCalled());
    act(() => useFeedStore.setState({ selectedArticle: art('1765872000999999') }));
    await act(async () => answer([srv(1), srv(2)]));
    expect(switchServer).not.toHaveBeenCalled();
    expect(openArticleById).not.toHaveBeenCalled();
    expect(toasts()).toEqual([]);
    expect(isArticleLinkPending()).toBe(false);
  });

  it('le recalage des préférences (accueil, aléatoire) ne compte pas comme un geste', async () => {
    resetArticleLinkForTests();
    setUrl('?article=' + LONG);
    useFeedStore.setState({ selectedFeed: feed('feed/1') });
    markStartupViewReady();
    mount();
    await act(async () => {});
    // Ce que font `selectView(null, 'unread')` et `syncRandomView` sur ces champs.
    act(() => useFeedStore.setState({ selectedFeed: null, selectedArticle: null, filter: 'unread' }));
    act(() => useFeedStore.setState({ randomView: true }));
    act(() => markPrefsApplied());
    await waitFor(() => expect(openArticleById).toHaveBeenCalledWith(LONG));
  });

  it("à la déconnexion, l'adresse oublie l'article", async () => {
    mount();
    act(() => useFeedStore.setState({ selectedArticle: art(LONG) }));
    expect(location.search).toBe('?server=1&article=' + LONG);
    act(() => useAuthStore.setState({ isAuthenticated: false }));
    expect(location.pathname + location.search).toBe('/');
  });

  it('un lien en attente à la déconnexion est abandonné sans un mot', async () => {
    setUrl('?article=' + LONG);
    mount();
    expect(isArticleLinkPending()).toBe(true);
    act(() => useAuthStore.setState({ isAuthenticated: false }));
    expect(location.pathname + location.search).toBe('/');
    act(() => markStartupViewReady());
    await act(async () => {});
    expect(openArticleById).not.toHaveBeenCalled();
    expect(toasts()).toEqual([]);
    expect(isArticleLinkPending()).toBe(false);
  });

  it("session expirée : le lien reste dans l'adresse et s'ouvre après la reconnexion", async () => {
    setUrl('?article=' + LONG);
    mount();
    expect(isArticleLinkPending()).toBe(true);
    // Premier 401 : `logoutBackend('session_ended')`.
    act(() => useAuthStore.setState({ isAuthenticated: false, sessionEnded: true, backendToken: null }));
    expect(location.search).toBe('?article=' + LONG);
    // La lecture des préférences, refusée, se termine quand même (`finally`).
    act(() => markPrefsApplied());
    await act(async () => {});
    expect(isArticleLinkPending()).toBe(false);
    expect(toasts()).toEqual([]);
    // Reconnecté : le lien attend de nouveau la vue de départ et les préférences.
    act(() => useAuthStore.setState({ isAuthenticated: true, sessionEnded: false, backendToken: 'neuf' }));
    expect(isArticleLinkPending()).toBe(true);
    act(() => markStartupViewReady());
    await act(async () => {});
    expect(openArticleById).not.toHaveBeenCalled();
    act(() => markPrefsApplied());
    await waitFor(() => expect(openArticleById).toHaveBeenCalledWith(LONG));
    expect(openArticleById).toHaveBeenCalledTimes(1);
    expect(toasts()).toEqual([]);
  });

  it("session expirée : un lien gardé (connexion externe) revient dans l'adresse", async () => {
    stashArticleLink('?article=' + LONG);
    mount();
    expect(isArticleLinkPending()).toBe(true);
    expect(location.search).toBe('');
    act(() => useAuthStore.setState({ isAuthenticated: false, sessionEnded: true, backendToken: null }));
    expect(location.search).toBe('?article=' + LONG);
  });

  it("une erreur imprévue dit « impossible » et règle le lien", async () => {
    setUrl('?article=' + LONG);
    openArticleById.mockRejectedValue(new Error('imprévu'));
    markStartupViewReady();
    mount();
    await waitFor(() => expect(toasts()).toEqual([['toast.articleOpenFailed', 'error']]));
    expect(isArticleLinkPending()).toBe(false);
  });

  it('dit « introuvable » pour un serveur inconnu, sans basculer', async () => {
    setUrl('?server=7&article=' + LONG);
    vi.mocked(getServers).mockResolvedValue([srv(1), srv(2)]);
    const switchServer = vi.spyOn(useAuthStore.getState(), 'switchServer');
    markStartupViewReady();
    mount();
    await waitFor(() => expect(toasts()).toEqual([['toast.articleNotFound', 'error']]));
    expect(switchServer).not.toHaveBeenCalled();
    expect(openArticleById).not.toHaveBeenCalled();
    expect(isArticleLinkPending()).toBe(false);
  });

  it("dit « impossible » si la liste des serveurs ne vient pas", async () => {
    setUrl('?server=2&article=' + LONG);
    vi.mocked(getServers).mockRejectedValue(new Error('réseau'));
    markStartupViewReady();
    mount();
    await waitFor(() => expect(toasts()).toEqual([['toast.articleOpenFailed', 'error']]));
    expect(openArticleById).not.toHaveBeenCalled();
  });

  it('dit « introuvable » pour un lien invalide', async () => {
    setUrl('?article=zz');
    mount();
    await waitFor(() => expect(toasts()).toEqual([['toast.articleNotFound', 'error']]));
    expect(openArticleById).not.toHaveBeenCalled();
    // Refusé : l'adresse ne garde pas le lien.
    await waitFor(() => expect(location.pathname + location.search).toBe('/'));
  });

  it.each([
    ['notFound', 'toast.articleNotFound'],
    ['failed', 'toast.articleOpenFailed'],
  ] as const)('traduit la réponse %s en message', async (result, message) => {
    setUrl('?article=' + LONG);
    openArticleById.mockResolvedValue(result);
    markStartupViewReady();
    mount();
    await waitFor(() => expect(toasts()).toEqual([[message, 'error']]));
  });

  it('ne dit rien quand le lien est abandonné', async () => {
    setUrl('?article=' + LONG);
    openArticleById.mockResolvedValue('abandoned');
    markStartupViewReady();
    mount();
    await waitFor(() => expect(isArticleLinkPending()).toBe(false));
    expect(openArticleById).toHaveBeenCalled();
    expect(toasts()).toEqual([]);
  });

  it('reprend une fois le lien gardé avant une connexion externe', async () => {
    stashArticleLink('?article=5');
    markStartupViewReady();
    const first = mount();
    await waitFor(() => expect(openArticleById).toHaveBeenCalledWith('5'));
    expect(sessionStorage.getItem('frirss_pendingArticleLink')).toBeNull();
    first.unmount();
    mount();
    await act(async () => {});
    expect(openArticleById).toHaveBeenCalledTimes(1);
  });

  it("attend la connexion pour lire le lien", async () => {
    useAuthStore.setState({ isAuthenticated: false });
    setUrl('?article=' + LONG);
    markStartupViewReady();
    mount();
    await act(async () => {});
    expect(openArticleById).not.toHaveBeenCalled();
    act(() => useAuthStore.setState({ isAuthenticated: true }));
    await waitFor(() => expect(openArticleById).toHaveBeenCalledWith(LONG));
  });

  it('ne fait rien sans lien', async () => {
    markStartupViewReady();
    mount();
    await act(async () => {});
    expect(isArticleLinkPending()).toBe(false);
    expect(getServers).not.toHaveBeenCalled();
    expect(openArticleById).not.toHaveBeenCalled();
    expect(toasts()).toEqual([]);
  });
});
