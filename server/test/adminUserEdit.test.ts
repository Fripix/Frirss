import { it, expect, beforeAll, describe } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import db from '../db.js';

// Administration › Utilisateurs : la réponse d'une modification remplace la
// ligne à l'écran. Elle doit porter ce que porte la liste, et vider un champ
// doit le vider.
let auth: Record<string, string>;
let id: number;
type Row = { username: string; email: string | null; display_name: string | null; sso_linked?: boolean };
const listed = async (): Promise<Row> =>
  (await request(app).get('/api/admin/users').set(auth)).body.users.find((u: Row) => u.username === 'bobby');
const put = (body: object) => request(app).put(`/api/admin/users/${id}`).set(auth).send(body);

beforeAll(async () => {
  const owner = await request(app).post('/api/auth/register')
    .send({ username: 'owner', password: 'secret123', email: 'owner@example.com' });
  auth = { Authorization: `Bearer ${owner.body.token}` };
  const bob = await request(app).post('/api/admin/users').set(auth)
    .send({ username: 'bobby', password: 'secret123', email: 'bob@example.com', displayName: 'Bob' });
  id = bob.body.user.id;
});

describe('PUT /api/admin/users/:id', () => {
  it('un compte lié au SSO le reste dans la réponse, comme dans la liste', async () => {
    db.prepare("UPDATE users SET oidc_sub = 'sub-1' WHERE id = ?").run(id);
    const res = await put({ displayName: 'Bobby' });
    expect(res.body.user.sso_linked).toBe(true);
    expect(res.body.user).toEqual(await listed());
    // L'identité elle-même ne sort jamais.
    expect(JSON.stringify(res.body)).not.toContain('sub-1');
  });

  it('un compte qui n’est pas lié : faux, pas absent', async () => {
    db.prepare('UPDATE users SET oidc_sub = NULL WHERE id = ?').run(id);
    expect((await put({ displayName: 'Bob' })).body.user.sso_linked).toBe(false);
  });

  it('une adresse vidée est effacée (NULL), sans toucher au nom', async () => {
    expect((await put({ email: '' })).status).toBe(200);
    expect(db.prepare('SELECT email, display_name FROM users WHERE id = ?').get(id)).toEqual({ email: null, display_name: 'Bob' });
  });

  it('un nom affiché vidé redevient l’identifiant, comme à la création', async () => {
    expect((await put({ displayName: '' })).body.user.display_name).toBe('bobby');
  });

  it('un champ absent, ou nul, ne change rien ; une adresse fausse est refusée', async () => {
    await put({ email: 'bob@example.com', displayName: 'Bob' });
    await put({ role: 'user' });
    await put({ email: null, displayName: null });
    expect(await listed()).toMatchObject({ email: 'bob@example.com', display_name: 'Bob' });
    expect((await put({ email: 'faux' })).status).toBe(400);
    expect((await listed()).email).toBe('bob@example.com');
  });
});
