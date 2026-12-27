import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';

/*
 * `/api/servers` acceptait n'importe quelle taille et n'importe quel nombre :
 * cinq serveurs nommés de 4 Mo passaient (la base remplie par un seul compte,
 * comme les préférences avant leurs bornes). Et la relève (`/:id/actualize`)
 * échappait au plafond par minute que partagent le proxy et l'extraction.
 */
process.env.FRIRSS_PROXY_RATE_LIMIT = '3';
vi.mock('dns', () => {
  const lookup = vi.fn((_h: string, _o: unknown, cb?: (e: null, a: string, f: number) => void) => { if (typeof cb === 'function') cb(null, '93.184.216.34', 4); });
  const promises = { lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]) };
  return { default: { lookup, promises }, lookup, promises };
});
vi.stubGlobal('fetch', vi.fn(async () => new Response('OK', { status: 200 })));

const { default: app } = await import('../index.js');

let token = '';
beforeAll(async () => {
  token = (await request(app).post('/api/auth/register')
    .send({ username: 'owner', password: 'secret123', email: 'owner@example.com' })).body.token;
});
const add = (body: Record<string, unknown>) => request(app).post('/api/servers').set('Authorization', `Bearer ${token}`).send(body);
const base = (n: number) => ({ name: `S${n}`, url: `https://rss${n}.example.com`, freshrssUser: 'me', freshrssToken: 'tok' });

describe('/api/servers — champs bornés', () => {
  it('refuse un nom, un identifiant ou un jeton démesuré', async () => {
    expect((await add({ ...base(1), name: 'x'.repeat(201) })).status).toBe(400);
    expect((await add({ ...base(1), freshrssUser: 'x'.repeat(201) })).status).toBe(400);
    expect((await add({ ...base(1), freshrssToken: 'x'.repeat(1025) })).status).toBe(400);
  });

  it('refuse un champ qui n’est pas une chaîne', async () => {
    expect((await add({ ...base(1), name: { a: 1 } })).status).toBe(400);
    expect((await add({ ...base(1), freshrssUser: ['me'] })).status).toBe(400);
  });

  it('refuse aussi une modification démesurée', async () => {
    const id = (await add(base(2))).body.server.id;
    const res = await request(app).put(`/api/servers/${id}`).set('Authorization', `Bearer ${token}`).send({ name: 'x'.repeat(201) });
    expect(res.status).toBe(400);
  });

  // `fetch` refuse une adresse qui porte des identifiants, et son message la
  // cite en entier : l'état de la relève rendait alors le jeton maître encodé.
  it('refuse une adresse qui porte des identifiants, à l’ajout comme à la modification', async () => {
    for (const url of ['https://x:y@rss3.example.com', 'https://x@rss3.example.com', 'https://:y@rss3.example.com/fr']) {
      const res = await add({ ...base(3), url });
      expect(res.status, url).toBe(400);
      expect(res.body.error).toBe('Invalid server URL');
    }
    const id = (await add(base(2))).body.server?.id ?? 1;
    const put = (body: Record<string, unknown>) => request(app).put(`/api/servers/${id}`).set('Authorization', `Bearer ${token}`).send(body);
    expect((await put({ url: 'https://x:y@rss2.example.com' })).status).toBe(400);
    expect((await put({ name: 'Renommé' })).status).toBe(200);
  });

  it('accepte un « @ » dans le chemin, un port et une adresse IPv6', async () => {
    for (const url of ['https://rss4.example.com/@moi/freshrss', 'https://rss4.example.com:8443', 'http://[2001:db8::1]/i']) {
      expect((await add({ ...base(4), url })).status, url).toBe(201);
    }
  });

  it('limite le nombre de serveurs par compte', async () => {
    for (let i = 10; i < 10 + 49; i++) await add(base(i)); // avec ceux des tests précédents : 50 au moins
    const res = await add(base(99));
    expect(res.status).toBe(400);
  });
});

describe('/api/servers/:id/actualize — plafond par minute partagé', () => {
  it('compte dans le même seau que le proxy', async () => {
    const id = (await request(app).get('/api/servers').set('Authorization', `Bearer ${token}`)).body.servers[0].id;
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      statuses.push((await request(app).post(`/api/servers/${id}/actualize`).set('Authorization', `Bearer ${token}`).send({})).status);
    }
    expect(statuses).toContain(429);
  });
});
