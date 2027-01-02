// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { useState } from 'react';

vi.mock('../api/backend', () => ({ getServers: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { getServers } from '../api/backend';
import { useArticleLink, markPrefsApplied, markStartupViewReady, resetArticleLinkForTests } from './useArticleLink';
import { stashArticleLink } from '../lib/articleLink';
import { useServerReload } from './useServerReload';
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
  useAndroidBack({ search: false, article: open, focus, drawer, prefs }, {
    search: () => {},
    article: () => useFeedStore.setState({ selectedArticle: null }),
    focus: () => useUiStore.setState({ readingFocus: false }),
    drawer: () => setDrawer(false),
    prefs: () => setPrefs(false),
  });
  useBackLayer(sheet, () => setSheet(false));
  useServerReload();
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
  useFeedStore.setState({ resetAndReload: () => useFeedStore.setState({ selectedArticle: null, selectedFeed: null }) });
  answer = null;
  boot();
  await settle();
});
afterEach(() => {
  cleanup();
  resetBackLayers();
  vi.restoreAllMocks();
});

// « Marquer non lu », puis la page se recharge (F5, mise à jour de FriRSS) :
// l'article se rouvrait et redevenait lu, ici et dans FreshRSS.
describe('article remis en non lu, puis page rechargée', () => {
  const asked: unknown[] = [];
  const LONG = 'tag:google.com,2005:reader/item/' + BigInt(ID).toString(16).padStart(16, '0');
  const show = async (read: boolean, id = LONG) => { act(() => useFeedStore.setState({ selectedArticle: { id, read } as Article })); await settle(); };
  beforeEach(() => {
    asked.length = 0;
    ua = IPHONE; // rien n'est poussé dans l'historique : l'adresse reste celle de l'article
    sessionStorage.clear();
    useFeedStore.setState({
      openArticleById: async (_id: string, opts?: { keepUnread?: boolean }) => {
        asked.push(!!opts?.keepUnread);
        useFeedStore.setState({ selectedArticle: { id: LONG, read: !opts?.keepUnread } as Article });
        return 'opened';
      },
    });
  });

  it('il se rouvre non lu, autant de fois qu’on recharge', async () => {
    await show(true);
    await show(false);
    await reload();
    await reload();
    expect(asked).toEqual([true, true]);
  });

  it('relu depuis, ou un autre article ouvert : marqué lu comme d’habitude', async () => {
    await show(false);
    await show(true);
    await reload();
    await show(false, LONG.replace(/.$/, '1'));
    history.replaceState(history.state, '', `/?article=${ID}`);
    await reload();
    expect(asked).toEqual([false, false]);
  });

  it('déconnexion voulue : oublié ; session expirée : gardé jusqu’à la reconnexion', async () => {
    await show(false);
    act(() => useAuthStore.setState({ isAuthenticated: false, sessionEnded: true }));
    act(() => useFeedStore.setState({ selectedArticle: null }));
    await settle();
    act(() => { useAuthStore.setState({ isAuthenticated: true, sessionEnded: false }); markStartupViewReady(); markPrefsApplied(); });
    await settle();
    expect(asked).toEqual([true]);
    // L'article reste dans le store : la déconnexion ne l'en retire pas.
    act(() => useAuthStore.setState({ isAuthenticated: false, sessionEnded: false, activeServerId: null }));
    await settle();
    expect(sessionStorage.length).toBe(0);
  });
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

/** Un 401 : `logoutBackend('session_ended')`. L'app reste montée, l'écran de connexion la recouvre. */
const expire = async () => {
  act(() => useAuthStore.setState({ isAuthenticated: false, sessionEnded: true, backendToken: null, activeServerId: null }));
  await settle();
  await settle();
};
/** Le compte se reconnecte, puis App pose sa vue de départ et ses préférences. */
const signIn = async (token = 'neuf') => {
  act(() => useAuthStore.setState({ isAuthenticated: true, sessionEnded: false, backendToken: token, activeServerId: '1' }));
  act(() => { markStartupViewReady(); markPrefsApplied(); });
  await settle();
  await settle();
};
/** L'article est ouvert sur son entrée ; un Retour mène à la liste, sans rien laisser. */
const oneBackToTheList = async () => {
  expect(opened()).toBe(ID);
  expect(url()).toBe('/?article=' + ID);
  expect(depth()).toBe(1);
  await back();
  expect(opened()).toBeNull();
  expect(history.state).toEqual({ page: 'liste' });
  expect(url()).toBe('/');
};

/*
 * Le vrai démarrage après une nuit : l'app se croit connectée, lit le lien,
 * puis reçoit un 401. L'article doit revenir une fois reconnecté.
 */
describe('Android : session expirée, l’article revient après la reconnexion', () => {
  it('jeton refusé au rechargement', async () => {
    await openArticle(ID);
    serveArticles('wait');
    await reload({ prefsReady: false });
    await expire();
    expect(url()).toBe('/?article=' + ID);
    expect(depth()).toBe(1);
    serveArticles('opened');
    await signIn();
    await oneBackToTheList();
  });

  it('jeton refusé en cours de lecture : aucune entrée rendue ni poussée', async () => {
    await openArticle(ID);
    const push = vi.spyOn(history, 'pushState');
    const go = vi.spyOn(history, 'go');
    await expire();
    await signIn();
    // Poussée sans geste, l'entrée serait sautée par Chrome.
    expect(push).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    await oneBackToTheList();
  });

  // L'app ferme elle-même l'article de l'ancienne session : ce n'est pas le
  // lecteur qui revient en arrière.
  it('jeton refusé en cours de lecture, réponse lente : l’article arrive quand même', async () => {
    await openArticle(ID);
    await expire();
    serveArticles('wait');
    await signIn();
    expect(opened()).toBeNull();
    expect(url()).toBe('/?article=' + ID);
    act(() => answer!('opened'));
    await settle();
    await oneBackToTheList();
  });

  it('en cours de lecture avec une feuille ouverte et le mode Focus', async () => {
    await openArticle(ID);
    act(() => useUiStore.setState({ readingFocus: true }));
    await settle();
    act(() => ui.setSheet(true));
    await settle();
    await expire();
    act(() => { ui.setSheet(false); useUiStore.setState({ readingFocus: false }); });
    await settle();
    await signIn();
    await oneBackToTheList();
  });

  it.each(['au rechargement', 'en cours de lecture'])('un autre compte, %s : article introuvable, le message et la liste', async (when) => {
    await openArticle(ID);
    if (when === 'au rechargement') { serveArticles('wait'); await reload({ prefsReady: false }); }
    await expire();
    serveArticles('notFound');
    await signIn('autre compte');
    expect(opened()).toBeNull();
    expect(url()).toBe('/');
    expect(history.state).toEqual({ page: 'liste' });
    expect(useUiStore.getState().toasts).toHaveLength(1);
  });

  it('expirée deux fois de suite, la seconde avant que l’article soit revenu', async () => {
    await openArticle(ID);
    await expire();
    serveArticles('wait');
    await signIn();
    expect(opened()).toBeNull();
    await expire();
    expect(url()).toBe('/?article=' + ID);
    serveArticles('opened');
    await signIn('encore');
    await oneBackToTheList();
  });

  it('expirée deux fois, l’article revenu entre-temps', async () => {
    await openArticle(ID);
    for (let i = 0; i < 2; i++) { await expire(); await signIn(`jeton ${i}`); }
    await oneBackToTheList();
  });

  it.each(['au rechargement', 'en cours de lecture'])('Retour pressé sur l’écran de connexion, %s : la liste, sans article ni message', async (when) => {
    await openArticle(ID);
    if (when === 'au rechargement') { serveArticles('wait'); await reload({ prefsReady: false }); }
    await expire();
    await back();
    expect(history.state).toEqual({ page: 'liste' });
    serveArticles('opened');
    await signIn();
    expect(opened()).toBeNull();
    expect(url()).toBe('/');
    expect(useUiStore.getState().toasts).toEqual([]);
    await openArticle(OTHER);
    expect(depth()).toBe(1);
    await back();
    expect(opened()).toBeNull();
    expect(history.state).toEqual({ page: 'liste' });
  });

  it('Retour pressé après la reconnexion, avant que l’article revienne : la liste', async () => {
    await openArticle(ID);
    await expire();
    serveArticles('wait');
    await signIn();
    await back();
    await settle();
    expect(opened()).toBeNull();
    expect(url()).toBe('/');
    expect(history.state).toEqual({ page: 'liste' });
  });

  it('déconnexion voulue pendant le chargement, puis reconnexion : une surface fermée rend bien son entrée', async () => {
    await openArticle(ID);
    serveArticles('wait');
    await reload();
    act(() => useAuthStore.setState({ isAuthenticated: false, sessionEnded: false, backendToken: null, activeServerId: null }));
    await settle();
    await signIn();
    expect(opened()).toBeNull();
    expect(url()).toBe('/');
    act(() => ui.setSheet(true));
    await settle();
    act(() => ui.setSheet(false));
    await settle();
    expect(history.state).toEqual({ page: 'liste' });
  });
});

/*
 * Un article ouvert par un lien : l'entrée de la liste porte elle aussi son
 * adresse. Le Retour pendant le chargement n'était pas reconnu, et l'article
 * s'affichait après coup.
 */
describe('Android : Retour pendant le chargement d’un article venu d’un lien', () => {
  const coldLink = async () => {
    history.replaceState({ page: 'liste' }, '', '/?article=' + ID);
    await reload();
    expect(opened()).toBe(ID);
    serveArticles('wait');
    await reload();
    expect(opened()).toBeNull();
  };

  it('la liste reste, son adresse oublie l’article', async () => {
    await coldLink();
    await back();
    await settle();
    act(() => answer?.('notFound'));
    await settle();
    expect(opened()).toBeNull();
    expect(url()).toBe('/');
    expect(useUiStore.getState().toasts).toEqual([]);
  });

  it('une feuille fermée au doigt pendant l’attente : l’article s’ouvre quand même', async () => {
    await coldLink();
    act(() => ui.setSheet(true));
    await settle();
    act(() => ui.setSheet(false));
    await settle();
    act(() => answer!('opened'));
    await settle();
    expect(opened()).toBe(ID);
  });

  it('premier chargement du lien, une feuille fermée au doigt : l’article s’ouvre quand même', async () => {
    history.replaceState({ page: 'liste' }, '', '/?article=' + ID);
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

  it('rechargé avec les Préférences par-dessus : un Retour laisse l’article arriver, un second l’abandonne', async () => {
    history.replaceState({ page: 'liste' }, '', '/?article=' + ID);
    await reload();
    act(() => ui.setPrefs(true));
    await settle();
    serveArticles('wait');
    await reload();
    expect(depth()).toBe(2);
    await back();
    expect(url()).toBe('/?article=' + ID);
    act(() => answer!('opened'));
    await settle();
    expect(opened()).toBe(ID);
    await back();
    expect(opened()).toBeNull();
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

  it.each(['iPhone', 'ordinateur'])('%s, session expirée en cours de lecture : l’article revient, sans un seul mouvement d’historique', async (where) => {
    cleanup();
    ua = where === 'iPhone' ? IPHONE : 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/145.0 Safari/537.36';
    boot();
    await settle();
    const push = vi.spyOn(history, 'pushState');
    const go = vi.spyOn(history, 'go');
    await openArticle(ID);
    await expire();
    await signIn();
    expect(opened()).toBe(ID);
    expect(url()).toBe('/?article=' + ID);
    await expire();
    await signIn();
    expect(opened()).toBe(ID);
    expect(push).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
  });
});
