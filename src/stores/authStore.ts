import { create } from 'zustand';
import type { User, ServerConnection } from '../types';
import { writeLocal } from '../lib/localStore';
import { jwtUserId } from '../lib/jwtUserId';

/**
 * Auth store — two layers:
 *
 * 1. Backend auth (FriRSS): backendToken, backendUser
 *    → JWT from /api/auth/login or /api/auth/register
 *
 * 2. FreshRSS server selection: serverUrl + activeServerId
 *    → The FreshRSS token itself never reaches the client: it's stored
 *      encrypted in the backend DB and injected server-side by the proxy
 *      (routes/proxy.js) based on the X-Server-Id header. The client only
 *      tracks which server is active.
 *
 * Flow: Login to FriRSS backend → pick/add a FreshRSS server → use the app
 */
export interface AuthState {
  backendToken: string | null;
  backendUser: User | null;
  /** Faux si le navigateur n'a pas pu la garder (stockage plein) : la session
   *  vaut pour cet onglet, pas après un rechargement. */
  setBackendAuth: (token: string, user: User | null) => boolean;
  /**
   * `'session_ended'` : le serveur a refusé la session (401 de notre
   * middleware, voir `endsCurrentSession`). L'écran de connexion le dit
   * (`sessionEnded`) ; une déconnexion voulue ne dit rien. Typé `unknown`
   * parce que des boutons le passent tel quel à `onClick`, qui y met
   * l'événement : seule la chaîne exacte compte.
   */
  logoutBackend: (reason?: unknown) => void;
  /** Vrai après une session fermée par le serveur, jusqu'à la connexion suivante. */
  sessionEnded: boolean;
  serverUrl: string;
  activeServerId: string | number | null;
  servers: ServerConnection[];
  /** Combien de serveurs a ce compte, retenu d'un lancement à l'autre (`servers`
   *  est vide jusqu'à la première réponse) : la barre des serveurs n'a pas à
   *  surgir après coup chez qui en a plusieurs. */
  serverCount: number;
  setServers: (servers: ServerConnection[]) => void;
  switchServer: (server: { id?: string | number; url: string } | null | undefined) => boolean;
  isAuthenticated: boolean;
  setFreshrssAuth: (serverId: string | number, serverUrl: string) => void;
  logout: (reason?: unknown) => void;
}

/**
 * La session `before` s'en va-t-elle quand `after` la remplace ? Pas si c'est
 * le même utilisateur (jeton renouvelé). Un jeton dont l'utilisateur ne se lit
 * pas compte comme un autre compte.
 */
function accountLeft(before: string | null, after: string | null): boolean {
  if (!before || after === before) return false;
  const user = jwtUserId(before);
  return !after || user === null || jwtUserId(after) !== user;
}

/**
 * Les serveurs du compte, gardés d'un lancement à l'autre : rouverte sans
 * réseau, l'app n'en montrait qu'un, sous le nom de son adresse, et les articles
 * préparés des autres étaient hors d'atteinte. Aucun secret : le navigateur n'en
 * reçoit pas. Oubliés avec la session ; la réponse du serveur les remplace.
 */
function keptServers(): ServerConnection[] {
  try {
    const kept: unknown = localStorage.getItem('frirss_backendToken') && JSON.parse(localStorage.getItem('frirss_servers') ?? '[]');
    return Array.isArray(kept) ? kept.filter((s) => s?.id != null && typeof s.url === 'string') : [];
  } catch {
    return [];
  }
}

export const useAuthStore = create<AuthState>()((set, get) => ({
  // ── Backend (FriRSS) ────────────────────────────────────────────
  backendToken: localStorage.getItem('frirss_backendToken') || null,
  backendUser: JSON.parse(localStorage.getItem('frirss_backendUser') || 'null'),

  setBackendAuth: (token, user) => {
    // Retour SSO par-dessus la session d'un autre compte : le serveur actif
    // était le sien. Sans serveur, `Login` choisit celui du nouveau compte, ou
    // propose d'en ajouter un, comme après une déconnexion.
    const left = accountLeft(get().backendToken, token);
    const kept = writeLocal('frirss_backendToken', token);
    writeLocal('frirss_backendUser', JSON.stringify(user));
    if (left) {
      localStorage.removeItem('frirss_serverUrl');
      localStorage.removeItem('frirss_activeServerId');
      localStorage.removeItem('frirss_serverCount');
      localStorage.removeItem('frirss_servers');
    }
    set({
      backendToken: token,
      backendUser: user,
      sessionEnded: false,
      ...(left ? { serverUrl: '', activeServerId: null, servers: [], serverCount: 0, isAuthenticated: false } : {}),
    });
    return kept;
  },

  sessionEnded: false,

  logoutBackend: (reason) => {
    // Invalidate the session server-side first: clearing localStorage alone
    // left the JWT valid until expiry, so a captured token kept working after
    // a logout. Called directly (the API module imports this store) with the
    // token captured before it is dropped; fire-and-forget, the local state is
    // cleared either way.
    const token = get().backendToken;
    if (token) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => { /* offline or already expired — nothing to do */ });
    }
    // Only this tab's own session: a tab left open on an older account (and
    // logged out by a 401) erased the session another tab had opened since.
    const stored = localStorage.getItem('frirss_backendToken');
    if (!stored || stored === token) {
      localStorage.removeItem('frirss_backendToken');
      localStorage.removeItem('frirss_backendUser');
      localStorage.removeItem('frirss_serverUrl');
      localStorage.removeItem('frirss_activeServerId');
      localStorage.removeItem('frirss_serverCount');
      localStorage.removeItem('frirss_servers');
    }
    set({
      backendToken: null,
      backendUser: null,
      serverUrl: '',
      isAuthenticated: false,
      activeServerId: null,
      servers: [],
      serverCount: 0,
      // Comparé, pas pris tel quel : `onClick={logout}` passerait l'événement.
      sessionEnded: reason === 'session_ended',
    });
  },

  // ── FreshRSS (active server) ────────────────────────────────────
  serverUrl: localStorage.getItem('frirss_serverUrl') || '',
  activeServerId: localStorage.getItem('frirss_activeServerId') || null,

  // List of the user's FreshRSS servers (loaded from the backend)
  servers: keptServers(),
  serverCount: Number(localStorage.getItem('frirss_serverCount')) || 0,
  setServers: (servers) => {
    writeLocal('frirss_serverCount', String(servers.length));
    // Ni sans session, ni depuis un onglet resté sur un autre compte : la copie est celle de la session gardée.
    const token = get().backendToken;
    if (token && localStorage.getItem('frirss_backendToken') === token) writeLocal('frirss_servers', JSON.stringify(servers));
    set({ servers, serverCount: servers.length });
  },

  // Switch the active FreshRSS server. The token is resolved server-side from
  // the server id, so we only need id + url here.
  switchServer: (server) => {
    if (!server?.id) return false;
    get().setFreshrssAuth(server.id, server.url);
    return true;
  },

  // isAuthenticated = backend JWT present AND a FreshRSS server is selected
  isAuthenticated:
    !!localStorage.getItem('frirss_backendToken') &&
    !!localStorage.getItem('frirss_activeServerId'),

  setFreshrssAuth: (serverId, serverUrl) => {
    writeLocal('frirss_serverUrl', serverUrl);
    writeLocal('frirss_activeServerId', String(serverId));
    set({ serverUrl, activeServerId: serverId, isAuthenticated: true });
  },

  logout: (reason) => {
    // Full logout (both layers)
    get().logoutBackend(reason === 'session_ended' ? reason : undefined);
  },
}));

/**
 * Appelle `forget` quand le compte de la session s'en va : déconnexion, ou
 * jeton d'un autre utilisateur posé sans passer par la déconnexion (retour SSO
 * qui ouvre une session alors que le navigateur gardait encore celle d'un
 * autre compte). Le même utilisateur qui se reconnecte (nouveau jeton, même
 * `userId`) ne déclenche rien : l'effacement passerait pour un réglage qu'il
 * a changé, et la synchronisation l'enverrait à son compte.
 *
 * Pour les stores qui gardent un état par compte (IA, Instapaper) : ils s'y
 * abonnent eux-mêmes, authStore ne pouvant pas les importer (api/backend
 * importe authStore).
 */
export function onSessionLeft(forget: () => void): () => void {
  return useAuthStore.subscribe((state, prev) => {
    if (accountLeft(prev.backendToken, state.backendToken)) forget();
  });
}

/**
 * Une réponse n'appartient qu'à la session qui l'a demandée : appelé avant la
 * requête, le test rendu dit, à son retour, si cette session est toujours là.
 * Faux sans session au départ.
 */
export function sessionGuard(): () => boolean {
  const token = useAuthStore.getState().backendToken;
  return () => !!token && useAuthStore.getState().backendToken === token;
}
