import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'http';
import express from 'express';
import type { AddressInfo } from 'net';
import type { Request, Response, NextFunction } from 'express';

/*
 * Avec Redis, une lecture est renvoyée en texte : Express analyse alors le
 * `Content-Type` de FreshRSS pour y poser le charset, et levait sur un type
 * mal formé. La même liste s'affichait sans Redis, qui relaie en flux.
 */
process.env.PROXY_INTERNAL_HOSTS = '127.0.0.1';

vi.mock('../middleware/auth.js', () => ({
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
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

const LIST = '{"items":[{"title":"Été à Noël"}]}';
let type: string | undefined;
const upstream = http.createServer((req, res) => {
  req.resume();
  if (type !== undefined) res.setHeader('Content-Type', type);
  res.end(LIST);
});
const app = express();
app.use('/api/proxy', proxyRouter);
const front = http.createServer(app);
const port = (s: http.Server) => (s.address() as AddressInfo).port;

beforeAll(async () => {
  for (const s of [upstream, front]) await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  db.prepare("INSERT OR IGNORE INTO users (id, username, role) VALUES (1, 'u1', 'admin')").run();
  db.prepare("INSERT INTO servers (id, user_id, url, freshrss_user) VALUES (1, 1, ?, 'u')").run(`http://127.0.0.1:${port(upstream)}`);
});
afterAll(async () => {
  for (const s of [upstream, front]) { s.closeAllConnections(); await new Promise<void>((r) => s.close(() => r())); }
});
beforeEach(() => cache.clear());

/** Lecture d'une liste ; `cached` passe par la voie Redis, sinon par le relais en flux. */
function read(cached: boolean): Promise<{ status?: number; type?: string; mark?: unknown; text: string }> {
  const path = cached ? 'reader/api/0/stream/contents/reading-list' : 'autre';
  return new Promise((resolve, reject) => {
    http.get({
      host: '127.0.0.1', port: port(front), path: '/api/proxy',
      headers: { 'X-Proxy-Target': `http://127.0.0.1:${port(upstream)}/${path}`, 'X-Server-Id': '1' },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c)).on('end', () => resolve({
        status: res.statusCode, type: res.headers['content-type'], mark: res.headers['x-frirss-upstream'], text: Buffer.concat(chunks).toString('utf8'),
      }));
    }).on('error', reject);
  });
}

describe('Content-Type de FreshRSS mal formé, avec Redis', () => {
  it.each(['application/json;;', 'text/html; charset', 'application/json; charset="', 'x', 'é/x', ';'])(
    '%s : la liste arrive entière, comme sans Redis, et entre dans le cache', async (bad) => {
      type = Buffer.from(bad, 'utf8').toString('latin1');
      expect(await read(true)).toMatchObject({ status: 200, mark: '1', text: LIST });
      expect(await read(false)).toMatchObject({ status: 200, mark: '1', text: LIST });
      expect([...cache.values()]).toHaveLength(1);
    });

  it.each([
    ['application/json', 'application/json; charset=utf-8'],
    ['application/json; charset=utf-8', 'application/json; charset=utf-8'],
    ['text/html; charset=ISO-8859-1', 'text/html; charset=utf-8'],
  ])('un type lisible (%s) garde le charset du texte renvoyé', async (good, sent) => {
    type = good;
    expect(await read(true)).toMatchObject({ status: 200, type: sent, text: LIST });
  });

  it('aucun type : la liste arrive', async () => {
    type = undefined;
    expect(await read(true)).toMatchObject({ status: 200, text: LIST });
  });
});
