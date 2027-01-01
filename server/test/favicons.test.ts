import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import Database from 'better-sqlite3';
import path from 'node:path';

/*
 * Issue #37 : chaque navigateur allait chercher lui-même les icônes de flux,
 * les gardait dans son `localStorage` (5 Mo) et les revérifiait chaque
 * semaine. Quelques centaines de flux remplissaient ce stockage, et au-delà
 * de 550 environ les demandes épuisaient le quota de requêtes du compte.
 *
 * Le serveur les garde désormais, pour tous les appareils : il les demande
 * une fois à FreshRSS, les revérifie lui-même, et dit au navigateur de les
 * garder deux semaines dans son cache ordinaire.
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
const {
  sweepFavicons, readBounded, FAVICON_RECHECK_MS, FAVICON_FIRST_RECHECK_MS, FAVICON_UNUSED_MS, FAVICON_MAX_BYTES,
  FAVICON_MAX_ROWS, FAVICON_MAX_TOTAL_BYTES, FAVICON_FAILURE_MEMORY_MS,
} = await import('../routes/favicons.js');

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

const ageChecked = (u: string, ms: number) => db.prepare('UPDATE favicons SET checked_at = ? WHERE url = ?').run(Date.now() - ms, u);
let hosts = 0;
/** Un serveur FreshRSS du compte sur un hôte à lui : ses pannes ne touchent que lui. */
const ownServer = async () => {
  const base = `https://rss${++hosts}.example.org`;
  const s = (await request(app).post('/api/servers').set('Authorization', `Bearer ${token}`)
    .send({ name: `S${hosts}`, url: base, freshrssUser: 'me', freshrssToken: 'tok' })).body.server.id as number;
  return { s, base };
};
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
  it('confirmée par une seconde lecture : le navigateur la garde deux semaines, pour lui seul', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    await getIcon(u);
    ageChecked(u, FAVICON_FIRST_RECHECK_MS + 1000);
    await getIcon(u);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const settled = await getIcon(u);
    expect(settled.headers['cache-control']).toBe('private, max-age=1209600');
    expect(settled.headers['x-frirss-icon']).toBe('settled');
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
  it('une réponse qui n’est pas une image : 404, rien de gardé, et pas redemandée tout de suite', async () => {
    const u = fresh();
    served.set(u, () => new Response('<html>erreur</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    expect((await getIcon(u)).status).toBe(404);
    expect((await getIcon(u)).status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // Une panne n'est pas « pas d'icône » : 503, que l'appareil redemande plus
  // tard, quand un 404 vaut pour toute sa session.
  it('une erreur de FreshRSS : 503, sans cache', async () => {
    const { s, base } = await ownServer();
    const u = `${base}/f.php?h=a`;
    served.set(u, () => new Response('', { status: 500, headers: { 'content-type': 'image/png' } }));
    const res = await getIcon(u, { s });
    expect(res.status).toBe(503);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('FreshRSS injoignable : 503, pas une erreur du serveur FriRSS', async () => {
    const { s, base } = await ownServer();
    const u = `${base}/f.php?h=a`;
    served.set(u, () => { throw new TypeError('fetch failed'); });
    expect((await getIcon(u, { s })).status).toBe(503);
  });

  it('pas d’icône chez FreshRSS (404) : 404', async () => {
    const { s, base } = await ownServer();
    const u = `${base}/f.php?h=a`;
    served.set(u, () => new Response('', { status: 404 }));
    expect((await getIcon(u, { s })).status).toBe(404);
  });

  it('une icône démesurée n’est pas gardée', async () => {
    const u = fresh();
    served.set(u, image(Buffer.alloc(FAVICON_MAX_BYTES + 1, 1)));
    expect((await getIcon(u)).status).toBe(404);
  });
});

describe('/api/favicon — revérification par le serveur', () => {
  /** Vue deux fois, identique : l'icône n'est plus provisoire. */
  const settle = (u: string) => db.prepare('UPDATE favicons SET settled = 1 WHERE url = ?').run(u);
  const age = (u: string, ms: number) => { settle(u); ageChecked(u, ms); };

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

/*
 * Campagne 1.11.2, M1 : un compte pouvait remplir le disque par cette route
 * (n'importe quel hôte déclaré comme « serveur », une adresse d'icône
 * différente à chaque demande : 126 Mo en 413 ms). Le plafond ne comptait que
 * les lignes, et ne s'appliquait qu'une fois par jour.
 */
describe('/api/favicon — une place bornée, à chaque écriture', () => {
  const total = () => db.prepare('SELECT COUNT(*) AS rows, COALESCE(SUM(length(body)), 0) AS bytes FROM favicons').get() as { rows: number; bytes: number };
  const kept = (u: string) => !!db.prepare('SELECT 1 FROM favicons WHERE url = ?').get(u);
  beforeEach(() => { db.exec('DELETE FROM favicons'); sweepFavicons(Date.now()); });

  it('au-delà du plafond en octets, les moins récemment demandées partent tout de suite', async () => {
    const big = Buffer.alloc(FAVICON_MAX_BYTES, 1);
    const count = Math.ceil(FAVICON_MAX_TOTAL_BYTES / FAVICON_MAX_BYTES) + 2;
    const urls: string[] = [];
    for (let i = 0; i < count; i++) {
      const u = fresh();
      urls.push(u);
      served.set(u, image(big));
      expect((await getIcon(u)).status).toBe(200);
      expect(total().bytes).toBeLessThanOrEqual(FAVICON_MAX_TOTAL_BYTES);
    }
    expect(kept(urls[0])).toBe(false);
    expect(kept(urls[count - 1])).toBe(true);
  });

  it('au-delà du nombre maximal de lignes, tout de suite aussi', async () => {
    const insert = db.prepare('INSERT INTO favicons (url, content_type, body, checked_at, used_at) VALUES (?, ?, ?, ?, ?)');
    const now = Date.now();
    db.transaction(() => {
      for (let i = 0; i < FAVICON_MAX_ROWS; i++) insert.run(`https://rss.example.com/f.php?h=fill${i}`, 'image/png', ICON, now, now - FAVICON_MAX_ROWS + i);
    })();
    sweepFavicons(now);
    const u = fresh();
    served.set(u, image(ICON));
    expect((await getIcon(u)).status).toBe(200);
    expect(total().rows).toBe(FAVICON_MAX_ROWS);
    expect(kept('https://rss.example.com/f.php?h=fill0')).toBe(false);
    expect(kept(u)).toBe(true);
  });

  it('une icône neuve est rendue même quand la place est pleine', async () => {
    const big = Buffer.alloc(FAVICON_MAX_BYTES, 2);
    for (let i = 0; i < FAVICON_MAX_TOTAL_BYTES / FAVICON_MAX_BYTES; i++) {
      const u = fresh();
      served.set(u, image(big));
      await getIcon(u);
    }
    const u = fresh();
    served.set(u, image(ICON));
    const res = await getIcon(u);
    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body as Buffer, ICON)).toBe(0);
  });

  it('le fragment d’une adresse ne fait pas une icône de plus', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    expect((await getIcon(`${u}#1`)).status).toBe(200);
    expect((await getIcon(`${u}#2`)).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(total().rows).toBe(1);
  });

  it('les paramètres d’adresse de FreshRSS restent des icônes différentes', async () => {
    const a = 'https://rss.example.com/f.php?h=aaa';
    const b = 'https://rss.example.com/f.php?h=bbb';
    served.set(a, image(ICON));
    served.set(b, image(NEW_ICON));
    expect(Buffer.compare((await getIcon(a)).body as Buffer, ICON)).toBe(0);
    expect(Buffer.compare((await getIcon(b)).body as Buffer, NEW_ICON)).toBe(0);
  });

  it('une icône rendue reste après le ménage du jour, si elle sert encore', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    await getIcon(u);
    sweepFavicons(Date.now());
    expect(kept(u)).toBe(true);
  });
});

/* M1-a : une source qui envoie ses octets au compte-gouttes occupait les six
 * places communes ; le délai ne couvrait que l'arrivée des en-têtes. */
describe('/api/favicon — une source lente ne bloque pas les autres', () => {
  const trickle = (stop: { done: boolean }) => new ReadableStream<Uint8Array>({
    async pull(c) {
      await new Promise((r) => setTimeout(r, 10));
      if (stop.done) { c.close(); return; }
      c.enqueue(new Uint8Array([1]));
    },
  });

  it('la lecture du corps a un délai : un corps sans fin rend `null` à l’échéance', async () => {
    const stop = { done: false };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let body: Buffer | null | undefined;
      void readBounded(new Response(trickle(stop)), FAVICON_MAX_BYTES, 80).then((b) => { body = b; });
      await vi.advanceTimersByTimeAsync(79);
      expect(body).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(body).toBeNull();
    } finally {
      stop.done = true;
      vi.useRealTimers();
    }
  });

  it('un corps lent qui finit avant l’échéance est lu en entier', async () => {
    const stop = { done: false };
    setTimeout(() => { stop.done = true; }, 50);
    const body = await readBounded(new Response(trickle(stop)), FAVICON_MAX_BYTES, 2000);
    expect(body?.length).toBeGreaterThan(0);
  });

  it('un serveur qui ne répond pas laisse une place aux icônes des autres', async () => {
    const slow = await ownServer();
    let open = () => {};
    const gate = new Promise<void>((r) => { open = r; });
    for (let i = 0; i < 8; i++) served.set(`${slow.base}/f.php?h=${i}`, () => gate.then(() => new Response('', { status: 404 })));
    // `.then` envoie la demande : supertest n'envoie rien avant.
    const pendingSlow = Array.from({ length: 8 }, (_, i) => getIcon(`${slow.base}/f.php?h=${i}`, { s: slow.s }).then((r) => r));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const u = fresh();
    served.set(u, image(ICON));
    const res = await getIcon(u);
    expect(res.status).toBe(200);
    open();
    await Promise.all(pendingSlow);
  });
});

/* M1-b : une écriture SQLite qui échouait pendant une revérification faisait
 * tomber le processus (disque plein, volume en lecture seule). */
describe('/api/favicon — une écriture en échec ne fait pas tomber le serveur', () => {
  const rejections: unknown[] = [];
  const onRejection = (e: unknown) => { rejections.push(e); };
  /** Toute écriture dans la table échoue, comme sur un disque plein. */
  const refuseWrites = () => db.exec(`
    CREATE TEMP TRIGGER favicons_full_insert BEFORE INSERT ON main.favicons BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END;
    CREATE TEMP TRIGGER favicons_full_update BEFORE UPDATE ON main.favicons BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END;
  `);
  beforeEach(() => { rejections.length = 0; process.on('unhandledRejection', onRejection); });
  afterEach(() => {
    process.off('unhandledRejection', onRejection);
    db.exec('DROP TRIGGER IF EXISTS temp.favicons_full_insert; DROP TRIGGER IF EXISTS temp.favicons_full_update;');
  });

  it('revérification d’une icône sur une base en lecture seule : l’ancienne est rendue, rien ne tombe', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    await getIcon(u);
    db.prepare('UPDATE favicons SET settled = 1, checked_at = ?, used_at = ? WHERE url = ?').run(Date.now() - FAVICON_RECHECK_MS - 1000, Date.now() - 3 * 24 * 60 * 60 * 1000, u);
    served.set(u, image(NEW_ICON));
    refuseWrites();
    const res = await getIcon(u);
    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body as Buffer, ICON)).toBe(0);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 30));
    expect(rejections).toEqual([]);
  });

  it('icône neuve sur une base en lecture seule : 503 (une panne, pas « pas d’icône »), rien ne tombe', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    refuseWrites();
    expect((await getIcon(u)).status).toBe(503);
    await new Promise((r) => setTimeout(r, 30));
    expect(rejections).toEqual([]);
  });

  // Une écriture par icône : attendre le verrou à chacune figeait tout le serveur.
  it('base tenue par un autre programme : l’icône est rendue sans attendre le verrou', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    await getIcon(u);
    const longAgo = Date.now() - 3 * 24 * 60 * 60 * 1000;
    db.prepare('UPDATE favicons SET settled = 1, used_at = ? WHERE url = ?').run(longAgo, u);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const other = new Database(path.join(process.env.FRIRSS_DATA_DIR!, 'frirss.db'));
    other.exec('BEGIN IMMEDIATE');
    const pragma = vi.spyOn(db, 'pragma');
    try {
      expect((await getIcon(u)).status).toBe(200);
      expect(pragma.mock.calls.flat()).toEqual(['busy_timeout = 0', 'busy_timeout = 5000']);
    } finally { pragma.mockRestore(); other.exec('ROLLBACK'); other.close(); }
    await getIcon(u);
    expect((db.prepare('SELECT used_at AS at FROM favicons WHERE url = ?').get(u) as { at: number }).at).toBeGreaterThan(longAgo);
  });

  it('base tenue par un autre programme : la revérification n’attend pas non plus, garde l’ancienne et se refait ensuite', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    await getIcon(u);
    const longAgo = Date.now() - FAVICON_RECHECK_MS - 1000;
    db.prepare('UPDATE favicons SET settled = 1, checked_at = ? WHERE url = ?').run(longAgo, u);
    served.set(u, image(NEW_ICON));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const other = new Database(path.join(process.env.FRIRSS_DATA_DIR!, 'frirss.db'));
    other.exec('BEGIN IMMEDIATE');
    const pragma = vi.spyOn(db, 'pragma');
    try {
      expect(Buffer.compare((await getIcon(u)).body as Buffer, ICON)).toBe(0);
      await vi.waitFor(() => expect(log.mock.calls.flat().join(' ')).toContain('Favicon recheck failed'), 4000);
      // L'icône, puis la date du contrôle : deux écritures, deux attentes évitées.
      expect(pragma.mock.calls.flat()).toEqual(['busy_timeout = 0', 'busy_timeout = 5000', 'busy_timeout = 0', 'busy_timeout = 5000']);
    } finally { pragma.mockRestore(); other.exec('ROLLBACK'); other.close(); }
    await getIcon(u);
    await vi.waitFor(async () => expect(Buffer.compare((await getIcon(u)).body as Buffer, NEW_ICON)).toBe(0));
  });

  it('une icône neuve non plus : 503, que l’appareil redemande, puis l’icône', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const other = new Database(path.join(process.env.FRIRSS_DATA_DIR!, 'frirss.db'));
    other.exec('BEGIN IMMEDIATE');
    const pragma = vi.spyOn(db, 'pragma');
    try {
      expect((await getIcon(u)).status).toBe(503);
      expect(pragma.mock.calls.flat()).toEqual(['busy_timeout = 0', 'busy_timeout = 5000']);
    } finally { pragma.mockRestore(); other.exec('ROLLBACK'); other.close(); }
    expect((await getIcon(u)).status).toBe(200);
  });
});

/* M1-c : aucun échec n'était retenu. Un FreshRSS muet bloquait les icônes
 * neuves de toute l'instance, et derrière une authentification frontale
 * (401) chaque ouverture redemandait toutes les icônes. */
describe('/api/favicon — un échec est retenu un moment', () => {
  it('serveur injoignable : ses autres icônes ne sont pas redemandées tout de suite', async () => {
    const { s, base } = await ownServer();
    for (let i = 0; i < 5; i++) served.set(`${base}/f.php?h=${i}`, () => { throw new TypeError('fetch failed'); });
    for (let i = 0; i < 5; i++) expect((await getIcon(`${base}/f.php?h=${i}`, { s })).status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('authentification frontale (401) : retenue pour tout le serveur', async () => {
    const { s, base } = await ownServer();
    for (let i = 0; i < 5; i++) served.set(`${base}/f.php?h=${i}`, () => new Response('', { status: 401 }));
    for (let i = 0; i < 5; i++) expect((await getIcon(`${base}/f.php?h=${i}`, { s })).status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('une icône absente (404) ne bloque que cette icône', async () => {
    const { s, base } = await ownServer();
    served.set(`${base}/f.php?h=missing`, () => new Response('', { status: 404 }));
    served.set(`${base}/f.php?h=ok`, image(ICON));
    expect((await getIcon(`${base}/f.php?h=missing`, { s })).status).toBe(404);
    expect((await getIcon(`${base}/f.php?h=ok`, { s })).status).toBe(200);
  });

  it('la panne d’un serveur ne touche pas les icônes d’un autre', async () => {
    const down = await ownServer();
    served.set(`${down.base}/f.php?h=1`, () => { throw new TypeError('fetch failed'); });
    await getIcon(`${down.base}/f.php?h=1`, { s: down.s });
    const u = fresh();
    served.set(u, image(ICON));
    expect((await getIcon(u)).status).toBe(200);
  });

  // FreshRSS va chercher chez le site une icône qu'il n'a pas encore : un
  // site lent ne doit pas faire passer tout FreshRSS pour muet.
  const timeout = () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };

  it('un délai dépassé ne retient que cette icône', async () => {
    const { s, base } = await ownServer();
    served.set(`${base}/f.php?h=slow`, timeout);
    served.set(`${base}/f.php?h=ok`, image(ICON));
    expect((await getIcon(`${base}/f.php?h=slow`, { s })).status).toBe(503);
    expect((await getIcon(`${base}/f.php?h=ok`, { s })).status).toBe(200);
    expect((await getIcon(`${base}/f.php?h=slow`, { s })).status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('trois délais dépassés de suite : tout le serveur est retenu', async () => {
    const { s, base } = await ownServer();
    for (let i = 0; i < 3; i++) served.set(`${base}/f.php?h=${i}`, timeout);
    served.set(`${base}/f.php?h=ok`, image(ICON));
    for (let i = 0; i < 3; i++) await getIcon(`${base}/f.php?h=${i}`, { s });
    expect((await getIcon(`${base}/f.php?h=ok`, { s })).status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('une réponse entre deux délais remet le compte à zéro', async () => {
    const { s, base } = await ownServer();
    served.set(`${base}/f.php?h=0`, timeout);
    served.set(`${base}/f.php?h=1`, timeout);
    served.set(`${base}/f.php?h=ok`, image(ICON));
    served.set(`${base}/f.php?h=2`, timeout);
    served.set(`${base}/f.php?h=ok2`, image(ICON));
    for (const h of ['0', '1', 'ok', '2']) await getIcon(`${base}/f.php?h=${h}`, { s });
    expect((await getIcon(`${base}/f.php?h=ok2`, { s })).status).toBe(200);
  });

  // Un autre compte qui déclare un chemin du même hôte (un 403 qu'il choisit)
  // ne doit pas couper les icônes du vrai serveur FreshRSS.
  it('une panne retenue vaut pour le serveur déclaré, pas pour un autre chemin du même hôte', async () => {
    const host = `https://shared${++hosts}.example.org`;
    const add = async (as: string, path: string) => (await request(app).post('/api/servers').set('Authorization', `Bearer ${as}`)
      .send({ name: path, url: `${host}${path}`, freshrssUser: 'me', freshrssToken: 'tok' })).body.server.id as number;
    const victim = await add(token, '/rss');
    const other = await add(otherToken, '/trap');
    served.set(`${host}/trap/f.php?h=x`, () => new Response('', { status: 403 }));
    served.set(`${host}/rss/f.php?h=y`, image(ICON));
    expect((await getIcon(`${host}/trap/f.php?h=x`, { as: otherToken, s: other })).status).toBe(503);
    expect((await getIcon(`${host}/rss/f.php?h=y`, { s: victim })).status).toBe(200);
  });

  it('passé le délai, le serveur est redemandé', async () => {
    const { s, base } = await ownServer();
    const u = `${base}/f.php?h=1`;
    served.set(u, () => { throw new TypeError('fetch failed'); });
    await getIcon(u, { s });
    served.set(u, image(ICON));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + FAVICON_FAILURE_MEMORY_MS + 1000);
    expect((await getIcon(u, { s })).status).toBe(200);
  });
});

/* m1 : FreshRSS sert un globe pour une icône qu'il n'a pas encore (REG-256).
 * Gardé deux semaines par chaque appareil, ce globe restait jusqu'à quatre
 * semaines. Une icône neuve, ou qui vient de changer, reste provisoire tant
 * qu'une seconde lecture ne l'a pas confirmée. */
describe('/api/favicon — une icône neuve reste provisoire', () => {
  it('première lecture : le navigateur ne la garde qu’une heure, le service worker pas du tout', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    const res = await getIcon(u);
    expect(res.headers['cache-control']).toBe(`private, max-age=${FAVICON_FIRST_RECHECK_MS / 1000}`);
    expect(res.headers['x-frirss-icon']).toBe('provisional');
  });

  it('relue une heure après et changée (le globe remplacé) : la nouvelle, encore provisoire', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    await getIcon(u);
    ageChecked(u, FAVICON_FIRST_RECHECK_MS + 1000);
    served.set(u, image(NEW_ICON));
    await getIcon(u);
    await vi.waitFor(async () => expect(Buffer.compare((await getIcon(u)).body as Buffer, NEW_ICON)).toBe(0));
    expect((await getIcon(u)).headers['x-frirss-icon']).toBe('provisional');
  });

  it('relue moins d’une heure après : FreshRSS n’est pas redemandé', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    await getIcon(u);
    await getIcon(u);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('une icône confirmée à revérifier est rendue en provisoire, le temps de la revérification', async () => {
    const u = fresh();
    served.set(u, image(ICON));
    await getIcon(u);
    db.prepare('UPDATE favicons SET settled = 1, checked_at = ? WHERE url = ?').run(Date.now() - FAVICON_RECHECK_MS - 1000, u);
    let open = () => {};
    const gate = new Promise<void>((r) => { open = r; });
    served.set(u, () => gate.then(image(NEW_ICON)));
    const res = await getIcon(u);
    expect(res.headers['x-frirss-icon']).toBe('provisional');
    expect(res.headers['cache-control']).toBe(`private, max-age=${FAVICON_FIRST_RECHECK_MS / 1000}`);
    open();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});
