import { describe, it, expect } from 'vitest';
import { readOidcFragment, oidcErrorTarget, oidcErrorKey, returnCookieOf } from './oidcFragment';

// Ce que le serveur rend dans le fragment au retour du fournisseur SSO.
describe('readOidcFragment', () => {
  it('lit une connexion, une erreur de connexion, un rattachement et son échec', () => {
    expect(readOidcFragment('#oidc_token=abc', '')).toEqual({ kind: 'token', token: 'abc', proven: false });
    expect(readOidcFragment('#oidc_error=link_required')).toEqual({ kind: 'error', error: 'link_required' });
    expect(readOidcFragment('#oidc_linked=1')).toEqual({ kind: 'linked' });
    expect(readOidcFragment('#oidc_link_error=already_linked')).toEqual({ kind: 'linkError', error: 'already_linked' });
    expect(readOidcFragment('#oidc_link_ticket=a.b.c')).toEqual({ kind: 'linkTicket', ticket: 'a.b.c' });
  });

  it('ne lit rien d’autre', () => {
    expect(readOidcFragment('')).toBeNull();
    expect(readOidcFragment('#feed=1')).toBeNull();
  });
});

// Un lien fabriqué `…/#oidc_token=<jeton>` fermait la session ouverte, ou la
// remplaçait par celle de son auteur. Le serveur laisse, avec le jeton, un
// cookie qui porte sa fin : seul le navigateur qui revient du fournisseur l'a.
describe('readOidcFragment — le jeton vient-il de ce navigateur ?', () => {
  const token = `aaa.bbb.${'x'.repeat(27)}Zz09-_Zz09-_Zz09`;
  const proven = (hash: string, cookies: string) => {
    const f = readOidcFragment(hash, cookies);
    return f?.kind === 'token' && f.proven;
  };

  it('oui avec le cookie de ce jeton, seul ou parmi d’autres', () => {
    expect(returnCookieOf(token)).toBe('oidc_return_Zz09-_Zz09-_Zz09');
    expect(proven(`#oidc_token=${token}`, 'oidc_return_Zz09-_Zz09-_Zz09=1')).toBe(true);
    expect(proven(`#oidc_token=${token}`, 'a=b; oidc_return_AAAAAAAAAAAAAAAA=1; oidc_return_Zz09-_Zz09-_Zz09=1; c=%')).toBe(true);
  });

  it('non sans cookie, ou avec celui d’un autre jeton', () => {
    for (const cookies of ['', 'session=1', 'oidc_return_AAAAAAAAAAAAAAAA=1', 'xoidc_return_Zz09-_Zz09-_Zz09=1', 'oidc_return_Zz09-_Zz09-_Zz09=']) {
      expect(proven(`#oidc_token=${token}`, cookies), cookies).toBe(false);
    }
  });

  it('jamais pour un jeton dont la fin n’en est pas une', () => {
    for (const bad of ['court', `${'a'.repeat(20)};b=1`, `${'a'.repeat(20)}=1`]) {
      expect(returnCookieOf(bad), bad).toBeNull();
      expect(proven(`#oidc_token=${encodeURIComponent(bad)}`, `oidc_return_${bad.slice(-16)}=1`), bad).toBe(false);
    }
  });
});

describe('oidcErrorTarget', () => {
  // Le retour d'un rattachement annulé chez le fournisseur (ou refusé avant
  // que le serveur ait lu l'état) arrive en `oidc_error`, comme un échec de
  // connexion. Session ouverte, il ne s'affichait nulle part — puis
  // réapparaissait à l'écran de connexion après une déconnexion.
  it('session ouverte : un échec de rattachement, annoncé tout de suite', () => {
    expect(oidcErrorTarget(true)).toBe('linkToast');
  });

  it('sans session : un échec de connexion, sur l’écran de connexion', () => {
    expect(oidcErrorTarget(false)).toBe('loginScreen');
  });
});

describe('oidcErrorKey', () => {
  // Le retour SSO est limité : « trop de tentatives » n'est pas un refus du
  // fournisseur, et le message générique envoyait chercher ailleurs.
  it('nomme chaque refus du retour SSO', () => {
    expect(oidcErrorKey('too_many')).toBe('login.errorTooMany');
    expect(oidcErrorKey('unavailable')).toBe('login.errorUnavailable');
    expect(oidcErrorKey('link_required')).toBe('login.errorSsoLinkRequired');
    expect(oidcErrorKey('state_mismatch')).toBe('login.errorSso');
    expect(oidcErrorKey('foreign_return')).toBe('login.errorSso');
  });
});
