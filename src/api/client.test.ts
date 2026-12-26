import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';

// L'intercepteur appelle `logout()` sur le store d'authentification ; on ne
// veut ni sa persistance ni son vrai effet, seulement savoir s'il a été
// appelé. Les champs lus par l'intercepteur de requête sont vides : aucune
// requête n'est émise ici, seul le chemin d'erreur est exercé.
const logout = vi.fn();
let backendToken: string | null = null;
vi.mock('../stores/authStore', () => ({
  useAuthStore: {
    getState: () => ({ serverUrl: '', activeServerId: null, backendToken, logout }),
  },
}));

import { BACKEND_AUTH_MARKERS } from '../lib/loginErrors';
import { TIMEOUT_DEFAULT_MS } from '../lib/requestTimeouts';
import { isFreshrssRefusal, __resetUpstreamMarkForTests } from '../lib/upstreamMark';
import client from './client';

/**
 * Le gestionnaire d'erreur de l'intercepteur de réponse, tel qu'axios le
 * garde. On l'exerce directement : monter un vrai serveur pour observer un
 * appel à `logout` coûterait bien plus que ce que ce test vérifie.
 */
const rejected = (
  client.interceptors.response as unknown as {
    handlers: { rejected: (e: unknown) => Promise<unknown> }[];
  }
).handlers[0].rejected;

const proxyError = (status: number, data: unknown) => ({ response: { status, data } });

const reject = async (err: unknown): Promise<unknown> => {
  // L'intercepteur doit TOUJOURS rejeter : il ne fait que décider s'il
  // déconnecte au passage.
  await expect(rejected(err)).rejects.toBe(err);
  return err;
};

beforeEach(() => {
  logout.mockClear();
});

describe('client — l’intercepteur de réponse et les deux couches d’authentification', () => {
  // Le compte FriRSS (JWT sur `/api/*`) et le serveur FreshRSS rattaché sont
  // deux couches sans rapport. Le proxy relaie le statut amont TEL QUEL : un
  // 401 de FreshRSS — session expirée là-bas, mot de passe d'API changé —
  // arrivait donc avec le même statut que l'expiration de notre JWT, et
  // déconnectait l'utilisateur de FriRSS pour une panne qui ne le concernait
  // pas. Deux couches, une seule réaction.
  it('déconnecte quand le 401 est le nôtre', async () => {
    for (const marker of BACKEND_AUTH_MARKERS) {
      logout.mockClear();
      await reject(proxyError(401, { error: marker }));
      expect(logout, marker).toHaveBeenCalledTimes(1);
      // L'écran de connexion doit pouvoir dire pourquoi il revient.
      expect(logout, marker).toHaveBeenCalledWith('session_ended');
    }
  });

  it('ne touche pas à la session quand le 401 vient de FreshRSS', async () => {
    await reject(proxyError(401, 'Unauthorized!'));
    expect(logout).not.toHaveBeenCalled();
  });

  it('ne touche pas à la session sur un corps illisible', async () => {
    // `responseType: 'blob'` / `'arraybuffer'` (images, favicons) : rien à
    // lire. Ne rien affirmer coûte une requête en erreur ; se tromper coûte la
    // session.
    await reject(proxyError(401, new ArrayBuffer(8)));
    expect(logout).not.toHaveBeenCalled();
  });

  it('ne déconnecte sur aucun autre statut', async () => {
    for (const status of [400, 403, 429, 500, 502]) {
      await reject(proxyError(status, { error: 'Token required' }));
    }
    await reject(new Error('Network Error'));
    expect(logout).not.toHaveBeenCalled();
  });
});

describe('client — délai', () => {
  // Tout passe par `/api/proxy`, dont l'échéance totale (60 s) répond 504 :
  // le client attend plus longtemps, pour toujours recevoir cette réponse.
  it('borne tout appel proxifié au délai par défaut', () => {
    expect(client.defaults.timeout).toBe(TIMEOUT_DEFAULT_MS);
  });

  it('ne déconnecte pas sur un délai dépassé (ECONNABORTED)', async () => {
    await reject(new AxiosError(`timeout of ${TIMEOUT_DEFAULT_MS}ms exceeded`, AxiosError.ECONNABORTED));
    expect(logout).not.toHaveBeenCalled();
  });
});

// Même règle que `backend.ts` : un 401 reçu pour un jeton qui n'est plus celui
// en place (requête partie avant un retour SSO ou un renouvellement) ne ferme
// pas la session ouverte depuis.
describe('client — un 401 ne ferme que la session à laquelle il répond', () => {
  afterEach(() => { backendToken = null; });
  const sentWith = (token: string, error: string) => ({
    config: { headers: new AxiosHeaders({ Authorization: `Bearer ${token}` }) },
    response: { status: 401, data: { error } },
  });

  it('déconnecte quand le 401 répond au jeton en place', async () => {
    backendToken = 'A';
    await reject(sentWith('A', 'Invalid token'));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('ignore le 401 d’une requête partie avec un jeton remplacé depuis', async () => {
    backendToken = 'B';
    await reject(sentWith('A', 'Invalid token'));
    expect(logout).not.toHaveBeenCalled();
  });
});

// La marque de `/api/proxy` se retient au passage de chaque réponse ; une
// requête partie hors du proxy (sans serveur) ne dit rien de lui.
describe('client — retient si le serveur marque ses réponses', () => {
  const fulfilled = (client.interceptors.response as unknown as {
    handlers: { fulfilled: (r: unknown) => unknown }[];
  }).handlers[0].fulfilled;
  const portal = { response: { status: 401, headers: {}, data: '' } };

  it('réponse réussie, puis échec, puis réponse d’ailleurs', async () => {
    __resetUpstreamMarkForTests();
    expect(isFreshrssRefusal(portal)).toBe(true);
    const marked = { status: 200, headers: { 'x-frirss-upstream': '1' }, config: { url: '/api/proxy' } };
    expect(fulfilled(marked)).toBe(marked);
    expect(isFreshrssRefusal(portal)).toBe(false);
    fulfilled({ status: 200, headers: {}, data: {}, config: { url: '/ailleurs' } });
    expect(isFreshrssRefusal(portal)).toBe(false);
    fulfilled({ status: 200, headers: {}, data: {}, config: { url: '/api/proxy' } });
    expect(isFreshrssRefusal(portal)).toBe(true);
    await reject({ config: { url: '/api/proxy' }, response: { status: 502, headers: { 'x-frirss-upstream': '0' }, data: '' } });
    expect(isFreshrssRefusal(portal)).toBe(false);
    __resetUpstreamMarkForTests();
  });
});
