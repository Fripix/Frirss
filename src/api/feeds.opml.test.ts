// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';

vi.mock('../stores/authStore', () => ({
  useAuthStore: { getState: () => ({ serverUrl: 'https://rss.example', activeServerId: '1', backendToken: 'jwt', logout: vi.fn() }) },
}));

import client from './client';
import { exportOpml, importOpml } from './feeds';

const OPML = '<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><body/></opml>';
let sent: InternalAxiosRequestConfig;
let answer: unknown;
beforeEach(() => {
  client.defaults.adapter = async (config) => {
    sent = config;
    return { status: 200, statusText: '', data: answer, headers: new AxiosHeaders(), config } as AxiosResponse;
  };
});
const blob = (text: string, type: string) => Object.assign(new Blob([text], { type }), { text: async () => text });

describe('liste des flux en OPML', () => {
  // Lu en texte, `client.ts` prenait ce XML (`<?xml…`) pour la page d'un portail.
  it('l’export se lit en fichier, et passe le garde des pages', async () => {
    answer = blob(OPML, 'application/xml');
    expect(await exportOpml()).toBe(answer);
    expect(sent.responseType).toBe('blob');
    expect(sent.headers['X-Proxy-Target']).toBe('https://rss.example/api/greader.php/reader/api/0/subscription/export');
  });

  it('une réponse qui n’est pas de l’OPML n’est pas enregistrée', async () => {
    answer = blob('Service Unavailable', 'text/plain');
    await expect(exportOpml()).rejects.toThrow();
    answer = blob('<html></html>', 'text/html');
    await expect(exportOpml()).rejects.toThrow();
  });

  // En formulaire, le serveur y ajouterait son jeton et casserait le fichier.
  it('l’import envoie les octets tels quels, en XML', async () => {
    answer = 'OK';
    const bytes = new TextEncoder().encode(OPML).buffer as ArrayBuffer;
    await importOpml(bytes);
    expect(sent.method).toBe('post');
    expect(sent.data).toBe(bytes);
    expect(String(sent.headers['Content-Type'])).toBe('application/xml');
    expect(sent.headers['X-Proxy-Target']).toBe('https://rss.example/api/greader.php/reader/api/0/subscription/import');
  });
});
