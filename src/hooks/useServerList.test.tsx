// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, cleanup, act } from '@testing-library/react';
import type { ServerConnection } from '../types';

vi.mock('../api/backend', () => ({ getServers: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

/* Deux serveurs, app rouverte hors ligne : un seul restait à l'écran, sous le nom
 * de son adresse, et l'autre ne revenait pas avec le réseau. */
const server = (id: number, over = {}) => ({ id, name: `Serveur ${id}`, url: `https://${id}.example`, freshrss_user: 'u', has_token: true, ...over }) as ServerConnection;
const DEUX = [server(1, { is_default: 1, has_refresh_token: true }), server(2)];
const offline = () => Promise.reject(new Error('Network Error'));
const jeton = (user: number) => `x.${btoa(JSON.stringify({ userId: user }))}.y`;

/** L'app relancée sur le même appareil. */
async function relancer() {
  vi.resetModules();
  const { getServers } = await import('../api/backend');
  vi.mocked(getServers).mockReset();
  const { useAuthStore } = await import('../stores/authStore');
  const { useFeedStore } = await import('../stores/feedStore');
  const { useServerList } = await import('./useServerList');
  const { displayServers } = await import('../lib/serverList');
  const auth = () => useAuthStore.getState();
  return {
    getServers: vi.mocked(getServers), auth, feeds: useFeedStore, set: useAuthStore.setState,
    ouvrir: () => renderHook(() => useServerList()),
    affiches: () => displayServers(auth().servers, auth().activeServerId, auth().serverUrl).map((s) => s.name),
  };
}
const connecter = async () => {
  const app = await relancer();
  app.auth().setBackendAuth(jeton(7), { id: 7, username: 'u' } as never);
  app.auth().setFreshrssAuth(1, 'https://1.example');
  app.getServers.mockResolvedValue(DEUX);
  app.ouvrir();
  await act(async () => {});
  return app;
};
const dire = (cible: EventTarget, type: string) => act(async () => { cible.dispatchEvent(new Event(type)); });

beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); });
afterEach(cleanup);

describe('serveurs du compte', () => {
  it('rouverte hors ligne : les deux serveurs sont là, sous leur nom', async () => {
    await connecter();
    cleanup();
    const app = await relancer();
    app.getServers.mockImplementation(offline);
    app.ouvrir();
    await act(async () => {});
    expect(app.affiches()).toEqual(['Serveur 1', 'Serveur 2']);
  });

  it.each([['le réseau revient', () => window, 'online'], ['retour au premier plan', () => document, 'visibilitychange']] as const)('%s : la liste est relue, une fois', async (_nom, cible, type) => {
    await connecter();
    cleanup();
    const app = await relancer();
    app.getServers.mockImplementation(offline);
    app.ouvrir();
    await act(async () => {});
    app.getServers.mockResolvedValue([DEUX[0]]); // le second supprimé sur un autre appareil
    await dire(cible(), type);
    expect(app.affiches()).toEqual(['Serveur 1']);
    expect(app.feeds.getState().hasRefreshToken).toBe(true);
    await dire(cible(), type);
    expect(app.getServers).toHaveBeenCalledTimes(2);
  });

  it('une lecture réussie n’est pas refaite à chaque retour', async () => {
    const app = await connecter();
    await dire(document, 'visibilitychange');
    await dire(window, 'online');
    expect(app.getServers).toHaveBeenCalledTimes(1);
  });

  it('une réponse d’avant un changement de serveur ne touche plus à rien', async () => {
    const app = await connecter();
    let repondre = (_: ServerConnection[]) => {};
    app.getServers.mockImplementationOnce(() => new Promise((r) => { repondre = r; })).mockResolvedValue(DEUX);
    await act(async () => { app.auth().switchServer(DEUX[1]); });
    await act(async () => { app.auth().switchServer(DEUX[0]); });
    await act(async () => { repondre([]); });
    expect(app.affiches()).toEqual(['Serveur 1', 'Serveur 2']);
  });

  it('déconnexion, ou retour SSO d’un autre compte : rien ne reste pour le suivant', async () => {
    const app = await connecter();
    expect(localStorage.getItem('frirss_servers')).toContain('2.example');
    app.auth().logout();
    expect(localStorage.getItem('frirss_servers')).toBeNull();
    const autre = await connecter();
    autre.auth().setBackendAuth(jeton(8), { id: 8, username: 'v' } as never);
    expect(localStorage.getItem('frirss_servers')).toBeNull();
    expect(autre.auth().servers).toEqual([]);
  });

  it.each([['déconnexion', null], ['déconnexion, puis un autre compte', 8]] as const)('la réponse arrive après la %s : ni à l’écran, ni sur l’appareil', async (_nom, suivant) => {
    const app = await relancer();
    app.auth().setBackendAuth(jeton(7), { id: 7, username: 'u' } as never);
    app.auth().setFreshrssAuth(1, 'https://1.example');
    let repondre = (_: ServerConnection[]) => {};
    app.getServers.mockImplementationOnce(() => new Promise((r) => { repondre = r; }));
    const { loadServers } = await import('./useServerList');
    const lus = loadServers();
    app.auth().logout();
    if (suivant) app.auth().setBackendAuth(jeton(suivant), { id: suivant, username: 'v' } as never);
    repondre(DEUX);
    expect(await lus).toBeNull();
    expect(app.auth().servers).toEqual([]);
    expect(localStorage.getItem('frirss_servers')).toBeNull();
  });

  it('un onglet resté sur un autre compte n’écrit pas sa liste dans la session de celui-ci', async () => {
    const ancien = await connecter();
    localStorage.setItem('frirss_backendToken', jeton(8));
    localStorage.removeItem('frirss_servers');
    ancien.auth().setServers(DEUX);
    expect(localStorage.getItem('frirss_servers')).toBeNull();
  });

  it.each([['illisible', '{pas'], ['étrangère', '{"id":1}'], ['abîmée', '[null,{"id":3}]']])('copie %s : ignorée, l’app s’ouvre', async (_nom, copie) => {
    await connecter();
    localStorage.setItem('frirss_servers', copie);
    const app = await relancer();
    expect(app.auth().servers).toEqual([]);
    expect(app.affiches()).toEqual(['1.example']);
  });
});
