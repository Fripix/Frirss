import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

/*
 * Issue #37 : chaque navigateur allait chercher lui-même les icônes de flux,
 * les gardait dans son `localStorage` (5 Mo) et les revérifiait chaque
 * semaine. Quelques centaines de flux remplissaient ce stockage, et au-delà
 * de 550 environ les demandes épuisaient le quota de requêtes du compte.
 *
 * Le serveur les garde désormais, pour tous les appareils : il les demande
 * une fois à FreshRSS, les revérifie lui-même, et dit au navigateur de les
 * garder une semaine dans son cache ordinaire.
 */
process.env.FRIRSS_PROXY_RATE_LIMIT = '3';
vi.mock('dns', () => {
  const lookup = vi.fn((_h: string, _o: unknown, cb?: (e: null, a: string, f: number) => void) => { if (typeof cb === 'function') cb(null, '93.184.216.34', 4); });
  const promises = { lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]) };
  return { default: { lookup, promises }, lookup, promises };
});

/** Ce que « FreshRSS » sert, adresse par adresse. */
const served = new Map<string, () => Response | Promise<Response>>();
const fetchMock = vi.fn(async (url: string | URL) => {
  const answer = served.get(String(url));
  if (!answer) return new Response('not found', { status: 404 });
  return answer();
});
vi.stubGlobal('fetch', fetchMock);

const { default: app } = await import('../index.js');
const { default: db } = await import('../db.js');
const { sweepFavicons, FAVICON_RECHECK_MS, FAVICON_UNUSED_MS, FAVICON_MAX_BYTES } = await import('../routes/favicons.js');

const ICON = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5]);
const NEW_ICON = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
const image = (body: Buffer, type = 'image/png') => () => new Response(new Uint8Array(body), { status: 200, headers: { 'content-type': type } });

let token = '';
let otherToken = '';
let serverId = 0;
let otherServerId = 0;
let n = 0;
/** Une adresse d'icône neuve sur le serveur du compte. */
const fresh = () => `https://rss.example.com/f.php?h=icon${++n}`;

/** Le corps binaire, quel que soit le type annoncé. */
const binary = (res: NodeJS.ReadableStream, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};
const getIcon = (u: string, { as = token, s = serverId }: { as?: string; s?: number } = {}) =>
  request(app).get('/api/favicon').query({ s, u }).set('Authorization', `Bearer ${as}`).buffer(true).parse(binary as never);

beforeAll(async () => {
  token = (await request(app).post('/api/auth/register')
    .send({ username: 'owner', password: 'secret123', email: 'owner@example.com' })).body.token;
  db.prepare("UPDATE settings SET value = 'true' WHERE key = 'registration_enabled'").run();
  otherToken = (await request(app).post('/api/auth/register')
    .send({ username: 'other', password: 'secret123', email: 'other@example.com' })).body.token;
  serverId = (await request(app).post('/api/servers').set('Authorization', `Bearer ${token}`)
    .send({ name: 'S', url: 'https://rss.example.com', freshrssUser: 'me', freshrssToken: 'tok' })).body.server.id;
  otherServerId = (await request(app).post('/api/servers').set('Authorization', `Bearer ${otherToken}`)
    .send({ name: 'O', url: 'https://other.example.com', freshrssUser: 'me', freshrssToken: 'tok' })).body.server.id;
});
beforeEach(() => { fetchMock.mockClear(); served.clear(); });
afterEach(() => vi.useRealTimers());

describe('/api/favicon — qui peut demander quoi', () => {
  it('refuse sans connexion', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    expect((await request(app).get('/api/favicon').query({ s: serverId, u })).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuse le serveur d’un autre compte', async () => {
    const u = 'https://other.example.com/f.php?h=x';
    served.set(u, image(ICON));
    expect((await getIcon(u, { s: otherServerId })).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuse une adresse hors du serveur FreshRSS du compte', async () => {
    const u = 'https://attacker.example.net/f.php?h=x';
    served.set(u, image(ICON));
    expect((await getIcon(u)).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuse une adresse qui remonte d’un segment', async () => {
    expect((await getIcon('https://rss.example.com/x/..%2Fapi/greader.php')).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuse une demande incomplète', async () => {
    expect((await request(app).get('/api/favicon').query({ s: serverId }).set('Authorization', `Bearer ${token}`)).status).toBe(400);
  });
});

describe('/api/favicon — une icône demandée une fois pour tous les appareils', () => {
  it('rend l’icône telle que FreshRSS la sert, sans la retoucher', async () => {
    const u = fresh();
    served.set(u, image(ICON, 'image/x-icon'));
    const res = await getIcon(u);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/x-icon');
    expect(Buffer.compare(res.body as Buffer, ICON)).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // Deux semaines, pas une : chaque appareil retélécharge ses icônes à
  // l'échéance (Safari en entier), décision du mainteneur du 2026-12-01.
  it('dit au navigateur de la garder deux semaines, pour lui seul', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    expect((await getIcon(u)).headers['cache-control']).toBe('private, max-age=1209600');
  });

  it('une icône gardée ne se redemande pas à FreshRSS, quel que soit l’appareil', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    await getIcon(u);
    const again = await getIcon(u);
    expect(again.status).toBe(200);
    expect(Buffer.compare(again.body as Buffer, ICON)).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('deux demandes simultanées de la même icône : une seule requête à FreshRSS', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    const [a, b] = await Promise.all([getIcon(u), getIcon(u)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('répond 304 au navigateur qui a déjà la même', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    const first = await getIcon(u);
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();
    const again = await request(app).get('/api/favicon').query({ s: serverId, u })
      .set('Authorization', `Bearer ${token}`).set('If-None-Match', etag);
    expect(again.status).toBe(304);
  });

  it('une icône SVG ne peut rien exécuter', async () => {
    const u = fresh();
    served.set(u, image(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/svg+xml'));
    const res = await getIcon(u);
    expect(res.headers['content-security-policy']).toMatch(/sandbox/);
    expect(res.headers['content-security-policy']).toMatch(/default-src 'none'/);
  });

  it('les icônes ne comptent pas dans le plafond du proxy', async () => {
    for (let i = 0; i < 6; i++) {
      const u = fresh();
      served.set(u, image(ICON));
      expect((await getIcon(u)).status).toBe(200);
    }
    const proxied = await request(app).get('/api/proxy').set('Authorization', `Bearer ${token}`)
      .set('X-Server-Id', String(serverId)).set('X-Proxy-Target', 'https://rss.example.com/api/greader.php/reader/api/0/tag/list');
    expect(proxied.status).not.toBe(429);
  });
});

describe('/api/favicon — ce qui n’est pas une icône n’est pas gardé', () => {
  it('une réponse qui n’est pas une image : 404, et rien de gardé', async () => {
    const u = fresh();
    served.set(u, () => new Response('<html>erreur</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    expect((await getIcon(u)).status).toBe(404);
    expect((await getIcon(u)).status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('une erreur de FreshRSS : 404', async () => {
    const u = fresh();
    served.set(u, () => new Response('', { status: 500, headers: { 'content-type': 'image/png' } }));
    expect((await getIcon(u)).status).toBe(404);
  });

  it('FreshRSS injoignable : 404, pas une erreur du serveur', async () => {
    const u = fresh();
    served.set(u, () => { throw new TypeError('fetch failed'); });
    expect((await getIcon(u)).status).toBe(404);
  });

  it('une icône démesurée n’est pas gardée', async () => {
    const u = fresh();
    served.set(u, image(Buffer.alloc(FAVICON_MAX_BYTES + 1, 1)));
    expect((await getIcon(u)).status).toBe(404);
  });
});

describe('/api/favicon — revérification par le serveur', () => {
  const age = (u: string, ms: number) => db.prepare('UPDATE favicons SET checked_at = ? WHERE url = ?').run(Date.now() - ms, u);

  // REG-256 : FreshRSS sert un globe pour une icône qu'il n'a pas encore. Une
  // icône gardée doit finir par être remplacée par la vraie.
  it('vérifiée il y a plus d’une semaine : rendue tout de suite, puis remplacée par celle d’aujourd’hui', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    await getIcon(u);
    age(u, FAVICON_RECHECK_MS + 1000);
    served.set(u, image(NEW_ICON));
    const stale = await getIcon(u);
    expect(Buffer.compare(stale.body as Buffer, ICON)).toBe(0); // sans attendre FreshRSS
    await vi.waitFor(async () => expect(Buffer.compare((await getIcon(u)).body as Buffer, NEW_ICON)).toBe(0));
  });

  it('vérifiée cette semaine : FreshRSS n’est pas redemandé', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    await getIcon(u);
    age(u, FAVICON_RECHECK_MS - 60_000);
    await getIcon(u);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('une revérification qui échoue garde l’ancienne icône, sans redemander à chaque fois', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    await getIcon(u);
    age(u, FAVICON_RECHECK_MS + 1000);
    served.set(u, () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    await getIcon(u);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const after = await getIcon(u);
    expect(Buffer.compare(after.body as Buffer, ICON)).toBe(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('sweepFavicons — le serveur fait son ménage', () => {
  const used = (u: string, at: number) => db.prepare('UPDATE favicons SET used_at = ? WHERE url = ?').run(at, u);
  const kept = (u: string) => !!db.prepare('SELECT 1 FROM favicons WHERE url = ?').get(u);

  it('retire celles que personne n’a demandées depuis un mois', async () => {
    const old = fresh();
    const live = fresh();
    served.set(old, image(ICON));
    served.set(live, image(ICON));
    await getIcon(old);
    await getIcon(live);
    const now = Date.now();
    used(old, now - FAVICON_UNUSED_MS - 1000);
    sweepFavicons(now);
    expect(kept(old)).toBe(false);
    expect(kept(live)).toBe(true);
  });

  it('au-delà du nombre maximal, les moins récemment demandées partent', async () => {
    const urls = [fresh(), fresh(), fresh()];
    for (const u of urls) { served.set(u, image(ICON)); await getIcon(u); }
    const now = Date.now();
    urls.forEach((u, i) => used(u, now - 10_000 + i)); // la première est la plus ancienne
    const total = (db.prepare('SELECT COUNT(*) AS c FROM favicons').get() as { c: number }).c;
    sweepFavicons(now, total - 1);
    expect(kept(urls[0])).toBe(false);
    expect(kept(urls[2])).toBe(true);
  });

  it('le ménage se fait de lui-même, au plus une fois par jour', async () => {
    const old = fresh();
    served.set(old, image(ICON));
    await getIcon(old);
    used(old, Date.now() - FAVICON_UNUSED_MS - 1000);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000); // la session de connexion, elle, dure 30 jours
    const other = fresh();
    served.set(other, image(ICON));
    await getIcon(other); // une demande quelconque, plus d'un jour après le dernier ménage
    expect(kept(old)).toBe(false);
    expect(kept(other)).toBe(true);
  });
});
