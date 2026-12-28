import db from './db.js';
import { encrypt, decrypt } from './crypto.js';
import { readApiJson } from './apiBody.js';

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
    return await readApiJson(res, TIMEOUT_MS);
  } catch {
    return null;
  }
}

/** Vérifie un jeton (`GET /me`) et rend le nom du compte, pour l'affichage. */
export async function verifyToken(token: string): Promise<{ username: string | null }> {
  const me = await call(token, 'GET', '/me') as { username?: unknown } | null;
  return { username: typeof me?.username === 'string' ? me.username : null };
}

/**
 * Marqueurs de suivi publicitaire ou de campagne, en plus de tout `utm_*`.
 * Volontairement court : un paramètre qui sert à la page (`id`, `p`, `ref`…)
 * ne doit jamais partir, sinon l'adresse enregistrée ne mène plus à l'article.
 */
const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'twclid', 'ttclid', 'igshid',
  'mc_cid', 'mc_eid', '_hsenc', '_hsmi', 'mkt_tok', 'oly_anon_id', 'oly_enc_id', 'vero_id', 'vero_conv',
]);

function isTrackingParam(pair: string): boolean {
  const key = pair.split('=', 1)[0].replace(/\+/g, ' ');
  let name: string;
  try { name = decodeURIComponent(key); } catch { name = key; }
  name = name.toLowerCase();
  return name.startsWith('utm_') || TRACKING_PARAMS.has(name);
}

/**
 * Retire les marqueurs de suivi d'une adresse avant de l'envoyer à Instapaper :
 * le site d'origine ne doit pas apprendre que le lecteur vient d'un flux RSS.
 * Le reste de l'adresse est gardé octet pour octet (pas de réencodage par
 * `URLSearchParams`), et une adresse sans marqueur revient telle quelle.
 */
export function stripTracking(raw: string): string {
  const hashAt = raw.indexOf('#');
  const qAt = raw.indexOf('?');
  if (qAt < 0 || (hashAt >= 0 && qAt > hashAt)) return raw;
  const end = hashAt < 0 ? raw.length : hashAt;
  const pairs = raw.slice(qAt + 1, end).split('&');
  const kept = pairs.filter((p) => !isTrackingParam(p));
  if (kept.length === pairs.length) return raw;
  const query = kept.filter(Boolean).join('&');
  return raw.slice(0, qAt) + (query ? `?${query}` : '') + raw.slice(end);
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
