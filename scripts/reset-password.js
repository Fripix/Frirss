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
 * Messages en anglais : ils s'adressent à qui installe FriRSS.
 *
 * Usage :  node scripts/reset-password.js [username]
 *          (username par défaut : premier administrateur local actif)
 */
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { defaultAccount, resetPassword } from './lib/resetPassword.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.FRIRSS_DATA_DIR || path.join(__dirname, '..', 'data');
const dbPath = path.join(DATA_DIR, 'frirss.db');

async function main() {
  const db = new Database(dbPath, { fileMustExist: true });

  let username = process.argv[2];
  if (!username) {
    const found = defaultAccount(db);
    if (found.error) {
      console.error(found.error);
      process.exit(1);
    }
    username = found.username;
  }

  process.exit(await resetPassword({
    db, username, input: process.stdin, output: process.stdout, errorOutput: process.stderr,
  }));
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
