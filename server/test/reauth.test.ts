import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../index.js';

// Issue #47 : après la connexion au proxy d'accès placé devant FriRSS, le
// navigateur revient sur l'adresse qui l'y avait envoyé. Elle est sous
// `/api/` pour échapper au service worker (qui servirait sa coque en cache
// à `/`) ET pour passer par le proxy même s'il ne protège que l'API. Elle
// doit ramener dans l'application, sans jamais mener ailleurs.
describe('GET /api/reauth — retour dans l’app après la connexion au proxy', () => {
  it('redirige vers l’application, sans session FriRSS', async () => {
    const res = await request(app).get('/api/reauth');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/');
  });

  it('garde la requête : lien d’article, ?local=1', async () => {
    const art = await request(app).get('/api/reauth?server=2&article=abc');
    expect(art.status).toBe(302);
    expect(art.headers.location).toBe('/?server=2&article=abc');
    const local = await request(app).get('/api/reauth?local=1');
    expect(local.headers.location).toBe('/?local=1');
  });

  it('ne mène jamais vers un autre hôte', async () => {
    for (const q of ['?//evil.example', '?/\\evil.example', '?x=https://evil.example', '?%2F%2Fevil.example']) {
      const res = await request(app).get(`/api/reauth${q}`);
      expect(res.status, q).toBe(302);
      expect(res.headers.location.startsWith('/?'), q).toBe(true);
      expect(new URL(res.headers.location, 'https://app.example').host, q).toBe('app.example');
    }
  });

  it('une méthode autre que GET n’y fait rien', async () => {
    const res = await request(app).post('/api/reauth');
    expect(res.status).toBe(404);
  });
});

// La sonde du client (`src/lib/outerAuth.ts`) lit un 401 ou une redirection
// sur `/api/auth/status` comme le refus d'un proxy placé devant FriRSS : la
// route doit rester publique et répondre elle-même, sans session.
describe('GET /api/auth/status — la sonde du proxy d’accès', () => {
  it('répond 200 sans session, sans redirection', async () => {
    const res = await request(app).get('/api/auth/status').set('X-Requested-With', 'XMLHttpRequest');
    expect(res.status).toBe(200);
    expect(res.headers.location).toBeUndefined();
  });
});
