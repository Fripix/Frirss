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
      { search: false, article: open, focus: false, drawer: false, prefs: false },
      { search: () => {}, article: () => useFeedStore.setState({ selectedArticle: null }), focus: () => {}, drawer: () => {}, prefs: () => {} },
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

// Safari refuse plus de 100 `history.replaceState` en 10 s (`SecurityError`) :
// tenir ↓ dans des articles lus faisait tomber l'app sur l'écran d'erreur.
describe("l'adresse quand les articles défilent vite (Safari)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetArticleLinkForTests();
    history.replaceState({ frirssDepth: 2 }, '', '/');
    useFeedStore.setState({ selectedArticle: null });
    useAuthStore.setState({ isAuthenticated: true, activeServerId: 1, servers: [srv(1)], sessionEnded: false });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const id = (i: number) => String(1765872000000000 + i);
  const hold = (from: number, to: number) => {
    for (let i = from; i <= to; i++) {
      act(() => { useFeedStore.setState({ selectedArticle: art(id(i)) }); });
      act(() => { vi.advanceTimersByTime(30); });
    }
  };

  it("300 articles d'affilée : une poignée d'écritures, et l'adresse finit sur le dernier", () => {
    const spy = vi.spyOn(history, 'replaceState');
    renderHook(() => useArticleLink());
    hold(1, 300);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(spy.mock.calls.length).toBeLessThanOrEqual(10);
    expect(location.search).toBe('?article=' + id(300));
    expect(history.state).toEqual({ frirssDepth: 2 });
  });

  it("une écriture refusée par Safari ne fait pas tomber l'app, et l'adresse se rattrape", () => {
    const real = history.replaceState.bind(history);
    let refuse = true;
    vi.spyOn(history, 'replaceState').mockImplementation((...args: Parameters<History['replaceState']>) => {
      if (refuse) throw new DOMException('Attempt to use history.replaceState() more than 100 times per 10 seconds', 'SecurityError');
      return real(...args);
    });
    renderHook(() => useArticleLink());
    expect(() => act(() => { useFeedStore.setState({ selectedArticle: art(id(1)) }); })).not.toThrow();
    expect(() => hold(2, 40)).not.toThrow();
    refuse = false;
    act(() => { vi.advanceTimersByTime(15_000); });
    expect(location.search).toBe('?article=' + id(40));
  });

  it("refermer l'article au bout d'une rafale ramène l'adresse à /", () => {
    renderHook(() => useArticleLink());
    hold(1, 50);
    act(() => { useFeedStore.setState({ selectedArticle: null }); });
    act(() => { vi.advanceTimersByTime(2000); });
    expect(location.pathname + location.search).toBe('/');
  });

  it('avec deux serveurs, le serveur reste dans l’adresse après la rafale', () => {
    useAuthStore.setState({ activeServerId: 2, servers: [srv(1), srv(2)] });
    renderHook(() => useArticleLink());
    hold(1, 50);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(location.search).toBe('?server=2&article=' + id(50));
  });

  it("une déconnexion pendant la rafale : l'article n'est pas réécrit ensuite", () => {
    renderHook(() => useArticleLink());
    hold(1, 50);
    act(() => { useAuthStore.setState({ isAuthenticated: false }); });
    act(() => { vi.advanceTimersByTime(5000); });
    expect(location.pathname + location.search).toBe('/');
  });

  it("la page quittée pendant l'attente garde le dernier article (rechargement)", () => {
    renderHook(() => useArticleLink());
    hold(1, 50);
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(location.search).toBe('?article=' + id(50));
  });
});

// Instance en SSO seul : `?local=1` est l'accès de secours au formulaire local.
// L'adresse le garde, pour que l'écran de connexion le repropose à l'expiration.
describe("l'accès de secours ?local=1 reste dans l'adresse", () => {
  beforeEach(() => {
    resetArticleLinkForTests();
    history.replaceState({ frirssDepth: 2 }, '', '/?local=1');
    useFeedStore.setState({ selectedArticle: null });
    useAuthStore.setState({ isAuthenticated: true, activeServerId: 1, servers: [srv(1)], sessionEnded: false });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('reste après la connexion, sans article ouvert', () => {
    renderHook(() => useArticleLink());
    expect(location.search).toBe('?local=1');
  });

  it("accompagne l'article ouvert, puis reste quand il se ferme", () => {
    renderHook(() => useArticleLink());
    act(() => useFeedStore.setState({ selectedArticle: art(LONG) }));
    expect(location.search).toBe('?article=' + LONG + '&local=1');
    act(() => useFeedStore.setState({ selectedArticle: null }));
    expect(location.search).toBe('?local=1');
  });

  it('avec deux serveurs aussi', () => {
    useAuthStore.setState({ activeServerId: 2, servers: [srv(1), srv(2)] });
    renderHook(() => useArticleLink());
    act(() => useFeedStore.setState({ selectedArticle: art(LONG) }));
    expect(location.search).toBe('?server=2&article=' + LONG + '&local=1');
  });

  it("reste à la déconnexion voulue, qui oublie l'article", () => {
    renderHook(() => useArticleLink());
    act(() => useFeedStore.setState({ selectedArticle: art(LONG) }));
    act(() => useAuthStore.setState({ isAuthenticated: false, sessionEnded: false }));
    expect(location.pathname + location.search).toBe('/?local=1');
  });

  it("reste à l'expiration de la session, avec l'article", () => {
    renderHook(() => useArticleLink());
    act(() => useFeedStore.setState({ selectedArticle: art(LONG) }));
    act(() => useAuthStore.setState({ isAuthenticated: false, sessionEnded: true }));
    expect(new URLSearchParams(location.search).has('local')).toBe(true);
  });

  it("sans accès de secours, rien d'autre n'est gardé", () => {
    history.replaceState({ frirssDepth: 2 }, '', '/?utm_source=x');
    renderHook(() => useArticleLink());
    act(() => useFeedStore.setState({ selectedArticle: art(LONG) }));
    expect(location.search).toBe('?article=' + LONG);
  });
});
