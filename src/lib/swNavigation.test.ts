import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { NAVIGATE_FALLBACK_ALLOWLIST, NAVIGATE_FALLBACK_DENYLIST, servesAppShell } from './swNavigation';

// Issue #47, second constat : le service worker servait la coque à TOUTE
// navigation hors `/api/`, y compris au retour de la connexion du proxy
// d'accès (`/cdn-cgi/access/authorized?…` de Cloudflare Access), qui doit
// atteindre le réseau pour poser son cookie. La reconnexion ne pouvait pas
// aboutir tant que le service worker était là.
describe('service worker — quelles navigations reçoivent la coque', () => {
  it('le retour de connexion d’un proxy d’accès va au réseau', () => {
    expect(servesAppShell('/cdn-cgi/access/authorized?token=x&redirect_url=%2Fapi%2Freauth')).toBe(false);
    // oauth2-proxy, avant-poste Authentik, Pomerium : sur l'hôte de l'app.
    expect(servesAppShell('/oauth2/start?rd=%2F')).toBe(false);
    expect(servesAppShell('/oauth2/callback?code=x&state=y')).toBe(false);
    expect(servesAppShell('/outpost.goauthentik.io/callback?X-authentik-auth-callback=true')).toBe(false);
    expect(servesAppShell('/.pomerium/callback/?x=1')).toBe(false);
  });

  // Ce que l'app produit elle-même (`formatArticleLink` : `/` ou `/?…`) doit
  // rester servi hors ligne par la coque.
  it('les adresses de l’app gardent la coque (hors ligne compris)', () => {
    expect(servesAppShell('/')).toBe(true);
    expect(servesAppShell('/?server=2&article=abc')).toBe(true);
    expect(servesAppShell('/?article=tag%3Agoogle.com%2C2005%3Areader%2Fitem%2F1')).toBe(true);
    expect(servesAppShell('/?local=1')).toBe(true);
  });

  it('l’API ne reçoit jamais la coque', () => {
    expect(servesAppShell('/api/auth/oidc/login')).toBe(false);
    expect(servesAppShell('/api/auth/oidc/callback?code=x&state=y')).toBe(false);
    expect(servesAppShell('/api/reauth')).toBe(false);
    expect(servesAppShell('/api/reauth?local=1')).toBe(false);
  });

  it('vite.config.js utilise ces listes pour le repli de navigation', () => {
    const config = fs.readFileSync(path.resolve(__dirname, '../../vite.config.js'), 'utf8');
    expect(config).toMatch(/navigateFallbackAllowlist: NAVIGATE_FALLBACK_ALLOWLIST/);
    expect(config).toMatch(/navigateFallbackDenylist: NAVIGATE_FALLBACK_DENYLIST/);
    expect(NAVIGATE_FALLBACK_ALLOWLIST.length).toBeGreaterThan(0);
    expect(NAVIGATE_FALLBACK_DENYLIST.length).toBeGreaterThan(0);
  });
});
