import { describe, it, expect, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import { spawnSync } from 'child_process';
import { PassThrough, Writable } from 'stream';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { defaultAccount, resetPassword } from './lib/resetPassword.js';

// Valeurs de test, propres à une base jetable créée ici.
const NEW_PASSWORD = 'jetable-4821';
const Q1 = 'New password: ';
const Q2 = 'Confirm the password: ';
const SCRIPT = path.join(__dirname, 'reset-password.js');

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function makeDb() {
  const dir = mkdtempSync(path.join(tmpdir(), 'frirss-reset-'));
  dirs.push(dir);
  const db = new Database(path.join(dir, 'frirss.db'));
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, password_hash TEXT, auth_provider TEXT, active INTEGER);
    CREATE TABLE sessions (id INTEGER PRIMARY KEY, user_id INTEGER);
    INSERT INTO users VALUES (1, 'alice', 'ancien', 'local', 1);
    INSERT INTO sessions VALUES (1, 1);`);
  return { db, dir };
}

const stored = (db: Database.Database) =>
  (db.prepare('SELECT password_hash AS h FROM users WHERE id = 1').get() as { h: string }).h;
const sessions = (db: Database.Database) =>
  (db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n;

/** Un terminal simulé : chaque élément de `chunks` arrive d'un bloc, après la question suivante. */
async function typeAt(chunks: string[], db = makeDb().db) {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
  let screen = '';
  let errors = '';
  let sent = 0;
  const send = () => { if (sent < chunks.length) { const c = chunks[sent++]; setImmediate(() => input.write(c)); } };
  const output = new Writable({ write(chunk, _e, cb) { screen += chunk.toString(); cb(); } });
  const errorOutput = new Writable({ write(chunk, _e, cb) { errors += chunk.toString(); cb(); } });
  send();
  const timer = setInterval(send, 20);
  try {
    const code = await resetPassword({ db, username: 'alice', input, output, errorOutput });
    return { code, db, screen, errors, input };
  } finally {
    clearInterval(timer);
  }
}

async function expectStored(run: Awaited<ReturnType<typeof typeAt>>, password: string) {
  expect(run.errors).toBe('');
  expect(run.code).toBe(0);
  expect(await bcrypt.compare(password, stored(run.db))).toBe(true);
  expect(sessions(run.db)).toBe(0);
}

function expectUntouched(run: Awaited<ReturnType<typeof typeAt>>) {
  expect(run.code).not.toBe(0);
  expect(stored(run.db)).toBe('ancien');
  expect(sessions(run.db)).toBe(1);
}

describe('reset-password — saisie au terminal', () => {
  it('un mot de passe collé avec son retour à la ligne ne reste pas en clair', async () => {
    const run = await typeAt([`${NEW_PASSWORD}\r`, `${NEW_PASSWORD}\r`]);
    expect(run.screen).not.toContain(NEW_PASSWORD);
    expect(run.screen).toContain(`${Q1}${'*'.repeat(NEW_PASSWORD.length)}\n`);
    expect(run.screen).toContain(`${Q2}${'*'.repeat(NEW_PASSWORD.length)}\n`);
    await expectStored(run, NEW_PASSWORD);
  });

  it('les deux lignes collées d’un seul bloc sont lues toutes les deux', async () => {
    const run = await typeAt([`${NEW_PASSWORD}\r${NEW_PASSWORD}\r`]);
    expect(run.screen).not.toContain(NEW_PASSWORD);
    await expectStored(run, NEW_PASSWORD);
  });

  it('collé sans retour puis Entrée : masqué et enregistré', async () => {
    const run = await typeAt([NEW_PASSWORD, '\r', NEW_PASSWORD, '\r']);
    expect(run.screen).not.toContain(NEW_PASSWORD);
    await expectStored(run, NEW_PASSWORD);
  });

  it('frappé touche par touche, avec une correction', async () => {
    const keys = [...'abcdefx', '\x7f', 'g', '\r'];
    const run = await typeAt([...keys, ...keys]);
    await expectStored(run, 'abcdefg');
  });

  it('un retour Windows (CR LF) ne fait ni partie du mot de passe ni une confirmation vide', async () => {
    const run = await typeAt([`${NEW_PASSWORD}\r\n`, `${NEW_PASSWORD}\r\n`]);
    await expectStored(run, NEW_PASSWORD);
  });

  it('un simple LF termine la ligne', async () => {
    const run = await typeAt([`${NEW_PASSWORD}\n`, `${NEW_PASSWORD}\n`]);
    await expectStored(run, NEW_PASSWORD);
  });

  it('les espaces de début et de fin font partie du mot de passe, comme à la connexion', async () => {
    const spaced = '  deux  espaces  ';
    const run = await typeAt([`${spaced}\r`, `${spaced}\r`]);
    await expectStored(run, spaced);
    expect(await bcrypt.compare(spaced.trim(), stored(run.db))).toBe(false);
  });

  it('un mot de passe Unicode est enregistré tel quel', async () => {
    const unicode = 'été-çà-日本-🔑';
    const run = await typeAt([`${unicode}\r`, `${unicode}\r`]);
    expect(run.screen).not.toContain('日本');
    await expectStored(run, unicode);
  });

  it('une saisie vide ou trop courte ne change rien', async () => {
    for (const first of ['\r', 'abc\r']) {
      const run = await typeAt([first]);
      expectUntouched(run);
      expect(run.errors).toContain('at least 6 characters');
    }
  });

  it('deux saisies différentes ne changent rien', async () => {
    const run = await typeAt([`${NEW_PASSWORD}\r`, 'autre-chose\r']);
    expectUntouched(run);
    expect(run.errors).toContain('do not match');
  });

  it('la flèche haut à la confirmation ne rappelle pas la première saisie', async () => {
    const run = await typeAt([`${NEW_PASSWORD}\r`, '\x1b[A', '\r']);
    expectUntouched(run);
  });

  it('Ctrl+C annule avec un code d’erreur, sans rien changer', async () => {
    const run = await typeAt([`${NEW_PASSWORD}\r`, '\x03']);
    expectUntouched(run);
    expect(run.code).toBe(130);
    expect(run.errors).toContain('nothing was changed');
  }, 2000);

  it('Ctrl+D sur une ligne vide annule de la même façon', async () => {
    const run = await typeAt(['\x04']);
    expectUntouched(run);
    expect(run.errors).toContain('nothing was changed');
  }, 2000);
});

describe('reset-password — écriture', () => {
  it('sessions impossibles à fermer : le mot de passe n’est pas changé non plus', async () => {
    const { db } = makeDb();
    db.exec("CREATE TRIGGER refus BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'refus'); END");
    await expect(typeAt([`${NEW_PASSWORD}\r${NEW_PASSWORD}\r`], db)).rejects.toThrow('refus');
    expect(stored(db)).toBe('ancien');
    expect(sessions(db)).toBe(1);
  });

  it('un compte remplacé pendant la saisie n’est pas touché', async () => {
    const { db } = makeDb();
    const run = typeAt([`${NEW_PASSWORD}\r${NEW_PASSWORD}\r`], db);
    db.exec("UPDATE users SET username = 'bob' WHERE id = 1");
    expectUntouched(await run);
  });
});

/*
 * Le script promettait « You can sign in now » à un compte désactivé, que la
 * connexion refuse ensuite.
 */
describe('reset-password — compte désactivé', () => {
  const both = [`${NEW_PASSWORD}\r${NEW_PASSWORD}\r`];

  it('compte actif : il peut se connecter', async () => {
    const run = await typeAt(both);
    expect(run.screen).toContain('You can sign in now.');
    expect(run.screen).not.toContain('disabled');
  });

  // `NULL` : refusé à la connexion, comme 0.
  it.each(['0', 'NULL'])('active = %s : le mot de passe est changé, le compte reste désactivé, et c’est dit', async (active) => {
    const { db } = makeDb();
    db.exec(`UPDATE users SET active = ${active}`);
    const run = await typeAt(both, db);
    await expectStored(run, NEW_PASSWORD);
    expect(run.screen).not.toContain('You can sign in now');
    expect(run.screen).toContain('This account is disabled');
    expect(db.prepare('SELECT active FROM users').pluck().get()).toBe(active === '0' ? 0 : null);
  });

  it('désactivé pendant la saisie : dit aussi', async () => {
    const { db } = makeDb();
    const run = typeAt(both, db);
    db.exec('UPDATE users SET active = 0');
    expect((await run).screen).toContain('This account is disabled');
  });
});

describe('reset-password — sans terminal', () => {
  const inputs: [string, string | undefined][] = [
    ['rien sur l’entrée', undefined],
    ['une ligne avec retour', `${NEW_PASSWORD}\n`],
    ['une ligne sans retour', NEW_PASSWORD],
    ['deux lignes CR LF', `${NEW_PASSWORD}\r\n${NEW_PASSWORD}\r\n`],
  ];

  it.each(inputs)('%s : code d’erreur, explication, rien de changé', (_name, stdin) => {
    const { db, dir } = makeDb();
    const res = spawnSync(process.execPath, [SCRIPT, 'alice'], {
      env: { ...process.env, FRIRSS_DATA_DIR: dir },
      input: stdin ?? '',
      encoding: 'utf8',
      timeout: 15000,
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('docker exec -it');
    expect(res.stderr + res.stdout).not.toContain(NEW_PASSWORD);
    expect(stored(db)).toBe('ancien');
    expect(sessions(db)).toBe(1);
  });
});

// Le script s'adresse à qui installe FriRSS, pas à qui l'écrit : il parlait
// français à tout le monde.
describe('reset-password — messages en anglais', () => {
  it('une réinitialisation réussie', async () => {
    const run = await typeAt([`${NEW_PASSWORD}\r${NEW_PASSWORD}\r`]);
    expect(run.screen).toContain('Resetting the password of: alice');
    expect(run.screen).toContain('Password updated for "alice"');
  });

  it('un compte inconnu, une base absente : une phrase, pas une trace d’exécution', () => {
    const { db, dir } = makeDb();
    db.close();
    const at = (data: string, name: string) => spawnSync(process.execPath, [SCRIPT, name], {
      env: { ...process.env, FRIRSS_DATA_DIR: data }, input: '', encoding: 'utf8', timeout: 15000,
    });
    expect(at(dir, 'alice').stderr).toContain('needs a terminal');
    const missing = at(path.join(dir, 'absent'), 'alice');
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/^Error: .+\n$/);
  });
});

/*
 * Sans nom, le script promet le premier administrateur ; il prenait le premier
 * compte local, administrateur ou non.
 */
describe('reset-password — sans nom de compte', () => {
  function withUsers(rows: [string, string, number, string][]) {
    const dir = mkdtempSync(path.join(tmpdir(), 'frirss-reset-'));
    dirs.push(dir);
    const db = new Database(path.join(dir, 'frirss.db'));
    db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, password_hash TEXT, role TEXT, active INTEGER, auth_provider TEXT)');
    const add = db.prepare('INSERT INTO users (username, role, active, auth_provider) VALUES (?, ?, ?, ?)');
    for (const row of rows) add.run(...row);
    return { db, dir };
  }

  it('prend le premier administrateur local actif', () => {
    const { db } = withUsers([
      ['lecteur', 'user', 1, 'local'], ['parti', 'admin', 0, 'local'], ['sso', 'admin', 1, 'oidc'], ['chef', 'admin', 1, 'local'],
    ]);
    expect(defaultAccount(db)).toEqual({ username: 'chef' });
  });

  it('aucun administrateur local actif : ne choisit personne, liste les comptes locaux', () => {
    const { dir } = withUsers([['lecteur', 'user', 1, 'local'], ['parti', 'admin', 0, 'local'], ['sso', 'admin', 1, 'oidc']]);
    const res = spawnSync(process.execPath, [SCRIPT], { env: { ...process.env, FRIRSS_DATA_DIR: dir }, input: '', encoding: 'utf8', timeout: 15000 });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('lecteur');
    expect(res.stderr).toContain('parti');
    expect(res.stderr).not.toContain('sso');
    expect(res.stderr).toContain('reset-password.js <username>');
  });
});
