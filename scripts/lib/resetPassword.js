/**
 * Saisie masquée et écriture du nouveau mot de passe, pour
 * `scripts/reset-password.js`. La saisie n'est acceptée que depuis un terminal.
 *
 * Seule la fin de ligne est retirée : les espaces comptent, comme à la connexion.
 */
import bcrypt from 'bcryptjs';
import readline from 'readline';
import { Writable } from 'stream';

const SALT_ROUNDS = 12; // comme le backend

/**
 * Lecteur de saisies masquées (`*`). Une seule interface pour toutes les
 * questions, dont l'écho va dans le vide : rien de ce qui est tapé ou collé
 * n'atteint l'écran, et une ligne arrivée avant sa question n'est pas perdue.
 * `ask` rend `null` si la saisie est abandonnée (Ctrl+C, Ctrl+D).
 */
function secretReader(input, output) {
  const sink = new Writable({ write: (_chunk, _encoding, done) => done() });
  // `historySize: 0` : la flèche haut ne rappelle pas la saisie précédente.
  const rl = readline.createInterface({ input, output: sink, terminal: true, historySize: 0 });
  const lines = [];
  let pending = null; // { question, resolve }
  let aborted = false;

  const draw = (length) => {
    readline.clearLine(output, 0);
    readline.cursorTo(output, 0);
    output.write(pending.question + '*'.repeat(length));
  };
  const answer = () => {
    if (!pending || (!aborted && lines.length === 0)) return;
    const line = aborted ? null : lines.shift();
    draw(line?.length ?? 0);
    output.write('\n');
    const { resolve } = pending;
    pending = null;
    resolve(line);
  };
  const abort = () => {
    aborted = true;
    answer();
  };
  const onKeypress = () => {
    if (pending) draw(rl.line.length);
  };

  input.on('keypress', onKeypress);
  rl.on('line', (line) => {
    lines.push(line);
    answer();
  });
  rl.on('SIGINT', abort);
  rl.on('close', abort);

  return {
    ask: (question) => new Promise((resolve) => {
      pending = { question, resolve };
      draw(aborted ? 0 : rl.line.length);
      answer();
    }),
    close: () => {
      input.removeListener('keypress', onKeypress);
      rl.close();
    },
  };
}

/** Le nouveau mot de passe saisi deux fois, ou `{ error, code }`. */
async function askNewPassword(input, output) {
  const reader = secretReader(input, output);
  const cancelled = { error: 'Annulé : rien n’a été changé.', code: 130 };
  try {
    const first = await reader.ask('Nouveau mot de passe : ');
    if (first === null) return cancelled;
    if (first.length < 6) return { error: 'Le mot de passe doit faire au moins 6 caractères.', code: 1 };
    const second = await reader.ask('Confirmer le mot de passe : ');
    if (second === null) return cancelled;
    if (first !== second) return { error: 'Les mots de passe ne correspondent pas.', code: 1 };
    return { password: first };
  } finally {
    reader.close();
  }
}

/**
 * Le compte à prendre quand aucun nom n'est donné : le premier administrateur
 * local actif. Sans lui, `error` liste les comptes locaux, au choix.
 */
export function defaultAccount(db) {
  const admin = db
    .prepare(`SELECT username FROM users WHERE auth_provider = 'local' AND role = 'admin' AND active = 1 ORDER BY id LIMIT 1`)
    .get();
  if (admin) return { username: admin.username };
  const local = db.prepare(`SELECT username, role, active FROM users WHERE auth_provider = 'local' ORDER BY id`).all();
  if (!local.length) return { error: 'Aucun utilisateur local trouvé.' };
  const lines = local.map((u) => `  - ${u.username}${u.role === 'admin' ? ' (administrateur)' : ''}${u.active ? '' : ' (désactivé)'}`);
  return {
    error: 'Aucun administrateur local actif : rien n’a été changé.\n' +
      `Comptes locaux :\n${lines.join('\n')}\n` +
      'Indique lequel : node scripts/reset-password.js <nom>',
  };
}

/**
 * Change le mot de passe du compte local `username` et ferme ses sessions.
 * Rend le code de sortie ; tout code non nul signifie que rien n'a été écrit.
 */
export async function resetPassword({ db, username, input, output, errorOutput }) {
  const fail = (message, code = 1) => {
    errorOutput.write(`${message}\n`);
    return code;
  };
  if (!input.isTTY) {
    return fail(
      'La saisie du mot de passe demande un terminal : rien n’a été changé.\n' +
      'Dans un conteneur : docker exec -it <conteneur> node scripts/reset-password.js',
    );
  }
  const user = db
    .prepare(`SELECT id, username FROM users WHERE username = ? AND auth_provider = 'local'`)
    .get(username);
  if (!user) return fail(`Utilisateur local introuvable : ${username}`);

  output.write(`Réinitialisation du mot de passe pour : ${user.username}\n\n`);

  const { password, error, code } = await askNewPassword(input, output);
  if (error) return fail(error, code);

  const hash = await bcrypt.hash(password, SALT_ROUNDS);
  // Ensemble ou pas du tout : le serveur tourne à côté, et un échec entre les
  // deux laissait les anciennes sessions ouvertes sous le nouveau mot de passe.
  const changed = db.transaction(() => {
    const { changes } = db.prepare('UPDATE users SET password_hash = ? WHERE id = ? AND username = ?')
      .run(hash, user.id, user.username);
    if (changes) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    return changes > 0;
  }).immediate();
  if (!changed) return fail(`Utilisateur local introuvable : ${username}`);

  output.write(`\n✅ Mot de passe mis à jour pour « ${user.username} ». Tu peux te connecter.\n`);
  return 0;
}
