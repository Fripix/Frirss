import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import db, { setSetting } from '../db.js';
import { encrypt, decrypt } from '../crypto.js';
import { cacheEnabled, cacheGet } from '../cache.js';
import { BlockedTargetError, fetchUpstream, redactUrl } from '../routes/proxy.js';
import { readBoundedText } from '../routes/extract.js';
import { MAX_VALUE_BYTES } from '../routes/preferences.js';
import { __settleJobs } from '../refreshJobs.js';
import { getDiscovery, clearDiscoveryCache } from '../oidc.js';

// The actualize route now goes through fetchUpstream, which resolves the
// target host before allowing the request (SSRF guard). The fictional
// rssN.example.com test hosts below don't actually resolve, so stub DNS to
// answer with a public address for any host — EXCEPT the bare sentinel host
// `example.com`, which resolves to a private address. That lets the SSRF
// tests below exercise the real resolve-based guard (not just the literal
// pre-check) without weakening this mock for every other test in the file:
// no other test in this file targets `example.com` itself (only subdomains
// like `rss.example.com`).
vi.mock('dns', () => {
  const addrFor = (host: string) => (host === 'example.com' ? '10.0.0.1' : '93.184.216.34');
  const lookup = vi.fn((host: string, _opts: unknown, cb?: (err: null, addr: string, family: number) => void) => {
    if (typeof cb === 'function') cb(null, addrFor(host), 4);
  });
  const promises = { lookup: vi.fn((host: string) => Promise.resolve([{ address: addrFor(host), family: 4 }])) };
  return { default: { lookup, promises }, lookup, promises };
});

let adminToken: string;
let secondUserId: number;

// ── Les comptes sont créés ICI, pas depuis un test ───────────────────
// `adminToken` et `secondUserId` alimentent presque tous les blocs du fichier.
// Les assigner depuis un `it` rendait l'ensemble tributaire de l'ordre
// d'exécution : qu'un seul test de création soit ignoré ou échoue, et le reste
// partait avec un « Bearer undefined » ou un `/api/admin/users/undefined` —
// donc des 401 et des 404, puis des « Cannot read properties of undefined »,
// dans des blocs sans aucun rapport avec la panne. Le symptôme a été vu
// plusieurs fois, et il envoie chaque fois chercher le défaut là où il n'est
// pas. Un `-t "updates a user profile"` seul le montrait encore : 404 attendu
// 200, parce que le compte de `creates a user` n'avait pas été joué.
//
// Le parcours « base neuve » ne perd aucune vérification : ses réponses sont
// enregistrées au passage et relues par les tests ci-dessous, dans le même
// ordre qu'avant.
let freshStatus: request.Response;
let invalidEmail: request.Response;
let firstRegistration: request.Response;
let secondUserCreation: request.Response;

beforeAll(async () => {
  freshStatus = await request(app).get('/api/auth/status');
  invalidEmail = await request(app).post('/api/auth/register')
    .send({ username: 'admin', password: 'secret123', email: 'not-an-email' });
  firstRegistration = await request(app).post('/api/auth/register')
    .send({ username: 'admin', password: 'secret123', email: 'admin@example.com', displayName: 'Admin' });
  adminToken = firstRegistration.body.token;
  secondUserCreation = await request(app).post('/api/admin/users')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ username: 'bob', password: 'secret123', email: 'bob@example.com', role: 'user' });
  secondUserId = secondUserCreation.body.user?.id;
});

// ── Les erreurs de /api sont du JSON, jamais la page HTML d'Express ─────
// Un client d'API (ou le front, qui lit `err.response.data.error`) recevait
// « Cannot GET /api/nope » ou « Bad Request » en HTML.
describe('api error responses', () => {
  it('answers an unknown /api route with JSON 404', async () => {
    const res = await request(app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual({ error: 'not_found' });
  });

  it('answers an invalid JSON body with JSON 400', async () => {
    const res = await request(app).post('/api/auth/login')
      .set('Content-Type', 'application/json').send('{"username": ');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual({ error: 'invalid_json' });
  });

  // Node 26 : une imbrication extrême se sérialise en secondes au lieu
  // d'échouer aussitôt (réglages réécrits, sauvegarde restaurée). Refusée
  // avant l'analyse, sur le texte (`jsonTooDeep`).
  it('answers a too deeply nested body with JSON 400, before parsing it', async () => {
    const deep = '['.repeat(100_000) + ']'.repeat(100_000);
    const res = await request(app).post('/api/auth/login')
      .set('Content-Type', 'application/json').send(`{"username":${deep}}`);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'invalid_json', code: 'too_deep' });
  });

  it('answers an undecodable address with JSON 400', async () => {
    for (const url of ['/api/servers/%zz', '/api/admin/users/%', '/api/admin/ai/providers/%E0%A4%A/test']) {
      const res = await request(app).delete(url).set('Authorization', `Bearer ${adminToken}`);
      expect([res.status, res.type, res.body], url).toEqual([400, 'application/json', { error: 'invalid_url' }]);
    }
  });

  it('answers an oversized body with JSON 413', async () => {
    const res = await request(app).post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ username: 'x'.repeat(6 * 1024 * 1024) }));
    expect(res.status).toBe(413);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual({ error: 'payload_too_large' });
  });
});

describe('health', () => {
  it('reports ok with db up', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.db).toBe('up');
  });
});

describe('crypto', () => {
  it('round-trips a value', () => {
    const enc = encrypt('secret-token');
    expect(enc!.startsWith('enc:v1:')).toBe(true);
    expect(decrypt(enc)).toBe('secret-token');
  });
  it('passes through plaintext and null', () => {
    expect(decrypt('plain')).toBe('plain');
    expect(decrypt(null)).toBe(null);
  });
});

describe('auth', () => {
  it('reports no users on a fresh database', () => {
    expect(freshStatus.body.hasUsers).toBe(false);
  });

  it('rejects registration with an invalid email', () => {
    expect(invalidEmail.status).toBe(400);
  });

  it('registers the first user as admin', () => {
    expect(firstRegistration.status).toBe(201);
    expect(firstRegistration.body.user.role).toBe('admin');
    expect(firstRegistration.body.user.auth_provider).toBe('local');
    expect(firstRegistration.body.token).toBeTruthy();
  });

  // L'inscription est fermée par défaut : le premier compte passe (il n'y a
  // personne pour l'autoriser), les suivants demandent un geste explicite de
  // l'administrateur. Le test « registers the first user as admin » ci-dessus
  // prouve l'exemption du premier compte — il tourne sur une base neuve, donc
  // avec l'inscription déjà fermée.
  it('refuses a second registration by default', async () => {
    const res = await request(app).post('/api/auth/register')
      .send({ username: 'stranger', password: 'secret123', email: 'stranger@example.com' });
    expect(res.status).toBe(403);
  });

  it('reports registration as closed once the first account exists', async () => {
    const res = await request(app).get('/api/auth/status');
    expect(res.body.hasUsers).toBe(true);
    expect(res.body.registrationEnabled).toBe(false);
  });

  it('rejects a duplicate username', async () => {
    // Ce test porte sur la détection de doublon, pas sur l'interrupteur : il
    // faut donc ouvrir l'inscription, sinon le 403 arrive avant le 409.
    setSetting('registration_enabled', 'true');
    const res = await request(app).post('/api/auth/register')
      .send({ username: 'admin', password: 'secret123', email: 'other@example.com' });
    setSetting('registration_enabled', 'false');
    expect(res.status).toBe(409);
  });

  it('logs in with correct credentials', async () => {
    const res = await request(app).post('/api/auth/login')
      .send({ username: 'admin', password: 'secret123' });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    // Le client en a besoin pour proposer « Changer le mot de passe ».
    expect(res.body.user.auth_provider).toBe('local');
  });

  it('rejects a wrong password', async () => {
    const res = await request(app).post('/api/auth/login')
      .send({ username: 'admin', password: 'wrong-password' });
    expect(res.status).toBe(401);
  });
});

describe('admin', () => {
  it('rejects admin routes without a token', async () => {
    const res = await request(app).get('/api/admin/users');
    expect(res.status).toBe(401);
  });

  it('creates a user', () => {
    expect(secondUserCreation.status).toBe(201);
    expect(secondUserCreation.body.user.username).toBe('bob');
  });

  it('lists both users', async () => {
    const res = await request(app).get('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.users.length).toBe(2);
  });

  it('updates a user profile (email + display name)', async () => {
    const res = await request(app).put(`/api/admin/users/${secondUserId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'bob2@example.com', displayName: 'Bob 2' });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('bob2@example.com');
    expect(res.body.user.display_name).toBe('Bob 2');
  });

  it('resets a user password and the new one works', async () => {
    const res = await request(app).put(`/api/admin/users/${secondUserId}/password`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ password: 'newsecret' });
    expect(res.status).toBe(200);
    const login = await request(app).post('/api/auth/login')
      .send({ username: 'bob', password: 'newsecret' });
    expect(login.status).toBe(200);
  });

  // La garde « ne pas se désactiver soi-même » testait `active === false`
  // alors que l'écriture désactivait pour toute valeur fausse : `{"active":0}`
  // passait, et un admin seul rendait l'instance sans administrateur.
  it('refuse des types inattendus pour active et role', async () => {
    const me = firstRegistration.body.user.id;
    for (const body of [{ active: 0 }, { active: 'no' }, { active: null }]) {
      const res = await request(app).put(`/api/admin/users/${me}`)
        .set('Authorization', `Bearer ${adminToken}`).send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const role = await request(app).put(`/api/admin/users/${secondUserId}`)
      .set('Authorization', `Bearer ${adminToken}`).send({ role: 5 });
    expect(role.status).toBe(400);
    const status = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${adminToken}`);
    expect(status.status).toBe(200);
  });

  // Un compte désactivé répondait 403 AVANT la vérification du mot de passe :
  // n'importe qui apprenait qu'un nom existe et qu'il est désactivé.
  it('ne dit « compte désactivé » qu’au bon mot de passe', async () => {
    await request(app).put(`/api/admin/users/${secondUserId}`)
      .set('Authorization', `Bearer ${adminToken}`).send({ active: false });
    const wrong = await request(app).post('/api/auth/login').send({ username: 'bob', password: 'not-the-one' });
    expect(wrong.status).toBe(401);
    const right = await request(app).post('/api/auth/login').send({ username: 'bob', password: 'newsecret' });
    expect(right.status).toBe(403);
    await request(app).put(`/api/admin/users/${secondUserId}`)
      .set('Authorization', `Bearer ${adminToken}`).send({ active: true });
  });

  it('deletes a user', async () => {
    const res = await request(app).delete(`/api/admin/users/${secondUserId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
  });
});

describe('servers', () => {
  it('stores the FreshRSS token encrypted, returns it decrypted', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Test', url: 'https://rss.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    expect(add.status).toBe(201);

    const list = await request(app).get('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(list.status).toBe(200);
    // The token must NOT be exposed to the client — only its presence.
    expect(list.body.servers[0].freshrss_token).toBeUndefined();
    expect(list.body.servers[0].has_token).toBe(true);
  });

  it('stores the refresh (master) token encrypted, exposes only its presence, clears on empty string', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'RefreshTest', url: 'https://rss2.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    expect(add.status).toBe(201);
    const id = add.body.server.id;

    const put = await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: 'master-tok-456' });
    expect(put.status).toBe(200);
    expect(put.body.server.refresh_token).toBeUndefined();

    const list = await request(app).get('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`);
    const row = list.body.servers.find((s: { id: number }) => s.id === id);
    expect(row.refresh_token).toBeUndefined();
    expect(row.has_refresh_token).toBe(true);

    const clear = await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: '' });
    expect(clear.status).toBe(200);

    const list2 = await request(app).get('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`);
    const row2 = list2.body.servers.find((s: { id: number }) => s.id === id);
    expect(row2.has_refresh_token).toBe(false);
  });

  // Une session FriRSS suffisait pour convertir les jetons FreshRSS en
  // identifiants durables : changer l'URL gardait les deux jetons, que le
  // proxy et la relève envoyaient ensuite au nouvel hôte.
  describe('changer l’adresse d’un serveur', () => {
    const tokens = async (id: number) => {
      const list = await request(app).get('/api/servers').set('Authorization', `Bearer ${adminToken}`);
      const row = list.body.servers.find((s: { id: number }) => s.id === id);
      return { url: row.url, token: row.has_token, refresh: row.has_refresh_token, user: row.freshrss_user };
    };
    let n = 0;
    const addOne = async () => {
      n++;
      const add = await request(app).post('/api/servers').set('Authorization', `Bearer ${adminToken}`)
        .send({ name: `Repoint ${n}`, url: `https://rss3.example.com/fresh${n}`, freshrssUser: 'admin', freshrssToken: 'tok' });
      const id = add.body.server.id as number;
      await request(app).put(`/api/servers/${id}`).set('Authorization', `Bearer ${adminToken}`).send({ refreshToken: 'master' });
      return id;
    };

    it('refuse une autre origine sans nouveaux identifiants, et ne touche à rien', async () => {
      const id = await addOne();
      const res = await request(app).put(`/api/servers/${id}`).set('Authorization', `Bearer ${adminToken}`)
        .send({ url: 'https://evil.example' });
      expect(res.status).toBe(400);
      expect(await tokens(id)).toEqual({ url: `https://rss3.example.com/fresh${n}`, token: true, refresh: true, user: 'admin' });
    });

    it('refuse un autre utilisateur FreshRSS sans nouveau jeton', async () => {
      const id = await addOne();
      const res = await request(app).put(`/api/servers/${id}`).set('Authorization', `Bearer ${adminToken}`)
        .send({ freshrssUser: 'someone-else' });
      expect(res.status).toBe(400);
    });

    it('accepte une autre origine avec un nouveau jeton, et oublie le jeton maître', async () => {
      const id = await addOne();
      const res = await request(app).put(`/api/servers/${id}`).set('Authorization', `Bearer ${adminToken}`)
        .send({ url: `https://rss4.example.com/${n}`, freshrssToken: 'tok2' });
      expect(res.status).toBe(200);
      expect(await tokens(id)).toEqual({ url: `https://rss4.example.com/${n}`, token: true, refresh: false, user: 'admin' });
    });

    it('garde les jetons pour un simple changement de chemin sur la même origine', async () => {
      const id = await addOne();
      const res = await request(app).put(`/api/servers/${id}`).set('Authorization', `Bearer ${adminToken}`)
        .send({ url: `https://rss3.example.com/other${n}/` });
      expect(res.status).toBe(200);
      expect(await tokens(id)).toEqual({ url: `https://rss3.example.com/other${n}`, token: true, refresh: true, user: 'admin' });
    });
  });
});

describe('servers actualize', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));

  afterEach(async () => {
    // `startJob` lance son travail SANS l'attendre — c'est voulu en
    // production. Sans ce drainage, un `fetch` de relève encore en vol se
    // posait dans le `stubGlobal('fetch')` d'un test ULTÉRIEUR et devenait son
    // `mock.calls[0]` : « attaches the token to the server's own API URL »
    // échouait alors par intermittence, en lisant les en-têtes d'une requête
    // qui n'était pas la sienne.
    await __settleJobs();
    vi.unstubAllGlobals();
  });

  it('404s for a server that does not exist', async () => {
    const res = await request(app).post('/api/servers/999999/actualize')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(404);
  });

  it('404s the status route for a server that does not exist', async () => {
    const res = await request(app).get('/api/servers/999999/actualize')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(404);
  });

  it('rejects a refresh when the server has no master token', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'NoRefresh', url: 'https://rss3.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;

    const res = await request(app).post(`/api/servers/${id}/actualize`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('no_refresh_token');
  });

  it('reports no job before any refresh has been started', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Idle', url: 'https://rss4.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;

    const res = await request(app).get(`/api/servers/${id}/actualize`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.job).toBe(null);
  });

  it('starts a real refresh as a GET carrying the credentials, and the job settles to done', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Refreshable', url: 'https://rss5.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;
    await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: 'master-tok-789' });

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    const res = await request(app).post(`/api/servers/${id}/actualize`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(202);
    expect(res.body.job.status).toBe('running');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0];
    // GET with the credentials in the query string is the ONLY form FreshRSS
    // accepts: its global CSRF gate (app/FreshRSS.php::initAuth) 302s every
    // POST for this action. See server/actualizeRequest.ts.
    expect(calledInit.method).toBe('GET');
    expect(calledInit.body).toBeUndefined();
    expect(calledInit.redirect).toBe('manual');
    const called = new URL(calledUrl as string);
    expect(called.origin + called.pathname).toBe('https://rss5.example.com/i/');
    expect(called.searchParams.get('c')).toBe('feed');
    expect(called.searchParams.get('a')).toBe('actualize');
    expect(called.searchParams.get('user')).toBe('admin');
    expect(called.searchParams.get('token')).toBe('master-tok-789');
    expect(called.searchParams.get('ajax')).toBe('1');
    expect(called.searchParams.get('maxFeeds')).toBe('1000');

    await tick();
    const status = await request(app).get(`/api/servers/${id}/actualize`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(status.body.job.status).toBe('done');
  });

  // Le serveur web de FreshRSS cesse d'attendre PHP au bout d'une minute
  // (504) quand la relève dure plus longtemps — mais PHP la termine. Mesuré le
  // 2026-10-29 : 504 à 60 s, puis le compte de non-lus a monté. « La relève a
  // échoué » était faux : le travail se termine en disant que FreshRSS continue.
  it('reports a FreshRSS gateway timeout as a refresh continuing upstream, not a failure', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'SlowRefresh', url: 'https://rss-slow.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;
    await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: 'master-tok-789' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 504, body: null }));

    await request(app).post(`/api/servers/${id}/actualize`).set('Authorization', `Bearer ${adminToken}`);
    await tick();
    const status = await request(app).get(`/api/servers/${id}/actualize`).set('Authorization', `Bearer ${adminToken}`);
    expect(status.body.job.status).toBe('done');
    expect(status.body.job.continuing).toBe(true);
  });

  it('still reports any other refusal as a failure', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'RefusedRefresh', url: 'https://rss-refused.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;
    await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: 'master-tok-789' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502, body: null }));

    await request(app).post(`/api/servers/${id}/actualize`).set('Authorization', `Bearer ${adminToken}`);
    await tick();
    const status = await request(app).get(`/api/servers/${id}/actualize`).set('Authorization', `Bearer ${adminToken}`);
    expect(status.body.job.status).toBe('failed');
    expect(status.body.job.continuing).toBeUndefined();
  });

  // FreshRSS ne répond pas 403 à un jeton refusé : `Minz_Error::error(403)`
  // redirige, et « Tester » ne pouvait plus jamais dire « refusé ».
  it.each([
    ['error', '/i/?c=error&code=403&rid=abc', 'FreshRSS answered 403'],
    // Jusqu'à FreshRSS 1.30.1, le code d'erreur reste en session, hors de l'URL.
    ['old-error', '/i/?c=error&rid=abc', 'FreshRSS answered 403'],
    ['auth', '/i/?c=auth&a=login', 'FreshRSS answered 403'],
    ['not-found', '/i/?c=error&code=404&rid=abc', 'FreshRSS answered 302'],
    ['index', '/i/?c=index&a=index', 'FreshRSS answered 302'],
  ])('reads a redirect to the %s page by where it leads', async (page, location, error) => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'RedirectedRefresh', url: `https://rss-redirected-${page}.example.com`, freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;
    await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: 'master-tok-789' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 302, body: null, headers: new Headers({ location }) }));

    await request(app).post(`/api/servers/${id}/actualize`).set('Authorization', `Bearer ${adminToken}`);
    await tick();
    const status = await request(app).get(`/api/servers/${id}/actualize`).set('Authorization', `Bearer ${adminToken}`);
    expect(status.body.job.status).toBe('failed');
    expect(status.body.job.error).toBe(error);
  });

  it('forwards an AbortSignal to the outgoing request', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'SignalCheck', url: 'https://rss9.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;
    await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: 'master-tok-789' });

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    await request(app).post(`/api/servers/${id}/actualize`)
      .set('Authorization', `Bearer ${adminToken}`);

    const [, calledInit] = fetchMock.mock.calls[0];
    expect(calledInit.signal).toBeInstanceOf(AbortSignal);
    expect(calledInit.signal.aborted).toBe(false);
  });

  it('clamps a client-supplied maxFeeds above the ceiling', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'HugeMaxFeeds', url: 'https://rss10.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;
    await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: 'master-tok-789' });

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    await request(app).post(`/api/servers/${id}/actualize`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ maxFeeds: 50000 });

    const [calledUrl] = fetchMock.mock.calls[0];
    const params = new URL(calledUrl as string).searchParams;
    expect(params.get('maxFeeds')).toBe('1000');
  });

  it('rejects a junk client-supplied maxFeeds and falls back to the default', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'JunkMaxFeeds', url: 'https://rss6.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;
    await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: 'master-tok-789' });

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    for (const junk of ['not-a-number', -5, 2.5]) {
      fetchMock.mockClear();
      await request(app).post(`/api/servers/${id}/actualize`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ maxFeeds: junk });
      await tick();
      const [calledUrl] = fetchMock.mock.calls[0];
      const params = new URL(calledUrl as string).searchParams;
      expect(params.get('maxFeeds')).toBe('1000');
    }
  });

  it('honours a valid client-supplied maxFeeds', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'ValidMaxFeeds', url: 'https://rss7.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;
    await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: 'master-tok-789' });

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    await request(app).post(`/api/servers/${id}/actualize`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ maxFeeds: 5 });
    const [calledUrl] = fetchMock.mock.calls[0];
    const params = new URL(calledUrl as string).searchParams;
    expect(params.get('maxFeeds')).toBe('5');
  });

  it('records a failed refresh without leaking the master token', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Failing', url: 'https://rss8.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;
    await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: 'master-tok-secret' });

    // The failure must carry the secret in its message for this test to prove
    // anything about redaction — an error that never contained the token
    // (e.g. a bare status-code message) would pass even with no redaction at all.
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(
      new Error('connect ECONNREFUSED while POSTing token=master-tok-secret to upstream')
    ));

    await request(app).post(`/api/servers/${id}/actualize`)
      .set('Authorization', `Bearer ${adminToken}`);
    await tick();

    const status = await request(app).get(`/api/servers/${id}/actualize`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(status.body.job.status).toBe('failed');
    expect(status.body.job.error).not.toContain('master-tok-secret');
    expect(status.body.job.error).toContain('«redacted»');
  });

  it('does not follow a redirect from the actualize upstream, and fails the job', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'RedirectCheck', url: 'https://rss11.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;
    await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: 'master-tok-789' });

    // A body-reading spy: if the redirect were chased, fetchUpstream would
    // return the *second* hop's response instead of this one, so this spy
    // being called at all would already prove the redirect wasn't refused
    // as-is. Also asserted directly: the route never inspects the body of a
    // non-ok response, redirect or otherwise.
    const readBody = vi.fn();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 302,
      headers: { get: (h: string) => (h.toLowerCase() === 'location' ? 'https://evil.example.com/steal' : null) },
      text: readBody,
      json: readBody,
      arrayBuffer: readBody,
    });
    vi.stubGlobal('fetch', fetchMock);

    await request(app).post(`/api/servers/${id}/actualize`)
      .set('Authorization', `Bearer ${adminToken}`);
    await tick();

    // A single call, to the original host only — a chased redirect would add
    // a second call to evil.example.com.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toMatch(/^https:\/\/rss11\.example\.com\/i\/\?c=feed&a=actualize&/);
    expect(readBody).not.toHaveBeenCalled();

    const status = await request(app).get(`/api/servers/${id}/actualize`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(status.body.job.status).toBe('failed');
  });

  it('refuses an internal/private server.url, never reaching the upstream', async () => {
    // `example.com` is the sentinel the DNS mock above resolves to a private
    // address (10.0.0.1) — everything else in this file resolves publicly.
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'InternalTarget', url: 'https://example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;
    await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: 'master-tok-789' });

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    await request(app).post(`/api/servers/${id}/actualize`)
      .set('Authorization', `Bearer ${adminToken}`);
    await tick();

    // The SSRF guard must reject before any outgoing request is made.
    expect(fetchMock).not.toHaveBeenCalled();

    const status = await request(app).get(`/api/servers/${id}/actualize`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(status.body.job.status).toBe('failed');
  });

  it('honours a lowered FRIRSS_REFRESH_MAX_FEEDS ceiling, not the compiled-in default', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'EnvMaxFeeds', url: 'https://rss12.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
    const id = add.body.server.id;
    await request(app).put(`/api/servers/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ refreshToken: 'master-tok-789' });

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    const prevEnv = process.env.FRIRSS_REFRESH_MAX_FEEDS;
    process.env.FRIRSS_REFRESH_MAX_FEEDS = '50';
    try {
      await request(app).post(`/api/servers/${id}/actualize`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ maxFeeds: 50000 });
    } finally {
      if (prevEnv === undefined) delete process.env.FRIRSS_REFRESH_MAX_FEEDS;
      else process.env.FRIRSS_REFRESH_MAX_FEEDS = prevEnv;
    }

    const [calledUrl] = fetchMock.mock.calls[0];
    const params = new URL(calledUrl as string).searchParams;
    // Clamped to the operator's lowered ceiling (50), not the compiled-in
    // default (1000) that the un-set-env test above already covers.
    expect(params.get('maxFeeds')).toBe('50');
  });

  describe('one-shot test token', () => {
    it('uses a supplied token for kind=test instead of the stored one, and never persists it', async () => {
      const add = await request(app).post('/api/servers')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'OneShotTest', url: 'https://rss13.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
      const id = add.body.server.id;
      await request(app).put(`/api/servers/${id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ refreshToken: 'stored-master-tok' });

      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
      vi.stubGlobal('fetch', fetchMock);

      const res = await request(app).post(`/api/servers/${id}/actualize`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ kind: 'test', maxFeeds: 1, token: 'freshly-typed-tok' });
      expect(res.status).toBe(202);

      const [calledUrl] = fetchMock.mock.calls[0];
      const params = new URL(calledUrl as string).searchParams;
      // The typed token reached the outgoing request, not the stored one.
      expect(params.get('token')).toBe('freshly-typed-tok');
      await tick();

      // Re-read the row directly: the stored token must be exactly what it
      // was before this call, never overwritten by the one-shot value.
      const row = db.prepare('SELECT refresh_token FROM servers WHERE id = ?').get(id) as { refresh_token: string };
      expect(decrypt(row.refresh_token)).toBe('stored-master-tok');
    });

    it('lets a supplied test token succeed even when no token is stored at all', async () => {
      const add = await request(app).post('/api/servers')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'OneShotNoStored', url: 'https://rss14.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
      const id = add.body.server.id;
      // No PUT with refreshToken: this server has no stored master token.

      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
      vi.stubGlobal('fetch', fetchMock);

      const res = await request(app).post(`/api/servers/${id}/actualize`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ kind: 'test', maxFeeds: 1, token: 'unsaved-tok' });
      // Would be 409 (no_refresh_token) without the one-shot-token fallback.
      expect(res.status).toBe(202);

      const [calledUrl] = fetchMock.mock.calls[0];
      const params = new URL(calledUrl as string).searchParams;
      expect(params.get('token')).toBe('unsaved-tok');
    });

    it('ignores a supplied token for kind=refresh and uses the stored one', async () => {
      const add = await request(app).post('/api/servers')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'OneShotIgnoredOnRefresh', url: 'https://rss15.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
      const id = add.body.server.id;
      await request(app).put(`/api/servers/${id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ refreshToken: 'stored-master-tok-2' });

      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
      vi.stubGlobal('fetch', fetchMock);

      const res = await request(app).post(`/api/servers/${id}/actualize`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ kind: 'refresh', token: 'should-be-ignored' });
      expect(res.status).toBe(202);

      const [calledUrl] = fetchMock.mock.calls[0];
      const params = new URL(calledUrl as string).searchParams;
      expect(params.get('token')).toBe('stored-master-tok-2');
    });

    it('rejects an empty or oversized test token instead of forwarding it', async () => {
      const add = await request(app).post('/api/servers')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'OneShotInvalid', url: 'https://rss16.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
      const id = add.body.server.id;
      await request(app).put(`/api/servers/${id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ refreshToken: 'stored-master-tok-3' });

      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
      vi.stubGlobal('fetch', fetchMock);

      const empty = await request(app).post(`/api/servers/${id}/actualize`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ kind: 'test', token: '' });
      expect(empty.status).toBe(400);
      expect(empty.body.error).toBe('invalid_token');

      const oversized = await request(app).post(`/api/servers/${id}/actualize`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ kind: 'test', token: 'x'.repeat(2000) });
      expect(oversized.status).toBe(400);
      expect(oversized.body.error).toBe('invalid_token');

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('never leaks a supplied test token into a failed job error', async () => {
      const add = await request(app).post('/api/servers')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'OneShotFailRedact', url: 'https://rss17.example.com', freshrssUser: 'admin', freshrssToken: 'tok-123' });
      const id = add.body.server.id;

      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(
        new Error('connect ECONNREFUSED while GETting token=one-shot-secret to upstream')
      ));

      await request(app).post(`/api/servers/${id}/actualize`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ kind: 'test', token: 'one-shot-secret' });
      await tick();

      const status = await request(app).get(`/api/servers/${id}/actualize`)
        .set('Authorization', `Bearer ${adminToken}`)
        .query({ kind: 'test' });
      expect(status.body.job.status).toBe('failed');
      expect(status.body.job.error).not.toContain('one-shot-secret');
      expect(status.body.job.error).toContain('«redacted»');
    });

    it('redacts a supplied test token from a logged URL just like the stored one', () => {
      const url = redactUrl('https://rss.example.com/i/?c=feed&a=actualize&user=alice&token=one-shot-secret&maxFeeds=1&ajax=1');
      expect(url).not.toContain('one-shot-secret');
      expect(url).toBe('https://rss.example.com/i/');
    });

    it('retire aussi les identifiants d’une URL illisible', () => {
      const url = redactUrl('https://user:secret@host.invalid:99999/chemin?x=1');
      expect(url).not.toContain('secret');
      expect(url).toBe('https://<illisible>');
    });

    it('ne laisse rien d’un mot de passe contenant / ? ou #, dans une URL illisible', () => {
      for (const raw of ['https://user:p/ss@host:99999/x', 'https://user:p?ss@host:99999/x', 'https://user:p#ss@host:99999/x']) {
        const url = redactUrl(raw);
        expect(url, raw).not.toContain('ss@');
        expect(url, raw).not.toContain('p/ss');
      }
    });
  });
});

describe('proxy', () => {
  it('rejects requests without a JWT', async () => {
    const res = await request(app).get('/api/proxy');
    expect(res.status).toBe(401);
  });

  it('rejects a missing/invalid target', async () => {
    const res = await request(app).get('/api/proxy')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(400);
  });

  it('blocks an internal/private target (SSRF guard)', async () => {
    const targets = [
      'http://10.0.0.5:3306/',
      'http://localhost:6379/',
      'http://169.254.169.254/latest/meta-data/',
      // A LAN-hosted FreshRSS: refused like any other private target. This is
      // the majority self-hosting case, not an exotic one.
      'http://192.168.1.7:82/api/greader.php/accounts/ClientLogin',
    ];
    for (const target of targets) {
      const res = await request(app).get('/api/proxy')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Proxy-Target', target);
      expect(res.status, target).toBe(403);
      // The body is a contract, not a detail: the login screen reads this
      // exact phrase to tell the user their host was blocked and to name
      // PROXY_INTERNAL_HOSTS (src/lib/loginErrors.ts). Reword it here and the
      // screen silently falls back to "connection failed".
      expect(res.body, target).toEqual({ error: 'Target host not allowed' });
    }
  });

  // `https://` franchit le filtre `^https?://` mais `new URL()` s'y casse. Les
  // deux routes sortantes doivent en dire la même chose — `docs/FEATURES.md`
  // promet qu'`/api/extract` classe ses échecs « comme sur `/api/proxy` », et
  // une URL indécodable est une cible qu'on refuse, pas une panne amont.
  it("classe une URL malformée en 403 sur les DEUX routes sortantes", async () => {
    const proxyRes = await request(app).get('/api/proxy')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('X-Proxy-Target', 'https://');
    const extractRes = await request(app).get('/api/extract')
      .query({ url: 'https://' }).set('Authorization', `Bearer ${adminToken}`);

    expect(proxyRes.status).toBe(403);
    expect(extractRes.status).toBe(403);
    expect(extractRes.body).toEqual(proxyRes.body);
  });

  // « rss exemple.com », port 80800 : refusée comme avant, mais l'écran ne doit
  // plus accuser le réseau interne ni conseiller PROXY_INTERNAL_HOSTS.
  it('dit une adresse illisible pour ce qu’elle est, et refuse toujours les cibles internes de la même façon', async () => {
    const ask = async (target: string) => {
      const res = await request(app).get('/api/proxy').set('Authorization', `Bearer ${adminToken}`).set('X-Proxy-Target', target);
      return [res.status, res.body.error];
    };
    const path = '/api/greader.php/accounts/ClientLogin';
    for (const host of ['rss exemple.com', 'rss.exemple.com:80800', 'rss.exemple.com:port', '10.0.0.5:80800', '[::1']) {
      expect(await ask(`https://${host}${path}`), host).toEqual([403, 'Target address unreadable']);
    }
    for (const host of ['10.0.0.5:8080', '[::1]:80', 'localhost', 'freshrss', '0x7f.1', 'example.com']) {
      expect(await ask(`http://${host}${path}`), host).toEqual([403, 'Target host not allowed']);
    }
  });

  // Le test ci-dessus passe par les deux routes HTTP, qui refusent l'une comme
  // l'autre la cible AVANT d'appeler `fetchUpstream` : il est vert tant qu'UN
  // des deux contrôles tient, et ne dit donc rien du classement fait par
  // `fetchUpstream` lui-même. Or ce classement est le seul qui protège les
  // appelants qui n'ont pas de route devant eux — `worker.ts`, `oidc.ts`,
  // `servers.ts`. D'où ce test direct : une URL indécodable est une cible
  // refusée (`BlockedTargetError`, donc 403 chez l'appelant), pas le
  // `TypeError` brut que `new URL()` levait avant `assertTargetSafe`, et que
  // `finishError` aurait classé en 502.
  it("fetchUpstream classe une URL malformée en cible refusée, pas en panne amont", async () => {
    await expect(fetchUpstream('https://')).rejects.toBeInstanceOf(BlockedTargetError);
  });
});

describe('cache', () => {
  it('is disabled without REDIS_URL', () => {
    expect(cacheEnabled).toBe(false);
  });

  it('cacheGet is a no-op when disabled', async () => {
    expect(await cacheGet('frirss:c:1:whatever')).toBe(null);
  });

  it('cache-only proxy read returns 204 when cache is off', async () => {
    const res = await request(app).get('/api/proxy')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('X-Cache-Only', '1')
      .set('X-Proxy-Target', 'https://rss.example.com/api/greader.php/reader/api/0/stream/contents/x?output=json&n=50');
    expect(res.status).toBe(204);
  });
});

describe('proxy — injection du jeton FreshRSS', () => {
  let serverId: number;
  const SERVER_URL = 'https://rss20.example.com';
  const TOKEN = 'tok-must-not-leak';

  const proxyGet = (target: string) => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, status: 200, headers: new Headers(), body: null,
    });
    vi.stubGlobal('fetch', fetchMock);
    return request(app).get('/api/proxy')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('X-Server-Id', String(serverId))
      .set('X-Proxy-Target', target)
      .then(() => {
        // On cherche l'appel qui vise CETTE cible, au lieu de prendre le
        // premier venu : un appel étranger arrivé entre-temps donnerait des
        // en-têtes qui ne sont pas ceux qu'on teste. Un appel absent est
        // signalé plutôt que confondu avec « pas d'en-tête Authorization »,
        // qui est justement ce que la moitié de ces tests attendent.
        const call = fetchMock.mock.calls.find((c) => String(c[0]) === target);
        if (!call) return { __noCall: 'true' } as Record<string, string>;
        return (call[1] as { headers?: Record<string, string> })?.headers ?? {};
      });
  };

  beforeAll(async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'InjectionScope', url: SERVER_URL, freshrssUser: 'admin', freshrssToken: TOKEN });
    serverId = add.body.server.id;
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  // Le corps était analysé (jusqu'à 5 Mo) AVANT le contrôle d'authentification :
  // un inconnu pouvait donc faire allouer 5 Mo par requête pour finir sur un
  // 401. Un 413 est la signature de ce défaut — il ne peut être produit que par
  // l'analyseur de corps, donc après avoir lu ce corps. Une fois le contrôle
  // remis en tête, la réponse est 401, ou la connexion tombe parce que le
  // serveur a refermé pendant que le client émettait encore : les deux disent
  // la même chose, le corps n'a pas été lu.
  it('never answers 413 to an unauthenticated request — the body is read after the check', async () => {
    const outcome = await request(app).post('/api/proxy')
      .set('Content-Type', 'application/octet-stream')
      .set('X-Proxy-Target', `${SERVER_URL}/api/greader.php/reader/api/0/edit-tag`)
      .send(Buffer.alloc(6 * 1024 * 1024))
      .then((r) => r.status as number | string)
      .catch(() => 'connection-closed');
    expect(outcome).not.toBe(413);
    expect([401, 'connection-closed']).toContain(outcome);
  });

  it('attaches the token to the server’s own API URL', async () => {
    const headers = await proxyGet(`${SERVER_URL}/api/greader.php/reader/api/0/subscription/list`);
    expect(headers.Authorization).toBe(`GoogleLogin auth=${TOKEN}`);
  });

  // Le proxy acceptait un en-tête X-Freshrss-Auth que PLUS PERSONNE n'envoyait :
  // le flux d'installation passe les identifiants dans le corps du ClientLogin,
  // puis enregistre le jeton par /api/servers. Le repli laissait donc n'importe
  // quel compte authentifié faire attacher un Authorization de son choix à
  // n'importe quelle cible autorisée. Ce test garde la porte fermée.
  it('ignores a client-supplied X-Freshrss-Auth header', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, status: 200, headers: new Headers(), body: null,
    });
    vi.stubGlobal('fetch', fetchMock);
    await request(app).get('/api/proxy')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('X-Freshrss-Auth', 'attacker-chosen-token')
      .set('X-Proxy-Target', 'https://elsewhere.example.com/collect');
    // Sans appel, l'assertion suivante passerait sur un objet vide.
    expect(fetchMock).toHaveBeenCalled();
    const headers = (fetchMock.mock.calls[0]?.[1] as { headers?: Record<string, string> })?.headers ?? {};
    expect(headers.Authorization).toBeUndefined();
  });

  // Une comparaison par préfixe de chaîne accepte un hôte qui COMMENCE par
  // l'URL du serveur. Les URL d'images et de favicons viennent du contenu des
  // flux : celui qui publie un flux choisit donc la cible.
  it('never attaches the token to a look-alike host', async () => {
    const headers = await proxyGet(`${SERVER_URL}.attacker.tld/pixel.png`);
    expect(headers.Authorization).toBeUndefined();
  });

  // `https://rss20.example.com@attacker.tld/` a pour hôte réel attacker.tld :
  // tout ce qui précède le « @ » est un userinfo, pas un nom d'hôte.
  it('never attaches the token when the server URL is only a userinfo part', async () => {
    const headers = await proxyGet(`${SERVER_URL}@attacker.tld/pixel.png`);
    expect(headers.Authorization).toBeUndefined();
  });

  // Un sous-chemin doit rester une frontière : le serveur déclaré sous
  // /freshrss ne couvre pas /freshrss-public.
  it('never attaches the token to a sibling path outside the server’s subpath', async () => {
    const add = await request(app).post('/api/servers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Subpath', url: 'https://rss21.example.com/freshrss', freshrssUser: 'admin', freshrssToken: TOKEN });
    const subId = add.body.server.id;
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, headers: new Headers(), body: null });
    vi.stubGlobal('fetch', fetchMock);
    await request(app).get('/api/proxy')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('X-Server-Id', String(subId))
      .set('X-Proxy-Target', 'https://rss21.example.com/freshrss-public/leak');
    const headers = (fetchMock.mock.calls[0]?.[1] as { headers?: Record<string, string> })?.headers ?? {};
    expect(headers.Authorization).toBeUndefined();
  });
});

describe('preferences — bornes', () => {
  // Rien ne bornait ces écritures : ni la longueur des clés, ni la taille des
  // valeurs, ni leur nombre. Un compte authentifié pouvait donc remplir le
  // volume SQLite, 5 Mo par requête, indéfiniment.

  it('accepts a realistic sync payload — 31 clés, logo compris', async () => {
    const prefs: Record<string, unknown> = { appLogo: `data:image/png;base64,${'A'.repeat(300 * 1024)}` };
    for (let i = 0; i < 30; i++) prefs[`syncKey${i}`] = { some: 'value', n: i };
    const res = await request(app).put('/api/preferences')
      .set('Authorization', `Bearer ${adminToken}`).send(prefs);
    expect(res.status).toBe(200);

    const read = await request(app).get('/api/preferences')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(read.body.preferences.syncKey7).toEqual({ some: 'value', n: 7 });
  });

  it('rejects an over-long key', async () => {
    const res = await request(app).put('/api/preferences')
      .set('Authorization', `Bearer ${adminToken}`).send({ ['k'.repeat(200)]: 1 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('key_too_long');
  });

  it('rejects an over-large value', async () => {
    const res = await request(app).put('/api/preferences')
      .set('Authorization', `Bearer ${adminToken}`).send({ huge: 'x'.repeat(2 * 1024 * 1024) });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('value_too_large');
  });

  // Le client n'envoie plus que les clés modifiées, et une clé refusée doit
  // sortir du lot sans bloquer les autres : il lui faut savoir laquelle.
  it('names the refused key', async () => {
    const res = await request(app).put('/api/preferences')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ viewMode: 'compact', appLogo: 'x'.repeat(MAX_VALUE_BYTES + 1) });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'value_too_large', key: 'appLogo' });
  });

  it('a batch-level refusal names no key', async () => {
    const prefs: Record<string, number> = {};
    for (let i = 0; i < 300; i++) prefs[`bulk${i}`] = i;
    const res = await request(app).put('/api/preferences')
      .set('Authorization', `Bearer ${adminToken}`).send(prefs);
    expect(res.status).toBe(400);
    expect(res.body.key).toBeUndefined();
  });

  it('rejects too many keys in one request', async () => {
    const prefs: Record<string, number> = {};
    for (let i = 0; i < 300; i++) prefs[`bulk${i}`] = i;
    const res = await request(app).put('/api/preferences')
      .set('Authorization', `Bearer ${adminToken}`).send(prefs);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('too_many_keys');
  });

  it('caps the total number of stored keys per user', async () => {
    for (let round = 0; round < 4; round++) {
      const prefs: Record<string, number> = {};
      for (let i = 0; i < 200; i++) prefs[`r${round}k${i}`] = i;
      const res = await request(app).put('/api/preferences')
        .set('Authorization', `Bearer ${adminToken}`).send(prefs);
      if (res.status === 400) {
        expect(res.body.code).toBe('too_many_preferences');
        return;
      }
    }
    throw new Error('the per-user ceiling never triggered');
  });

  it('leaves the stored preferences untouched when a request is rejected', async () => {
    await request(app).put('/api/preferences')
      .set('Authorization', `Bearer ${adminToken}`).send({ keeper: 'intact' });
    await request(app).put('/api/preferences')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ keeper: 'clobbered', huge: 'x'.repeat(2 * 1024 * 1024) });
    const read = await request(app).get('/api/preferences')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(read.body.preferences.keeper).toBe('intact');
  });
});

describe('oidc discovery', () => {
  // La découverte passe par le garde anti-SSRF (1.4.4), mais l'hôte de
  // l'émetteur est de confiance d'office (1.6.1) : c'est l'administrateur qui
  // le fixe, et en split-DNS il se résout en IP privée depuis le conteneur —
  // la garde refusait alors toute connexion SSO (`login_failed`). La confiance
  // s'arrête à cet hôte : un saut vers un autre hôte interne reste refusé.
  afterEach(() => {
    vi.unstubAllGlobals();
    clearDiscoveryCache();
    setSetting('oidc_issuer', '');
  });

  const okDoc = (authEndpoint: string) => vi.fn(async (_url: string) => Response.json({ authorization_endpoint: authEndpoint }));

  it('reaches an issuer on the internal network: the admin chose it (split-DNS)', async () => {
    setSetting('oidc_issuer', 'http://10.0.0.7/application/o/frirss/');
    clearDiscoveryCache();
    vi.stubGlobal('fetch', okDoc('http://10.0.0.7/authorize'));
    const doc = await getDiscovery();
    expect(doc.authorization_endpoint).toBe('http://10.0.0.7/authorize');
  });

  it('refuses a redirect from the issuer into another internal host', async () => {
    setSetting('oidc_issuer', 'http://10.0.0.7/application/o/frirss/');
    clearDiscoveryCache();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false, status: 302, headers: new Headers({ location: 'http://10.0.0.9/.well-known/openid-configuration' }),
    }));
    await expect(getDiscovery()).rejects.toThrow();
  });

  it('still fetches a public issuer, at the well-known path', async () => {
    setSetting('oidc_issuer', 'https://auth.example.com/application/o/frirss/');
    clearDiscoveryCache();
    const fetchMock = okDoc('https://auth.example.com/authorize');
    vi.stubGlobal('fetch', fetchMock);

    const doc = await getDiscovery();
    expect(doc.authorization_endpoint).toBe('https://auth.example.com/authorize');
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://auth.example.com/application/o/frirss/.well-known/openid-configuration');
  });
});

describe('rate limiting', () => {
  it('blocks after too many failed logins', async () => {
    let got429 = false;
    for (let i = 0; i < 15; i++) {
      const res = await request(app).post('/api/auth/login')
        .send({ username: 'nobody', password: 'x' });
      if (res.status === 429) { got429 = true; break; }
    }
    expect(got429).toBe(true);
  }, 30_000);
});

// ── /api/extract ─────────────────────────────────────────────────────
// La route rejoue les gardes du proxy (JWT, anti-SSRF, classification des
// échecs) sur un chemin distinct : ce sont donc bien deux jeux de gardes à
// vérifier, pas un. Le mock DNS en tête de fichier s'applique ici aussi —
// `example.com` nu résout vers une adresse privée, les sous-domaines vers une
// adresse publique.
describe('extract', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  const ARTICLE = `<!doctype html><html><head><title>Titre de la page</title></head>
<body><article><h1>Un vrai titre</h1>
<p>Un premier paragraphe suffisamment long pour que Readability le retienne comme corps de l'article, avec assez de mots pour dépasser son seuil.</p>
<p>Un second paragraphe, lui aussi assez fourni pour peser dans la balance du score de lisibilité calculé par Readability.</p>
</article></body></html>`;

  const streamOf = (chunks: Uint8Array[], onCancel?: () => void) => {
    let i = 0;
    return new ReadableStream<Uint8Array>({
      pull(c) { if (i < chunks.length) c.enqueue(chunks[i++]); else c.close(); },
      cancel() { onCancel?.(); },
    });
  };
  const htmlStream = (html: string) => streamOf([new TextEncoder().encode(html)]);

  const stubUpstream = (body: ReadableStream<Uint8Array>, ctype = 'text/html; charset=utf-8') =>
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, status: 200, headers: new Headers({ 'content-type': ctype }), body,
    }));

  const get = (url: string) => request(app).get('/api/extract')
    .query({ url }).set('Authorization', `Bearer ${adminToken}`);

  it('rejects requests without a JWT', async () => {
    const res = await request(app).get('/api/extract').query({ url: 'https://news.example.com/a' });
    expect(res.status).toBe(401);
  });

  // Le partage du seau de cadence avec `/api/proxy` est vérifié pour de vrai —
  // deux requêtes proxifiées puis une extraction, plafond abaissé à 2 — dans
  // `server/test/proxyRateLimit.test.ts` : abaisser le plafond demande de
  // stabiliser l'environnement AVANT le chargement des modules, ce que ce
  // fichier-ci ne peut pas faire (il importe `../index.js` en tête).

  // Le message doit couvrir les deux cas qu'il refuse : `file:///etc/passwd`
  // est bien PRÉSENT, et un « Missing url » enverrait chercher le défaut là
  // où il n'est pas.
  it('rejects a missing or non-http url', async () => {
    for (const q of [{}, { url: '' }, { url: 'file:///etc/passwd' }]) {
      const res = await request(app).get('/api/extract')
        .query(q).set('Authorization', `Bearer ${adminToken}`);
      expect(res.status, JSON.stringify(q)).toBe(400);
      expect(res.body, JSON.stringify(q)).toEqual({ error: 'Invalid or missing url' });
    }
  });

  it('blocks an internal/private target (SSRF guard)', async () => {
    const targets = [
      'http://10.0.0.5/a',
      'http://localhost:6379/a',
      'http://169.254.169.254/latest/meta-data/',
      // `example.com` nu est la sentinelle que le mock DNS résout en privé :
      // celle-ci ne passe PAS par le pré-contrôle littéral, elle exerce la
      // garde par résolution, et donc la classification de `finishError`.
      'https://example.com/a',
    ];
    for (const target of targets) {
      const res = await get(target);
      expect(res.status, target).toBe(403);
      expect(res.body, target).toEqual({ error: 'Target host not allowed' });
    }
  });

  it('returns the extracted article', async () => {
    stubUpstream(htmlStream(ARTICLE));
    const res = await get('https://news.example.com/a');
    expect(res.status).toBe(200);
    expect(res.body.title).toBe('Titre de la page');
    expect(res.body.content).toContain('premier paragraphe');
  });

  // Un 200 au corps vide priverait le client de son repli : il ne saurait pas
  // distinguer « rien à extraire » de « article vide ».
  it('answers 422, not an empty 200, when the page has no article', async () => {
    stubUpstream(htmlStream('<html><body></body></html>'));
    const res = await get('https://news.example.com/vide');
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: 'Not extractable' });
  });

  // C-03 (quatrième round) : sans aucun élément, l'analyse levait une
  // TypeError, rendue en 502 « Upstream request failed » — le client se
  // repliait sur son propre extracteur pour une page sans article.
  it('answers 422, not a bare 502, when the page has no element at all', async () => {
    for (const [i, page] of ['', 'hello', '<!-- nothing -->'].entries()) {
      stubUpstream(htmlStream(page));
      const res = await get(`https://news.example.com/sans-element-${i}`);
      expect(res.status, JSON.stringify(page)).toBe(422);
      expect(res.body).toEqual({ error: 'Not extractable' });
    }
  });

  it('refuses a non-HTML response without reading its body', async () => {
    let cancelled = false;
    const body = streamOf([new Uint8Array(1024)], () => { cancelled = true; });
    stubUpstream(body, 'application/pdf');
    const res = await get('https://news.example.com/doc.pdf');
    expect(res.status).toBe(415);
    expect(res.body).toEqual({ error: 'Unsupported content type' });
    expect(cancelled).toBe(true);
  });

  // Sous undici, une socket reste retenue tant que le flux n'est ni lu ni
  // annulé : un amont qui répond 500 en boucle accumulerait les connexions.
  it('cancels the body of a failed upstream response', async () => {
    let cancelled = false;
    const body = streamOf([new Uint8Array(1024)], () => { cancelled = true; });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false, status: 500, headers: new Headers({ 'content-type': 'text/html' }), body,
    }));
    const res = await get('https://news.example.com/500');
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'Upstream request failed', upstreamStatus: 500 });
    expect(cancelled).toBe(true);
  });

  // Le site a répondu, et refusé : le client ne se replie pas sur
  // `/api/proxy`, qui irait se faire refuser par le même site (campagne
  // 1.9.0). Le statut de l'amont le lui dit ; un 502 sans lui (amont
  // injoignable) garde le repli.
  it('tells the client the site itself refused the page', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false, status: 403, headers: new Headers({ 'content-type': 'text/html' }), body: null,
    }));
    const res = await get('https://news.example.com/403');
    expect(res.status).toBe(502);
    expect(res.body.upstreamStatus).toBe(403);
  });

  // Une réponse SANS `Content-Type` est lue comme une page, dans le même
  // plafond : le client ne se replie plus sur un 415 (une vidéo derrière
  // l'adresse d'un article y passait en entier), donc le 415 doit rester
  // réservé à un type ANNONCÉ qui n'est pas du HTML — sinon une vraie page
  // servie sans type ne s'extrairait plus nulle part.
  // Sans type, seul ce qui ressemble à du HTML est lu comme une page : un
  // binaire donnait un « article » de bruit, mis en cache pour l'instance.
  it('refuses an untyped response that is not markup', async () => {
    for (const body of [new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0x3c, 0x70]), new TextEncoder().encode('du texte brut, sans balise')]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, headers: new Headers(), body: streamOf([body]) }));
      const res = await get('https://news.example.com/sans-type-binaire');
      expect(res.status).toBe(415);
    }
  });

  it('reads a response with no Content-Type as a page', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, status: 200, headers: new Headers(), body: htmlStream(ARTICLE),
    }));
    const res = await get('https://news.example.com/sans-type');
    expect(res.status).toBe(200);
    expect(res.body.content).toContain('premier paragraphe');
  });

  // 413, pas 502 : le client ne se replie pas sur un 413 — son repli,
  // plafonné lui aussi à 2 Mo, retéléchargeait la page pour échouer.
  it('refuses a body larger than the cap', async () => {
    // 1 Mo par morceau, 20 morceaux : le plafond (2 Mo) tombe bien avant.
    const chunks = Array.from({ length: 20 }, () => new Uint8Array(1_000_000).fill(0x20));
    stubUpstream(streamOf(chunks));
    const res = await get('https://news.example.com/enorme');
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: 'Upstream response too large' });
  });

  // Une page plate de 4,9 Mo bloquait la boucle d'événements ~3 s (mesuré,
  // relecture de sécurité 1.8.0), pour tous les lecteurs de l'instance. Le
  // plafond descend à 2 Mo : une page d'article réelle reste bien en dessous.
  it('refuse une page de 3 Mo', async () => {
    const chunks = Array.from({ length: 3 }, () => new Uint8Array(1_000_000).fill(0x20));
    stubUpstream(streamOf(chunks));
    const res = await get('https://news.example.com/trois-mo');
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: 'Upstream response too large' });
  });

  // #43 : des pages d'actualité ordinaires (iamexpat.ch) dépassent 2 Mo, mais
  // presque tout y est script. Au-delà du plafond, les scripts sont retirés au
  // fil du téléchargement, et le plafond porte sur ce qui reste.
  it('reads a page past 2 MB when most of it is scripts', async () => {
    const blob = '<script>' + 'x'.repeat(999_983) + '</script>';
    const page = ARTICLE.replace('<body>', `<body>${blob}${blob}${blob}`);
    stubUpstream(htmlStream(page));
    const res = await get('https://news.example.com/lourde');
    expect(res.status).toBe(200);
    expect(res.body.content).toContain('premier paragraphe');
  });

  // Bornes testées directement : les vraies valeurs (2 Mo / 20 s) rendraient
  // le test du délai insupportablement lent.
  describe('readBoundedText', () => {
    const respOf = (body: ReadableStream<Uint8Array>) =>
      ({ body, text: async () => '' }) as unknown as Response;

    it('reads a body that stays within both bounds', async () => {
      const out = await readBoundedText(respOf(htmlStream('<p>ok</p>')), 1000, 1000);
      expect(out).toBe('<p>ok</p>');
    });

    it('rejects past the byte cap', async () => {
      const chunks = [new Uint8Array(50), new Uint8Array(50)];
      await expect(readBoundedText(respOf(streamOf(chunks)), 60, 1000)).rejects.toThrow();
    });

    const enc = (s: string) => new TextEncoder().encode(s);

    // Sous le plafond, la page passe telle quelle, scripts compris.
    it('keeps the scripts of a page within the cap', async () => {
      const html = '<p>a</p><script>x()</script>';
      expect(await readBoundedText(respOf(htmlStream(html)), 1000, 1000, 10_000)).toBe(html);
    });

    it('drops the scripts of a page past the cap, keeping JSON-LD', async () => {
      const ld = '<script type="application/ld+json">{"a":1}</script>';
      const chunks = [enc('<p>a</p><script>'), enc('y'.repeat(500)), enc(`</script>${ld}<p>b</p>`)];
      expect(await readBoundedText(respOf(streamOf(chunks)), 100, 1000, 10_000))
        .toBe(`<p>a</p>${ld}<p>b</p>`);
    });

    it('rejects when what is left past the cap is still too large', async () => {
      const chunks = [enc('<p>' + 'a'.repeat(80)), enc('b'.repeat(80) + '</p>')];
      await expect(readBoundedText(respOf(streamOf(chunks)), 100, 1000, 10_000)).rejects.toThrow();
    });

    it('rejects past the download cap, even with scripts only', async () => {
      const chunks = [enc('<script>'), ...Array.from({ length: 30 }, () => enc('z'.repeat(500)))];
      await expect(readBoundedText(respOf(streamOf(chunks)), 100, 1000, 10_000)).rejects.toThrow();
    });

    // Ni balise ASCII, ni retrait : une page UTF-16 reste refusée.
    it('rejects a UTF-16 page past the cap', async () => {
      const u16 = Buffer.from('<p>a</p><script>' + 'z'.repeat(200) + '</script>', 'utf16le');
      await expect(readBoundedText(respOf(streamOf([u16])), 100, 1000, 10_000)).rejects.toThrow();
    });

    // Le minuteur de `fetchUpstream` est désarmé à l'arrivée des en-têtes : un
    // amont qui n'envoie jamais la suite du corps tiendrait le gestionnaire
    // pour toujours. L'échec porte `AbortError`, donc un 504 comme sur le proxy.
    it('rejects with AbortError past the time cap', async () => {
      const stalled = new ReadableStream<Uint8Array>({
        start(c) { c.enqueue(new TextEncoder().encode('<p>')); },   // puis plus rien
      });
      await expect(readBoundedText(respOf(stalled), 1_000_000, 20))
        .rejects.toMatchObject({ name: 'AbortError' });
    });
  });
});

// ── Changer son mot de passe ─────────────────────────────────────────
// La route existait sans écran depuis août ; l'écran revient en 1.8.0
// (Préférences › Général). Sa limite est propre au compte (`passwordLimiter`) :
// ses essais ratés n'entament pas celle de la connexion. Il travaille sur le compte admin,
// le seul qui existe encore ici (bob est supprimé plus haut), et lui rend son
// mot de passe d'origine.
describe('change-password', () => {
  const change = (currentPassword: string, newPassword: string) => request(app).post('/api/auth/change-password')
    .set('Authorization', `Bearer ${adminToken}`).send({ currentPassword, newPassword });

  it('refuse un mot de passe actuel faux, en 401 qui ne ferme pas la session', async () => {
    const res = await change('nope-nope', 'another123');
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Current password is incorrect');
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${adminToken}`);
    expect(me.status).toBe(200);
  });

  it('refuse un nouveau mot de passe de moins de 6 caractères', async () => {
    expect((await change('secret123', 'abc')).status).toBe(400);
  });

  it('change le mot de passe : l’ancien n’est plus reconnu, le nouveau oui', async () => {
    expect((await change('secret123', 'changed123')).status).toBe(200);
    expect((await change('secret123', 'other1234')).status).toBe(401);
    // Remis à l'ancien.
    expect((await change('changed123', 'secret123')).status).toBe(200);
  });

  // Avec un écran, deviner le mot de passe actuel d'une session restée ouverte
  // devient un geste à portée de main : même plafond que la connexion.
  // Onze essais pour un plafond de dix. Chaque refus passe par bcrypt, lent par
  // conception : sous la charge de la suite complète, le délai par défaut
  // coupait la série (« socket hang up »).
  it('est limitée comme la connexion', async () => {
    let last = 0;
    for (let i = 0; i < 11; i++) {
      last = (await change(`wrong-${i}`, 'another123')).status;
    }
    expect(last).toBe(429);
  }, 30_000);
});
