import axios, { type InternalAxiosRequestConfig } from 'axios';
import { useAuthStore } from '../stores/authStore';
import { endsCurrentSession } from '../lib/loginErrors';
import { TIMEOUT_DEFAULT_MS } from '../lib/requestTimeouts';
import { hasUpstreamMark, noteProxyAnswer } from '../lib/upstreamMark';
import { isHtmlPage, PortalPageError, XHR_HEADERS } from '../lib/outerAuth';
import { isProxyUrl, proxyReadUrl } from '../lib/proxyAddress';
import { outerAuthGuard } from './outerAuthGuard';

declare module 'axios' {
  interface AxiosRequestConfig {
    /** Lecture de la liste affichée : elle a son adresse (`proxyReadUrl`). */
    shown?: boolean;
  }
}

// Borné au-dessus de l'échéance totale du proxy (`src/lib/requestTimeouts.ts`) :
// le serveur répond toujours 504 avant que ce délai n'abandonne la requête.
// Images et favicons passent par ici et héritent du même délai.
// `X-Requested-With` : un proxy d'accès placé devant FriRSS (Cloudflare Access)
// répond alors 401 au lieu de rediriger vers sa connexion (issue #47).
const client = axios.create({ timeout: TIMEOUT_DEFAULT_MS, headers: { ...XHR_HEADERS } });

// All FreshRSS calls are routed through the same-origin backend proxy
// (/api/proxy) to avoid cross-origin CORS/preflight. The target travels in a
// header; the FreshRSS token is injected server-side from X-Server-Id (it
// never reaches the client). Auth to our backend uses the JWT.
client.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const { serverUrl, activeServerId, backendToken } = useAuthStore.getState();
  if (serverUrl && config.url) {
    let fullUrl = config.url.startsWith('http')
      ? config.url
      : `${serverUrl}${config.url}`;
    // Fold axios params into the target URL (the proxy is the real request URL)
    if (config.params) {
      const qs = new URLSearchParams(config.params).toString();
      if (qs) fullUrl += (fullUrl.includes('?') ? '&' : '?') + qs;
      config.params = undefined;
    }
    config.headers['X-Proxy-Target'] = fullUrl;
    if (activeServerId) config.headers['X-Server-Id'] = String(activeServerId);
    config.url = config.method === 'get' ? proxyReadUrl(config.shown) : '/api/proxy';
    config.baseURL = undefined;
  }
  if (backendToken) {
    config.headers.Authorization = `Bearer ${backendToken}`;
  }
  return config;
});

// Ne fermer la session FriRSS que sur NOTRE propre 401.
//
// Deux couches d'authentification sans rapport passent par ce client : le
// compte FriRSS (le JWT qui protège `/api/*`) et le serveur FreshRSS rattaché
// (API Google Reader). Le proxy relaie le statut amont TEL QUEL, donc un 401
// de FreshRSS — session expirée là-bas, mot de passe d'API changé ou jamais
// défini — arrivait ici avec le même statut que l'expiration de notre JWT et
// déconnectait l'utilisateur de FriRSS. Une panne d'une couche fermait la
// session de l'autre.
//
// `isBackendAuthFailure` (`src/lib/loginErrors.ts`) reconnaît les 401 de
// `server/middleware/auth.ts` par leurs messages, et un test y relit le
// middleware pour rougir si les deux listes divergent. Tout autre 401 est
// rejeté normalement, sans toucher à la session. Et un 401 reçu pour un jeton
// remplacé depuis ne ferme pas la session suivante (`endsCurrentSession`).
client.interceptors.response.use(
  (response) => {
    if (isProxyUrl(response.config?.url)) noteProxyAnswer(response);
    // Aucun appel de ce client n'attend une page. Prise pour une réponse, elle
    // valait « reçu » pour une écriture : la file hors ligne se vidait sans que
    // FreshRSS ait rien eu. Marquée, elle vient de l'adresse de FreshRSS
    // (maintenance) : une panne passagère, comme un 5xx. Sans marque : le portail.
    if (isHtmlPage(response.data)) {
      if (hasUpstreamMark(response)) return Promise.reject(new Error('FreshRSS answered with a page'));
      const error = new PortalPageError(response.config);
      void outerAuthGuard.noteFailure(error);
      return Promise.reject(error);
    }
    return response;
  },
  (error) => {
    if (isProxyUrl(error?.config?.url)) noteProxyAnswer(error.response);
    const auth = useAuthStore.getState();
    if (endsCurrentSession(error, auth.backendToken)) {
      auth.logout('session_ended');
    } else {
      // Un refus qui n'est pas le nôtre peut venir d'un proxy placé devant
      // FriRSS : le garde le vérifie et, si c'est lui, ramène à sa connexion.
      void outerAuthGuard.noteFailure(error);
    }
    return Promise.reject(error);
  }
);

export default client;
