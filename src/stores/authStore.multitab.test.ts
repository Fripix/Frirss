// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useAuthStore } from './authStore';

/*
 * Deux onglets : A, resté ouvert sur l'ancien compte, reçoit un 401 et se
 * déconnecte. Il effaçait du localStorage le jeton et le serveur actif du
 * compte B, ouvert entre-temps dans un autre onglet — B se retrouvait
 * déconnecté au rechargement suivant.
 */
describe('déconnexion d’un onglet resté sur un ancien compte', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  });

  it('n’efface pas la session qu’un autre onglet a ouverte depuis', () => {
    useAuthStore.setState({ backendToken: 'jwtA', backendUser: { id: 1 } as never, activeServerId: '1' });
    localStorage.setItem('frirss_backendToken', 'jwtB');
    localStorage.setItem('frirss_backendUser', '{"id":2}');
    localStorage.setItem('frirss_activeServerId', '7');
    useAuthStore.getState().logoutBackend();
    expect(useAuthStore.getState().backendToken).toBeNull();
    expect(localStorage.getItem('frirss_backendToken')).toBe('jwtB');
    expect(localStorage.getItem('frirss_activeServerId')).toBe('7');
  });

  it('efface sa propre session', () => {
    useAuthStore.setState({ backendToken: 'jwtA', backendUser: { id: 1 } as never, activeServerId: '1' });
    localStorage.setItem('frirss_backendToken', 'jwtA');
    localStorage.setItem('frirss_activeServerId', '1');
    useAuthStore.getState().logoutBackend();
    expect(localStorage.getItem('frirss_backendToken')).toBeNull();
    expect(localStorage.getItem('frirss_activeServerId')).toBeNull();
  });
});

// REG-007 : sans cet appel, un jeton capturé restait valable jusqu'à son
// expiration. Le serveur, lui, est dans `server/test/sessionTokens.test.ts`.
describe('se déconnecter', () => {
  it('ferme la session côté serveur, avec le jeton qu’on quitte', () => {
    const send = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', send);
    useAuthStore.setState({ backendToken: 'jwtA', backendUser: { id: 1 } as never });
    useAuthStore.getState().logout();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer jwtA' } });
    // Déjà déconnecté : plus de jeton, plus d'appel.
    useAuthStore.getState().logout();
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('session fermée par le serveur', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  });

  it('le dit à l’écran de connexion, et seulement dans ce cas', () => {
    useAuthStore.setState({ backendToken: 'jwtA', backendUser: { id: 1 } as never });
    useAuthStore.getState().logoutBackend('session_ended');
    expect(useAuthStore.getState().sessionEnded).toBe(true);
    useAuthStore.getState().setBackendAuth('jwtB', { id: 1 } as never);
    expect(useAuthStore.getState().sessionEnded).toBe(false);
    useAuthStore.getState().logout();
    expect(useAuthStore.getState().sessionEnded).toBe(false);
  });
});

/*
 * Un retour SSO par-dessus la session d'un autre compte gardait le serveur
 * actif de celui-ci : « impossible de charger les articles » jusqu'à ce qu'on
 * clique sur le sien, et jamais l'écran d'ajout pour un compte sans serveur.
 */
describe('session ouverte par-dessus une autre', () => {
  const jwt = (userId: number, n = 0) => `h.${btoa(JSON.stringify({ userId, n }))}.s`;
  const alice = () => {
    localStorage.setItem('frirss_activeServerId', '1');
    localStorage.setItem('frirss_serverUrl', 'https://alice.example');
    useAuthStore.setState({
      backendToken: jwt(1), backendUser: { id: 1 } as never, activeServerId: '1', serverUrl: 'https://alice.example',
      servers: [{ id: 1, name: 'Chez Alice', url: 'https://alice.example' }] as never, isAuthenticated: true,
    });
  };
  beforeEach(() => { localStorage.clear(); alice(); });

  it('un autre compte repart sans serveur : le sien se choisit comme à la connexion', () => {
    useAuthStore.getState().setBackendAuth(jwt(2), null);
    expect(useAuthStore.getState()).toMatchObject({
      backendToken: jwt(2), activeServerId: null, serverUrl: '', servers: [], isAuthenticated: false,
    });
    // Un rechargement au milieu ne retrouve pas non plus le serveur d'Alice.
    expect(localStorage.getItem('frirss_activeServerId')).toBeNull();
    expect(localStorage.getItem('frirss_serverUrl')).toBeNull();
  });

  it('le même compte garde le serveur qu’il avait ouvert', () => {
    useAuthStore.getState().setBackendAuth(jwt(1, 2), null);
    expect(useAuthStore.getState()).toMatchObject({ activeServerId: '1', serverUrl: 'https://alice.example', isAuthenticated: true });
    expect(localStorage.getItem('frirss_activeServerId')).toBe('1');
  });

  it('l’utilisateur relu avec le même jeton ne touche à rien, même un jeton illisible', () => {
    useAuthStore.setState({ backendToken: 'opaque' });
    useAuthStore.getState().setBackendAuth('opaque', { id: 1 } as never);
    expect(useAuthStore.getState()).toMatchObject({ activeServerId: '1', isAuthenticated: true });
  });

  it('le serveur choisi ensuite n’est pas repris quand l’utilisateur arrive après lui', () => {
    useAuthStore.getState().setBackendAuth(jwt(2), null);
    useAuthStore.getState().setFreshrssAuth(7, 'https://bob.example');
    useAuthStore.getState().setBackendAuth(jwt(2), { id: 2 } as never);
    expect(useAuthStore.getState()).toMatchObject({ activeServerId: 7, isAuthenticated: true });
    expect(localStorage.getItem('frirss_activeServerId')).toBe('7');
  });
});
