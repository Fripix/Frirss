import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'http';
import express from 'express';
import request from 'supertest';
import type { AddressInfo } from 'net';
import type { Request, Response, NextFunction } from 'express';

/*
 * « Tout lu » lent, puis page rechargée : le navigateur n'attend plus rien, mais
 * FreshRSS marque toujours. Un « non lu » fait juste après, renvoyé par la
 * nouvelle page, arrivait avant la fin du marquage, qui l'effaçait.
 */
process.env.PROXY_INTERNAL_HOSTS = '127.0.0.1';

let userId = 1;
vi.mock('../middleware/auth.js', () => ({
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    (req as Request & { user: { id: number } }).user = { id: userId };
    next();
  },
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
const { default: proxyRouter } = await import('../routes/proxy.js');
const { default: db } = await import('../db.js');
const { encrypt } = await import('../crypto.js');

const API = '/api/greader.php/reader/api/0';
const seen: string[] = [];
let hold = false;
let finish: (() => void) | null = null;
const upstream = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const what = (req.url ?? '').split('/').pop()!;
    if (what === 'token') { res.end('jeton'.padEnd(57, 'Z')); return; }
    seen.push(what);
    if (what === 'mark-all-as-read' && hold) finish = () => { seen.push('fini'); res.end('OK'); };
    else res.end('OK');
  });
});
const app = express();
app.use('/api/proxy', proxyRouter);
let upBase = '';
const servers: number[] = [];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await wait(5); };

beforeAll(async () => {
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  upBase = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  for (const id of [1, 2]) {
    db.prepare("INSERT OR IGNORE INTO users (id, username, email, password_hash, role, active, auth_provider) VALUES (?, ?, ?, NULL, 'admin', 1, 'local')").run(id, `u${id}`, `u${id}@example.com`);
    servers.push(Number(db.prepare('INSERT INTO servers (user_id, url, freshrss_user, freshrss_token) VALUES (?, ?, ?, ?)')
      .run(id, upBase, `u${id}`, encrypt(`u${id}/secret`)).lastInsertRowid));
  }
});
afterAll(async () => { upstream.closeAllConnections(); await new Promise<void>((r) => upstream.close(() => r())); });
beforeEach(() => { seen.length = 0; hold = true; finish = null; userId = 1; });

const write = (path: string, form: string, user = 1) => {
  userId = user;
  return request(app).post('/api/proxy').set('X-Proxy-Target', `${upBase}${API}/${path}`).set('X-Server-Id', String(servers[user - 1]))
    .set('Content-Type', 'application/x-www-form-urlencoded').send(form);
};
const UNREAD = 'i=1&r=user%2F-%2Fstate%2Fcom.google%2Fread';
const markAll = async () => {
  const sent = write('mark-all-as-read', 's=feed%2F1').then((r) => r.status, () => 0);
  await until(() => finish !== null);
  return sent;
};

describe('/api/proxy — un « lu » ou « non lu » attend la fin d’un « Tout lu »', () => {
  it('il part après lui', async () => {
    const mark = markAll();
    await until(() => finish !== null);
    const unread = write('edit-tag', UNREAD).then((r) => r.status);
    await wait(80);
    expect(seen).toEqual(['mark-all-as-read']);
    finish!();
    expect(await unread).toBe(200);
    expect(await mark).toBe(200);
    expect(seen).toEqual(['mark-all-as-read', 'fini', 'edit-tag']);
  });

  it('la page du « Tout lu » partie entre-temps : pareil', async () => {
    const abandoned = write('mark-all-as-read', 's=feed%2F1');
    abandoned.then(() => {}, () => {});
    await until(() => finish !== null);
    abandoned.abort();
    await wait(50);
    const unread = write('edit-tag', UNREAD).then((r) => r.status);
    await wait(80);
    expect(seen).toEqual(['mark-all-as-read']);
    finish!();
    expect(await unread).toBe(200);
    expect(seen.at(-1)).toBe('edit-tag');
  });

  it('une étoile, un autre compte : ils n’attendent pas', async () => {
    const mark = markAll();
    await until(() => finish !== null);
    expect((await write('edit-tag', 'i=1&a=user%2F-%2Fstate%2Fcom.google%2Fstarred')).status).toBe(200);
    expect((await write('edit-tag', UNREAD, 2)).status).toBe(200);
    finish!();
    await mark;
  });

  it('le « Tout lu » refusé ou coupé : le suivant passe', async () => {
    const mark = markAll();
    await until(() => finish !== null);
    upstream.closeAllConnections();
    expect(await mark).toBe(502);
    hold = false;
    expect((await write('edit-tag', UNREAD)).status).toBe(200);
  });
});
