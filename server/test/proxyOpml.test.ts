import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'http';
import express from 'express';
import request from 'supertest';
import type { AddressInfo } from 'net';
import type { Request, Response, NextFunction } from 'express';

/*
 * L'import OPML est la seule écriture greader dont le corps n'est pas un
 * formulaire. Le proxy ne doit ni le signer (le `T` ajouté casserait le XML,
 * et FreshRSS ne le demande pas ici) ni en changer un octet, et sans jeton
 * d'écriture à redemander, un refus (400) n'est jamais rejoué.
 */
process.env.PROXY_INTERNAL_HOSTS = '127.0.0.1';

vi.mock('../middleware/auth.js', () => ({
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    (req as Request & { user: { id: number } }).user = { id: 1 };
    next();
  },
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

const { default: proxyRouter } = await import('../routes/proxy.js');
const { default: db } = await import('../db.js');
const { encrypt } = await import('../crypto.js');

const hits: { url: string; method: string; type?: string; auth?: string; body: Buffer }[] = [];
let status = 200;
const upstream = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    hits.push({ url: req.url ?? '', method: req.method ?? '', type: req.headers['content-type'], auth: req.headers.authorization, body: Buffer.concat(chunks) });
    res.writeHead(status, { 'Content-Type': 'text/plain' });
    res.end(status === 200 ? 'OK' : 'Bad Request!');
  });
});
const app = express();
app.use(express.json({ limit: '5mb' }));
app.use('/api/proxy', proxyRouter);
let base = '';
let serverId = 0;

beforeAll(async () => {
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  db.prepare("INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (1, 'opml', 'x')").run();
  serverId = Number(db.prepare('INSERT INTO servers (user_id, name, url, freshrss_user, freshrss_token) VALUES (1, ?, ?, ?, ?)')
    .run('s', base, 'alice', encrypt('alice/secret')).lastInsertRowid);
});
afterAll(() => new Promise((r) => upstream.close(r)));

const send = (body: Buffer) => request(app).post('/api/proxy')
  .set('X-Proxy-Target', `${base}/api/greader.php/reader/api/0/subscription/import`)
  .set('X-Server-Id', String(serverId)).set('Content-Type', 'application/xml').send(body);

describe('proxy — import OPML', () => {
  it('le fichier arrive à FreshRSS octet pour octet, avec le jeton du serveur', async () => {
    const file = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><opml><body><outline text="\xe9t\xe9" xmlUrl="https://a.example/?a=1&amp;T=2"/></body></opml>', 'latin1');
    const res = await send(file);
    expect([res.status, res.text]).toEqual([200, 'OK']);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ method: 'POST', type: 'application/xml', auth: 'GoogleLogin auth=alice/secret' });
    expect(hits[0].body.equals(file)).toBe(true);
  });

  it('un refus de FreshRSS revient tel quel, sans second envoi', async () => {
    hits.length = 0;
    status = 400;
    expect((await send(Buffer.from('<opml/>'))).status).toBe(400);
    expect(hits).toHaveLength(1);
  });
});
