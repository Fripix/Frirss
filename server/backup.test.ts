import { describe, it, expect, beforeEach } from 'vitest';
import db from './db.js';
import { collectBackup, summarizeBackup, BACKUP_ENV_KEYS, applyBackup } from './backup.js';
import { encrypt, decrypt, resetKeyCache } from './crypto.js';
import { BackupError } from './backupCrypto.js';
import { randomBytes } from 'crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SUMMARY_PROFILES_KEY, createSummaryProfile, assignSummaryProfile, readSummaryProfiles, summaryStyleFor } from './ai/summaryProfiles.js';

function wipe() {
  db.prepare('DELETE FROM sessions').run();
  db.prepare('DELETE FROM ai_user_keys').run();
  db.prepare('DELETE FROM ai_providers').run();
  db.prepare('DELETE FROM instapaper_accounts').run();
  db.prepare('DELETE FROM preferences').run();
  db.prepare('DELETE FROM servers').run();
  db.prepare('DELETE FROM users').run();
}

function seed() {
  wipe();
  db.prepare(
    `INSERT INTO users (id, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?)`
  ).run(1, 'alice', 'alice@example.com', 'hash-alice', 'admin');
  db.prepare(
    `INSERT INTO servers (id, user_id, name, url, freshrss_user, freshrss_token, refresh_token, is_default)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(7, 1, 'Serveur', 'https://rss.example.com', 'alice', 'enc:v1:aaa', 'enc:v1:bbb', 1);
  db.prepare('INSERT INTO preferences (user_id, key, value) VALUES (?, ?, ?)').run('1', 'theme', 'dark');
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)')
    .run('jeton-de-session', 1, '2099-01-01T00:00:00.000Z');
}

describe('collectBackup', () => {
  beforeEach(seed);

  it("emporte les comptes avec leur hachage de mot de passe", () => {
    const p = collectBackup();
    expect(p.users).toHaveLength(1);
    expect(p.users[0]).toMatchObject({ username: 'alice', password_hash: 'hash-alice' });
  });

  it("emporte les serveurs avec leurs deux jetons", () => {
    const p = collectBackup();
    expect(p.servers[0]).toMatchObject({
      url: 'https://rss.example.com',
      freshrss_token: 'enc:v1:aaa',
      refresh_token: 'enc:v1:bbb',
    });
  });

  it("emporte la clé de chiffrement, sans laquelle les jetons seraient morts", () => {
    const keys = (p: ReturnType<typeof collectBackup>) => p.settings.map((s) => s.key);
    expect(keys(collectBackup())).toContain('encryption_key');
  });

  it('emporte les préférences telles que la base les rend, sans conversion', () => {
    const direct = db.prepare('SELECT * FROM preferences ORDER BY user_id, key').all();
    expect(collectBackup().preferences).toEqual(direct);
  });

  it('emporte les préférences avec leur contenu utile', () => {
    expect(collectBackup().preferences[0]).toMatchObject({ key: 'theme', value: 'dark' });
  });

  it("n'emporte PAS les sessions", () => {
    const p = collectBackup() as unknown as Record<string, unknown>;
    expect(p.sessions).toBeUndefined();
    expect(JSON.stringify(p)).not.toContain('jeton-de-session');
  });
});

describe("instantané d'environnement", () => {
  beforeEach(seed);

  it("ne retient que les variables de la liste blanche", () => {
    process.env.REDIS_URL = 'redis://10.0.0.1:6379';
    process.env.UN_SECRET_D_UN_AUTRE_SERVICE = 'ne-doit-pas-sortir';
    process.env.FRIRSS_INVENTEE = 'ne-doit-pas-sortir-non-plus';
    try {
      const env = collectBackup().environment;
      expect(env.REDIS_URL).toBe('redis://10.0.0.1:6379');
      expect(env.UN_SECRET_D_UN_AUTRE_SERVICE).toBeUndefined();
      expect(env.FRIRSS_INVENTEE).toBeUndefined();
      for (const k of Object.keys(env)) expect(BACKUP_ENV_KEYS).toContain(k);
    } finally {
      delete process.env.REDIS_URL;
      delete process.env.UN_SECRET_D_UN_AUTRE_SERVICE;
      delete process.env.FRIRSS_INVENTEE;
    }
  });

  // La liste blanche avait pris du retard : `FRIRSS_PORT` (nginx, #33) et
  // `FRIRSS_PROXY_RATE_LIMIT` manquaient à l'aperçu d'une restauration. Toute
  // variable lue par le serveur, ou par l'entrypoint du conteneur, y figure,
  // sauf deux listes explicites : les variables posées par l'image elle-même
  // (pas des réglages de l'administrateur) et les secrets (jamais dans le
  // fichier ; aucun aujourd'hui : clés et jetons viennent du dossier de données).
  const SET_BY_IMAGE = ['NODE_ENV', 'FRIRSS_BACKEND_HOST'];
  const SECRETS: string[] = [];
  const SECRET_NAME = /SECRET|PASSWORD|PASSWD|TOKEN|(^|_)KEY($|_)|PRIVATE|CREDENTIAL/;

  it("note toutes les variables que FriRSS lit, sauf celles de l'image et les secrets", () => {
    const root = process.cwd();
    const files = fs.readdirSync(path.join(root, 'server'), { recursive: true }) as string[];
    const read = new Set<string>();
    for (const f of files) {
      if (!f.endsWith('.ts') || /(^|\/)test\/|\.test\.ts$/.test(f)) continue;
      const src = fs.readFileSync(path.join(root, 'server', f), 'utf8');
      for (const m of src.matchAll(/\benv(?:\.([A-Z][A-Z0-9_]+)|\[['"]([A-Z][A-Z0-9_]+)['"]\])/g)) read.add(m[1] ?? m[2]);
    }
    const entrypoint = fs.readFileSync(path.join(root, 'docker-entrypoint.sh'), 'utf8');
    for (const m of entrypoint.matchAll(/\$\{?(FRIRSS_[A-Z0-9_]+)/g)) read.add(m[1]);
    expect(read.size).toBeGreaterThan(10);
    const keys = BACKUP_ENV_KEYS as readonly string[];
    const missing = [...read].filter((k) => !keys.includes(k) && !SET_BY_IMAGE.includes(k) && !SECRETS.includes(k));
    expect(missing.sort()).toEqual([]);
    // Un nom de secret lu par le serveur doit être rangé dans SECRETS, pas dans la liste blanche.
    expect([...read].filter((k) => SECRET_NAME.test(k) && !SECRETS.includes(k))).toEqual([]);
    expect(keys.filter((k) => SECRET_NAME.test(k) || SECRETS.includes(k) || SET_BY_IMAGE.includes(k))).toEqual([]);
    for (const k of ['FRIRSS_PORT', 'FRIRSS_PROXY_RATE_LIMIT']) expect(keys).toContain(k);
  });

  // L'entrypoint pose `FRIRSS_BACKEND_HOST=127.0.0.1` lui-même : notée, elle
  // passait à l'aperçu pour un réglage de l'administrateur.
  it("ne note pas FRIRSS_BACKEND_HOST, posée par l'image", () => {
    const saved = process.env.FRIRSS_BACKEND_HOST;
    try {
      process.env.FRIRSS_BACKEND_HOST = '127.0.0.1';
      expect(collectBackup().environment).not.toHaveProperty('FRIRSS_BACKEND_HOST');
    } finally {
      if (saved === undefined) delete process.env.FRIRSS_BACKEND_HOST; else process.env.FRIRSS_BACKEND_HOST = saved;
    }
  });

  it("note les réglages d'écoute et de cadence posés par l'administrateur", () => {
    const keys = ['FRIRSS_PORT', 'FRIRSS_PROXY_RATE_LIMIT'] as const;
    const saved = keys.map((k) => process.env[k]);
    try {
      process.env.FRIRSS_PORT = '8081';
      process.env.FRIRSS_PROXY_RATE_LIMIT = '1200';
      expect(collectBackup().environment).toMatchObject({ FRIRSS_PORT: '8081', FRIRSS_PROXY_RATE_LIMIT: '1200' });
    } finally {
      keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
    }
  });

  // Un mot de passe dans une adresse (`redis://:mdp@hôte`) entrait dans le
  // fichier et s'affichait à l'aperçu de la restauration.
  it("masque le mot de passe d'une adresse, dans le fichier et dans l'aperçu", () => {
    const saved = { r: process.env.REDIS_URL, p: process.env.PROXY_REWRITES };
    try {
      process.env.REDIS_URL = 'redis://:s3cr3t-mdp@redis.lan:6379/0';
      process.env.PROXY_REWRITES = 'https://rss.example.com=>http://alice:autre-mdp@freshrss:80';
      const env = collectBackup().environment;
      expect(JSON.stringify(env)).not.toMatch(/s3cr3t-mdp|autre-mdp/);
      expect(env.REDIS_URL).toBe('redis://:***@redis.lan:6379/0');
      expect(env.PROXY_REWRITES).toBe('https://rss.example.com=>http://alice:***@freshrss:80');
      // Une ancienne sauvegarde qui porte le mot de passe : l'aperçu le masque aussi.
      const preview = summarizeBackup({
        users: [{ id: 1, username: 'a', role: 'admin', disabled: 0 }],
        environment: { REDIS_URL: 'redis://user:vieux-mdp@h:6379' },
      });
      expect(preview.environment.REDIS_URL).toBe('redis://user:***@h:6379');
    } finally {
      if (saved.r === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = saved.r;
      if (saved.p === undefined) delete process.env.PROXY_REWRITES; else process.env.PROXY_REWRITES = saved.p;
    }
  });

  it("laisse intactes les adresses sans mot de passe et les valeurs ordinaires", () => {
    const saved = { r: process.env.REDIS_URL, c: process.env.CORS_ORIGIN };
    try {
      process.env.REDIS_URL = 'redis://redis.lan:6379';
      process.env.CORS_ORIGIN = 'https://rss.example.com';
      const env = collectBackup().environment;
      expect(env.REDIS_URL).toBe('redis://redis.lan:6379');
      expect(env.CORS_ORIGIN).toBe('https://rss.example.com');
    } finally {
      if (saved.r === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = saved.r;
      if (saved.c === undefined) delete process.env.CORS_ORIGIN; else process.env.CORS_ORIGIN = saved.c;
    }
  });

  it("omet les variables non définies plutôt que de les rendre vides", () => {
    const saved = process.env.CORS_ORIGIN;
    try {
      delete process.env.CORS_ORIGIN;
      expect(collectBackup().environment).not.toHaveProperty('CORS_ORIGIN');
    } finally {
      if (saved !== undefined) process.env.CORS_ORIGIN = saved;
    }
  });
});

// Un mot de passe Redis avec un « @ » non encodé (accepté par ioredis) ne
// perdait que son début, et une espace empêchait tout masquage.
describe('masquage des mots de passe d’adresse', () => {
  beforeEach(seed);
  const admin = [{ id: 1, username: 'a', role: 'admin', disabled: 0 }];
  const shown = (environment: Record<string, string>) => summarizeBackup({ users: admin, environment }).environment;

  it('un « @ » non encodé dans le mot de passe : tout est masqué jusqu’au dernier « @ »', () => {
    const env = shown({ REDIS_URL: 'redis://:p@ssW0rd@redis:6379' });
    expect(env.REDIS_URL).toBe('redis://:***@redis:6379');
    expect(JSON.stringify(env)).not.toMatch(/ssW0rd/);
  });

  it('une espace dans le mot de passe : masqué aussi', () => {
    const env = shown({ REDIS_URL: 'redis://default:a b@redis:6379' });
    expect(env.REDIS_URL).toBe('redis://default:***@redis:6379');
  });

  it('un mot de passe avec « / », « : » ou « # » non encodés ne reste pas en clair', () => {
    const env = shown({ REDIS_URL: 'redis://u:x/y:z#w@redis:6379/0' });
    expect(env.REDIS_URL).toBe('redis://u:***@redis:6379/0');
  });

  it('un mot de passe qui contient « lettres:// » est masqué en entier, pas à partir de ce faux schéma', () => {
    expect(shown({ REDIS_URL: 'redis://:ab://cd@host' }).REDIS_URL).toBe('redis://:***@host');
    expect(shown({ REDIS_URL: 'redis://:xhttps://secret@host:6379' }).REDIS_URL).toBe('redis://:***@host:6379');
    expect(shown({ REDIS_URL: 'redis://u:p=q://r@host' }).REDIS_URL).not.toMatch(/p=q|:\/\/r@/);
  });

  it('une adresse collée à un mot est masquée aussi', () => {
    expect(shown({ PROXY_REWRITES: 'foo_http://user:pw@host' }).PROXY_REWRITES).toBe('foo_http://user:***@host');
    expect(shown({ REDIS_URL: '1redis://:pw@host' }).REDIS_URL).toBe('1redis://:***@host');
  });

  it('un jeton seul avant « @ » (sans « : ») est masqué en entier', () => {
    const env = shown({ PROXY_REWRITES: 'https://rss.example.com=https://ghp_jeton@git.example.com' });
    expect(env.PROXY_REWRITES).toBe('https://rss.example.com=https://***@git.example.com');
  });

  it('plusieurs adresses dans une valeur : chacune garde son hôte, seule celle qui a un mot de passe change', () => {
    const env = shown({
      PROXY_REWRITES: 'https://a.example.com=http://alice:p@w,1@freshrss:80,https://b.example.com=>http://freshrss2:80',
    });
    expect(env.PROXY_REWRITES).toBe(
      'https://a.example.com=http://alice:***@freshrss:80,https://b.example.com=>http://freshrss2:80',
    );
  });

  // ioredis lit aussi `?password=`, et une adresse sans schéma : ces formes
  // sortaient en clair dans le fichier et à l'aperçu.
  it('un mot de passe en paramètre ou sans schéma est masqué', () => {
    const cases: Record<string, string> = {
      'redis://redis:6379?password=s3cret': 'redis://redis:6379?password=***',
      'redis://redis:6379/0?db=1&password=s3cret&family=6': 'redis://redis:6379/0?db=1&password=***&family=6',
      'redis://redis:6379?PASSWORD=s3cret': 'redis://redis:6379?PASSWORD=***',
      'redis:6379?password=s3cret': 'redis:6379?password=***',
      ':s3cret@redis:6379': '***@redis:6379',
      'default:s3cret@redis:6379': '***@redis:6379',
      '//:s3cret@redis:6379/0': '***@redis:6379/0',
      'redis://redis:6379?sentinelPassword=s3cret': 'redis://redis:6379?sentinelPassword=***',
      'redis://:un@redis:6379?password=deux': 'redis://:***@redis:6379?password=***',
      'redis://redis:6379?password=s3cr@et': '***',
      'redis://redis:6379?password=s3 cret': 'redis://redis:6379?password=***',
      'redis://redis:6379?password=s3 cret&db=1': 'redis://redis:6379?password=***&db=1',
      'redis://redis:6379?password=s3 cr@et': '***',
      'redis://:a?password=b@redis:6379': '***',
    };
    for (const [value, masked] of Object.entries(cases)) {
      expect(shown({ REDIS_URL: value }).REDIS_URL, value).toBe(masked);
    }
  });

  it('une valeur démesurée est masquée en entier, sans être analysée', () => {
    expect(shown({ REDIS_URL: 'a'.repeat(4097) }).REDIS_URL).toBe('***');
    expect(shown({ REDIS_URL: 'a'.repeat(4096) }).REDIS_URL).toBe('a'.repeat(4096));
    const list = Array.from({ length: 60 }, (_, i) => `https://rss${i}.example.com=>http://freshrss${i}:80`).join(',');
    expect(shown({ PROXY_REWRITES: list }).PROXY_REWRITES).toBe(list);
  });

  // Bornée valeur par valeur seulement, une sauvegarde piégée de mille clés
  // figeait encore le serveur huit secondes à l'aperçu.
  it('au-delà de 65 536 caractères en tout, les valeurs suivantes sont masquées sans être analysées', () => {
    const many = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`K${i}`, 'a'.repeat(4096)]));
    const values = Object.values(shown(many));
    expect(values).toHaveLength(1000);
    expect(values.filter((v) => v !== '***')).toHaveLength(16);
    // Un mot de passe placé après cette limite n'en sort pas en clair.
    expect(shown({ ...many, REDIS_URL: 'redis://:s3cret@redis:6379' }).REDIS_URL).toBe('***');
  });

  it('toutes les variables connues, chacune à sa taille limite, restent affichées', () => {
    const full = Object.fromEntries(BACKUP_ENV_KEYS.map((k) => [k, 'a'.repeat(4096)]));
    expect(shown(full)).toEqual(full);
    // Une variable d'une autre version de FriRSS aussi : l'aperçu est un aide-mémoire.
    expect(shown({ FRIRSS_FUTUR: 'oui', REDIS_URL: 'redis://redis:6379' })).toEqual({ FRIRSS_FUTUR: 'oui', REDIS_URL: 'redis://redis:6379' });
  });

  it('formes inchangées : sans mot de passe, encodé, IPv6, chemin et requête, valeurs ordinaires', () => {
    const cases = {
      REDIS_URL: 'redis://[::1]:6379/2',
      CORS_ORIGIN: 'https://rss.example.com, https://autre.example.com',
      FRIRSS_BASE_URL: 'https://example.com/frirss/?a=1#x',
      PROXY_INTERNAL_HOSTS: 'freshrss,10.0.0.2,rss.lan',
      CACHE_TTL: '3600',
      FRIRSS_DATA_DIR: '/volume1/@docker/frirss',
    };
    expect(shown(cases)).toEqual(cases);
    expect(shown({ REDIS_URL: 'redis://:p%40ss@redis:6379' }).REDIS_URL).toBe('redis://:***@redis:6379');
    expect(shown({ REDIS_URL: 'REDIS://User:Mdp@Redis:6379?db=1' }).REDIS_URL).toBe('REDIS://User:***@Redis:6379?db=1');
  });
});

describe('summarizeBackup', () => {
  beforeEach(seed);

  it("compte les comptes et les serveurs", () => {
    const s = summarizeBackup(collectBackup());
    expect(s).toMatchObject({ users: 1, servers: 1 });
  });

  // L'aperçu affichait le résumé d'une sauvegarde que la restauration refuse.
  it("refuse déjà, à l'aperçu, une sauvegarde sans administrateur actif", () => {
    const sansAdmin = collectBackup();
    sansAdmin.users = sansAdmin.users.map((u) => ({ ...u, role: 'user' }));
    expect(() => summarizeBackup(sansAdmin)).toThrow(/administrator/);
  });

  it("rend l'instantané d'environnement pour l'aperçu", () => {
    process.env.CACHE_TTL = '86400';
    try {
      expect(summarizeBackup(collectBackup()).environment.CACHE_TTL).toBe('86400');
    } finally {
      delete process.env.CACHE_TTL;
    }
  });
});

describe('applyBackup', () => {
  beforeEach(seed);

  it('restaure un état identique dans une base vidée', () => {
    const before = collectBackup();
    wipe();
    expect(db.prepare('SELECT COUNT(*) c FROM users').get()).toMatchObject({ c: 0 });

    applyBackup(before);

    const after = collectBackup();
    expect(after.users).toEqual(before.users);
    expect(after.servers).toEqual(before.servers);
    // Seul ajout voulu : le repère des mots masqués, vidé.
    expect(after.preferences.filter((p) => p.key !== 'mutedUpTo')).toEqual(before.preferences);
  });

  it('emporte et restaure les fournisseurs IA et les clés personnelles, chiffrées telles quelles', () => {
    db.prepare(
      "INSERT INTO ai_providers (id, name, type, base_url, model, admin_key, shared, position) VALUES (3, 'Claude', 'anthropic', 'https://api.example.com', 'm', 'enc:v1:admin', 1, 0)",
    ).run();
    db.prepare("INSERT INTO ai_user_keys (user_id, provider_id, key) VALUES (1, 3, 'enc:v1:perso')").run();
    const before = collectBackup();
    expect(before.ai_providers).toHaveLength(1);
    expect(before.ai_providers![0]).toMatchObject({ name: 'Claude', admin_key: 'enc:v1:admin' });
    expect(before.ai_user_keys).toEqual([{ user_id: 1, provider_id: 3, key: 'enc:v1:perso' }]);

    wipe();
    applyBackup(before);

    const after = collectBackup();
    expect(after.ai_providers).toEqual(before.ai_providers);
    expect(after.ai_user_keys).toEqual(before.ai_user_keys);
  });

  it('emporte et restaure les consignes de résumé et leurs attributions', () => {
    db.prepare('DELETE FROM settings WHERE key = ?').run(SUMMARY_PROFILES_KEY);
    const p = createSummaryProfile({ name: 'Points clés', text: 'Résume en français.' });
    assignSummaryProfile(1, p.id);
    const before = collectBackup();

    wipe();
    db.prepare('DELETE FROM settings WHERE key = ?').run(SUMMARY_PROFILES_KEY);
    expect(readSummaryProfiles().profiles).toHaveLength(0);
    applyBackup(before);

    expect(readSummaryProfiles()).toEqual({ profiles: [p], assignments: { 1: p.id } });
    expect(summaryStyleFor(1)?.text).toBe('Résume en français.');
    db.prepare('DELETE FROM settings WHERE key = ?').run(SUMMARY_PROFILES_KEY);
  });

  it('emporte et restaure le jeton Instapaper, chiffré tel quel', () => {
    db.prepare("INSERT INTO instapaper_accounts (user_id, token, username) VALUES (1, 'enc:v1:insta', 'alice@example.com')").run();
    const before = collectBackup();
    expect(before.instapaper_accounts).toEqual([{ user_id: 1, token: 'enc:v1:insta', username: 'alice@example.com' }]);

    wipe();
    applyBackup(before);

    expect(collectBackup().instapaper_accounts).toEqual(before.instapaper_accounts);
  });

  it("restaure une sauvegarde d'avant Instapaper et efface les jetons présents", () => {
    const ancienne = collectBackup() as Partial<ReturnType<typeof collectBackup>>;
    delete ancienne.instapaper_accounts;
    // Chiffré sous la clé qu'on remplace : il ne doit pas survivre à la restauration.
    db.prepare("INSERT INTO instapaper_accounts (user_id, token) VALUES (1, 'enc:v1:vieux')").run();

    expect(() => applyBackup(ancienne)).not.toThrow();
    expect(db.prepare('SELECT COUNT(*) c FROM instapaper_accounts').get()).toMatchObject({ c: 0 });
  });

  it('restaure une sauvegarde antérieure aux résumés par IA, sans fournisseur', () => {
    const ancienne = collectBackup() as Partial<ReturnType<typeof collectBackup>>;
    delete ancienne.ai_providers;
    delete ancienne.ai_user_keys;
    db.prepare(
      "INSERT INTO ai_providers (id, name, type, base_url, model, admin_key, shared, position) VALUES (5, 'Local', 'openai', 'http://ollama.example.com', 'm', 'enc:v1:x', 0, 0)",
    ).run();

    expect(() => applyBackup(ancienne)).not.toThrow();

    expect(db.prepare('SELECT username FROM users').all()).toEqual([{ username: 'alice' }]);
    expect(db.prepare('SELECT COUNT(*) c FROM ai_providers').get()).toMatchObject({ c: 0 });
  });

  // Sur une instance neuve, `/api/setup/restore` ne demande aucun compte. Une
  // sauvegarde SANS administrateur s'appliquait et laissait l'instance
  // « vierge » : le propriétaire s'inscrivait ensuite comme admin d'une
  // instance réglée par un inconnu (secret JWT, clé de chiffrement, SSO).
  it('refuse une sauvegarde sans administrateur actif', () => {
    const sansAdmin = collectBackup();
    sansAdmin.users = [];
    expect(() => applyBackup(sansAdmin)).toThrow(/administrator/);
    const adminInactif = collectBackup();
    adminInactif.users = adminInactif.users.map((u) => ({ ...u, active: 0 }));
    expect(() => applyBackup(adminInactif)).toThrow(/administrator/);
    const simplesComptes = collectBackup();
    simplesComptes.users = simplesComptes.users.map((u) => ({ ...u, role: 'user' }));
    expect(() => applyBackup(simplesComptes)).toThrow(/administrator/);
    // `active: null` explicite : inséré tel quel (pas de DEFAULT 1), refusé à la
    // connexion. La garde lisait « null » comme « actif ».
    const adminNul = collectBackup();
    adminNul.users = adminNul.users.map((u) => ({ ...u, active: null }));
    expect(() => applyBackup(adminNul)).toThrow(/administrator/);
    // Rien n'a été touché.
    expect(db.prepare('SELECT username FROM users').all()).toEqual([{ username: 'alice' }]);
  });

  it('refuse une table IA présente mais mal formée', () => {
    const backup = collectBackup() as unknown as Record<string, unknown>;
    backup.ai_providers = 'pas un tableau';
    expect(() => applyBackup(backup)).toThrow(/ai_providers/);
  });

  // Un vieux repère rendrait à examiner tout ce qui est arrivé depuis la sauvegarde :
  // des articles remis en non lu seraient marqués lus.
  // Vide et non absent : sans la clé, un appareil garderait le sien, tout aussi vieux.
  it('vide le repère des mots masqués, et rend les mots', () => {
    const add = db.prepare('INSERT INTO preferences (user_id, key, value) VALUES (?, ?, ?)');
    add.run('1', 'mutedWords', '["foot"]');
    add.run('1', 'mutedUpTo', '{"7":"100"}');
    const payload = JSON.parse(JSON.stringify(collectBackup()));
    applyBackup(payload);
    expect(db.prepare('SELECT key, value FROM preferences ORDER BY key').all()).toEqual([
      { key: 'mutedUpTo', value: '{}' }, { key: 'mutedWords', value: '["foot"]' }, { key: 'theme', value: 'dark' },
    ]);
  });

  // Les mots ont pu être ajoutés après la sauvegarde : l'appareil les a encore, avec son repère.
  it('sauvegarde sans repère : vidé pour chaque compte qui a des réglages, et pour lui seul', () => {
    const user = db.prepare('INSERT INTO users (id, username, role) VALUES (?, ?, ?)');
    user.run(2, 'bob', 'user'); user.run(3, 'carol', 'user');
    db.prepare('INSERT INTO preferences (user_id, key, value) VALUES (?, ?, ?)').run(2, 'mutedWords', '["foot"]');
    applyBackup(JSON.parse(JSON.stringify(collectBackup())));
    // Carol n'a aucun réglage : son premier appareil doit encore pouvoir envoyer les siens.
    expect(db.prepare("SELECT user_id AS id, value FROM preferences WHERE key = 'mutedUpTo' ORDER BY user_id").all())
      .toEqual([{ id: 1, value: '{}' }, { id: 2, value: '{}' }]);
  });

  it('remplace l’existant au lieu de fusionner', () => {
    const backup = collectBackup();
    db.prepare(`INSERT INTO users (id, username, role) VALUES (?, ?, ?)`).run(99, 'intrus', 'user');

    applyBackup(backup);

    const names = (db.prepare('SELECT username FROM users').all() as Record<string, unknown>[]).map((r) => r.username);
    expect(names).toEqual(['alice']);
  });

  it('vide le cache de clé, sans quoi les jetons restaurés seraient illisibles', () => {
    const lire = () =>
      (db.prepare("SELECT value FROM settings WHERE key = 'encryption_key'").get() as { value: string }).value;
    const poser = (v: string) =>
      db.prepare("UPDATE settings SET value = ? WHERE key = 'encryption_key'").run(v);

    const cleOrigine = lire();
    const cleNouvelle = randomBytes(32).toString('hex');

    // 1. Fabriquer un chiffré sous la NOUVELLE clé, hors du scénario : on bascule
    //    la base, on vide le cache, on chiffre, et on note le résultat.
    poser(cleNouvelle);
    resetKeyCache();
    const jetonSousNouvelleCle = encrypt('jeton-sous-nouvelle-cle') as string;

    // 2. Revenir à la clé d'origine et la forcer en cache : c'est l'état réel
    //    d'un processus qui tourne au moment où l'on restaure.
    poser(cleOrigine);
    resetKeyCache();
    encrypt('amorce');

    // 3. Restaurer une sauvegarde qui porte la NOUVELLE clé, et dont le serveur
    //    porte le jeton chiffré sous cette même clé.
    const backup = collectBackup();
    backup.settings = backup.settings.map((s) =>
      s.key === 'encryption_key' ? { ...s, value: cleNouvelle } : s,
    );
    backup.servers = backup.servers.map((s) => ({ ...s, freshrss_token: jetonSousNouvelleCle }));

    applyBackup(backup);

    // 4. Sans resetKeyCache(), le processus utiliserait encore la clé d'origine :
    //    decrypt() échouerait et renverrait null — « pas de jeton » plutôt que
    //    « clé fausse ». C'est précisément la panne silencieuse à empêcher.
    const stocke = db.prepare('SELECT freshrss_token FROM servers').get() as { freshrss_token: string };
    expect(decrypt(stocke.freshrss_token)).toBe('jeton-sous-nouvelle-cle');
    expect(lire()).toBe(cleNouvelle);
  });

  it('n’écrit rien du tout si l’application échoue en cours de route', () => {
    const backup = collectBackup();
    // Un serveur rattaché à un utilisateur absent : la clé étrangère refuse.
    backup.servers = [...backup.servers, {
      id: 999, user_id: 4242, name: 'orphelin', url: 'https://autre.example.com',
      freshrss_user: 'bob', freshrss_token: null, refresh_token: null,
      is_default: 0, created_at: '2026-01-01 00:00:00',
    }];

    expect(() => applyBackup(backup)).toThrow();

    // L'instance est exactement dans son état d'avant.
    expect(db.prepare('SELECT COUNT(*) c FROM users').get()).toMatchObject({ c: 1 });
    expect(db.prepare('SELECT COUNT(*) c FROM servers').get()).toMatchObject({ c: 1 });
    expect(db.prepare('SELECT username FROM users').all()).toEqual([{ username: 'alice' }]);
  });

  it('refuse une charge utile qui n’a pas la forme attendue', () => {
    expect(() => applyBackup({ users: 'pas un tableau' })).toThrow();
    expect(() => applyBackup(null)).toThrow();
  });

  it('refuse une charge utile amputée de encryption_key ou jwt_secret : elle brique l’instance sans le dire', () => {
    const sansCleChiffrement = collectBackup();
    sansCleChiffrement.settings = sansCleChiffrement.settings.filter((s) => s.key !== 'encryption_key');
    expect(() => applyBackup(sansCleChiffrement)).toThrow();

    const sansSecretJwt = collectBackup();
    sansSecretJwt.settings = sansSecretJwt.settings.filter((s) => s.key !== 'jwt_secret');
    expect(() => applyBackup(sansSecretJwt)).toThrow();

    // Rien n'a bougé : le rejet est intervenu avant la transaction.
    expect(db.prepare('SELECT username FROM users').all()).toEqual([{ username: 'alice' }]);
  });

  it('purge les sessions existantes : elles ne survivent pas à un remplacement', () => {
    const backup = collectBackup();
    applyBackup(backup);
    expect(db.prepare('SELECT COUNT(*) c FROM sessions').get()).toMatchObject({ c: 0 });
  });

  it("lève schema_mismatch en nommant la colonne, et laisse la base intacte, quand une ligne porte une colonne que le schéma courant ne connaît pas", () => {
    const backup = collectBackup();
    backup.users = backup.users.map((u) => ({ ...u, totp_secret: 'colonne-du-futur' }));

    let caught: unknown;
    try {
      applyBackup(backup);
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(BackupError);
    expect((caught as BackupError).code).toBe('schema_mismatch');
    expect((caught as BackupError).message).toContain('totp_secret');

    // La transaction a été annulée en entier : l'instance reste dans son
    // état d'avant, alice comprise (elle n'a pas été supprimée puis jamais
    // réinsérée).
    expect(db.prepare('SELECT COUNT(*) c FROM users').get()).toMatchObject({ c: 1 });
    expect(db.prepare('SELECT username FROM users').all()).toEqual([{ username: 'alice' }]);
  });
});
