import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { PassThrough, Writable } from 'node:stream';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import app from '../index.js';
import db from '../db.js';
import { applyBackup, collectBackup } from '../backup.js';
import { sealBackup } from '../backupCrypto.js';
import { APP_VERSION } from '../version.js';
import { resetPassword } from '../../scripts/lib/resetPassword.js';

/*
 * Vérifier ou hacher un mot de passe prend ~0,2 s, sans bloquer le serveur :
 * d'autres requêtes passent pendant ce temps. Une connexion ouverte avec
 * l'ANCIEN mot de passe créait sa session après que le changement avait fermé
 * toutes les autres : qui se reconnectait en boucle gardait 30 jours d'accès,
 * alors qu'on venait de le chasser. Ces tests glissent l'autre requête à
 * l'instant exact de l'attente, plutôt que d'espérer la rencontrer.
 */
const OLD = 'ancien-secret';
const NEW = 'nouveau-secret';

let root = '';
let rootId = 0;
let aliceId = 0;

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const login = (password: string, username = 'alice') => request(app).post('/api/auth/login').send({ username, password });
const alive = async (token: string) => (await request(app).get('/api/auth/me').set(bearer(token))).status === 200;
const sessionsOf = (id: number) => (db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(id) as { n: number }).n;
const adminReset = (password: string, id = aliceId) =>
  request(app).put(`/api/admin/users/${id}/password`).set(bearer(root)).send({ password });
const adminUpdate = (body: object, id = aliceId) => request(app).put(`/api/admin/users/${id}`).set(bearer(root)).send(body);
const changeOwn = (token: string, currentPassword: string, newPassword: string) =>
  request(app).post('/api/auth/change-password').set(bearer(token)).send({ currentPassword, newPassword });

/** Glisse `between` à la fin du prochain appel de `method`, avant que l'appelant ne reprenne la main. */
function during(method: 'compare' | 'hash', between: () => unknown) {
  const real = bcrypt[method].bind(bcrypt) as (...args: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(bcrypt, method) as unknown as { mockImplementationOnce: (f: (...a: unknown[]) => Promise<unknown>) => void };
  spy.mockImplementationOnce(async (...args) => {
    const out = await real(...args);
    await between();
    return out;
  });
}

beforeEach(async () => {
  for (const t of ['sessions', 'preferences', 'servers', 'users']) db.prepare(`DELETE FROM ${t}`).run();
  const hash = bcrypt.hashSync(OLD, 4);
  const add = (name: string, role: string) => Number(db.prepare(
    "INSERT INTO users (username, email, password_hash, display_name, role, auth_provider) VALUES (?, ?, ?, ?, ?, 'local')",
  ).run(name, `${name}@example.com`, hash, name, role).lastInsertRowid);
  rootId = add('root', 'admin');
  aliceId = add('alice', 'user');
  root = (await login(OLD, 'root')).body.token;
});
afterEach(() => vi.restoreAllMocks());

describe('connexion pendant que le mot de passe change', () => {
  it('l’admin le remplace : aucune session pour l’ancien', async () => {
    during('compare', async () => { expect((await adminReset(NEW)).status).toBe(200); });
    const res = await login(OLD);
    expect(res.status).toBe(401);
    expect(sessionsOf(aliceId)).toBe(0);
    expect((await login(NEW)).status).toBe(200);
  });

  it('le titulaire le change : seule sa session reste', async () => {
    const own = (await login(OLD)).body.token;
    // La vérification de `change-password` est le second appel : la première
    // attente est celle de l'intrus.
    during('compare', async () => { expect((await changeOwn(own, OLD, NEW)).status).toBe(200); });
    expect((await login(OLD)).status).toBe(401);
    expect(sessionsOf(aliceId)).toBe(1);
    expect(await alive(own)).toBe(true);
  });

  it('le script de réinitialisation, un autre processus, le remplace', async () => {
    const other = new Database(path.join(process.env.FRIRSS_DATA_DIR!, 'frirss.db'));
    const sink = () => new Writable({ write: (_c, _e, done) => done() });
    during('compare', async () => {
      const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
      input.write(`${NEW}\r${NEW}\r`);
      expect(await resetPassword({ db: other, username: 'alice', input, output: sink(), errorOutput: sink() })).toBe(0);
    });
    expect((await login(OLD)).status).toBe(401);
    other.close();
    expect(sessionsOf(aliceId)).toBe(0);
  });

  it('une restauration met un autre compte sous le même numéro : refusée', async () => {
    const backup = collectBackup();
    for (const u of backup.users) if (u.id === aliceId) Object.assign(u, { username: 'bob', password_hash: bcrypt.hashSync('celui-de-bob', 4) });
    during('compare', () => applyBackup(backup));
    expect((await login(OLD)).status).toBe(401);
    expect(sessionsOf(aliceId)).toBe(0);
  });

  it('une restauration du même compte, même mot de passe : la connexion aboutit', async () => {
    const backup = collectBackup();
    during('compare', () => applyBackup(backup));
    const res = await login(OLD);
    expect(res.status).toBe(200);
    expect(await alive(res.body.token)).toBe(true);
  });
});

describe('connexion pendant que l’admin touche au compte', () => {
  it('désactivé : 403 « compte désactivé », et rien ne rouvre à la réactivation', async () => {
    during('compare', async () => { expect((await adminUpdate({ active: false })).status).toBe(200); });
    const res = await login(OLD);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Account disabled');
    expect(sessionsOf(aliceId)).toBe(0);
  });

  it('supprimé : 401, pas une erreur interne', async () => {
    during('compare', async () => {
      expect((await request(app).delete(`/api/admin/users/${aliceId}`).set(bearer(root))).status).toBe(200);
    });
    expect((await login(OLD)).status).toBe(401);
  });

  it('renommé ou promu : la connexion aboutit', async () => {
    during('compare', async () => { expect((await adminUpdate({ displayName: 'Alice B.', role: 'admin' })).status).toBe(200); });
    expect((await login(OLD)).status).toBe(200);
  });

  it('deux connexions du même compte en même temps aboutissent toutes les deux', async () => {
    const [a, b] = await Promise.all([login(OLD), login(OLD)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await alive(a.body.token) && await alive(b.body.token)).toBe(true);
  });
});

describe('changement de mot de passe pendant un autre', () => {
  it('l’admin remplace le mot de passe : celui de l’intrus ne l’écrase pas', async () => {
    const intruder = (await login(OLD)).body.token;
    during('hash', async () => { expect((await adminReset(NEW)).status).toBe(200); });
    expect((await changeOwn(intruder, OLD, 'choisi-par-l-intrus')).status).toBe(401);
    expect((await login('choisi-par-l-intrus')).status).toBe(401);
    expect((await login(NEW)).status).toBe(200);
  });

  it('le titulaire change le sien : l’intrus déjà connecté ne passe pas derrière', async () => {
    const own = (await login(OLD)).body.token;
    const intruder = (await login(OLD)).body.token;
    during('hash', async () => { expect((await changeOwn(own, OLD, NEW)).status).toBe(200); });
    expect((await changeOwn(intruder, OLD, 'choisi-par-l-intrus')).status).toBe(401);
    expect((await login(NEW)).status).toBe(200);
    expect(await alive(own)).toBe(true);
    expect(await alive(intruder)).toBe(false);
  });

  it('une session fermée entre-temps n’écrit plus rien', async () => {
    const intruder = (await login(OLD)).body.token;
    during('hash', () => { db.prepare('DELETE FROM sessions WHERE token = ?').run(intruder); });
    expect((await changeOwn(intruder, OLD, NEW)).status).toBe(401);
    expect((await login(OLD)).status).toBe(200);
  });

  it('une restauration : le mot de passe ne va pas au compte restauré sous le même numéro', async () => {
    const own = (await login(OLD)).body.token;
    const backup = collectBackup();
    for (const u of backup.users) if (u.id === aliceId) Object.assign(u, { username: 'bob', password_hash: bcrypt.hashSync('celui-de-bob', 4) });
    during('hash', () => applyBackup(backup));
    expect((await changeOwn(own, OLD, NEW)).status).toBe(401);
    expect((await login('celui-de-bob', 'bob')).status).toBe(200);
  });
});

describe('un admin écarté pendant sa requête', () => {
  const closeRoot = () => { db.prepare('DELETE FROM sessions WHERE user_id = ?').run(rootId); };

  it('ne remplace plus un mot de passe', async () => {
    during('hash', closeRoot);
    expect((await adminReset(NEW)).status).toBe(403);
    expect((await login(OLD)).status).toBe(200);
  });

  it('ne crée plus de compte', async () => {
    during('hash', () => { db.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(rootId); });
    const res = await request(app).post('/api/admin/users').set(bearer(root))
      .send({ username: 'porte-derobee', password: OLD, email: 'x@example.com', role: 'admin' });
    expect(res.status).toBe(403);
    expect(db.prepare("SELECT id FROM users WHERE username = 'porte-derobee'").get()).toBeUndefined();
  });

  it('ne restaure plus une sauvegarde dont l’envoi était en suspens', { timeout: 30_000 }, async () => {
    const pass = 'une phrase de passe';
    const body = JSON.stringify({ backup: sealBackup(collectBackup(), pass, APP_VERSION), passphrase: pass });
    const server = http.createServer(app).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    try {
      const reached = new Promise((r) => server.once('request', r));
      const req = http.request({
        port: (server.address() as AddressInfo).port, host: '127.0.0.1', method: 'POST', path: '/api/admin/restore',
        headers: { ...bearer(root), 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      });
      const status = new Promise<number | undefined>((resolve, reject) => {
        req.on('error', reject);
        req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
      });
      req.write(body.slice(0, 20));
      await reached;
      await new Promise((r) => setImmediate(r));
      closeRoot();
      db.prepare("UPDATE users SET display_name = 'après' WHERE id = ?").run(aliceId);
      req.end(body.slice(20));
      expect(await status).toBe(401);
      expect((db.prepare('SELECT display_name AS n FROM users WHERE id = ?').get(aliceId) as { n: string }).n).toBe('après');
    } finally {
      server.close();
    }
  });

  it('remplacer le mot de passe d’un compte supprimé entre-temps : 404', async () => {
    during('hash', () => { db.prepare('DELETE FROM users WHERE id = ?').run(aliceId); });
    expect((await adminReset(NEW)).status).toBe(404);
  });
});
