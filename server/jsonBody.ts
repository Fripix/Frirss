import type { IncomingMessage, ServerResponse } from 'node:http';
import { jsonTooDeep } from './jsonDepth.js';

/** `type` de l'erreur rendue par `rejectTooDeep`, traduite en 400 par `index.ts`. */
export const JSON_TOO_DEEP = 'entity.too.deep';

/**
 * `verify` d'`express.json()` : refuse un corps trop imbriqué AVANT l'analyse.
 * Sous Node 26, un corps imbriqué sur des millions de niveaux s'analyse puis
 * se réécrit (`JSON.stringify` des préférences, d'une sauvegarde) en
 * secondes, pendant lesquelles le serveur ne répond à personne (`jsonDepth.ts`).
 * body-parser garde le `type` de l'erreur levée ici.
 *
 * `jsonTooDeep` lit de l'UTF-8, alors que body-parser décode tout charset
 * `utf-*` : en `utf-7`, le corps passait la garde. Le client de FriRSS n'envoie
 * que de l'UTF-8, le reste est refusé (`encoding` arrive en minuscules, `utf-8`
 * quand l'en-tête n'en dit rien).
 */
export function rejectTooDeep(_req: IncomingMessage, _res: ServerResponse, buf: Buffer, encoding: string): void {
  if (encoding !== 'utf-8') {
    throw Object.assign(new Error('unsupported charset'), { type: 'charset.unsupported', status: 415 });
  }
  if (jsonTooDeep(buf)) {
    throw Object.assign(new Error('JSON nested too deeply'), { type: JSON_TOO_DEEP, status: 400 });
  }
}
