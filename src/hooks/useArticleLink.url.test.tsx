// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useArticleLink } from './useArticleLink';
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
