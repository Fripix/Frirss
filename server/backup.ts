import db from './db.js';
import { resetKeyCache } from './crypto.js';
import { BackupError } from './backupCrypto.js';
import { cachePurgeAll } from './cache.js';

type Row = Record<string, unknown>;

export interface BackupPayload {
  users: Row[];
  servers: Row[];
  preferences: Row[];
  settings: Row[];
  /**
   * Fournisseurs IA et clés personnelles. Optionnels : une sauvegarde d'avant
   * les résumés par IA ne les porte pas et doit se restaurer quand même. Les
   * clés voyagent chiffrées, comme `servers.freshrss_token` : `encryption_key`
   * part dans `settings`, donc elles restent lisibles après restauration.
   */
  ai_providers?: Row[];
  ai_user_keys?: Row[];
  /**
   * Jetons Instapaper, chiffrés comme les clés IA. Optionnels pour la même
   * raison : une sauvegarde d'avant le bouton Instapaper n'en porte pas.
   */
  instapaper_accounts?: Row[];
  environment: Record<string, string>;
}

/**
 * Variables d'environnement emportées dans la sauvegarde, en LISTE BLANCHE.
 *
 * Jamais `process.env` en bloc : le conteneur peut porter des variables sans
 * rapport avec FriRSS, et les aspirer dans un fichier de sauvegarde serait un
 * vol de secrets par accident. Une variable absente de cette liste n'entre pas
 * dans le fichier, même si son nom commence par `FRIRSS_`.
 *
 * Elles sont enregistrées pour MÉMOIRE : la restauration les affiche, elle ne
 * les applique pas — ce sont des variables lues au démarrage du processus.
 * Toute variable lue par le serveur ou par l'entrypoint du conteneur y entre
 * (`backup.test.ts` le vérifie : `FRIRSS_PORT` et `FRIRSS_PROXY_RATE_LIMIT`
 * manquaient), sauf deux listes explicites du test : celles que pose l'image
 * elle-même (`NODE_ENV`, `FRIRSS_BACKEND_HOST`) et les secrets.
 * Le mot de passe d'une adresse (`redis://:mdp@hôte`) est masqué
 * (`maskUrlPasswords`), dans le fichier comme dans l'aperçu.
 */
export const BACKUP_ENV_KEYS = [
  'FRIRSS_BASE_URL',
  'FRIRSS_DATA_DIR',
  'FRIRSS_REFRESH_MAX_FEEDS',
  'FRIRSS_PORT',
  'FRIRSS_PROXY_RATE_LIMIT',
  'PORT',
  'CORS_ORIGIN',
  'PROXY_REWRITES',
  'PROXY_INTERNAL_HOSTS',
  'REDIS_URL',
  'CACHE_ARTICLES_PER_FEED',
  'CACHE_TTL',
  'CACHE_SYNC_INTERVAL',
  'CACHE_SYNC_ACTIVE_DAYS',
  'CACHE_SYNC_PARALLEL_USERS',
] as const;

const MAX_MASKED_LENGTH = 4096;
/** Pour tout l'aperçu : chaque variable connue y tient à sa taille limite. */
const MAX_MASKED_TOTAL = 65_536;

/**
 * `scheme://utilisateur:motdepasse@hôte` → `scheme://utilisateur:***@hôte`,
 * pour chaque adresse de la valeur (`PROXY_REWRITES` en porte plusieurs).
 * Un mot de passe peut contenir n'importe quel caractère non encodé (« @ »,
 * espace, « / » : ioredis accepte `redis://:p@ss@hôte`) : tout ce qui va de
 * `scheme://` au **dernier** « @ » avant l'adresse suivante est masqué. Sans
 * « : », ce qui précède « @ » est un jeton, masqué en entier. Un « @ » de
 * chemin masquerait trop, jamais trop peu : l'environnement n'est qu'un
 * aide-mémoire, rien n'en est appliqué. ioredis lit aussi `?password=` et une
 * adresse sans schéma : masqués aussi. Un « @ » après `password=` peut fermer
 * des identifiants comme appartenir au mot de passe : rien n'est montré.
 */
function maskUrlPasswords(value: string): string {
  // Aucune vraie valeur n'approche cette taille, et ce qui suit est quadratique.
  if (value.length > MAX_MASKED_LENGTH || /[?&]\w*password=[^&]*@/i.test(value)) return '***';
  return maskCredentials(value).replace(/([?&]\w*password=)[^&]*/gi, '$1***');
}

/** `:mdp@hôte` → `***@hôte`. Pas un chemin (`/volume1/@docker`) ; `//` ouvre une adresse. */
function maskBare(value: string): string {
  const at = value.lastIndexOf('@');
  return at < 0 || /^\/(?!\/)/.test(value) ? value : `***${value.slice(at)}`;
}

function maskCredentials(value: string): string {
  // Collé à un mot (`foo_http://`), un schéma compte aussi : pas de `\b`.
  const found = [...value.matchAll(/[a-z][a-z0-9+.-]*:\/\//gi)];
  // Un « schéma » dans les identifiants de l'adresse en cours
  // (`redis://:ab://cd@hôte`) n'en ouvre pas une nouvelle : le masque partirait
  // de lui et montrerait le début du mot de passe.
  const starts: typeof found = [];
  for (const m of found) {
    const last = starts[starts.length - 1];
    // Le nom du schéma candidat compte : `:ab` de `:ab://` est un mot de passe.
    if (!last || !insideCredentials(value.slice(last.index + last[0].length, m.index + m[0].length - 2))) starts.push(m);
  }
  if (starts.length === 0) return maskBare(value);
  let out = maskBare(value.slice(0, starts[0].index));
  starts.forEach((m, i) => {
    const from = m.index + m[0].length;
    const segment = value.slice(from, starts[i + 1]?.index ?? value.length);
    const at = segment.lastIndexOf('@');
    if (at < 0) {
      out += m[0] + segment;
      return;
    }
    const colon = segment.indexOf(':');
    const user = colon >= 0 && colon < at ? segment.slice(0, colon) : null;
    const kept = user !== null && !/[\s/?#]/.test(user) ? `${user}:` : '';
    out += `${m[0]}${kept}***${segment.slice(at)}`;
  });
  return out;
}

/** Séparateurs d'une liste d'adresses (`PROXY_REWRITES` : `de=vers,de=>vers`). */
const LIST_SEPARATOR = /[\s,;=>|]/;

/**
 * Le texte lu depuis `scheme://` jusqu'à un autre `xxx:` (inclus) est-il encore dans
 * les identifiants de l'adresse ? Oui si un « @ » n'y est suivi d'aucun
 * séparateur de liste (le mot de passe continue), ou, sans « @ », si un « : »
 * avant le chemin n'y annonce pas un port (`hôte:80,`) mais un mot de passe.
 * Un hôte IPv6 (`[::1]`) ne compte pas.
 */
function insideCredentials(between: string): boolean {
  const text = between.replace(/\[[^\]]*\]/g, 'h');
  const at = text.lastIndexOf('@');
  if (at >= 0) return !LIST_SEPARATOR.test(text.slice(at + 1));
  const authority = text.split(/[/?#]/, 1)[0];
  return /:(?!\d*(?:[\s,;=>|]|$))/.test(authority);
}

function collectEnvironment(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of BACKUP_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) out[key] = maskUrlPasswords(value);
  }
  return out;
}

/**
 * Tout ce que FriRSS sait de lui-même. `sessions` est la seule table écartée :
 * des jetons porteurs qui expirent, dont le pendant navigateur vit de toute
 * façon dans le localStorage de l'ancienne origine.
 */
export function collectBackup(): BackupPayload {
  // Les lignes sont rendues telles que la base les donne, sans conversion.
  // `server/db.ts` déclare `preferences.user_id` en INTEGER, mais une base
  // créée par une version antérieure du schéma la porte en TEXT — et
  // `CREATE TABLE IF NOT EXISTS` ne modifie jamais une table existante. Les
  // deux coexistent donc dans la nature. Convertir serait juste dans un monde
  // et faux dans l'autre : une sauvegarde n'a pas à avoir d'opinion sur le
  // type de ce qu'elle transporte.
  return {
    users: db.prepare('SELECT * FROM users ORDER BY id').all() as Row[],
    servers: db.prepare('SELECT * FROM servers ORDER BY id').all() as Row[],
    preferences: db.prepare('SELECT * FROM preferences ORDER BY user_id, key').all() as Row[],
    settings: db.prepare('SELECT * FROM settings ORDER BY key').all() as Row[],
    ai_providers: db.prepare('SELECT * FROM ai_providers ORDER BY id').all() as Row[],
    ai_user_keys: db.prepare('SELECT * FROM ai_user_keys ORDER BY user_id, provider_id').all() as Row[],
    instapaper_accounts: db.prepare('SELECT * FROM instapaper_accounts ORDER BY user_id').all() as Row[],
    environment: collectEnvironment(),
  };
}

/** Résumé montré avant tout remplacement. Ne touche pas à la base. */
export function summarizeBackup(payload: unknown): {
  users: number;
  servers: number;
  environment: Record<string, string>;
} {
  const p = payload as Partial<BackupPayload> | null;
  // L'aperçu dit déjà ce que la restauration refuserait, plutôt que d'afficher
  // un résumé qu'elle rejettera ensuite.
  if (Array.isArray(p?.users) && !(p.users as Row[]).some(isActiveAdmin)) {
    throw new BackupError('no_admin', 'Backup holds no active administrator');
  }
  // Le fichier peut porter n'importe quelles clés, en n'importe quel nombre.
  let left = MAX_MASKED_TOTAL;
  const mask = (v: string) => ((left -= v.length) < 0 ? '***' : maskUrlPasswords(v));
  return {
    users: Array.isArray(p?.users) ? p.users.length : 0,
    servers: Array.isArray(p?.servers) ? p.servers.length : 0,
    // Une sauvegarde d'avant le masquage peut porter un mot de passe en clair.
    environment: Object.fromEntries(
      Object.entries(p?.environment && typeof p.environment === 'object' ? p.environment : {})
        .map(([k, v]) => [k, typeof v === 'string' ? mask(v) : v]),
    ) as Record<string, string>,
  };
}

const TABLES = ['users', 'servers', 'preferences', 'settings'] as const;
/** Tables arrivées après le format : absentes d'une sauvegarde ancienne, jamais mal formées. */
const OPTIONAL_TABLES = ['ai_providers', 'ai_user_keys', 'instapaper_accounts'] as const;

/**
 * Réglages sans lesquels l'instance restaurée serait irrécupérable :
 * `encryption_key` déchiffre les jetons FreshRSS des serveurs restaurés, et
 * `jwt_secret` signe les sessions — sans lui, `getJwtSecret()` rend `''` et
 * plus personne ne peut se connecter. Une sauvegarde amputée de l'un des deux
 * « réussirait » à s'appliquer tout en brisant l'instance, et au redémarrage
 * suivant une clé de chiffrement neuve rendrait tous les jetons restaurés
 * illisibles. Peu probable, mais irrécupérable — le mauvais compromis.
 */
const REQUIRED_SETTINGS = ['encryption_key', 'jwt_secret'] as const;

function assertPayload(payload: unknown): asserts payload is BackupPayload {
  const p = payload as Partial<BackupPayload> | null;
  if (!p || typeof p !== 'object') throw new Error('Malformed backup payload');
  for (const t of TABLES) {
    if (!Array.isArray(p[t])) throw new Error(`Malformed backup payload: ${t}`);
  }
  for (const t of OPTIONAL_TABLES) {
    if (p[t] !== undefined && !Array.isArray(p[t])) throw new Error(`Malformed backup payload: ${t}`);
  }
  const settingsKeys = new Set((p.settings as Row[]).map((s) => s.key as string));
  for (const key of REQUIRED_SETTINGS) {
    if (!settingsKeys.has(key)) throw new Error(`Malformed backup payload: missing setting ${key}`);
  }
  // Au moins un administrateur actif. Sur une instance neuve, la restauration
  // ne demande aucun compte : une sauvegarde sans administrateur s'appliquait
  // et laissait l'instance « vierge », réglée par l'inconnu qui l'avait
  // envoyée (secret JWT, clé de chiffrement, SSO) — le propriétaire s'y
  // inscrivait ensuite comme admin. Par l'administration, elle aurait fermé
  // l'instance à tout le monde. Une clé `active` ABSENTE reçoit le DEFAULT 1
  // de la colonne ; un `null` explicite est inséré tel quel, et refusé à la
  // connexion. Contrôle refait sur la base, dans la transaction (`applyBackup`).
  if (!(p.users as Row[]).some(isActiveAdmin)) throw new BackupError('no_admin', 'Backup holds no active administrator');
}

function isActiveAdmin(u: Row): boolean {
  return u.role === 'admin' && (!('active' in u) || Number(u.active) === 1);
}

/** Colonnes réellement présentes dans `table`, selon le schéma courant. */
function tableColumns(table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return new Set(rows.map((r) => r.name));
}

/**
 * Insère un tableau de lignes en nommant les colonnes présentes dans chacune.
 *
 * Le garde de version du format d'enveloppe (`openBackup`) ne couvre pas ce
 * cas : il protège le FORMAT de l'enveloppe, qu'un simple `ALTER TABLE ADD
 * COLUMN` ne fait pas changer. Une sauvegarde produite par un FriRSS plus
 * récent — donc avec une colonne que le schéma courant ne connaît pas
 * encore — est le déclencheur réaliste, et rien d'autre ne le rattrape. Sans
 * ce contrôle, `INSERT` échouerait avec un `SQLITE_ERROR` opaque, journalisé
 * mais rendu au client sous un message générique.
 *
 * On NOMME la colonne fautive plutôt que de la filtrer en silence : un filtre
 * silencieux avaliserait la perte d'une future colonne sensible (par exemple
 * `users.totp_secret`) sans que personne ne le remarque.
 */
function insertRows(table: string, rows: Row[]): void {
  const validColumns = tableColumns(table);
  for (const row of rows) {
    const cols = Object.keys(row);
    if (cols.length === 0) continue;
    for (const c of cols) {
      if (!validColumns.has(c)) {
        throw new BackupError(
          'schema_mismatch',
          `La sauvegarde contient une colonne inconnue « ${table}.${c} » — probablement produite par une version plus récente de FriRSS. Rien n'a été modifié.`,
        );
      }
    }
    const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
    // Les valeurs sont liées telles quelles, sans conversion. Le schéma
    // déclaré et les bases anciennes divergent sur `preferences.user_id`
    // (INTEGER dans db.ts, TEXT dans une base créée avant) : convertir
    // serait juste dans un monde et faux dans l'autre. Réinsérer ce qu'on a
    // lu est le seul comportement correct des deux côtés.
    db.prepare(sql).run(...cols.map((c) => row[c] as never));
  }
}

/**
 * Remplace INTÉGRALEMENT le contenu de l'instance par celui de la sauvegarde.
 *
 * Tout se joue dans une seule transaction : si quoi que ce soit échoue, rien
 * n'a bougé et l'instance reste exactement dans son état d'avant.
 */
export function applyBackup(payload: unknown): void {
  assertPayload(payload);

  const run = db.transaction((p: BackupPayload) => {
    // Purge, enfants d'abord — les clés étrangères sont actives.
    db.prepare('DELETE FROM sessions').run();
    // Les fournisseurs IA partent aussi quand la sauvegarde n'en porte pas :
    // leurs clés admin sont chiffrées sous la clé qu'on s'apprête à remplacer.
    db.prepare('DELETE FROM ai_user_keys').run();
    db.prepare('DELETE FROM ai_providers').run();
    // Même raison : jetons chiffrés sous la clé qu'on s'apprête à remplacer.
    db.prepare('DELETE FROM instapaper_accounts').run();
    db.prepare('DELETE FROM preferences').run();
    db.prepare('DELETE FROM servers').run();
    db.prepare('DELETE FROM users').run();
    db.prepare('DELETE FROM settings').run();

    // Réinsertion, parents d'abord.
    insertRows('users', p.users);
    insertRows('servers', p.servers);
    insertRows('preferences', p.preferences);
    // Le repère des mots masqués date de la sauvegarde : gardé, tout ce qui est arrivé
    // depuis serait examiné de nouveau, et des articles remis en non lu marqués lus.
    // Vide, l'examen repart de maintenant. Vide et non absent, même si la sauvegarde
    // n'en a pas : sans la clé, chaque appareil garderait le sien, aussi vieux. Un
    // compte sans aucun réglage reste sans : son appareil doit pouvoir envoyer les siens.
    db.prepare("DELETE FROM preferences WHERE key = 'mutedUpTo'").run();
    db.prepare("INSERT INTO preferences (user_id, key, value) SELECT DISTINCT user_id, 'mutedUpTo', '{}' FROM preferences").run();
    insertRows('settings', p.settings);
    insertRows('ai_providers', p.ai_providers ?? []);
    insertRows('ai_user_keys', p.ai_user_keys ?? []);
    insertRows('instapaper_accounts', p.instapaper_accounts ?? []);
    // Sur l'état réel, pas sur sa représentation : une valeur que la base
    // convertit autrement que prévu ne doit pas laisser l'instance sans admin
    // capable de se connecter. Lever ici annule toute la transaction.
    const admins = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get() as { n: number };
    if (admins.n === 0) throw new BackupError('no_admin', 'Backup holds no active administrator');
  });

  run(payload);

  // Après le commit seulement, et les deux ensemble : c'est le même piège
  // sous deux formes — de l'état vivant hors de la transaction SQL. La clé de
  // chiffrement vient peut-être de changer et le processus garde l'ancienne
  // en mémoire ; le cache Redis (s'il est actif) indexe ses clés par
  // identifiant numérique d'utilisateur, et applyBackup réinstalle un jeu
  // d'utilisateurs différent sur ces mêmes identifiants — sans purge,
  // l'utilisateur 1 restauré verrait le cache de l'ancien utilisateur 1
  // jusqu'à expiration, et c'est ce cache que le client affiche en premier.
  resetKeyCache();
  void cachePurgeAll();
}
