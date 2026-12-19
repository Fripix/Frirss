import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'http';
import express from 'express';
import request from 'supertest';
import type { AddressInfo } from 'net';
import type { Request, Response, NextFunction } from 'express';

/*
 * Relecture du lot 1.11.5-r2 (M2, #18) : quand le serveur n'a pas pu lire la
 * page lui-même, le repli du navigateur la demande par `/api/proxy`
 * (`X-Proxy-Accept: text/html`). Le proxy n'y posait aucun agent : Node
 * envoyait « node », que TechCrunch refuse. La page de l'article complet
 * part donc avec l'agent de l'extraction ; les autres usages du proxy ne
 * changent pas. Vrai amont local, qui renvoie l'agent reçu.
 */
process.env.PROXY_INTERNAL_HOSTS = '127.0.0.1';

vi.mock('../middleware/auth.js', () => ({
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    (req as Request & { user: { id: number } }).user = { id: 1 };
    next();
  },
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock('../cache.js', () => ({
  cacheDel: vi.fn(async () => {}),
  cacheEnabled: false,
  cacheGet: vi.fn(async () => null),
  cacheSet: vi.fn(async () => {}),
  cacheKey: (u: unknown, sv: unknown, t: string) => `k:${String(u)}:${String(sv)}:${t}`,
  trimStreamJson: (s: string) => s,
  cacheableEntry: (s: string) => s,
}));

const { default: proxyRouter } = await import('../routes/proxy.js');
const { EXTRACT_USER_AGENT } = await import('../userAgent.js');

const upstream = http.createServer((req, res) => {
  const type = req.url === '/image.png' ? 'image/png' : 'text/plain';
  res.writeHead(200, { 'Content-Type': type });
  res.end(String(req.headers['user-agent'] ?? '(aucun)'));
});

const app = express();
app.use('/api/proxy', proxyRouter);
let upBase = '';

beforeAll(async () => {
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  upBase = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});
afterAll(async () => {
  upstream.closeAllConnections();
  await new Promise<void>((r) => upstream.close(() => r()));
});

const agent = async (path: string, headers: Record<string, string>) => {
  const res = await request(app).get('/api/proxy').set({ 'X-Proxy-Target': `${upBase}${path}`, ...headers }).buffer(true).parse((r, done) => {
    let body = '';
    r.on('data', (c: Buffer) => { body += c.toString(); });
    r.on('end', () => done(null, body));
  });
  return res.body as string;
};

describe('/api/proxy — l’agent annoncé au site', () => {
  it('la page de l’article complet (`X-Proxy-Accept: text/html`) part avec l’agent de l’extraction', async () => {
    expect(await agent('/article', { 'X-Proxy-Accept': 'text/html' })).toBe(EXTRACT_USER_AGENT);
    expect(EXTRACT_USER_AGENT).toBe('FriRSS');
  });

  it('les autres usages ne changent pas : flux, JSON, image', async () => {
    expect(await agent('/flux', {})).toBe('node');
    expect(await agent('/api', { 'X-Proxy-Accept': 'application/json' })).toBe('node');
    expect(await agent('/image.png', { 'X-Proxy-Image': '1', 'X-Proxy-Accept': 'text/html' })).toContain('FriRSS offline prefetch');
  });
});
