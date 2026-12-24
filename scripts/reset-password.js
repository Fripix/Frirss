#!/usr/bin/env node
/**
 * Réinitialise le mot de passe d'un utilisateur local FriRSS.
 *
 * Le mot de passe est saisi au clavier (entrée masquée), haché en bcrypt
 * (mêmes 12 rounds que le backend), puis écrit dans data/frirss.db.
 * Il n'est jamais passé en argument de ligne de commande ni journalisé.
 * Sans terminal (entrée redirigée, `docker exec` sans `-it`), le script
 * s'arrête en erreur sans rien changer.
 *
 * Usage :  node scripts/reset-password.js [username]
 *          (username par défaut : premier admin local)
 */
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { resetPassword } from './lib/resetPassword.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.FRIRSS_DATA_DIR || path.join(__dirname, '..', 'data');
const dbPath = path.join(DATA_DIR, 'frirss.db');

async function main() {
  const db = new Database(dbPath, { fileMustExist: true });

  let username = process.argv[2];
  if (!username) {
    const row = db
      .prepare(`SELECT username FROM users WHERE auth_provider = 'local' ORDER BY id LIMIT 1`)
      .get();
    username = row?.username;
  }
  if (!username) {
    console.error('Aucun utilisateur local trouvé.');
    process.exit(1);
  }

  process.exit(await resetPassword({
    db, username, input: process.stdin, output: process.stdout, errorOutput: process.stderr,
  }));
}

main().catch((err) => {
  console.error('Erreur :', err.message);
  process.exit(1);
});
