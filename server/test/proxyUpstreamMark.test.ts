import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'http';
import express from 'express';
import request from 'supertest';
import type { AddressInfo } from 'net';
import type { Request, Response, NextFunction } from 'express';

/*
 * Un portail placé devant FriRSS répond 401 sur `/api/proxy`, comme FreshRSS
 * quand son mot de passe d'API change. Le serveur dit donc de qui vient chaque
 * réponse : `1`, FreshRSS ; `0`, FriRSS lui-même. Sans cette marque, l'app
 * conseillait de changer un mot de passe qui était bon.
 */
process.env.PROXY_INTERNAL_HOSTS = '127.0.0.1';

const session = { ok: true };
vi.mock('../middleware/auth.js', () => ({
  requireAuth: (req: Request, res: Response, next: NextFunction) => {
    if (!session.ok) { res.status(401).json({ error: 'Session expired' }); return; }
    (req as Request & { user: { id: number } }).user = { id: 1 };
    next();
  },
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
const cache = new Map<string, string>();
vi.mock('../cache.js', async (orig) => ({
  ...(await orig<typeof import('../cache.js')>()),
  cacheEnabled: true,
  cacheGet: vi.fn(async (k: string) => cache.get(k) ?? null),
  cacheSet: vi.fn(async (k: string, v: string) => { cache.set(k, v); }),
  cacheDel: vi.fn(async (k: string) => { cache.delete(k); }),
}));

const { default: proxyRouter } = await import('../routes/proxy.js');
const { default: db } = await import('../db.js');
const { encrypt } = await import('../crypto.js');

let status = 200;
let tokenStatus = 200;
const upstream = http.createServer((req, res) => {
  req.resume();
  if ((req.url ?? '').includes('/reader/api/0/token')) {
    res.writeHead(tokenStatus, { 'Content-Type': 'text/plain' });
    res.end(`${'a'.repeat(57)}\n`);
    return;
  }
  // Un amont ne peut pas se faire passer pour FriRSS, ni l'inverse.
  res.writeHead(status, { 'Content-Type': status === 200 ? 'application/json' : 'text/plain', 'X-FriRSS-Upstream': 'faux' });
  res.end(status === 200 ? '{"items":[]}' : 'Unauthorized!');
});

const app = express();
app.use('/api/proxy', proxyRouter);
const API = '/api/greader.php/reader/api/0';
let base = '';
let serverId = 0;

beforeAll(async () => {
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  db.prepare("INSERT OR IGNORE INTO users (id, username, email, password_hash, role, active, auth_provider) VALUES (1, 'u1', 'u1@example.com', NULL, 'admin', 1, 'local')").run();
  serverId = Number(db.prepare("INSERT INTO servers (user_id, url, freshrss_user, freshrss_token) VALUES (1, ?, 'u', ?)")
    .run(base, encrypt('alice/secret1')).lastInsertRowid);
});
afterAll(async () => {
  upstream.closeAllConnections();
  await new Promise<void>((r) => upstream.close(() => r()));
});
beforeEach(() => { status = 200; tokenStatus = 200; session.ok = true; cache.clear(); });

const get = (target: string, headers: Record<string, string> = {}) =>
  request(app).get('/api/proxy').set({ 'X-Proxy-Target': target, 'X-Server-Id': String(serverId), ...headers });
const mark = (res: { headers: Record<string, string> }) => res.headers['x-frirss-upstream'];

describe('/api/proxy dit de qui vient chaque réponse', () => {
  it('FreshRSS, liste rangée en cache ou relayée en flux : 1', async () => {
    const listed = await get(`${base}${API}/stream/contents/reading-list?n=50`);
    expect([listed.status, mark(listed)]).toEqual([200, '1']);
    const streamed = await get(`${base}${API}/unread-count?output=json`);
    expect([streamed.status, mark(streamed)]).toEqual([200, '1']);
  });

  it('un 401 de FreshRSS (mot de passe d’API changé) : 1, statut intact', async () => {
    status = 401;
    const res = await get(`${base}${API}/stream/contents/reading-list?n=50`);
    expect([res.status, mark(res)]).toEqual([401, '1']);
  });

  it('une écriture refusée par FreshRSS, ou son jeton : 1', async () => {
    const write = () => request(app).post('/api/proxy')
      .set({ 'X-Proxy-Target': `${base}${API}/edit-tag`, 'X-Server-Id': String(serverId), 'Content-Type': 'application/x-www-form-urlencoded' })
      .send('i=1&a=user/-/state/com.google/read');
    status = 401;
    const refused = await write();
    expect([refused.status, mark(refused)]).toEqual([401, '1']);
    db.prepare('UPDATE servers SET freshrss_token = ? WHERE id = ?').run(encrypt('alice/autre'), serverId);
    tokenStatus = 401;
    const noToken = await write();
    expect([noToken.status, mark(noToken)]).toEqual([401, '1']);
  });

  it('FriRSS lui-même : 0 (session, cible refusée, chemin refusé, amont muet, cache)', async () => {
    session.ok = false;
    const expired = await get(`${base}${API}/tag/list`);
    expect([expired.status, mark(expired)]).toEqual([401, '0']);
    session.ok = true;
    const blocked = await get('http://127.0.0.2:1/x');
    expect([blocked.status, mark(blocked)]).toEqual([403, '0']);
    const dots = await get(`${base}${API}/x/..%2Ftoken`);
    expect([dots.status, mark(dots)]).toEqual([400, '0']);
    const missing = await request(app).get('/api/proxy');
    expect(mark(missing)).toBe('0');
    const cached = await get(`${base}${API}/stream/contents/reading-list?n=50`, { 'X-Cache-Only': '1' });
    expect([cached.status, mark(cached)]).toEqual([204, '0']);
  });

  it('un site tiers relayé (image, page d’article) n’est pas FreshRSS : 0', async () => {
    status = 401;
    const res = await request(app).get('/api/proxy').set({ 'X-Proxy-Target': `${base}/article` });
    expect([res.status, mark(res)]).toEqual([401, '0']);
  });
});
