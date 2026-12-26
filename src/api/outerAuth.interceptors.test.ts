// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Issue #47 : derrière un proxy d'accès expiré (Cloudflare Access sur tout
// l'hôte), chaque appel `/api` échouait — 302 bloqué par la CSP, ou 401 avec
// `X-Requested-With` — et l'app restait sur sa coque en cache, sans jamais
// montrer la page de connexion du proxy. Les intercepteurs des deux clients
// doivent annoncer `X-Requested-With` et, sur un échec qui n'est pas le leur,
// interroger `/api/auth/status` pour savoir si c'est le proxy qui refuse.
const logout = vi.fn();
const logoutBackend = vi.fn();
vi.mock('../stores/authStore', () => ({
  useAuthStore: {
    getState: () => ({ serverUrl: '', activeServerId: null, backendToken: null, logout, logoutBackend }),
  },
}));

import client from './client';
import backend from './backend';

type Handlers = { handlers: { rejected: (e: unknown) => Promise<unknown> }[] };
const rejectedOf = (instance: typeof client) =>
  (instance.interceptors.response as unknown as Handlers).handlers[0].rejected;

const fetchMock = vi.fn();
let clock = 0;

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ type: 'basic', status: 200, text: async () => '{}' });
  vi.stubGlobal('fetch', fetchMock);
  // Chaque test hors de la pause entre deux sondes.
  clock += 10 * 60_000;
  vi.spyOn(Date, 'now').mockReturnValue(clock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('intercepteurs — un proxy d’accès devant FriRSS (issue #47)', () => {
  it('les clients axios annoncent X-Requested-With (Access répond alors 401, pas 302)', () => {
    expect(client.defaults.headers['X-Requested-With']).toBe('XMLHttpRequest');
    expect(backend.defaults.headers['X-Requested-With']).toBe('XMLHttpRequest');
  });

  for (const [name, instance] of [['client', client], ['backend', backend]] as const) {
    it(`${name} : un 401 étranger interroge /api/auth/status sans suivre de redirection`, async () => {
      const err = { response: { status: 401, data: '' } };
      await expect(rejectedOf(instance)(err)).rejects.toBe(err);
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('/api/auth/status');
      expect(init.redirect).toBe('manual');
      expect((init.headers as Record<string, string>)['X-Requested-With']).toBe('XMLHttpRequest');
    });

    it(`${name} : notre propre 401 ferme la session FriRSS, sans sonde`, async () => {
      const err = { response: { status: 401, data: { error: 'Session expired' } } };
      await expect(rejectedOf(instance)(err)).rejects.toBe(err);
      await flush();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  }
});
