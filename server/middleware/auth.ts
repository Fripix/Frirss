import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';
import db, { getJwtSecret, withoutWaiting } from '../db.js';
import type { AuthedUser } from '../types.js';

/**
 * JWT authentication middleware.
 * Expects: Authorization: Bearer <token>
 * Sets req.user = { id, username, role, active }
 */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token required' });
  }

  const token = header.slice(7);

  try {
    // The session first, by the raw token: `jwt.verify` parses the token's JSON
    // before checking its signature, and an unknown token is anyone's text.
    const session = db.prepare('SELECT * FROM sessions WHERE token = ?').get(token) as { expires_at: string } | undefined;
    if (!session) {
      return res.status(401).json({ error: 'Session expired' });
    }
    const payload = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] }) as { userId: number };

    // Check expiration
    if (new Date(session.expires_at) < new Date()) {
      try {
        withoutWaiting(() => db.prepare('DELETE FROM sessions WHERE token = ?').run(token));
      } catch { /* expirée quand même : la ligne partira plus tard */ }
      return res.status(401).json({ error: 'Session expired' });
    }

    // Fetch user
    const user = db.prepare('SELECT id, username, email, display_name, role, active, auth_provider FROM users WHERE id = ?').get(payload.userId) as AuthedUser | undefined;
    if (!user || !user.active) {
      return res.status(403).json({ error: 'Account disabled' });
    }

    req.user = user;
    req.token = token;

    noteActivity(user.id);
    next();
  } catch (e) {
    if (e instanceof jwt.JsonWebTokenError) return res.status(401).json({ error: 'Invalid token' });
    // Une panne de la base ne dit rien du jeton : un 401 déconnectait l'app. Le
    // client reconnaît ce texte (`src/lib/loginErrors.ts`) et garde ses gestes.
    console.error('[auth] database error:', (e as Error).message);
    return res.status(503).json({ error: 'Session check failed' });
  }
}

let activityErrorLogged = false;

/**
 * Track activity for the optional background sync worker. Throttled to at most
 * once / 5 min per user to avoid a write on every request. Best effort: a full
 * disk or a locked database must not refuse the request, nor make it wait.
 *
 * Lue d'abord : un UPDATE demande le verrou même sans rien à changer, et une
 * base occupée figeait le serveur cinq secondes à chaque requête.
 */
function noteActivity(userId: number): void {
  try {
    const due = db.prepare(
      `SELECT 1 FROM users
       WHERE id = ? AND (last_active_at IS NULL OR last_active_at < datetime('now','-5 minutes'))`
    ).get(userId);
    if (!due) return;
    withoutWaiting(() => db.prepare(`UPDATE users SET last_active_at = datetime('now') WHERE id = ?`).run(userId));
    activityErrorLogged = false;
  } catch (e) {
    if (!activityErrorLogged) console.error('[auth] last activity not saved:', (e as Error).message);
    activityErrorLogged = true;
  }
}

/**
 * La session est-elle encore celle d'un admin actif ? À redemander après une
 * attente (hachage d'un mot de passe) : un admin écarté entre-temps écrivait
 * encore.
 */
export function isAdminSession(token: string): boolean {
  return !!db.prepare(`
    SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND u.active = 1 AND u.role = 'admin'
  `).get(token);
}

/**
 * Admin-only middleware. Must be used AFTER requireAuth.
 */
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}
