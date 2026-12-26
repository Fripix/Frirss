// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';

vi.mock('../api/backend', () => ({ getServers: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { getServers } from '../api/backend';
import { useArticleLink, markPrefsApplied, markStartupViewReady, resetArticleLinkForTests } from './useArticleLink';
import { stashArticleLink } from '../lib/articleLink';
import { resetBackLayers, useAndroidBack, useBackLayer } from './useAndroidBack';
import { useFeedStore } from '../stores/feedStore';
import { useAuthStore } from '../stores/authStore';
import { useUiStore } from '../stores/uiStore';
import type { Article, ServerConnection } from '../types';

/*
 * Page reconstruite avec un article ouvert (téléphone passé en sombre, taille
 * d'affichage changée, bouton « Actualiser », mise à jour de FriRSS). L'app
 * poussait une entrée de plus au démarrage, sans geste du lecteur : Chrome la
 * saute, et un seul Retour quittait l'app ; sans saut, chaque rechargement
 * ajoutait un Retour sans effet. L'historique de jsdom sert ici de vrai :
 * un « rechargement » remet l'app à zéro et garde les entrées.
 */
const ID = '1765872000123456';
const OTHER = '1765872000999999';
const art = (id: string) => ({ id, read: true }) as unknown as Article;
const srv = (id: number) => ({ id, name: `S${id}`, url: `https://rss${id}.example` }) as ServerConnection;
const ANDROID = 'Mozilla/5.0 (Linux; Android 17; Pixel) AppleWebKit/537.36 Chrome/145.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';

let ua = ANDROID;
let ui: { setPrefs: (v: boolean) => void; setDrawer: (v: boolean) => void; setSheet: (v: boolean) => void };
let answer: ((r: 'opened' | 'notFound' | 'failed') => void) | null = null;

// L'ordre d'App : le retour d'Android, le rechargement au changement de
// serveur, puis l'adresse.
function Shell() {
  const open = useFeedStore((s) => s.selectedArticle !== null);
  const focus = useUiStore((s) => s.readingFocus);
  const [prefs, setPrefs] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [sheet, setSheet] = useState(false);
  ui = { setPrefs, setDrawer, setSheet };
  useAndroidBack({ article: open, focus, drawer, prefs }, {
    article: () => useFeedStore.setState({ selectedArticle: null }),
    focus: () => useUiStore.setState({ readingFocus: false }),
    drawer: () => setDrawer(false),
    prefs: () => setPrefs(false),
  });
  useBackLayer(sheet, () => setSheet(false));
  const server = useAuthStore((s) => s.activeServerId);
  const prev = useRef(server);
  useEffect(() => {
    if (prev.current !== server) { prev.current = server; useFeedStore.setState({ selectedArticle: null, selectedFeed: null }); }
  }, [server]);
  useArticleLink();
  return <output>{JSON.stringify({ prefs, drawer, sheet })}</output>;
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 25)); });
const opened = () => useFeedStore.getState().selectedArticle?.id ?? null;
const shown = () => JSON.parse(document.querySelector('output')!.textContent!) as { prefs: boolean; drawer: boolean; sheet: boolean };
const depth = () => (history.state as { frirssDepth?: number } | null)?.frirssDepth ?? 0;
const url = () => location.pathname + location.search;
const openArticle = async (id: string) => { act(() => useFeedStore.setState({ selectedArticle: art(id) })); await settle(); };
const back = async () => { act(() => history.back()); await settle(); };

/** Ce que fait FreshRSS quand le lien demande l'article. */
function serveArticles(mode: 'opened' | 'notFound' | 'failed' | 'wait') {
  useFeedStore.setState({
    openArticleById: async (id: string) => {
      const result = mode === 'wait' ? await new Promise<'opened' | 'notFound' | 'failed'>((r) => { answer = r; }) : mode;
      if (result === 'opened') useFeedStore.setState({ selectedArticle: art(id) });
      return result;
    },
  });
}

function boot({ prefsReady = true } = {}) {
  resetBackLayers();
  resetArticleLinkForTests();
  useFeedStore.setState({ selectedArticle: null, selectedFeed: null, searchQuery: '' });
  useUiStore.setState({ readingFocus: false, toasts: [] });
  if (prefsReady) markPrefsApplied();
  markStartupViewReady();
  render(<Shell />);
}
/** La page est reconstruite : l'app repart de zéro, l'historique reste. */
async function reload(opts?: { prefsReady?: boolean }) {
  // Un vrai rechargement ne démonte rien : ce que le démontage rendrait à
  // l'historique ne compte pas.
  const go = vi.spyOn(history, 'go').mockImplementation(() => {});
  cleanup();
  await settle();
  go.mockRestore();
  boot(opts);
  await settle();
  // Le lien réglé se rend à la fin d'`act` ; l'historique bouge ensuite.
  await settle();
}

beforeEach(async () => {
  ua = ANDROID;
  vi.spyOn(navigator, 'userAgent', 'get').mockImplementation(() => ua);
  history.pushState({ page: 'liste' }, '', '/');
  useAuthStore.setState({ isAuthenticated: true, activeServerId: '1', servers: [srv(1)], sessionEnded: false, backendToken: 'jeton' });
  serveArticles('opened');
  answer = null;
  boot();
  await settle();
});
afterEach(() => {
  cleanup();
  resetBackLayers();
  vi.restoreAllMocks();
});

describe('Android : Retour après une page reconstruite', () => {
  it("l'article ouvert reprend son entrée : aucune n'est poussée, un Retour le ferme et la liste reste", async () => {
    await openArticle(ID);
    const push = vi.spyOn(history, 'pushState');
    await reload();
    expect(opened()).toBe(ID);
    expect(push).not.toHaveBeenCalled();
    expect(depth()).toBe(1);
    await back();
    expect(opened()).toBeNull();
    expect(history.state).toEqual({ page: 'liste' });
    expect(url()).toBe('/');
  });

  it('trois rechargements de suite : toujours un seul Retour pour revenir à la liste', async () => {
    await openArticle(ID);
    for (let i = 0; i < 3; i++) await reload();
    expect(depth()).toBe(1);
    await back();
    expect(opened()).toBeNull();
    expect(history.state).toEqual({ page: 'liste' });
  });

  // Chrome arrêté puis rouvert recharge l'entrée où l'on revient : si celle de
  // la liste portait l'adresse de l'article, Retour le rouvrait.
  it("l'entrée de la liste garde l'adresse de la liste quand l'article s'ouvre", async () => {
    const urls: string[] = [];
    const real = history.pushState.bind(history);
    vi.spyOn(history, 'pushState').mockImplementation((...a: Parameters<History['pushState']>) => { urls.push(url()); real(...a); });
    await openArticle(ID);
    expect(urls).toEqual(['/']);
    expect(url()).toBe('/?article=' + ID);
  });

  it.each(['notFound', 'failed'] as const)("article %s au redémarrage : son entrée est rendue, l'adresse et le message suivent", async (result) => {
    await openArticle(ID);
    serveArticles(result);
    await reload();
    expect(opened()).toBeNull();
    expect(history.state).toEqual({ page: 'liste' });
    expect(url()).toBe('/');
    expect(useUiStore.getState().toasts).toHaveLength(1);
    // La suite marche comme d'habitude.
    await openArticle(OTHER);
    expect(depth()).toBe(1);
    await back();
    expect(opened()).toBeNull();
  });

  it("session expirée : l'entrée attend la reconnexion, puis l'article la reprend", async () => {
    await openArticle(ID);
    act(() => useAuthStore.setState({ isAuthenticated: false, sessionEnded: true, backendToken: null }));
    cleanup();
    boot();
    await settle();
    expect(depth()).toBe(1);
    expect(url()).toBe('/?article=' + ID);
    act(() => useAuthStore.setState({ isAuthenticated: true, sessionEnded: false, backendToken: 'neuf' }));
    await settle();
    expect(opened()).toBe(ID);
    expect(depth()).toBe(1);
    await back();
    expect(opened()).toBeNull();
    expect(history.state).toEqual({ page: 'liste' });
  });

  it("lien venu d'une autre app, sans profondeur enregistrée : une entrée poussée, le Retour ferme l'article", async () => {
    history.replaceState({ page: 'liste' }, '', '/?article=' + ID);
    const push = vi.spyOn(history, 'pushState');
    await reload();
    expect(opened()).toBe(ID);
    expect(push).toHaveBeenCalledTimes(1);
    await back();
    expect(opened()).toBeNull();
    expect(url()).toBe('/');
  });

  it("Retour pressé avant la fin du chargement : la liste, et l'article ne s'ouvre pas après coup", async () => {
    await openArticle(ID);
    serveArticles('wait');
    await reload();
    expect(opened()).toBeNull();
    await back();
    expect(history.state).toEqual({ page: 'liste' });
    expect(url()).toBe('/');
    const push = vi.spyOn(history, 'pushState');
    act(() => markPrefsApplied());
    await settle();
    expect(push).not.toHaveBeenCalled();
    // L'article suivant s'ouvre et se ferme normalement.
    await openArticle(OTHER);
    await back();
    expect(opened()).toBeNull();
    expect(history.state).toEqual({ page: 'liste' });
  });

  it('Retour pressé pendant que les préférences du compte arrivent : le lien est abandonné sans un mot', async () => {
    await openArticle(ID);
    await reload({ prefsReady: false });
    await back();
    act(() => markPrefsApplied());
    await settle();
    expect(opened()).toBeNull();
    expect(url()).toBe('/');
    expect(useUiStore.getState().toasts).toEqual([]);
  });

  it("rechargée avec les Préférences ouvertes sur un article : l'entrée en trop est rendue, l'article reste", async () => {
    await openArticle(ID);
    act(() => ui.setPrefs(true));
    await settle();
    expect(depth()).toBe(2);
    await reload();
    expect(opened()).toBe(ID);
    expect(shown().prefs).toBe(false);
    expect(depth()).toBe(1);
    await back();
    expect(opened()).toBeNull();
    expect(history.state).toEqual({ page: 'liste' });
  });

  it('rechargée en mode Focus avec une feuille ouverte : deux entrées rendues, l’article reste', async () => {
    await openArticle(ID);
    act(() => useUiStore.setState({ readingFocus: true }));
    await settle();
    act(() => ui.setSheet(true));
    await settle();
    expect(depth()).toBe(3);
    await reload();
    expect(opened()).toBe(ID);
    expect(depth()).toBe(1);
    await back();
    expect(opened()).toBeNull();
  });

  it('rechargée tiroir ouvert, sans article : l’entrée est rendue, un Retour de plus quitterait l’app', async () => {
    act(() => ui.setDrawer(true));
    await settle();
    expect(depth()).toBe(1);
    await reload();
    expect(shown().drawer).toBe(false);
    expect(history.state).toEqual({ page: 'liste' });
  });

  it("une feuille ouverte pendant l'attente du lien : le Retour ferme la feuille", async () => {
    await openArticle(ID);
    serveArticles('wait');
    await reload();
    act(() => ui.setSheet(true));
    await settle();
    await back();
    expect(shown().sheet).toBe(false);
    // Ce Retour était pour la feuille : l'article du lien s'ouvre encore.
    act(() => answer!('opened'));
    await settle();
    expect(opened()).toBe(ID);
    expect(url()).toBe('/?article=' + ID);
    await back();
    expect(opened()).toBeNull();
    expect(url()).toBe('/');
  });

  it("une feuille ouverte puis refermée au doigt pendant l'attente : l'entrée de l'article reste la sienne", async () => {
    await openArticle(ID);
    serveArticles('wait');
    await reload();
    act(() => ui.setSheet(true));
    await settle();
    act(() => ui.setSheet(false));
    await settle();
    act(() => answer!('opened'));
    await settle();
    expect(opened()).toBe(ID);
    expect(depth()).toBe(1);
    await back();
    expect(opened()).toBeNull();
    expect(history.state).toEqual({ page: 'liste' });
  });

  it("lien gardé pendant une connexion externe : une feuille refermée ne le fait pas abandonner", async () => {
    history.replaceState({ page: 'liste' }, '', '/');
    stashArticleLink('?article=' + ID);
    serveArticles('wait');
    await reload();
    act(() => ui.setSheet(true));
    await settle();
    act(() => ui.setSheet(false));
    await settle();
    act(() => answer!('opened'));
    await settle();
    expect(opened()).toBe(ID);
  });

  it('bascule de serveur demandée par le lien : une entrée, l’article du nouveau serveur', async () => {
    useAuthStore.setState({ servers: [srv(1), srv(2)] });
    vi.mocked(getServers).mockResolvedValue([srv(1), srv(2)]);
    await openArticle(ID);
    history.replaceState(history.state, '', `/?server=2&article=${ID}`);
    await reload();
    expect(useAuthStore.getState().activeServerId).toBe(2);
    expect(opened()).toBe(ID);
    expect(url()).toBe(`/?server=2&article=${ID}`);
    expect(depth()).toBe(1);
    await back();
    expect(opened()).toBeNull();
    expect(history.state).toEqual({ page: 'liste' });
  });

  it("fermé par le bouton après un rechargement : retour à l'entrée de la liste, comme avant", async () => {
    await openArticle(ID);
    await reload();
    act(() => useFeedStore.setState({ selectedArticle: null }));
    await settle();
    expect(history.state).toEqual({ page: 'liste' });
    expect(url()).toBe('/');
  });
});

describe('Ailleurs qu’Android, rien ne change', () => {
  it("iPhone : aucune entrée poussée ni rendue, l'adresse s'écrit dans l'instant et l'article se rouvre", async () => {
    cleanup();
    ua = IPHONE;
    history.replaceState({ frirssDepth: 2 }, '', '/');
    boot();
    const push = vi.spyOn(history, 'pushState');
    const go = vi.spyOn(history, 'go');
    act(() => useFeedStore.setState({ selectedArticle: art(ID) }));
    expect(url()).toBe('/?article=' + ID); // sans attendre
    await reload();
    expect(opened()).toBe(ID);
    act(() => useFeedStore.setState({ selectedArticle: null }));
    expect(url()).toBe('/');
    expect(push).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(history.state).toEqual({ frirssDepth: 2 });
  });
});
