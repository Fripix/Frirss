import { Router } from 'express';
import bcrypt from 'bcryptjs';
import db, { databaseBytes, databaseReadable, getSetting, setSetting } from '../db.js';
import { requireAuth, requireAdmin, isAdminSession } from '../middleware/auth.js';
import { strictId } from '../middleware/strictId.js';
import { clearDiscoveryCache, getRedirectUri } from '../oidc.js';
import { accountFieldError, isValidEmail } from '../validate.js';
import { cachePurgeUser } from '../cache.js';
import { forgetSummaryProfileOf } from '../ai/summaryProfiles.js';
import { extractFailuresToday } from '../extractFailures.js';
import { APP_VERSION } from '../version.js';
import { fetchUpstream } from './proxy.js';

const router = Router();
const SALT_ROUNDS = 12;

// All routes require admin
router.use(requireAuth, requireAdmin);
router.param('id', strictId('User not found'));

/** Au-delà, FreshRSS est dit injoignable plutôt que de faire attendre la carte. */
const FRESHRSS_TIMEOUT_MS = 8000;

/**
 * FreshRSS répond-il, et en combien de temps ? Demandé sans jeton, son API
 * refuse (401) : c'est la bonne réponse. Son entrée `greader.php` dit « OK » même
 * API désactivée (503 ici), et un 200 vient d'un portail de connexion posé
 * devant, comme un 401 qui réclame un mot de passe HTTP.
 */
async function freshrssStatus(server: { name: string | null; url: string } | undefined) {
  if (!server) return null;
  const name = server.name || server.url;
  const started = performance.now();
  try {
    const resp = await fetchUpstream(`${server.url.replace(/\/+$/, '')}/api/greader.php/reader/api/0/token`, {
      timeoutMs: FRESHRSS_TIMEOUT_MS,
      // En tout, redirections comprises : `timeoutMs` vaut pour chacune.
      signal: AbortSignal.timeout(FRESHRSS_TIMEOUT_MS),
    });
    resp.body?.cancel().catch(() => {});
    return resp.status === 401 && !resp.headers.has('www-authenticate')
      ? { name, ok: true, ms: Math.round(performance.now() - started) }
      : { name, ok: false, httpStatus: resp.status };
  } catch {
    return { name, ok: false };
  }
}

// ── GET /api/admin/status ───────────────────────────────────────────
// La carte « État de l'instance ». `server` : celui que l'administrateur a
// ouvert ; à défaut son serveur par défaut. Jamais celui d'un autre compte.
router.get('/status', async (req, res) => {
  const wanted = Number(req.query.server) || 0;
  const server = db.prepare('SELECT name, url FROM servers WHERE user_id = ? ORDER BY id = ? DESC, is_default DESC, id LIMIT 1')
    .get(req.user.id, wanted) as { name: string | null; url: string } | undefined;
  res.json({
    version: APP_VERSION,
    uptime: Math.floor(process.uptime()),
    database: { ok: databaseReadable(), bytes: databaseBytes() },
    freshrss: await freshrssStatus(server),
    extractFailures: extractFailuresToday(),
  });
});

// ── POST /api/admin/users ───────────────────────────────────────────
// Admin manually creates a local account (bypasses the registration toggle)
router.post('/users', async (req, res) => {
  const { username, password, email, displayName, role } = req.body ?? {};

  const fieldError = accountFieldError({ username, password, displayName });
  if (fieldError) {
    return res.status(400).json({ error: fieldError });
  }
  if (!username || username.length < 3) {
    return res.status(400).json({ error: 'Username must be at least 3 characters' });
  }
  if (!password || password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }
  if (!email || !isValidEmail(email)) {
    return res.status(400).json({ error: 'A valid email is required' });
  }
  if (role && !['admin', 'user'].includes(role)) {
    return res.status(400).json({ error: 'Invalid role' });
  }

  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existing) {
    return res.status(409).json({ error: 'Username already taken' });
  }

  const hash = await bcrypt.hash(password, SALT_ROUNDS);
  if (!isAdminSession(req.token)) return res.status(403).json({ error: 'Admin access required' });
  // Revérifié après l'attente, comme à l'inscription : le même nom a pu être créé.
  if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) {
    return res.status(409).json({ error: 'Username already taken' });
  }
  const result = db.prepare(`
    INSERT INTO users (username, email, password_hash, display_name, role, auth_provider)
    VALUES (?, ?, ?, ?, ?, 'local')
  `).run(username, email, hash, displayName || username, role === 'admin' ? 'admin' : 'user');

  const user = db.prepare(`
    SELECT id, username, email, display_name, role, active, auth_provider, created_at
    FROM users WHERE id = ?
  `).get(result.lastInsertRowid);

  res.status(201).json({ user });
});

// Les colonnes d'un compte, pour la liste comme pour la réponse d'une
// modification, qui remplace la ligne à l'écran : sans `sso_linked`, « Local +
// SSO » y devenait « Local », et « Délier » disparaissait.
const USER_COLUMNS = `id, username, email, display_name, role, active, auth_provider, created_at,
      oidc_sub IS NOT NULL AS sso_linked`;
const publicUser = (u: { sso_linked: number }) => ({ ...u, sso_linked: !!u.sso_linked });

// ── GET /api/admin/users ────────────────────────────────────────────
router.get('/users', (req, res) => {
  const users = db.prepare(`
    SELECT ${USER_COLUMNS}
    FROM users ORDER BY created_at ASC
  `).all() as { sso_linked: number }[];

  // Rattachements SSO visibles : sans cela, une identité rattachée à un compte
  // (par l'ancien rattachement d'office, ou par une session volée) ne se
  // voyait nulle part.
  res.json({ users: users.map(publicUser) });
});

// ── PUT /api/admin/users/:id ────────────────────────────────────────
// Update user role or active status
router.put('/users/:id', (req, res) => {
  const { id } = req.params;
  const { role, active, displayName, email } = req.body ?? {};

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const fieldError = accountFieldError({ displayName });
  if (fieldError) {
    return res.status(400).json({ error: fieldError });
  }

  // Types stricts : la garde ci-dessous teste `active === false`, alors que
  // l'écriture désactive pour toute valeur fausse — `{"active":0}` passait,
  // et un admin seul rendait l'instance sans administrateur.
  if (active !== undefined && typeof active !== 'boolean') {
    return res.status(400).json({ error: 'active must be a boolean' });
  }
  if (role !== undefined && typeof role !== 'string') {
    return res.status(400).json({ error: 'Invalid role' });
  }

  // Un rôle fourni est l'un des deux, chaîne vide comprise : `role && …`
  // laissait passer `""`, que `COALESCE` écrivait tel quel — l'admin seul
  // retirait ainsi le dernier rôle d'administrateur.
  if (role !== undefined && !['admin', 'user'].includes(role)) {
    return res.status(400).json({ error: 'Invalid role' });
  }

  // Prevent self-demotion from admin
  if (Number(id) === req.user.id && role !== undefined && role !== 'admin') {
    return res.status(400).json({ error: 'Cannot remove your own admin role' });
  }

  // Prevent disabling yourself
  if (Number(id) === req.user.id && active === false) {
    return res.status(400).json({ error: 'Cannot disable your own account' });
  }

  // Validate email if provided (non-empty)
  if (email !== undefined && email !== null && email !== '' && !isValidEmail(email)) {
    return res.status(400).json({ error: 'A valid email is required' });
  }

  // Un champ vidé s'efface : l'adresse devient NULL, le nom affiché reprend
  // l'identifiant, comme à la création. Absent ou nul, il ne change pas.
  db.prepare(`
    UPDATE users
    SET role = COALESCE(?, role),
        active = COALESCE(?, active),
        display_name = COALESCE(NULLIF(?, ''), CASE WHEN ? = '' THEN username ELSE display_name END),
        email = NULLIF(COALESCE(?, email), '')
    WHERE id = ?
  `).run(
    role ?? null,
    active !== undefined ? (active ? 1 : 0) : null,
    displayName ?? null,
    displayName ?? null,
    email ?? null,
    id
  );

  // If user was deactivated, remove their sessions
  if (active === false) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  }

  const updated = db.prepare(`
    SELECT ${USER_COLUMNS}
    FROM users WHERE id = ?
  `).get(id) as { sso_linked: number };

  res.json({ user: publicUser(updated) });
});

// ── PUT /api/admin/users/:id/password ───────────────────────────────
// Admin sets a new password for a local user
router.put('/users/:id/password', async (req, res) => {
  const { id } = req.params;
  const { password } = req.body ?? {};

  const fieldError = accountFieldError({ password });
  if (fieldError) {
    return res.status(400).json({ error: fieldError });
  }
  if (!password || password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }

  const user = db.prepare('SELECT id, auth_provider FROM users WHERE id = ?').get(id) as { id: number; auth_provider: string } | undefined;
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }
  if (user.auth_provider !== 'local') {
    return res.status(400).json({ error: 'SSO users have no password' });
  }

  const hash = await bcrypt.hash(password, SALT_ROUNDS);
  if (!isAdminSession(req.token)) return res.status(403).json({ error: 'Admin access required' });
  const { changes } = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, id);
  if (!changes) return res.status(404).json({ error: 'User not found' });

  // Force re-login everywhere except the admin's current session
  if (Number(id) === req.user.id) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(id, req.token);
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  }

  res.json({ ok: true });
});

// ── DELETE /api/admin/users/:id/sso ─────────────────────────────────
// Délier l'identité SSO d'un compte local. Un compte qui n'a que le SSO n'a
// pas de mot de passe : le délier le fermerait, il se supprime à la place.
router.delete('/users/:id/sso', (req, res) => {
  const user = db.prepare('SELECT auth_provider FROM users WHERE id = ?').get(req.params.id) as { auth_provider: string } | undefined;
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (user.auth_provider !== 'local') return res.status(400).json({ error: 'Only a local account can be unlinked' });
  // Toutes les sessions du compte se ferment (voir `DELETE /api/auth/oidc/link`) :
  // rien ne distingue celles que l'identité déliée a ouvertes. Sauf celle de
  // l'admin s'il délie son propre compte.
  db.transaction(() => {
    db.prepare('UPDATE users SET oidc_sub = NULL WHERE id = ?').run(req.params.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(req.params.id, req.token);
  })();
  console.log('[oidc] admin id=%s unlinked the SSO identity of account id=%s', req.user.id, req.params.id);
  res.json({ ok: true });
});

// ── DELETE /api/admin/users/:id ─────────────────────────────────────
router.delete('/users/:id', (req, res) => {
  const { id } = req.params;

  if (Number(id) === req.user.id) {
    return res.status(400).json({ error: 'Cannot delete your own account' });
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  // CASCADE will remove sessions, servers, preferences
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  void cachePurgeUser((user as { id: number }).id); // ses listes en cache partent avec lui
  forgetSummaryProfileOf((user as { id: number }).id); // et son attribution de consigne de résumé

  res.json({ ok: true });
});

// ── GET /api/admin/settings ─────────────────────────────────────────
router.get('/settings', (req, res) => {
  res.json({
    settings: {
      registrationEnabled: getSetting('registration_enabled') === 'true',
      oidcEnabled: getSetting('oidc_enabled') === 'true',
      ssoOnly: getSetting('oidc_sso_only') === 'true',
      // The OIDC callback URL the admin must whitelist in their IdP (Authentik…).
      redirectUri: getRedirectUri(req),
      oidcIssuer: getSetting('oidc_issuer') || '',
      oidcClientId: getSetting('oidc_client_id') || '',
      // Don't expose oidc_client_secret
      oidcButtonLabel: getSetting('oidc_button_label') || 'Authentik',
      loginAnimation: getSetting('login_animation') || 'portal',
    },
  });
});

// ── PUT /api/admin/settings ─────────────────────────────────────────
const LOGIN_ANIMATIONS = ['none', 'portal', 'scanline'];

/**
 * Champs de `PUT /api/admin/settings` : nom reçu → clé en base, et leur type.
 * Tout est VÉRIFIÉ avant la première écriture, puis écrit dans une seule
 * transaction : un refus ne laisse plus derrière lui les réglages qui le
 * précédaient (l'inscription ouverte puis un 400 sur l'animation), et un type
 * inattendu (`oidcIssuer` objet) est un 400, plus un 500 levé par la base.
 */
const BOOLEAN_SETTINGS: Array<[string, string]> = [
  ['registrationEnabled', 'registration_enabled'],
  ['ssoOnly', 'oidc_sso_only'],
  ['oidcEnabled', 'oidc_enabled'],
];
const STRING_SETTINGS: Array<[string, string]> = [
  ['oidcIssuer', 'oidc_issuer'],
  ['oidcClientId', 'oidc_client_id'],
  ['oidcClientSecret', 'oidc_client_secret'],
  ['oidcButtonLabel', 'oidc_button_label'],
];

router.put('/settings', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const writes: Array<[string, string]> = [];

  for (const [field, key] of BOOLEAN_SETTINGS) {
    const v = body[field];
    if (v === undefined) continue;
    if (typeof v !== 'boolean') return res.status(400).json({ error: `Invalid ${field}` });
    writes.push([key, v ? 'true' : 'false']);
  }
  const loginAnimation = body.loginAnimation;
  if (loginAnimation !== undefined) {
    if (typeof loginAnimation !== 'string' || !LOGIN_ANIMATIONS.includes(loginAnimation)) {
      return res.status(400).json({ error: 'Invalid login animation' });
    }
    writes.push(['login_animation', loginAnimation]);
  }
  for (const [field, key] of STRING_SETTINGS) {
    const v = body[field];
    if (v === undefined) continue;
    if (typeof v !== 'string') return res.status(400).json({ error: `Invalid ${field}` });
    writes.push([key, v]);
  }

  db.transaction(() => { for (const [key, value] of writes) setSetting(key, value); })();

  // Issuer may have changed → invalidate cached discovery document
  clearDiscoveryCache();

  res.json({ ok: true });
});

export default router;
