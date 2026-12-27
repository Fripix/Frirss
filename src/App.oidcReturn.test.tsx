// @vitest-environment jsdom
//
// L'application entière devant un jeton lu dans l'adresse. Les fonctions
// étaient testées, pas leur branchement : `App` pouvait tenir tout jeton pour
// prouvé sans qu'aucun test ne tombe.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ confirmOidcReturn: vi.fn(), getMe: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('./api/backend', async (original) => ({
  ...(await original<object>()),
  ...api,
  getAuthStatus: () => new Promise(() => {}),
  getServers: () => new Promise(() => {}),
}));
vi.mock('./lib/prefsSync', async (original) => ({ ...(await original<object>()), hydratePrefs: async () => {}, refreshPrefs: async () => {} }));
vi.mock('./lib/extractCache', async (original) => ({ ...(await original<object>()), hydrateExtractCache: async () => {} }));
vi.mock('./components/Login/Login', () => ({ default: ({ oidcError }: { oidcError?: string }) => <p>connexion:{oidcError ?? ''}</p> }));

import App from './App';
import { useAuthStore } from './stores/authStore';
import { useFeedStore } from './stores/feedStore';
import { returnCookieOf } from './lib/oidcFragment';

const TOKEN = `a.b.${'c'.repeat(43)}`;
const bob = { id: 2, username: 'bob', role: 'user' };
const session = () => useAuthStore.getState().backendToken;
const foreign = () => Promise.reject(Object.assign(new Error('403'), { response: { status: 403, data: { code: 'foreign_return' } } }));

const open = (current: string | null) => {
  useAuthStore.setState({ backendToken: current, backendUser: null, isAuthenticated: false, sessionEnded: false } as never);
  if (current) localStorage.setItem('frirss_backendToken', current);
  window.history.replaceState({}, '', `/#oidc_token=${TOKEN}`);
  render(<App />);
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  api.confirmOidcReturn.mockReset();
  api.getMe.mockReset().mockResolvedValue(bob);
});
afterEach(() => {
  cleanup();
  document.cookie = `${returnCookieOf(TOKEN)}=; Path=/; Max-Age=0`;
  vi.unstubAllGlobals();
});

describe('App — un jeton lu dans l’adresse', () => {
  it('lien fabriqué, session ouverte : elle reste, l’adresse est nettoyée', async () => {
    api.confirmOidcReturn.mockImplementation(foreign);
    open('la mienne');
    await waitFor(() => expect(api.confirmOidcReturn).toHaveBeenCalledWith(TOKEN, expect.anything()));
    await new Promise((r) => setTimeout(r, 20));
    expect(session()).toBe('la mienne');
    expect(localStorage.getItem('frirss_backendToken')).toBe('la mienne');
    expect(api.getMe).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');
  });

  it('lien fabriqué, sans session : l’écran de connexion dit l’échec', async () => {
    api.confirmOidcReturn.mockImplementation(foreign);
    open(null);
    await screen.findByText('connexion:foreign_return');
    expect(session()).toBeNull();
  });

  it('vrai retour, cookie lisible : la session s’ouvre sans question, le cookie part', async () => {
    document.cookie = `${returnCookieOf(TOKEN)}=1; Path=/`;
    open('la mienne');
    await waitFor(() => expect(useAuthStore.getState().backendUser).toEqual(bob));
    expect(session()).toBe(TOKEN);
    expect(api.confirmOidcReturn).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain('oidc_return');
  });

  it('cookie caché, session morte vidée par un 401 pendant la question : la session s’ouvre', async () => {
    api.confirmOidcReturn.mockImplementation(async () => { useAuthStore.getState().logoutBackend('session_ended'); });
    open('morte');
    await waitFor(() => expect(useAuthStore.getState().backendUser).toEqual(bob));
    expect(session()).toBe(TOKEN);
    expect(useAuthStore.getState().sessionEnded).toBe(false);
  });

  it('cookie caché, déconnexion voulue pendant la question : rien ne se rouvre', async () => {
    api.confirmOidcReturn.mockImplementation(async () => { useAuthStore.getState().logoutBackend(); });
    open('la mienne');
    await waitFor(() => expect(session()).toBeNull());
    await new Promise((r) => setTimeout(r, 20));
    expect(session()).toBeNull();
    expect(api.getMe).not.toHaveBeenCalled();
  });

  it('par-dessus la session d’un autre compte : écran de choix du serveur, aucune lecture lancée entre-temps', async () => {
    document.cookie = `${returnCookieOf(TOKEN)}=1; Path=/`;
    vi.stubGlobal('__APP_VERSION__', '0');
    vi.stubGlobal('__APP_DEV_VERSION__', '');
    const loadSubscriptions = vi.fn(async () => {});
    useFeedStore.setState({ loadSubscriptions } as never);
    useAuthStore.setState({
      backendToken: `h.${btoa('{"userId":1}')}.s`, activeServerId: '1', serverUrl: 'https://alice.example', isAuthenticated: true,
    } as never);
    window.history.replaceState({}, '', `/#oidc_token=${TOKEN}`);
    render(<App />);
    await screen.findByText('connexion:');
    await waitFor(() => expect(useAuthStore.getState().backendUser).toEqual(bob));
    expect(useAuthStore.getState().activeServerId).toBeNull();
    // Partie sans serveur, elle visait l'adresse de FriRSS elle-même.
    expect(loadSubscriptions).not.toHaveBeenCalled();
  });
});
