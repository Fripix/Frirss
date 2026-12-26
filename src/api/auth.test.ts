import { describe, it, expect, vi, afterEach } from 'vitest';
import axios from 'axios';

vi.mock('../stores/authStore', () => ({
  useAuthStore: { getState: () => ({ backendToken: null }) },
}));

import { TIMEOUT_DEFAULT_MS } from '../lib/requestTimeouts';
import { login } from './auth';

afterEach(() => { vi.restoreAllMocks(); });

describe('login — ClientLogin via le proxy', () => {
  // Appel axios direct, hors des deux instances bornées : il doit porter le
  // même délai qu'elles, au-dessus de l'échéance totale du proxy.
  it('borne la requête au délai par défaut', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: 'SID=x\nAuth=tok\n' });
    await expect(login('https://rss.example.com/', 'u', 'p')).resolves.toBe('tok');
    expect(post.mock.calls[0][2]?.timeout).toBe(TIMEOUT_DEFAULT_MS);
  });

  // La page de connexion d'un portail, rendue en 200, peut porter « Auth= »
  // dans un lien : ce bout de page était enregistré comme jeton FreshRSS.
  it('une page de portail n’est jamais prise pour un jeton', async () => {
    vi.spyOn(axios, 'post').mockResolvedValue({ data: '<!DOCTYPE html>\n<a href="/sso?Auth=abc">Sign in</a>\nAuth=abc' });
    await expect(login('https://rss.example.com', 'u', 'p')).rejects.toThrow('Token not found');
  });

  it('le jeton se lit quel que soit le saut de ligne, même après un avertissement PHP', async () => {
    const post = vi.spyOn(axios, 'post');
    for (const data of ['SID=u/x\r\nLSID=null\r\nAuth=u/x\r\n', '<br />\n<b>Warning</b>: x\n<br />SID=u/x\nLSID=null\nAuth=u/x\n']) {
      post.mockResolvedValue({ data });
      await expect(login('https://rss.example.com', 'u', 'p')).resolves.toBe('u/x');
    }
  });
});
