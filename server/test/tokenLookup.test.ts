import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../index.js';
import db, { getJwtSecret } from '../db.js';
import { BACKEND_AUTH_MARKERS } from '../../src/lib/loginErrors.js';

/*
 * `jwt.verify` analyse l'en-tête et le contenu d'un jeton AVANT de vérifier sa
 * signature : du JSON choisi par un inconnu. La session, cherchée d'abord par
 * le jeton brut, écarte tout jeton que le serveur n'a pas émis.
 */
let token = '';
let id = 0;
beforeAll(async () => {
  const res = await request(app).post('/api/auth/register').send({ username: 'owner', password: 'secret123', email: 'owner@example.com' });
  token = res.body.token;
  id = res.body.user.id;
});
const me = (value: string) => request(app).get('/api/auth/me').set('Authorization', `Bearer ${value}`);
const store = (value: string, expires: Date) =>
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(value, id, expires.toISOString());
const later = () => new Date(Date.now() + 60_000);

describe('requireAuth — la session d’abord, le contenu du jeton ensuite', () => {
  it('n’analyse pas un jeton inconnu, et le refuse comme une session fermée', async () => {
    const verify = vi.spyOn(jwt, 'verify');
    try {
      for (const bad of ['x', 'a.b.c', jwt.sign({ userId: id }, 'autre-secret'), jwt.sign({ userId: id, jti: 'jamais-émis' }, getJwtSecret())]) {
        const res = await me(bad);
        expect(res.status, bad).toBe(401);
        expect(BACKEND_AUTH_MARKERS, bad).toContain(res.body.error);
      }
      expect(verify).not.toHaveBeenCalled();
    } finally {
      verify.mockRestore();
    }
  });

  it('ouvre une vraie session', async () => {
    expect((await me(token)).status).toBe(200);
  });

  it('refuse toujours un jeton expiré, mal signé ou sans algorithme, même connu en base', async () => {
    const expired = jwt.sign({ userId: id, jti: 'e' }, getJwtSecret(), { expiresIn: -10 });
    const forged = jwt.sign({ userId: id, jti: 'f' }, 'autre-secret');
    const none = jwt.sign({ userId: id, jti: 'n' }, '', { algorithm: 'none' });
    for (const bad of [expired, forged, none]) {
      store(bad, later());
      const res = await me(bad);
      expect(res.status).toBe(401);
      expect(BACKEND_AUTH_MARKERS).toContain(res.body.error);
    }
  });

  it('une session échue est refusée, et sa ligne retirée', async () => {
    const old = jwt.sign({ userId: id, jti: 'o' }, getJwtSecret());
    store(old, new Date(Date.now() - 1000));
    expect((await me(old)).body.error).toBe('Session expired');
    expect(db.prepare('SELECT 1 FROM sessions WHERE token = ?').get(old)).toBeUndefined();
  });
});
