#!/usr/bin/env node
/**
 * Sauvegarde cohérente de la base SQLite FriRSS.
 *
 * Utilise l'API .backup() de SQLite (snapshot atomique, sûr même en WAL et
 * pendant que le serveur tourne) — contrairement à une simple copie du fichier.
 *
 * Usage :
 *   node scripts/backup-db.js [dossier_destination]
 *   (défaut : `backups` dans le dossier de données, FRIRSS_DATA_DIR : dans un
 *   conteneur, tout ce qui est en dehors disparaît avec lui).
 *
 * Le fichier produit est horodaté (UTC) : frirss-YYYYMMDD-HHMMSS.db. Les
 * anciens ne sont jamais supprimés.
 *
 * Messages en anglais : ils s'adressent à qui installe FriRSS.
 */
import Database from 'better-sqlite3';
import path from 'path';
import { chownSync, existsSync, mkdirSync, statSync } from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.FRIRSS_DATA_DIR || path.join(__dirname, '..', 'data');
const srcPath = path.join(DATA_DIR, 'frirss.db');
const destDir = process.argv[2] || path.join(DATA_DIR, 'backups');

/**
 * `docker exec` entre en root, alors que le dossier de données est au compte
 * PUID:PGID : la copie, et le dossier s'il vient d'être créé, reviennent au
 * propriétaire de la base. Un montage qui le refuse n'annule pas la sauvegarde.
 */
function giveBack(paths) {
  if (process.getuid?.() !== 0) return;
  const { uid, gid } = statSync(srcPath);
  for (const p of paths) {
    try { chownSync(p, uid, gid); } catch { /* la copie est faite, c'est l'essentiel */ }
  }
}

try {
  // La base d'abord : un dossier de données mal indiqué ne doit rien créer.
  const db = new Database(srcPath, { fileMustExist: true, readonly: true });
  const newDir = !existsSync(destDir);
  mkdirSync(destDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[-:T]/g, '');
  const destPath = path.join(destDir, `frirss-${stamp.slice(0, 8)}-${stamp.slice(8, 14)}.db`);
  await db.backup(destPath);
  db.close();
  giveBack(newDir ? [destDir, destPath] : [destPath]);
  console.log(`Backup created: ${destPath}`);
} catch (err) {
  console.error(`Backup failed: ${err.message}`);
  process.exitCode = 1;
}
