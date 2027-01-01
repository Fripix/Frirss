import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

vi.mock('dns', () => {
  const promises = { lookup: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]) };
  const lookup = vi.fn();
  return { default: { lookup, promises }, lookup, promises };
});
const { default: app } = await import('../index.js');
const { default: db } = await import('../db.js');
const { noteExtractFailure } = await import('../extractFailures.js');

let admin = '';
let user = '';
let adminServer = 0;
let userServer = 0;
const status = (token: string, server?: number) => request(app).get('/api/admin/status').query(server ? { server } : {}).set({ Authorization: `Bearer ${token}` });
const addServer = (owner: number, host: string, isDefault = 0) => Number(db.prepare(
  'INSERT INTO servers (user_id, name, url, freshrss_user, freshrss_token, is_default) VALUES (?, ?, ?, ?, ?, ?)',
).run(owner, host, `https://${host}`, 'u', 'jeton', isDefault).lastInsertRowid);

beforeAll(async () => {
  const register = (username: string) => request(app).post('/api/auth/register').send({ username, password: 'secret123', email: `${username}@example.com` });
  const first = await register('root');
  admin = first.body.token;
  db.prepare("UPDATE settings SET value = 'true' WHERE key = 'registration_enabled'").run();
  const second = await register('alice');
  user = second.body.token;
  addServer(first.body.user.id, 'default.example', 1);
  adminServer = addServer(first.body.user.id, 'mine.example');
  userServer = addServer(second.body.user.id, 'theirs.example');
});
let fetched: ReturnType<typeof vi.fn>;
beforeEach(() => {
  // Ce que FreshRSS répond sans jeton quand son API est ouverte.
  fetched = vi.fn(async () => new Response('Unauthorized!', { status: 401 }));
  vi.stubGlobal('fetch', fetched);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('GET /api/admin/status', () => {
  it('réservé à l’administrateur', async () => {
    expect((await status(user)).status).toBe(403);
    expect((await request(app).get('/api/admin/status')).status).toBe(401);
  });

  it('dit la version, la durée, la taille de la base, FreshRSS et les échecs du jour', async () => {
    noteExtractFailure('https://news.example.com/mon-article?token=s3cr3t');
    const { body } = await status(admin, adminServer);
    expect(body).toEqual({
      version: expect.stringMatching(/^\d+\.\d+\.\d+/),
      uptime: expect.any(Number),
      database: { ok: true, bytes: expect.any(Number) },
      freshrss: { name: 'mine.example', ok: true, ms: expect.any(Number) },
      extractFailures: { count: 1, sites: ['news.example.com'] },
    });
    expect(body.database.bytes).toBeGreaterThan(4096);
    expect(JSON.stringify(body)).not.toMatch(/s3cr3t|mon-article/);
  });

  it('interroge le serveur demandé, sans son jeton', async () => {
    await status(admin, adminServer);
    const [url, init] = fetched.mock.calls[0];
    expect(url).toBe('https://mine.example/api/greader.php/reader/api/0/token');
    expect(JSON.stringify(init.headers)).not.toMatch(/jeton|Authorization/i);
  });

  it('sans serveur, ou avec celui d’un autre compte : le serveur par défaut de l’admin', async () => {
    for (const id of [undefined, userServer, 9999]) {
      expect((await status(admin, id)).body.freshrss.name).toBe('default.example');
    }
  });

  it('FreshRSS en panne ou injoignable : dit, sans faire échouer la carte', async () => {
    fetched.mockImplementation(async () => new Response('', { status: 502 }));
    expect((await status(admin, adminServer)).body.freshrss).toEqual({ name: 'mine.example', ok: false, httpStatus: 502 });
    fetched.mockRejectedValue(new Error('ECONNREFUSED https://mine.example'));
    const res = await status(admin, adminServer);
    expect([res.status, res.body.freshrss]).toEqual([200, { name: 'mine.example', ok: false }]);
  });

  // L'entrée `greader.php` répond « OK » même API désactivée, et un portail de
  // connexion posé devant répond 200 : la carte disait « Tout va bien ».
  it.each([
    ['API désactivée', () => new Response('Service Unavailable!', { status: 503 }), 503],
    ['mauvaise adresse', () => new Response('', { status: 404 }), 404],
    ['page de connexion d’un portail', () => new Response('<html>', { status: 200 }), 200],
    ['mot de passe du reverse proxy', () => new Response('', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="x"' } }), 401],
  ])('%s : pas « tout va bien »', async (_, answer, httpStatus) => {
    fetched.mockImplementation(async () => answer());
    expect((await status(admin, adminServer)).body.freshrss).toEqual({ name: 'mine.example', ok: false, httpStatus });
  });
});
