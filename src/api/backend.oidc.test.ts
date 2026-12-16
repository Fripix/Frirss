// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { startOidcLogin } from './backend';

// La redirection vers la connexion externe perd l'adresse : le lien d'article
// est gardé pour le retour.
describe('backend — connexion externe et lien d’article', () => {
  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it("garde le lien d'article avant de partir", () => {
    // Fausse adresse : jsdom ne sait pas naviguer vers une autre page.
    const fake = { search: '?article=5', href: '/?article=5' };
    vi.stubGlobal('location', fake);
    startOidcLogin();
    expect(sessionStorage.getItem('frirss_pendingArticleLink')).toBe('?article=5');
    expect(fake.href).toBe('/api/auth/oidc/login');
  });
});
