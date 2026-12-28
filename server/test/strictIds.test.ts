import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import db from '../db.js';
import { parseId } from '../validate.js';

/*
 * « 1\0 » n'est pas un nombre pour JavaScript (`Number` rend NaN) mais vaut 1
 * pour SQLite : la garde « pas votre propre compte » laissait passer
 * `/users/1%00`, et l'écriture visait bien le compte 1. Le seul admin pouvait
 * ainsi se rétrograder ou se supprimer. Un identifiant n'a qu'une écriture.
 */
let token = '';
let id = 0;
let eve = 0;
let server = 0;
let provider = 0;
const auth = () => ({ Authorization: `Bearer ${token}` });
/** Les écritures qu'une base ou `Number` rapprochent de `n` sans que ce soit lui. */
const forms = (n: number) => [`${n}%00`, `${n}%00x`, `0${n}`, `${n}.0`, `+${n}`, `%20${n}`, `${n}%20`, `${n}e0`, `0x${n}`, `-${n}`, '0', 'NaN', '9'.repeat(30), `${n}%0a`];

beforeAll(async () => {
  const me = await request(app).post('/api/auth/register').send({ username: 'root', password: 'secret123', email: 'root@example.com' });
  token = me.body.token;
  id = me.body.user.id;
  eve = (await request(app).post('/api/admin/users').set(auth())
    .send({ username: 'eve', password: 'secret123', email: 'eve@example.com' })).body.user.id;
  server = (await request(app).post('/api/servers').set(auth())
    .send({ url: 'https://rss.example.com', freshrssUser: 'root', freshrssToken: 'jeton' })).body.server.id;
  provider = (await request(app).post('/api/admin/ai/providers').set(auth())
    .send({ name: 'P', type: 'openai', baseUrl: 'https://ai.example.com', model: 'm' })).body.provider.id;
});

describe('parseId', () => {
  it('n’accepte que l’écriture décimale d’un entier positif', () => {
    expect(parseId('1')).toBe(1);
    expect(parseId('907')).toBe(907);
    for (const f of forms(1)) expect(parseId(decodeURIComponent(f)), f).toBeNull();
    for (const v of ['', undefined, null, 1, ['1'], { id: 1 }]) expect(parseId(v)).toBeNull();
  });
});

describe('le seul admin ne peut toucher à son propre compte sous aucune écriture', () => {
  it('ni se rétrograder, ni se désactiver, ni se supprimer', async () => {
    for (const f of forms(id)) {
      const url = `/api/admin/users/${f}`;
      expect((await request(app).put(url).set(auth()).send({ role: 'user' })).status, f).toBe(404);
      expect((await request(app).put(url).set(auth()).send({ active: false })).status, f).toBe(404);
      expect((await request(app).delete(url).set(auth())).status, f).toBe(404);
    }
    expect((await request(app).put(`/api/admin/users/${id}`).set(auth()).send({ role: 'user' })).status).toBe(400);
    expect((await request(app).delete(`/api/admin/users/${id}`).set(auth())).status).toBe(400);
    expect(db.prepare('SELECT role, active FROM users WHERE id = ?').get(id)).toEqual({ role: 'admin', active: 1 });
  });

  it('ni fermer sa session en changeant son mot de passe', async () => {
    const res = await request(app).put(`/api/admin/users/${id}%00/password`).set(auth()).send({ password: 'nouveau-secret' });
    expect(res.status).toBe(404);
    expect((await request(app).get('/api/auth/me').set(auth())).status).toBe(200);
  });
});

describe('toute route à identifiant refuse les autres écritures', () => {
  it('comptes, serveurs, fournisseurs et clés IA : 404, rien de changé', async () => {
    await request(app).put('/api/admin/ai/settings').set(auth()).send({ enabled: true, userKeysAllowed: true });
    const routes: Array<['put' | 'post' | 'delete' | 'get', (f: string) => string, object?]> = [
      ['put', (f) => `/api/admin/users/${f}`, { displayName: 'x' }],
      ['delete', (f) => `/api/admin/users/${f}/sso`],
      ['put', (f) => `/api/servers/${f}`, { name: 'x' }],
      ['delete', (f) => `/api/servers/${f}`],
      ['put', (f) => `/api/servers/${f}/default`],
      ['post', (f) => `/api/servers/${f}/actualize`],
      ['get', (f) => `/api/servers/${f}/actualize`],
      ['put', (f) => `/api/admin/ai/providers/${f}`, { name: 'x' }],
      ['delete', (f) => `/api/admin/ai/providers/${f}`],
      ['post', (f) => `/api/admin/ai/providers/${f}/test`],
      ['put', (f) => `/api/ai/keys/${f}`, { key: 'k' }],
    ];
    for (const [verb, url, body] of routes) {
      const n = url('1').includes('/servers/') ? server : url('1').includes('/ai/') ? provider : id;
      for (const f of forms(n)) {
        const res = await request(app)[verb](url(f)).set(auth()).send(body);
        expect(res.status, `${verb} ${url(f)}`).toBe(404);
        expect(res.body.error, `${verb} ${url(f)}`).toBeTruthy();
      }
    }
    expect((await request(app).get('/api/servers').set(auth())).body.servers).toMatchObject([{ id: server, name: 'https://rss.example.com' }]);
    expect((await request(app).get('/api/admin/ai/providers').set(auth())).body.providers).toMatchObject([{ id: provider, name: 'P' }]);
  });

  it('sans jeton, un identifiant mal écrit reste un 401', async () => {
    expect((await request(app).delete(`/api/admin/users/${id}%00`)).status).toBe(401);
    expect((await request(app).delete(`/api/servers/${server}%00`)).status).toBe(401);
  });

  it('l’écriture normale marche, et l’identifiant d’une consigne de résumé n’est pas un nombre', async () => {
    expect((await request(app).put(`/api/admin/users/${eve}`).set(auth()).send({ displayName: 'Eve' })).body.user.display_name).toBe('Eve');
    expect((await request(app).put(`/api/servers/${server}`).set(auth()).send({ name: 'Mon serveur' })).status).toBe(200);
    expect((await request(app).put(`/api/ai/keys/${provider}`).set(auth()).send({ key: 'k' })).status).toBe(200);
    expect((await request(app).put(`/api/admin/ai/providers/${provider}`).set(auth()).send({ name: 'Q' })).status).toBe(200);
    const profile = (await request(app).post('/api/admin/ai/summary-profiles').set(auth()).send({ name: 'Bref', text: 'Sois bref.' })).body.profile;
    expect((await request(app).put(`/api/admin/ai/summary-profiles/${profile.id}`).set(auth()).send({ name: 'Court' })).status).toBe(200);
    expect((await request(app).delete(`/api/admin/ai/summary-profiles/${profile.id}`).set(auth())).status).toBe(200);
  });
});
