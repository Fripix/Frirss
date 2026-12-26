// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { useServerReload } from './useServerReload';
import { loadLastView, saveLastView } from '../lib/lastView';
import { startupAction } from '../lib/startupView';
import { useFeedStore } from '../stores/feedStore';
import { useAuthStore } from '../stores/authStore';
import type { Subscription } from '../types';

/*
 * Après une bascule de serveur, l'app montre l'accueil ; un rechargement
 * rouvrait pourtant le dernier flux lu sur ce serveur, parfois filtré avec un
 * réglage éteint depuis. La vue n'était notée que si le flux ou le filtre
 * changeait : d'un accueil à l'autre, rien ne changeait.
 */
const LOT_A = { id: 'feed/7', title: 'Lot A' } as Subscription;
const HOME = { feed: null, filter: 'all' };
const realReset = useFeedStore.getState().resetAndReload;
let reset: ReturnType<typeof vi.fn<() => void>>;
let resetTo: 'all' | 'unread';

function Shell() {
  useServerReload();
  return null;
}
const switchTo = (id: number | null) => act(() => useAuthStore.setState({ activeServerId: id }));
const show = (feed: Subscription | null, filter: 'all' | 'unread' = 'all') => act(() => useFeedStore.setState({ selectedFeed: feed, filter }));

beforeEach(() => {
  localStorage.clear();
  resetTo = 'all';
  // Comme le vrai : l'accueil du nouveau serveur, filtré selon la préférence.
  reset = vi.fn(() => useFeedStore.setState({ selectedFeed: null, selectedArticle: null, filter: resetTo }));
  useFeedStore.setState({ selectedFeed: null, selectedArticle: null, filter: 'all', resetAndReload: reset });
  useAuthStore.setState({ isAuthenticated: true, activeServerId: 1 });
});
afterEach(() => {
  cleanup();
  useFeedStore.setState({ resetAndReload: realReset });
  useAuthStore.setState({ isAuthenticated: false, activeServerId: null });
});

describe('la vue retenue après une bascule de serveur', () => {
  it("d'un accueil à l'autre : c'est l'accueil qui se rouvre, pas l'ancien flux", () => {
    saveLastView(2, { feed: LOT_A, filter: 'all' });
    render(<Shell />);
    switchTo(2);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(loadLastView(2)).toEqual(HOME);
  });

  it("avec le filtre affiché, pas celui d'autrefois", () => {
    saveLastView(2, { feed: LOT_A, filter: 'unread' });
    render(<Shell />);
    switchTo(2);
    expect(loadLastView(2)?.filter).toBe('all');
    resetTo = 'unread';
    switchTo(1);
    expect(loadLastView(1)).toEqual({ feed: null, filter: 'unread' });
  });

  it("la vue du serveur quitté n'est pas touchée", () => {
    render(<Shell />);
    show(LOT_A);
    switchTo(2);
    expect(loadLastView(1)).toEqual({ feed: LOT_A, filter: 'all' });
    expect(loadLastView(2)).toEqual(HOME);
  });

  it('bascules rapides 1 → 2 → 3 : chacun garde la sienne', () => {
    saveLastView(3, { feed: LOT_A, filter: 'all' });
    render(<Shell />);
    show(LOT_A);
    switchTo(2);
    switchTo(3);
    expect(loadLastView(1)?.feed).toEqual(LOT_A);
    expect(loadLastView(2)).toEqual(HOME);
    expect(loadLastView(3)).toEqual(HOME);
  });

  it('aller-retour dans le même rendu : rien ne se recharge, rien ne change', () => {
    saveLastView(1, { feed: LOT_A, filter: 'all' });
    render(<Shell />);
    act(() => { useAuthStore.setState({ activeServerId: 2 }); useAuthStore.setState({ activeServerId: 1 }); });
    expect(reset).not.toHaveBeenCalled();
    expect(loadLastView(1)?.feed).toEqual(LOT_A);
  });

  it('un flux ouvert après la bascule reste retenu, comme avant', () => {
    render(<Shell />);
    switchTo(2);
    show(LOT_A, 'unread');
    expect(loadLastView(2)).toEqual({ feed: LOT_A, filter: 'unread' });
  });

  it("« Vue au démarrage » : la dernière vue reste notée, et le réglage décide seul de l'ouverture", () => {
    saveLastView(2, { feed: LOT_A, filter: 'all' });
    render(<Shell />);
    switchTo(2);
    expect(startupAction('unread', loadLastView(2))).toEqual({ kind: 'home-unread' });
    expect(startupAction('last', loadLastView(2))).toEqual({ kind: 'restore', view: HOME });
  });

  // À la connexion, le serveur passe de « aucun » au premier : la vue quittée
  // avant la déconnexion doit se rouvrir.
  it('se connecter n’efface pas la dernière vue', () => {
    saveLastView(1, { feed: LOT_A, filter: 'all' });
    useAuthStore.setState({ isAuthenticated: false, activeServerId: null });
    render(<Shell />);
    act(() => useAuthStore.setState({ isAuthenticated: true, activeServerId: 1 }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(loadLastView(1)?.feed).toEqual(LOT_A);
  });

  it("bascule demandée par un lien d'article : l'accueil est noté, l'article ouvert ensuite n'en fait pas partie", () => {
    saveLastView(2, { feed: LOT_A, filter: 'all' });
    render(<Shell />);
    switchTo(2);
    act(() => useFeedStore.setState({ selectedArticle: { id: 'a1' } as never }));
    expect(loadLastView(2)).toEqual(HOME);
  });

  it("serveur supprimé (plus aucun actif) : rien n'est noté sous un serveur sans nom", () => {
    render(<Shell />);
    switchTo(null);
    expect(loadLastView(null)).toBeNull();
  });
});
