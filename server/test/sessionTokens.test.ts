import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../index.js';
import db, { getJwtSecret } from '../db.js';

let id = 0;
let token = '';
const PW = 'secret123';
const bearer = (value: string) => ({ Authorization: `Bearer ${value}` });
const me = async (value: string) => (await request(app).get('/api/auth/me').set(bearer(value))).status;
const login = async () => (await request(app).post('/api/auth/login').send({ username: 'root', password: PW })).body.token as string;

beforeAll(async () => {
  const res = await request(app).post('/api/auth/register').send({ username: 'root', password: PW, email: 'root@example.com' });
  id = res.body.user.id;
});
beforeEach(async () => { token = await login(); });

/*
 * REG-005 (1.3.2) : la vérification acceptait tout algorithme compatible avec
 * la clé. Les jetons sont en base et signés de la vraie clé : seul
 * l'algorithme peut les faire refuser.
 */
describe('un jeton de session ne vaut que signé en HS256', () => {
  const withSession = (value: string) => {
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)')
      .run(value, id, new Date(Date.now() + 60_000).toISOString());
    return value;
  };

  it('HS256, la même construction : accepté', async () => {
    expect(await me(withSession(jwt.sign({ userId: id }, getJwtSecret(), { algorithm: 'HS256' })))).toBe(200);
  });

  it.each(['HS384', 'HS512'] as const)('%s, avec la vraie clé : refusé', async (algorithm) => {
    expect(await me(withSession(jwt.sign({ userId: id }, getJwtSecret(), { algorithm })))).toBe(401);
  });

  it('sans signature (`alg: none`) : refusé', async () => {
    expect(await me(withSession(jwt.sign({ userId: id }, '', { algorithm: 'none' })))).toBe(401);
  });
});

/*
 * REG-007 (1.4.0) : se déconnecter n'effaçait que le stockage du navigateur ;
 * un jeton capturé avant restait valable jusqu'à son expiration. La moitié
 * navigateur est dans `src/stores/authStore.multitab.test.ts`.
 */
describe('se déconnecter ferme la session côté serveur', () => {
  it('le jeton ne vaut plus rien, sur aucune route', async () => {
    expect(await me(token)).toBe(200);
    expect((await request(app).post('/api/auth/logout').set(bearer(token))).status).toBe(200);
    const routes = ['/api/auth/me', '/api/servers', '/api/preferences', '/api/admin/users', '/api/admin/settings',
      '/api/ai/config', '/api/instapaper', '/api/proxy', '/api/favicon', '/api/extract?url=https%3A%2F%2Fexample.com'];
    for (const url of routes) {
      const res = await request(app).get(url).set(bearer(token));
      expect([url, res.status, res.body.error]).toEqual([url, 401, 'Session expired']);
    }
  });

  it('les autres appareils du compte restent connectés, et on peut se reconnecter', async () => {
    const phone = await login();
    await request(app).post('/api/auth/logout').set(bearer(token));
    expect(await me(phone)).toBe(200);
    expect(await me(await login())).toBe(200);
  });
});

/*
 * Un appareil perdu se ferme sans changer de mot de passe (Préférences →
 * Compte), et sans se déconnecter soi-même.
 */
describe('fermer mes autres sessions', () => {
  const closeOthers = (value: string) => request(app).post('/api/auth/logout-others').set(bearer(value));

  it('les autres appareils sont fermés, pas celui-ci, et la réponse dit combien', async () => {
    await closeOthers(token);
    const phone = await login();
    const tablet = await login();
    const res = await closeOthers(token);
    expect([res.status, res.body]).toEqual([200, { ok: true, closed: 2 }]);
    expect([await me(phone), await me(tablet), await me(token)]).toEqual([401, 401, 200]);
    expect((await closeOthers(token)).body).toEqual({ ok: true, closed: 0 });
  });

  it('une session déjà expirée ne compte pas comme un appareil', async () => {
    await closeOthers(token);
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run('vieux', id, new Date(Date.now() - 60_000).toISOString());
    expect((await closeOthers(token)).body.closed).toBe(0);
    expect(db.prepare('SELECT 1 FROM sessions WHERE token = ?').get('vieux')).toBeUndefined();
  });

  it('un autre compte n’est pas touché, et sans session : 401', async () => {
    const other = Number(db.prepare("INSERT INTO users (username, auth_provider) VALUES ('alice', 'oidc')").run().lastInsertRowid);
    const theirs = jwt.sign({ userId: other }, getJwtSecret(), { algorithm: 'HS256' });
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(theirs, other, new Date(Date.now() + 60_000).toISOString());
    await closeOthers(token);
    expect(await me(theirs)).toBe(200);
    expect((await request(app).post('/api/auth/logout-others')).status).toBe(401);
  });
});
