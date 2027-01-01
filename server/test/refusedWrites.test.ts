import { describe, it, expect, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { chmodSync, closeSync, mkdtempSync, openSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/*
 * Le ménage des sessions expirées, au démarrage puis chaque heure, n'attrapait
 * pas le refus de SQLite : disque plein ou base tenue par un autre programme,
 * tout FriRSS s'arrêtait, et un disque encore plein l'empêchait de repartir.
 */
const HOUR = 60 * 60 * 1000;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** Un dossier de données neuf, et un second accès à sa base : « un autre programme ». */
function dataDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'frirss-refus-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  vi.stubEnv('FRIRSS_DATA_DIR', dir);
  return path.join(dir, 'frirss.db');
}

/** Démarre la base comme le serveur ; rend le ménage de chaque heure, à lancer à la main. */
async function open() {
  vi.resetModules();
  const timers = vi.spyOn(globalThis, 'setInterval').mockReturnValue({ unref() {} } as never);
  const { default: db } = await import('../db.js');
  const hourly = timers.mock.calls.find(([, ms]) => ms === HOUR)![0] as () => void;
  timers.mockRestore();
  cleanups.push(() => db.close());
  return { db, hourly };
}

/** Une base déjà en service, avec une session expirée et une valable. */
async function usedBase() {
  const file = dataDir();
  await open();
  const other = new Database(file, { timeout: 0 });
  cleanups.push(() => other.close());
  other.exec(`INSERT INTO users (id, username) VALUES (1, 'alice');
    INSERT INTO sessions (token, user_id, expires_at) VALUES ('vieux', 1, '2000-01-01T00:00:00.000Z'), ('bon', 1, '2999-01-01T00:00:00.000Z');`);
  return {
    other,
    file,
    tokens: () => (other.prepare('SELECT token FROM sessions ORDER BY token').all() as { token: string }[]).map((r) => r.token),
  };
}

/**
 * Le refus de SQLite, avec son vrai code : un déclencheur `RAISE` rendrait
 * `SQLITE_CONSTRAINT_TRIGGER`. Toute écriture qui commence par `sql` échoue,
 * jusqu'à l'appel de la fonction rendue.
 */
function refuses(sql: string, code = 'SQLITE_FULL', message = 'database or disk is full') {
  const prepare = Database.prototype.prepare;
  const spy = vi.spyOn(Database.prototype, 'prepare').mockImplementation(function (this: Database.Database, q: string) {
    const statement = prepare.call(this, q);
    if (q.trim().startsWith(sql)) statement.run = () => { throw new Database.SqliteError(message, code); };
    return statement;
  } as typeof prepare);
  return () => spy.mockRestore();
}
const PURGE = 'DELETE FROM sessions WHERE expires_at';
const silence = () => vi.spyOn(console, 'error').mockImplementation(() => {});

describe('sessions expirées que la base refuse d’effacer', () => {
  // `IOERR_WRITE` : quota du dossier atteint ; `IOERR_SHMSIZE` : disque plein,
  // vu par le fichier `-shm`.
  it.each(['SQLITE_FULL', 'SQLITE_IOERR_WRITE', 'SQLITE_IOERR_SHMSIZE', 'SQLITE_BUSY', 'SQLITE_BUSY_SNAPSHOT'])('%s au démarrage : le serveur démarre quand même, et le journal le dit', async (code) => {
    const { tokens } = await usedBase();
    refuses(PURGE, code, 'plus de place');
    const log = silence();
    const { db } = await open();
    expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 1 });
    expect(log.mock.calls.flat().join(' ')).toContain('plus de place');
    expect(tokens()).toEqual(['bon', 'vieux']);
  });

  it('en marche : rien ne tombe, une seule ligne par panne, et le ménage reprend quand la place revient', async () => {
    const { other, tokens } = await usedBase();
    const { hourly } = await open();
    other.exec("INSERT INTO sessions (token, user_id, expires_at) VALUES ('vieux', 1, '2000-01-01T00:00:00.000Z')");
    const log = silence();
    let back = refuses(PURGE);
    for (let i = 0; i < 3; i++) expect(hourly).not.toThrow();
    expect(log).toHaveBeenCalledTimes(1);
    back();
    // Une autre panne, plus grave, se dit aussi, et n'arrête pas un serveur en marche.
    back = refuses(PURGE, 'SQLITE_CORRUPT', 'database disk image is malformed');
    for (let i = 0; i < 3; i++) expect(hourly).not.toThrow();
    expect(log).toHaveBeenCalledTimes(2);
    expect(log.mock.calls[1].join(' ')).toContain('malformed');
    back();
    hourly();
    expect(tokens()).toEqual(['bon']);
    // La même panne, revenue après une réussite, se dit de nouveau.
    refuses(PURGE, 'SQLITE_CORRUPT', 'database disk image is malformed');
    hourly();
    expect(log).toHaveBeenCalledTimes(3);
  });

  it('base tenue par un autre programme : ni le démarrage ni le ménage ne tombent', async () => {
    const { other, tokens } = await usedBase();
    other.exec('BEGIN IMMEDIATE');
    const log = silence();
    const { hourly } = await open();
    expect(hourly).not.toThrow();
    expect(log.mock.calls.flat().join(' ')).toContain('database is locked');
    other.exec('ROLLBACK');
    hourly();
    expect(tokens()).toEqual(['bon']);
  }, 30_000);
});

describe('ce qui doit toujours arrêter le démarrage', () => {
  it('un fichier qui n’est pas une base', async () => {
    writeFileSync(dataDir(), 'pas une base, mais un texte assez long pour remplir un en-tête'.repeat(40));
    await expect(open()).rejects.toThrow('file is not a database');
  });

  // Démarré quand même, le contrôle de santé disait « ok » et chaque connexion
  // échouait.
  it('une table des sessions abîmée', async () => {
    const { other, file } = await usedBase();
    const { page } = other.prepare("SELECT rootpage AS page FROM sqlite_master WHERE name = 'sessions'").get() as { page: number };
    const size = other.pragma('page_size', { simple: true }) as number;
    for (const c of cleanups.splice(1).reverse()) c();
    const fd = openSync(file, 'r+');
    writeSync(fd, Buffer.alloc(size, 0xab), 0, size, (page - 1) * size);
    closeSync(fd);
    await expect(open()).rejects.toThrow('database disk image is malformed');
  });

  // Root écrit même dans un fichier en lecture seule.
  it.skipIf(process.getuid?.() === 0)('un fichier en lecture seule', async () => {
    const { file } = await usedBase();
    for (const c of cleanups.splice(1).reverse()) c();
    chmodSync(file, 0o444);
    await expect(open()).rejects.toThrow('attempt to write a readonly database');
  });

  it('un jeton en clair qu’une base abîmée ne laisse pas chiffrer', async () => {
    const { other } = await usedBase();
    other.exec("INSERT INTO servers (user_id, url, freshrss_user, freshrss_token) VALUES (1, 'https://rss.example.com', 'alice', 'jeton-en-clair')");
    await open();
    refuses('UPDATE servers', 'SQLITE_CORRUPT', 'database disk image is malformed');
    await expect(import('../index.js')).rejects.toThrow('malformed');
  }, 30_000);

  it('une base neuve dont les clés ne peuvent pas être écrites', async () => {
    const other = new Database(dataDir(), { timeout: 0 });
    cleanups.push(() => other.close());
    other.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TRIGGER plein BEFORE INSERT ON settings WHEN NEW.key = 'encryption_key' BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
    await expect(open()).rejects.toThrow('database or disk is full');
  });
});

describe('réglages d’origine', () => {
  it('une base neuve les reçoit ; un choix déjà fait n’est pas remplacé', async () => {
    const file = dataDir();
    await open();
    const other = new Database(file);
    cleanups.push(() => other.close());
    const settings = () => Object.fromEntries((other.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]).map((r) => [r.key, r.value]));
    const first = settings();
    expect(first).toMatchObject({ registration_enabled: 'false', ai_enabled: 'false', ai_user_keys_allowed: 'false', ai_daily_cap: '50', ai_default_provider: '' });
    expect(first.jwt_secret).toHaveLength(128);
    expect(first.encryption_key).toHaveLength(64);
    other.exec("UPDATE settings SET value = 'true' WHERE key = 'registration_enabled'; DELETE FROM settings WHERE key = 'ai_daily_cap'");
    await open();
    expect(settings()).toEqual({ ...first, registration_enabled: 'true' });
  });
});

// Les jetons FreshRSS d'une très vieille base sont chiffrés au démarrage.
describe('jetons encore en clair que la base refuse de réécrire', () => {
  it('le serveur démarre, le jeton sert encore, et il est chiffré au démarrage suivant', async () => {
    const { other } = await usedBase();
    other.exec(`INSERT INTO servers (id, user_id, url, freshrss_user, freshrss_token) VALUES (1, 1, 'https://rss.example.com', 'alice', 'jeton-en-clair')`);
    const token = () => (other.prepare('SELECT freshrss_token AS t FROM servers').get() as { t: string }).t;
    const log = silence();
    await open();
    const back = refuses('UPDATE servers');
    await import('../index.js');
    expect(log.mock.calls.flat().join(' ')).toContain('database or disk is full');
    const { decrypt } = await import('../crypto.js');
    expect(decrypt(token())).toBe('jeton-en-clair');
    back();
    await open();
    await import('../index.js');
    expect(token()).toMatch(/^enc:v1:/);
    expect((await import('../crypto.js')).decrypt(token())).toBe('jeton-en-clair');
  }, 30_000);
});
