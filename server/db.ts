import Database from 'better-sqlite3';
import { randomBytes } from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import { mkdirSync, statSync } from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DATA_DIR = process.env.FRIRSS_DATA_DIR || path.join(__dirname, '..', 'data');

// Ensure data directory exists
mkdirSync(DATA_DIR, { recursive: true });

const dbPath = path.join(DATA_DIR, 'frirss.db');
/** Ce qu'une écriture attend une base tenue par un autre programme (sauvegarde, script). */
const LOCK_WAIT_MS = 5000;
const db = new Database(dbPath, { timeout: LOCK_WAIT_MS });

/**
 * Une écriture dont on peut se passer : base occupée, elle échoue tout de suite
 * au lieu d'attendre. SQLite attend sans rendre la main, donc tout le serveur
 * est figé avec elle. À l'appelant d'attraper l'échec. `write` est synchrone :
 * aucune autre écriture ne passe sous ce réglage.
 */
export function withoutWaiting(write: () => unknown): void {
  db.pragma('busy_timeout = 0');
  try { write(); } finally { db.pragma(`busy_timeout = ${LOCK_WAIT_MS}`); }
}

/**
 * La base n'accepte pas d'écriture pour l'instant, mais se lit : occupée, disque
 * plein, ou quota atteint (`IOERR_WRITE`, et `IOERR_SHMSIZE` pour le fichier
 * `-shm` : SQLite ne dit `FULL` que pour ses propres écritures sans place).
 * Abîmée ou en lecture seule n'en fait pas partie : cela ne passe pas tout seul.
 */
export function isPassingRefusal(e: unknown): boolean {
  return e instanceof Database.SqliteError && /^SQLITE_(BUSY(_.*)?|FULL|IOERR_WRITE|IOERR_SHMSIZE)$/.test(e.code);
}

/** Place prise sur le disque : le fichier et son journal d'écriture (WAL). */
export function databaseBytes(): number {
  return [dbPath, `${dbPath}-wal`].reduce((sum, file) => sum + (statSync(file, { throwIfNoEntry: false })?.size ?? 0), 0);
}

// Enable WAL mode for better concurrent performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ── Schema ──────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    UNIQUE NOT NULL,
    email         TEXT,
    password_hash TEXT,
    display_name  TEXT,
    role          TEXT    DEFAULT 'user' CHECK(role IN ('admin', 'user')),
    active        INTEGER DEFAULT 1,
    auth_provider TEXT    DEFAULT 'local' CHECK(auth_provider IN ('local', 'oidc')),
    oidc_sub      TEXT,
    created_at    TEXT    DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT    PRIMARY KEY,
    user_id    INTEGER NOT NULL,
    expires_at TEXT    NOT NULL,
    created_at TEXT    DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS servers (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL,
    name           TEXT,
    url            TEXT    NOT NULL,
    freshrss_user  TEXT    NOT NULL,
    freshrss_token TEXT,
    is_default     INTEGER DEFAULT 0,
    created_at     TEXT    DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS preferences (
    user_id INTEGER NOT NULL,
    key     TEXT    NOT NULL,
    value   TEXT,
    PRIMARY KEY (user_id, key),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS ai_providers (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL,
    type       TEXT    NOT NULL CHECK(type IN ('anthropic', 'openai')),
    base_url   TEXT    NOT NULL,
    model      TEXT    NOT NULL,
    admin_key  TEXT,
    shared     INTEGER DEFAULT 0,
    position   INTEGER DEFAULT 0,
    created_at TEXT    DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS ai_user_keys (
    user_id     INTEGER NOT NULL,
    provider_id INTEGER NOT NULL,
    key         TEXT    NOT NULL,
    PRIMARY KEY (user_id, provider_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (provider_id) REFERENCES ai_providers(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS ai_usage (
    user_id INTEGER NOT NULL,
    day     TEXT    NOT NULL,
    count   INTEGER DEFAULT 0,
    PRIMARY KEY (user_id, day),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS ai_cache (
    key        TEXT PRIMARY KEY,
    text       TEXT NOT NULL,
    lang       TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

// ── Migrations (additive, idempotent) ───────────────────────────────
// CREATE TABLE IF NOT EXISTS never alters an existing table, so add any
// newer columns by hand when they're missing on an older database.
function columnExists(table: string, column: string): boolean {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => (c as { name: string }).name === column);
}
if (!columnExists('users', 'email')) {
  db.exec(`ALTER TABLE users ADD COLUMN email TEXT`);
}
// Tracks recent activity → drives the optional background sync worker
// (only users active within CACHE_SYNC_ACTIVE_DAYS are pre-cached).
if (!columnExists('users', 'last_active_at')) {
  db.exec(`ALTER TABLE users ADD COLUMN last_active_at TEXT`);
}
// Master authentication token of the FreshRSS user, used to trigger a real
// feed refresh (c=feed&a=actualize). Encrypted at rest like freshrss_token.
if (!columnExists('servers', 'refresh_token')) {
  db.exec(`ALTER TABLE servers ADD COLUMN refresh_token TEXT`);
}

// Jeton personnel Instapaper d'un compte (bouton « Enregistrer sur
// Instapaper »). Une table à part plutôt qu'une préférence : `GET
// /api/preferences` renvoie TOUTES les préférences au navigateur, et ce jeton
// ne doit jamais en sortir. Chiffré au repos comme `servers.freshrss_token`.
// `username` n'est qu'un libellé d'affichage, relu à la connexion (`/me`).
db.exec(`
  CREATE TABLE IF NOT EXISTS instapaper_accounts (
    user_id  INTEGER PRIMARY KEY,
    token    TEXT    NOT NULL,
    username TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

// Icônes des flux, gardées pour tous les appareils (`routes/favicons.ts`).
// Un cache : hors sauvegarde (`backup.ts` liste ses tables), et rien ne s'y
// perd qu'on ne puisse redemander à FreshRSS. Dates en millisecondes.
db.exec(`
  CREATE TABLE IF NOT EXISTS favicons (
    url          TEXT    PRIMARY KEY,
    content_type TEXT    NOT NULL,
    body         BLOB    NOT NULL,
    checked_at   INTEGER NOT NULL,
    used_at      INTEGER NOT NULL,
    settled      INTEGER NOT NULL DEFAULT 0
  );
`);
// Préversions de 1.11.2 : la table existait sans `settled` (icône confirmée
// par une seconde lecture identique). Les icônes déjà gardées repartent
// provisoires : relues une heure plus tard, rien de plus.
if (!columnExists('favicons', 'settled')) {
  db.exec(`ALTER TABLE favicons ADD COLUMN settled INTEGER NOT NULL DEFAULT 0`);
}
// Le ménage retire les moins récemment demandées, à chaque écriture au-delà
// du plafond : sans index, un tri de toute la table à chaque fois.
db.exec(`CREATE INDEX IF NOT EXISTS favicons_used_at ON favicons(used_at)`);

// ── Default global settings ─────────────────────────────────────────
const insertSetting = db.prepare(`
  INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)
`);
// Lu d'abord : même sans rien insérer, `INSERT OR IGNORE` demande le verrou, et
// une base occupée par un autre programme empêchait le serveur de démarrer.
const initSetting = {
  run(key: string, value: string) { if (getSetting(key) === null) insertSetting.run(key, value); },
};

// Inscription FERMÉE par défaut. Le premier compte reste toujours autorisé —
// `routes/auth.ts` exempte `count === 0`, sans quoi une instance neuve serait
// inaccessible à son propre installateur. Ouvrir ensuite est un geste explicite
// de l'administrateur, dans Préférences → Administration.
//
// Le défaut était `true` : une instance neuve exposée publiquement acceptait
// l'inscription de n'importe qui, et un compte est ce qui donne accès au proxy
// sortant — voir la note DNS rebinding de SECURITY.md, dont l'arbitrage repose
// précisément sur le fait que l'opérateur choisit ses comptes.
//
// `INSERT OR IGNORE` : ce changement ne touche QUE les bases neuves. Une
// instance existante conserve la valeur qu'elle a déjà enregistrée.
initSetting.run('registration_enabled', 'false');

// Résumés IA (spec docs/superpowers/specs/2026-10-15-ai-summaries-design.md) :
// éteints d'origine — rien n'est visible tant que l'admin n'allume pas.
initSetting.run('ai_enabled', 'false');
initSetting.run('ai_user_keys_allowed', 'false');
initSetting.run('ai_daily_cap', '50');
initSetting.run('ai_default_provider', '');

// Generate a JWT secret if none exists
const existing = db.prepare(`SELECT value FROM settings WHERE key = 'jwt_secret'`).get();
if (!existing) {
  const secret = randomBytes(64).toString('hex');
  initSetting.run('jwt_secret', secret);
}

// Generate a 32-byte AES key (hex) for encrypting FreshRSS tokens at rest
const encKey = db.prepare(`SELECT value FROM settings WHERE key = 'encryption_key'`).get();
if (!encKey) {
  initSetting.run('encryption_key', randomBytes(32).toString('hex'));
}

// ── Expired-session cleanup ─────────────────────────────────────────
// Purge stale sessions on startup, then hourly, so the table doesn't grow
// unbounded with rows that are already past their expiry.
let lastPurgeError = '';

/**
 * Un refus passager n'arrête rien : `requireAuth` juge une session sur sa date,
 * effacée ou non. Dit une fois au journal, réessayé à l'heure suivante. Au
 * démarrage, une base abîmée ou en lecture seule arrête le serveur, sinon il se
 * dirait en bonne santé et refuserait chaque connexion ; déjà en marche, il
 * continue de servir ce qui se lit.
 */
function purgeExpiredSessions(starting = false): void {
  try {
    withoutWaiting(() => db.prepare(`DELETE FROM sessions WHERE expires_at < datetime('now')`).run());
    lastPurgeError = '';
  } catch (e) {
    if (starting && !isPassingRefusal(e)) throw e;
    const { message } = e as Error;
    if (message !== lastPurgeError) console.error('[db] expired sessions not removed, will try again every hour:', message);
    lastPurgeError = message;
  }
}

purgeExpiredSessions(true);
const sessionCleanupTimer = setInterval(() => purgeExpiredSessions(), 60 * 60 * 1000);
// Don't keep the event loop alive just for the cleanup timer
sessionCleanupTimer.unref?.();

// ── Helpers ─────────────────────────────────────────────────────────
export function getSetting(key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setSetting(key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
}

export function getJwtSecret(): string {
  // Always present after init (generated above on first start).
  return getSetting('jwt_secret') ?? '';
}

let readErrorLogged = false;

/**
 * La base se lit-elle vraiment ? Pour `/api/health`. Par une connexion neuve :
 * celle du serveur répond depuis ses pages en mémoire, même devant un fichier
 * disparu ou abîmé. En lecture seule, donc jamais bloquée par une écriture.
 * L'échec est journalisé une fois, pas à chaque sonde.
 */
export function databaseReadable(): boolean {
  let probe: Database.Database | undefined;
  try {
    probe = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 1000 });
    probe.prepare('SELECT 1 FROM settings LIMIT 1').get();
    readErrorLogged = false;
    return true;
  } catch (e) {
    if (!readErrorLogged) console.error('[health] database not readable:', (e as Error).message);
    readErrorLogged = true;
    return false;
  } finally {
    probe?.close();
  }
}

export function userCount(): number {
  return (db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number }).count;
}

export default db;
