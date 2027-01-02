// @vitest-environment jsdom
//
// Un lien d'article gardé avant de partir chez le fournisseur SSO, et au retour
// la session d'un autre compte, ouverte entre-temps dans un autre onglet. Le
// lien était lu sous cette session, puis abandonné avec elle, sans un mot.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, cleanup, waitFor } from '@testing-library/react';
import { useEffect } from 'react';

const api = vi.hoisted(() => ({ getMe: vi.fn(), getServers: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('./api/backend', async (original) => ({
  ...(await original<object>()),
  ...api,
  getAuthStatus: () => new Promise(() => {}),
}));
vi.mock('./lib/prefsSync', async (original) => ({ ...(await original<object>()), hydratePrefs: async () => {}, refreshPrefs: async () => {} }));
vi.mock('./lib/extractCache', async (original) => ({ ...(await original<object>()), hydrateExtractCache: async () => {} }));
// Comme la vraie étape « serveur » : prend le serveur par défaut du compte.
vi.mock('./components/Login/Login', () => ({
  default: function Login() {
    useEffect(() => {
      void api.getServers().then((s: { id: number; url: string }[]) => useAuthStore.getState().setFreshrssAuth(s[0].id, s[0].url));
    }, []);
    return <p>connexion</p>;
  },
}));
// L'interface n'est pas en cause : ses lectures partiraient sur le réseau.
vi.mock('./components/Sidebar/Sidebar', () => ({ default: () => null }));
vi.mock('./components/ArticleList/ArticleList', () => ({ default: () => null }));
vi.mock('./components/ReadingPane/ReadingPane', () => ({ default: () => null }));

import App from './App';
import { useAuthStore } from './stores/authStore';
import { useFeedStore } from './stores/feedStore';
import { resetArticleLinkForTests } from './hooks/useArticleLink';
import { returnCookieOf } from './lib/oidcFragment';
import { stashArticleLink } from './lib/articleLink';

const TOKEN = `h.${btoa('{"userId":2}')}.${'c'.repeat(43)}`;
const ARTICLE = '1765872000123456';
let opened: { server: unknown; article: string }[];

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetArticleLinkForTests();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  vi.stubGlobal('__APP_VERSION__', '0');
  vi.stubGlobal('__APP_DEV_VERSION__', '');
  api.getMe.mockResolvedValue({ id: 2, username: 'bob', role: 'user' });
  api.getServers.mockResolvedValue([{ id: 2, url: 'https://bob.example', name: 'Bob', is_default: true }]);
  opened = [];
  useFeedStore.setState({
    loadSubscriptions: async () => {},
    restoreSubscriptionsSnapshot: async () => {},
    replayQueue: async () => {},
    openHome: () => {},
    openArticleById: async (article: string) => {
      opened.push({ server: useAuthStore.getState().activeServerId, article });
      return 'opened';
    },
  } as never);
});
afterEach(() => {
  cleanup();
  document.cookie = `${returnCookieOf(TOKEN)}=; Path=/; Max-Age=0`;
  vi.unstubAllGlobals();
});

describe('App — un lien d’article gardé pendant la connexion SSO', () => {
  it.each([
    ['sans session en place', { backendToken: null, activeServerId: null, serverUrl: '', isAuthenticated: false }],
    ['par-dessus la session d’un autre compte', {
      backendToken: `h.${btoa('{"userId":1}')}.s`, activeServerId: '1', serverUrl: 'https://alice.example', isAuthenticated: true,
    }],
  ])('%s : il s’ouvre une fois, sur le serveur du nouveau compte', async (_nom, session) => {
    document.cookie = `${returnCookieOf(TOKEN)}=1; Path=/`;
    stashArticleLink(`?server=2&article=${ARTICLE}`);
    useAuthStore.setState({ ...session, backendUser: null } as never);
    window.history.replaceState({}, '', `/#oidc_token=${TOKEN}`);
    render(<App />);
    await waitFor(() => expect(opened).toHaveLength(1));
    await new Promise((r) => { setTimeout(r, 30); });
    expect(opened).toEqual([{ server: 2, article: ARTICLE }]);
  });
});

describe('App — retour d’un rattachement SSO', () => {
  const lie = { id: 2, username: 'bob', oidc_linked: true };
  const jeton = (id: number) => `h.${btoa(JSON.stringify({ userId: id }))}.s`;
  it.each([
    ['la même session', () => {}, lie],
    ['déconnecté entre-temps', () => useAuthStore.getState().logout(), null],
    ['un autre compte entre-temps', () => { useAuthStore.getState().setBackendAuth(jeton(1), { id: 1, username: 'alice' } as never); }, { id: 1, username: 'alice' }],
  ])('%s : l’utilisateur relu va à la session qui l’a demandé', async (_nom, entreTemps, attendu) => {
    useAuthStore.setState({ backendToken: jeton(2), backendUser: { id: 2, username: 'bob' }, activeServerId: 2, serverUrl: 'https://bob.example', isAuthenticated: true } as never);
    let repondre = (_: unknown) => {};
    api.getMe.mockReturnValue(new Promise((r) => { repondre = r; }));
    window.history.replaceState({}, '', '/#oidc_linked=1');
    render(<App />);
    await waitFor(() => expect(api.getMe).toHaveBeenCalled());
    act(entreTemps);
    await act(async () => { repondre(lie); });
    expect(useAuthStore.getState().backendUser).toEqual(attendu);
  });
});
