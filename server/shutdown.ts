import net from 'node:net';
import type { Server } from 'node:http';

/** Docker tue le conteneur dix secondes après son signal : on s'arrête bien avant. */
const GRACE_MS = 5_000;
/** Le conteneur s'arrête avec Node : le temps que nginx rende la dernière réponse. */
const LAST_ANSWER_MS = 250;

/**
 * Arrêt propre sur SIGTERM (`docker stop`) et SIGINT (Ctrl+C). Node est le
 * PID 1 du conteneur, pour qui un signal sans gestionnaire ne fait RIEN :
 * chaque arrêt attendait dix secondes, puis tuait le serveur sans fermer la
 * base, requêtes en cours comprises.
 *
 * Plus aucune connexion n'est acceptée, les requêtes en cours ont `GRACE_MS`
 * pour finir, puis `cleanup` (synchrone à la fin : la base) et la sortie. Un
 * second signal sort tout de suite.
 *
 * À appeler avant que le serveur reçoive des requêtes : il les compte. Une
 * connexion gardée ouverte sans requête ne compte pas, et part avec le
 * processus.
 */
export function stopOnSignal(server: Server, cleanup: () => Promise<void>): void {
  let active = 0;
  let stopping = false;
  let finished = false;

  const finish = async () => {
    if (finished) return;
    finished = true;
    let code = 0;
    try { await cleanup(); } catch (e) {
      console.error('[shutdown] cleanup failed:', (e as Error).message);
      code = 1;
    }
    process.exit(code);
  };

  server.on('request', (_req, res) => {
    active++;
    // `close`, pas `finish` : il suit aussi un client parti sans sa réponse.
    res.once('close', () => {
      active--;
      if (stopping && active === 0) setTimeout(finish, LAST_ANSWER_MS);
    });
  });

  const stop = (signal: NodeJS.Signals) => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log(`FriRSS stopping (${signal})`);
    // Celui de `net`, pas de `http` : ce dernier coupe aussi les connexions
    // dont la réponse est écrite mais pas encore partie, et un lecteur lent la
    // recevait tronquée.
    net.Server.prototype.close.call(server);
    if (active === 0) return void finish();
    setTimeout(() => {
      console.warn(`[shutdown] ${active} request(s) still running after ${GRACE_MS / 1000} s, cut off`);
      void finish();
    }, GRACE_MS);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
