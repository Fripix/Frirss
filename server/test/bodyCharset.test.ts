import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';

/*
 * `jsonTooDeep` mesure l'imbrication sur les octets, en UTF-8, avant l'analyse.
 * body-parser, lui, décode tout charset `utf-*` : annoncé `utf-7`, le même
 * corps passait la garde, et 5 Mo figeaient le serveur 0,6 s, sans compte.
 */
let token = '';
beforeAll(async () => {
  token = (await request(app).post('/api/auth/register')
    .send({ username: 'owner', password: 'secret123', email: 'owner@example.com' })).body.token;
});

const credentials = JSON.stringify({ username: 'owner', password: 'secret123' });
const login = (type: string | null, body: string | Buffer = credentials) => {
  const req = request(app).post('/api/auth/login');
  if (type !== null) req.set('Content-Type', type);
  // Les octets tels quels : superagent réécrirait une chaîne.
  return req.serialize((b) => b as string).send(body as never);
};
const nested = (n: number) => `{"username":${'['.repeat(n)}${']'.repeat(n)}}`;

describe('corps JSON : seul l’UTF-8 est lu', () => {
  it('refuse les autres charsets par un 415 en JSON, sans rien analyser', async () => {
    const parse = vi.spyOn(JSON, 'parse');
    try {
      for (const [charset, body] of [
        ['utf-7', nested(200)], ['UTF-7', credentials], ['utf-7-imap', credentials],
        ['utf-16', Buffer.from(credentials, 'utf16le')], ['utf-16le', Buffer.from(nested(200), 'utf16le')],
        ['utf-32', credentials], ['iso-8859-1', credentials], ['utf8', credentials],
      ] as const) {
        parse.mockClear();
        const res = await login(`application/json; charset=${charset}`, body);
        expect(res.status, charset).toBe(415);
        expect(res.headers['content-type'], charset).toMatch(/^application\/json/);
        expect(JSON.parse(res.text), charset).toEqual({ error: 'unsupported_encoding' });
        // Celui de supertest lit la réponse ; aucun n'a reçu le corps envoyé.
        expect(parse.mock.calls.some(([text]) => String(text).includes('username')), charset).toBe(false);
      }
    } finally {
      parse.mockRestore();
    }
  });

  it('lit comme avant l’UTF-8, annoncé ou non, en majuscules, entre guillemets', async () => {
    for (const type of ['application/json', 'application/json; charset=utf-8', 'application/json;charset=UTF-8', 'application/json; charset="utf-8"']) {
      expect((await login(type)).status, type).toBe(200);
    }
  });

  it('garde la limite d’imbrication en UTF-8', async () => {
    const res = await login('application/json; charset=utf-8', nested(200));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'invalid_json', code: 'too_deep' });
  });

  it('accents et émojis arrivent intacts', async () => {
    const auth = { Authorization: `Bearer ${token}` };
    const put = await request(app).put('/api/preferences').set(auth).set('Content-Type', 'application/json; charset=UTF-8')
      .send(JSON.stringify({ titre: 'é漢😀' }));
    expect(put.status).toBe(200);
    expect((await request(app).get('/api/preferences').set(auth)).body.preferences.titre).toBe('é漢😀');
  });

  it('un corps vide, un autre type ou une lecture sans corps ne changent pas', async () => {
    expect((await login('application/json', '')).status).toBe(400);
    expect((await login('text/plain; charset=utf-16', 'x')).status).toBe(400);
    expect((await request(app).get('/api/auth/status').set('Content-Type', 'application/json; charset=utf-7')).status).toBe(200);
  });

  it('la restauration, qui a son propre lecteur, refuse aussi', async () => {
    const res = await request(app).post('/api/admin/restore/preview').set('Authorization', `Bearer ${token}`)
      .set('Content-Type', 'application/json; charset=utf-7').serialize((b) => b as unknown as string).send(credentials);
    expect(res.status).toBe(415);
    expect(res.body).toEqual({ error: 'unsupported_encoding' });
  });
});
