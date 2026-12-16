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
    resetAndReload = vi.fn(() => {
      order.push('reset');
    });
    useFeedStore.setState({ selectedArticle: null, openArticleById, resetAndReload });
    useAuthStore.setState({
      isAuthenticated: true, activeServerId: '1', servers: [srv(1), srv(2)], switchServer: realSwitchServer,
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
    markStartupViewReady();
    mount();
    await waitFor(() => expect(openArticleById).toHaveBeenCalled());
    expect(switchServer).toHaveBeenCalledWith({ id: 2, url: 'https://rss2.example' });
    expect(toasts()).toEqual([['toast.serverOpened:Travail', null]]);
    // `resetAndReload` (qui efface l'article ouvert) passe avant l'ouverture.
    expect(order).toEqual(['reset', `open:${LONG}@2`]);
  });

  it("après une bascule, attend encore la vue de départ si elle n'est pas posée", async () => {
    setUrl('?server=2&article=' + LONG);
    vi.mocked(getServers).mockResolvedValue([srv(1), srv(2)]);
    mount();
    await waitFor(() => expect(resetAndReload).toHaveBeenCalled());
    await act(async () => {});
    expect(openArticleById).not.toHaveBeenCalled();
    // Sans nom, le message cite l'adresse du serveur.
    expect(toasts()).toEqual([['toast.serverOpened:https://rss2.example', null]]);
    act(() => markStartupViewReady());
    await waitFor(() => expect(order).toEqual(['reset', `open:${LONG}@2`]));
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
