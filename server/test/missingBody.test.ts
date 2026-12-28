import { describe, it, expect, beforeAll, vi, afterEach } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import db from '../db.js';

/*
 * Un corps absent, ou d'un autre type que JSON, laisse `req.body` indéfini :
 * le déstructurer levait, donc un 500 (et la page HTML d'Express sur les
 * routes admin) pour une faute du client. Même chose quand deux créations du
 * même nom se croisaient pendant le hachage du mot de passe.
 */
let token = '';
let id = 0;
const auth = () => ({ Authorization: `Bearer ${token}` });
beforeAll(async () => {
  const me = await request(app).post('/api/auth/register').send({ username: 'root', password: 'secret123', email: 'root@example.com' });
  token = me.body.token;
  id = me.body.user.id;
});
afterEach(() => vi.restoreAllMocks());

describe('corps absent ou qui n’est pas du JSON', () => {
  const routes: Array<['post' | 'put', string, number]> = [
    ['post', '/api/auth/register', 400],
    ['post', '/api/admin/users', 400],
    ['put', '/api/admin/users/:id/password', 400],
    // Aucun champ à changer : même réponse que `{}`.
    ['put', '/api/admin/users/:id', 200],
  ];
  it.each(routes)('%s %s : la réponse d’un corps vide, en JSON', async (verb, route, status) => {
    const url = route.replace(':id', String(id));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sent = [
      await request(app)[verb](url).set(auth()),
      await request(app)[verb](url).set(auth()).set('Content-Type', 'text/plain').send('username=x'),
      await request(app)[verb](url).set(auth()).type('form').send('username=x&password=secret123'),
      await request(app)[verb](url).set(auth()).send({}),
      await request(app)[verb](url).set(auth()).send([]),
    ];
    for (const res of sent) {
      expect(res.status).toBe(status);
      expect(res.type).toBe('application/json');
    }
    expect(err).not.toHaveBeenCalled();
    expect(db.prepare('SELECT username, role, active FROM users').all()).toEqual([{ username: 'root', role: 'admin', active: 1 }]);
  });
});

describe('le même nom créé plusieurs fois à la fois', () => {
  it('par l’admin : un seul compte, les autres reçoivent « nom pris »', async () => {
    const create = () => request(app).post('/api/admin/users').set(auth())
      .send({ username: 'jumeau', password: 'secret123', email: 'j@example.com' });
    const all = await Promise.all([create(), create(), create()]);
    expect(all.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(all.filter((r) => r.status === 409).map((r) => r.body.error)).toEqual(['Username already taken', 'Username already taken']);
  });

  it('par l’admin et par une inscription : un seul compte', async () => {
    await request(app).put('/api/admin/settings').set(auth()).send({ registrationEnabled: true });
    const body = { username: 'croise', password: 'secret123', email: 'c@example.com' };
    const [a, b] = await Promise.all([
      request(app).post('/api/admin/users').set(auth()).send(body),
      request(app).post('/api/auth/register').send(body),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
  });
});
