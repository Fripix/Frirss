import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import Database from 'better-sqlite3';
import path from 'node:path';
import app from '../index.js';
import db from '../db.js';

/*
 * Noter la dernière activité (disque plein, base verrouillée par une
 * sauvegarde) était dans le même filet que la vérification du jeton : l'échec
 * répondait « Invalid token », et l'app déconnectait tout le monde.
 */
let token = '';
beforeAll(async () => {
  const res = await request(app).post('/api/auth/register')
    .send({ username: 'panne', password: 'secret123', email: 'panne@example.com' });
  token = res.body.token;
});
afterEach(() => { vi.restoreAllMocks(); });

const me = (t = token) => request(app).get('/api/auth/me').set('Authorization', `Bearer ${t}`);
/** Toute requête SQL qui commence par `sql` échoue. */
function breaks(sql: string) {
  const prepare = db.prepare.bind(db);
  vi.spyOn(db, 'prepare').mockImplementation(((q: string) => {
    if (q.trim().startsWith(sql)) throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' });
    return prepare(q);
  }) as typeof db.prepare);
  return vi.spyOn(console, 'error').mockImplementation(() => {});
}

describe('une panne de la base n’est pas un mauvais jeton', () => {
  it('l’activité ne peut pas être notée : la requête passe, et le journal le dit', async () => {
    const log = breaks('UPDATE users SET last_active_at');
    const res = await me();
    expect(res.status).toBe(200);
    expect(log.mock.calls.flat().join(' ')).toContain('database or disk is full');
  });

  it('la session ne peut pas être lue : 503, pas 401', async () => {
    const log = breaks('SELECT * FROM sessions');
    const res = await me();
    expect(res.status).toBe(503);
    // Le client y reconnaît un geste jamais essayé (`hadNoAnswer`).
    expect(res.body).toEqual({ error: 'Session check failed' });
    expect(log).toHaveBeenCalled();
  });

  it('une session expirée qui ne peut pas être effacée reste une session expirée', async () => {
    db.prepare("INSERT INTO sessions (user_id, token, expires_at) SELECT user_id, 'vieux', '2000-01-01' FROM sessions LIMIT 1").run();
    const verify = vi.spyOn(jwt, 'verify').mockReturnValue({ userId: 1 } as never);
    breaks('DELETE FROM sessions');
    const res = await me('vieux');
    verify.mockRestore();
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Session expired');
  });

  it('un jeton inconnu, ou dont la signature ne tient pas, reste un 401', async () => {
    expect((await me('inconnu')).status).toBe(401);
    db.prepare("INSERT INTO sessions (user_id, token, expires_at) SELECT id, 'a.b.c', '2999-01-01' FROM users LIMIT 1").run();
    const res = await me('a.b.c');
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid token');
  });
});

/*
 * SQLite attend cinq secondes une base tenue par un autre programme, et pendant
 * ce temps tout le serveur est figé. Même un UPDATE qui ne change aucune ligne
 * demande le verrou : chaque requête attendait, contrôle de santé compris.
 */
describe('base tenue par un autre programme : les lectures ne figent pas le serveur', () => {
  const wait = () => db.pragma('busy_timeout', { simple: true });
  const setActivity = (when: string) => db.exec(`UPDATE users SET last_active_at = datetime('now', '${when}')`);
  const age = () => (db.prepare("SELECT unixepoch('now') - unixepoch(last_active_at) AS s FROM users").get() as { s: number }).s;
  /** L'attente permise au moment de chaque écriture qui commence par `sql`. */
  function waitsOf(sql: string): unknown[] {
    const prepare = db.prepare.bind(db);
    const waits: unknown[] = [];
    vi.spyOn(db, 'prepare').mockImplementation(((q: string) => {
      if (q.trim().startsWith(sql)) waits.push(wait());
      return prepare(q);
    }) as typeof db.prepare);
    return waits;
  }

  it('activité déjà notée depuis moins de cinq minutes : aucune écriture', async () => {
    setActivity('-4 minutes');
    const waits = waitsOf('UPDATE');
    expect((await me()).status).toBe(200);
    expect(waits).toEqual([]);
    expect(age()).toBeGreaterThan(200);
  });

  it('activité à noter : écrite sans attendre le verrou, puis l’attente normale revient', async () => {
    setActivity('-1 hour');
    const waits = waitsOf('UPDATE users SET last_active_at');
    expect((await me()).status).toBe(200);
    expect(waits).toEqual([0]);
    expect(age()).toBeLessThan(60);
    expect(wait()).toBe(5000);
  });

  it('base verrouillée : la requête passe, les vraies écritures gardent leur attente, et l’activité se note ensuite', async () => {
    setActivity('-1 hour');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const other = new Database(path.join(process.env.FRIRSS_DATA_DIR!, 'frirss.db'));
    other.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < 2; i++) expect((await me()).status).toBe(200);
      expect(log).toHaveBeenCalledTimes(1);
      expect(wait()).toBe(5000);
    } finally { other.exec('ROLLBACK'); other.close(); }
    expect((await me()).status).toBe(200);
    expect(age()).toBeLessThan(60);
  }, 30_000);

  it('une session expirée est refusée sans attendre le verrou', async () => {
    db.prepare("INSERT OR REPLACE INTO sessions (user_id, token, expires_at) SELECT id, 'vieux', '2000-01-01' FROM users LIMIT 1").run();
    vi.spyOn(jwt, 'verify').mockReturnValue({ userId: 1 } as never);
    const waits = waitsOf('DELETE FROM sessions');
    const res = await me('vieux');
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Session expired');
    expect(waits).toEqual([0]);
    expect(wait()).toBe(5000);
    expect(db.prepare("SELECT 1 FROM sessions WHERE token = 'vieux'").get()).toBeUndefined();
  });
});

// Chaque réponse d'`/api` ajoutait `includeSubDomains`, un an, à l'en-tête du
// reverse proxy : tous les sous-domaines du serveur passaient en HTTPS forcé.
describe('HSTS', () => {
  it('le choix est laissé au reverse proxy ; les autres protections restent', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers).not.toHaveProperty('strict-transport-security');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});
