// server/routes/instapaper.ts
import { Router, type Response } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { proxyRateLimiter } from './proxy.js';
import {
  InstapaperError, verifyToken, saveBookmark, stripTracking, instapaperAccount, setInstapaperAccount, deleteInstapaperAccount,
} from '../instapaper.js';

const router = Router();
router.use(requireAuth);
// Même seau que /api/proxy, /api/extract et /api/ai : un appel à Instapaper est
// une sortie du backend, et ce plafond borne ce qu'un compte peut en émettre.
// Seulement sur les deux routes qui sortent (PUT, POST /save) : lire l'état ou
// « Déconnecter » ne joint pas Instapaper, et un compte qui a épuisé le seau
// par sa lecture ordinaire doit pouvoir se déconnecter.
const limited = proxyRateLimiter ? [proxyRateLimiter] : [];

/** Un jeton d'Instapaper fait quelques dizaines de caractères ; la borne laisse de la marge. */
export const MAX_TOKEN_CHARS = 1024;
/** Une adresse d'article plus longue n'existe pas en pratique (limites des navigateurs). */
export const MAX_URL_CHARS = 2048;
export const MAX_TITLE_CHARS = 500;

/** Seules les adresses web s'enregistrent : `javascript:`, `data:`, `file:` sont refusées. */
export function isWebUrl(v: unknown): v is string {
  if (typeof v !== 'string' || !v || v.length > MAX_URL_CHARS) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Statut rendu pour chaque refus d'Instapaper. Jamais 401 : l'intercepteur du
 * client lit un 401 comme « session FriRSS expirée » et déconnecterait
 * l'utilisateur pour un jeton Instapaper refusé.
 */
function sendError(res: Response, err: unknown) {
  if (!(err instanceof InstapaperError)) {
    console.error('Instapaper error:', err instanceof Error ? err.message : 'unknown');
    return res.status(502).json({ error: 'unreachable' });
  }
  const status = err.code === 'token_invalid' ? 422
    : err.code === 'rate_limited' ? 429
      : err.code === 'rejected' ? 422
        : err.code === 'forbidden' ? 403
          : 502;
  res.status(status).json({ error: err.code });
}

// ── GET /api/instapaper ─────────────────────────────────────────────
// État de la connexion. Le jeton ne revient JAMAIS au navigateur.
router.get('/', (req, res) => {
  const acc = instapaperAccount(req.user.id);
  res.json({ connected: !!acc, username: acc?.username ?? null });
});

// ── PUT /api/instapaper ─────────────────────────────────────────────
// Connecte un jeton : vérifié auprès d'Instapaper AVANT d'être gardé, pour
// qu'une faute de copie se voie tout de suite et pas au premier enregistrement.
router.put('/', ...limited, async (req, res) => {
  const { token } = req.body ?? {};
  if (typeof token !== 'string') return res.status(400).json({ error: 'invalid_token' });
  const clean = token.trim();
  // ASCII imprimable seulement : un retour à la ligne ou un caractère accentué
  // (copier-coller raté) ferait échouer l'en-tête HTTP avant l'envoi, et
  // l'erreur se lirait « Instapaper ne répond pas ».
  if (!clean || clean.length > MAX_TOKEN_CHARS || !/^[\x21-\x7e]+$/.test(clean)) {
    return res.status(400).json({ error: 'invalid_token' });
  }
  try {
    const { username } = await verifyToken(clean);
    setInstapaperAccount(req.user.id, clean, username);
    res.json({ connected: true, username });
  } catch (err) {
    sendError(res, err);
  }
});

// ── DELETE /api/instapaper ──────────────────────────────────────────
// Oublie le jeton côté FriRSS. Le révoquer chez Instapaper reste le geste de
// l'utilisateur (page de son application) : FriRSS n'a pas ce droit.
router.delete('/', (req, res) => {
  deleteInstapaperAccount(req.user.id);
  res.json({ connected: false, username: null });
});

// ── POST /api/instapaper/save ───────────────────────────────────────
// Un clic, un article : les conditions de l'API interdisent tout ajout
// automatique (depuis un flux, par exemple). Aucune route ne fait de lot.
// Les marqueurs de suivi (utm_*, fbclid…) sont retirés de l'adresse avant l'envoi.
router.post('/save', ...limited, async (req, res) => {
  const { url, title } = req.body ?? {};
  if (!isWebUrl(url)) return res.status(400).json({ error: 'invalid_url' });
  if (title !== undefined && typeof title !== 'string') return res.status(400).json({ error: 'invalid_title' });
  const acc = instapaperAccount(req.user.id);
  if (!acc) return res.status(409).json({ error: 'not_connected' });
  try {
    await saveBookmark(acc.token, stripTracking(url), (title ?? '').trim().slice(0, MAX_TITLE_CHARS));
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err);
  }
});

export default router;
