import db from './db.js';
import { encrypt, decrypt } from './crypto.js';

/*
 * « Enregistrer sur Instapaper » : le serveur parle à l'API v2 d'Instapaper
 * avec le jeton personnel du compte.
 *
 * Tout passe par le serveur, jamais par le navigateur : la page ne charge rien
 * d'Instapaper (leur site embarque Google Tag Manager et Sentry), et la CSP de
 * FriRSS (`connect-src 'self'`) l'interdirait de toute façon. Instapaper ne
 * reçoit que l'adresse et le titre de l'article enregistré, et l'IP du serveur.
 *
 * Le jeton, pas le mot de passe : les conditions de l'API interdisent de
 * stocker le mot de passe d'un utilisateur, et un jeton se révoque depuis
 * instapaper.com sans toucher au compte. Le jeton se génère sur une
 * application « Owner Only » que chacun crée pour son propre compte : aucun
 * identifiant d'application FriRSS n'est publié dans le dépôt.
 */

/** Hôte FIXE : aucune valeur venue du client ne choisit où part la requête. */
export const INSTAPAPER_API = 'https://www.instapaper.com/api/2';

/** Au-delà, l'appel est abandonné : le bouton ne doit pas tourner sans fin. */
const TIMEOUT_MS = 10_000;

export type InstapaperErrorCode = 'token_invalid' | 'rate_limited' | 'rejected' | 'forbidden' | 'unreachable';

export class InstapaperError extends Error {
  constructor(public code: InstapaperErrorCode) {
    super(code);
  }
}

/** Statut HTTP d'Instapaper → code rendu au client. */
export function codeForStatus(status: number): InstapaperErrorCode {
  if (status === 401) return 'token_invalid';
  if (status === 429) return 'rate_limited';
  if (status === 400) return 'rejected';
  if (status === 403) return 'forbidden';
  return 'unreachable';
}

async function call(token: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${INSTAPAPER_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Aucune redirection suivie : une réponse 3xx ne doit pas emmener le
      // jeton (en-tête Authorization) vers un autre hôte.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // Réseau, DNS, délai dépassé, redirection refusée : jamais le jeton dans
    // le journal, seulement le fait.
    throw new InstapaperError('unreachable');
  }
  if (!res.ok) throw new InstapaperError(codeForStatus(res.status));
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/** Vérifie un jeton (`GET /me`) et rend le nom du compte, pour l'affichage. */
export async function verifyToken(token: string): Promise<{ username: string | null }> {
  const me = await call(token, 'GET', '/me') as { username?: unknown } | null;
  return { username: typeof me?.username === 'string' ? me.username : null };
}

/** Enregistre un article. Une adresse déjà présente remonte en tête, sans doublon. */
export async function saveBookmark(token: string, url: string, title: string): Promise<void> {
  // Le titre est envoyé dès qu'on l'a : sans lui, Instapaper va chercher la
  // page pour le deviner, ce qui ralentit la réponse.
  await call(token, 'POST', '/bookmarks', title ? { url, title } : { url });
}

// ── Stockage ────────────────────────────────────────────────────────

export function instapaperAccount(userId: number): { token: string; username: string | null } | null {
  const r = db.prepare('SELECT token, username FROM instapaper_accounts WHERE user_id = ?')
    .get(userId) as { token: string; username: string | null } | undefined;
  if (!r) return null;
  const token = decrypt(r.token);
  // Illisible (clé changée, valeur abîmée) : comme absent, l'utilisateur reconnecte.
  return token ? { token, username: r.username } : null;
}

export function setInstapaperAccount(userId: number, token: string, username: string | null): void {
  db.prepare('INSERT OR REPLACE INTO instapaper_accounts (user_id, token, username) VALUES (?, ?, ?)')
    .run(userId, encrypt(token), username);
}

export function deleteInstapaperAccount(userId: number): void {
  db.prepare('DELETE FROM instapaper_accounts WHERE user_id = ?').run(userId);
}
