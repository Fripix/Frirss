// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, render, act, cleanup } from '@testing-library/react';
import { useArticleLink, resetArticleLinkForTests } from './useArticleLink';
import { useAndroidBack, resetBackLayers } from './useAndroidBack';
import { useFeedStore } from '../stores/feedStore';
import { useAuthStore } from '../stores/authStore';
import type { Article } from '../types';

const LONG = '1765872000123456';
const art = (id: string) => ({ id }) as unknown as Article;
const srv = (id: number) => ({ id }) as unknown as ReturnType<typeof useAuthStore.getState>['servers'][number];

// L'adresse recopie l'article ouvert, sans jamais empiler d'entrée d'historique.
describe("l'adresse suit l'article ouvert", () => {
  beforeEach(() => {
    history.replaceState({ frirssDepth: 2 }, '', '/');
    useFeedStore.setState({ selectedArticle: null });
    useAuthStore.setState({ isAuthenticated: true, activeServerId: 1, servers: [srv(1)] });
  });
  afterEach(() => vi.restoreAllMocks());

  it("écrit l'article ouvert dans l'adresse, en gardant l'état de l'entrée", () => {
    renderHook(() => useArticleLink());
    act(() => useFeedStore.setState({ selectedArticle: art(LONG) }));
    expect(location.search).toBe('?article=1765872000123456');
    expect(history.state).toEqual({ frirssDepth: 2 });
  });

  it('ajoute le serveur quand le compte en a plusieurs', () => {
    useAuthStore.setState({ activeServerId: 2, servers: [srv(1), srv(2)] });
    renderHook(() => useArticleLink());
    act(() => useFeedStore.setState({ selectedArticle: art(LONG) }));
    expect(location.search).toBe('?server=2&article=1765872000123456');
  });

  it("revient à / quand l'article se ferme", () => {
    renderHook(() => useArticleLink());
    act(() => useFeedStore.setState({ selectedArticle: art(LONG) }));
    act(() => useFeedStore.setState({ selectedArticle: null }));
    expect(location.pathname + location.search).toBe('/');
    expect(history.state).toEqual({ frirssDepth: 2 });
  });

  it("n'écrit rien quand l'adresse est déjà la bonne", () => {
    history.replaceState({ frirssDepth: 2 }, '', '/?article=' + LONG);
    useFeedStore.setState({ selectedArticle: art(LONG) });
    const spy = vi.spyOn(history, 'replaceState');
    renderHook(() => useArticleLink());
    expect(spy).not.toHaveBeenCalled();
  });

  it("ne fait rien hors connexion", () => {
    useAuthStore.setState({ isAuthenticated: false });
    useFeedStore.setState({ selectedArticle: art(LONG) });
    renderHook(() => useArticleLink());
    expect(location.search).toBe('');
  });
});

// Android : l'article ouvert a sa propre entrée d'historique (geste « retour »).
// Fermé dans l'app (bouton, glissé, Échap), `history.go(-1)` ramène sur
// l'entrée de la liste, que l'adresse avait réécrite à l'ouverture.
describe("l'adresse après une fermeture dans l'app, sur Android", () => {
  beforeEach(() => {
    resetArticleLinkForTests();
    resetBackLayers();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14) Chrome');
    history.replaceState({ frirssDepth: 2 }, '', '/');
    useFeedStore.setState({ selectedArticle: null });
    useAuthStore.setState({ isAuthenticated: true, activeServerId: 1, servers: [srv(1)] });
  });
  afterEach(() => {
    cleanup();
    resetBackLayers();
    vi.restoreAllMocks();
  });

  // Comme App : `useAndroidBack` avant `useArticleLink`.
  function Phone() {
    const open = useFeedStore((s) => s.selectedArticle !== null);
    useAndroidBack(
      { article: open, drawer: false, prefs: false },
      { article: () => useFeedStore.setState({ selectedArticle: null }), drawer: () => {}, prefs: () => {} },
    );
    useArticleLink();
    return null;
  }
  const settle = () => new Promise((r) => setTimeout(r, 30));

  it("revient à / et garde la profondeur de l'entrée", async () => {
    render(<Phone />);
    await act(async () => { useFeedStore.setState({ selectedArticle: art(LONG) }); await settle(); });
    expect(location.search).toBe('?article=' + LONG);
    expect(history.state).toEqual({ frirssDepth: 3 });
    // Fermé dans l'app : la couche reprend son entrée (`history.go(-1)`).
    await act(async () => { useFeedStore.setState({ selectedArticle: null }); await settle(); await settle(); });
    expect(history.state).toEqual({ frirssDepth: 2 });
    expect(location.search).toBe('');
  });
});
