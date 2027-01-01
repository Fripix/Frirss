import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/*
 * REG-008 (1.4.1) : `scripts/` n'était pas copié dans l'image, et les scripts
 * de sauvegarde et de mot de passe échouaient en MODULE_NOT_FOUND, le jour où
 * on en avait besoin. Ici, `/app` est reconstitué avec les seuls fichiers que
 * le Dockerfile copie depuis le dépôt, puis les scripts y sont lancés.
 */
const root = process.cwd();
let app = '';
let data = '';

beforeAll(() => {
  app = mkdtempSync(path.join(tmpdir(), 'frirss-image-'));
  data = path.join(app, 'data');
  mkdirSync(data);
  const finalStage = readFileSync(path.join(root, 'Dockerfile'), 'utf8').split(/^FROM /m).at(-1)!;
  for (const [, args] of finalStage.matchAll(/^COPY (?!--from)(.+)$/gm)) {
    const parts = args.trim().split(/\s+/);
    const dest = parts.pop()!;
    if (path.isAbsolute(dest)) continue; // nginx et le script de démarrage, hors de /app
    for (const from of parts) {
      const to = path.join(app, dest, dest.endsWith('/') ? path.basename(from) : '');
      cpSync(path.join(root, from), to, { recursive: true });
    }
  }
  symlinkSync(path.join(root, 'node_modules'), path.join(app, 'node_modules'));
  const db = new Database(path.join(data, 'frirss.db'));
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, password_hash TEXT, auth_provider TEXT);
    INSERT INTO users VALUES (1, 'alice', 'ancien', 'local');`);
  db.close();
});
afterAll(() => rmSync(app, { recursive: true, force: true }));

const run = (...args: string[]) => spawnSync(process.execPath, args, {
  cwd: app, env: { ...process.env, FRIRSS_DATA_DIR: data }, input: '', encoding: 'utf8', timeout: 30_000,
});

describe('les scripts de secours, tels que l’image les contient', () => {
  it('la sauvegarde se fait', () => {
    const res = run('scripts/backup-db.js', path.join(app, 'sauvegardes'));
    expect(res.stderr).toBe('');
    expect(res.status).toBe(0);
    const [file] = readdirSync(path.join(app, 'sauvegardes'));
    const copy = new Database(path.join(app, 'sauvegardes', file), { readonly: true });
    expect(copy.prepare('SELECT username FROM users').all()).toEqual([{ username: 'alice' }]);
    copy.close();
  });

  // `./backups` tombait dans /app, qui disparaît avec le conteneur : les
  // sauvegardes étaient perdues à la mise à jour qu'elles devaient couvrir.
  it('sans destination, la copie va dans le dossier de données', () => {
    const res = run('scripts/backup-db.js');
    expect(res.stderr).toBe('');
    expect(res.status).toBe(0);
    expect(existsSync(path.join(app, 'backups'))).toBe(false);
    const [file] = readdirSync(path.join(data, 'backups'));
    expect(file).toMatch(/^frirss-\d{8}-\d{6}\.db$/);
    expect(res.stdout).toBe(`Backup created: ${path.join(data, 'backups', file)}\n`);
  });

  // `docker exec` entre en root : la copie et son dossier appartenaient à
  // root, dans un dossier de données qui est à PUID:PGID.
  it('lancée en root, la copie revient au propriétaire de la base', () => {
    const preload = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
      process.getuid = () => 0;
      fs.chownSync = (p, uid, gid) => console.log('chown', p, uid, gid);
      syncBuiltinESMExports();`;
    const { uid, gid } = statSync(path.join(data, 'frirss.db'));
    const dest = path.join(app, 'en-root');
    const res = run('--import', `data:text/javascript,${encodeURIComponent(preload)}`, 'scripts/backup-db.js', dest);
    expect(res.stderr).toBe('');
    const [file] = readdirSync(dest);
    expect(res.stdout).toContain(`chown ${dest} ${uid} ${gid}\n`);
    expect(res.stdout).toContain(`chown ${path.join(dest, file)} ${uid} ${gid}\n`);
    // Un dossier qui existait déjà garde son propriétaire.
    const again = run('--import', `data:text/javascript,${encodeURIComponent(preload)}`, 'scripts/backup-db.js', dest);
    expect(again.stdout).not.toContain(`chown ${dest} `);
  });

  it('base introuvable : une phrase en anglais, un code d’erreur, et aucun dossier créé', () => {
    const absent = path.join(app, 'absent');
    const res = spawnSync(process.execPath, ['scripts/backup-db.js'], {
      cwd: app, env: { ...process.env, FRIRSS_DATA_DIR: absent }, encoding: 'utf8', timeout: 30_000,
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/^Backup failed: .+\n$/);
    expect(existsSync(absent)).toBe(false);
  });

  it('la réinitialisation du mot de passe démarre, et demande un terminal', () => {
    const res = run('scripts/reset-password.js', 'alice');
    expect(res.stderr).not.toMatch(/MODULE_NOT_FOUND|Cannot find/);
    expect(res.stderr).toContain('docker exec -it');
    expect(res.status).toBe(1);
  });

  it('.dockerignore ne retire pas ce dossier de la construction', () => {
    expect(existsSync(path.join(app, 'scripts', 'lib'))).toBe(true);
    const ignored = readFileSync(path.join(root, '.dockerignore'), 'utf8').split('\n').map((l) => l.trim());
    for (const line of ignored) expect(line).not.toMatch(/^\/?(\*\*?\/)?(scripts|lib|\*\.js|\*)(\/|$)/);
  });
});
