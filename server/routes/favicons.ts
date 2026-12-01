import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import db from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { fetchUpstream, targetBelongsToServer } from './proxy.js';
import { hasDotSegment } from '../writeToken.js';

/*
 * Icônes des flux, gardées par le serveur pour tous les appareils (1.11.2,
 * issue #37).
 *
 * Avant, chaque navigateur allait chercher lui-même chaque icône chez
 * FreshRSS, la gardait dans son `localStorage` (5 Mo, partagés avec les
 * réglages) et la revérifiait chaque semaine. Quelques centaines de flux
 * remplissaient ce stockage, et au-delà de 550 environ les demandes, toutes
 * comptées dans le quota du proxy, bloquaient le compte une minute.
 *
 * Ici, le serveur demande une icône une fois à FreshRSS et la garde (table
 * `favicons`, hors sauvegarde : ce n'est qu'un cache). Il la rend telle que
 * FreshRSS la sert, sans la retoucher, et dit au navigateur de la garder deux
 * semaines dans son cache ordinaire (`Cache-Control: private`). Passé une
 * semaine, il la rend quand même et la revérifie juste après, en arrière-plan :
 * FreshRSS sert un globe pour une icône qu'il n'a pas encore (REG-256). Une
 * icône que personne n'a demandée depuis un mois s'en va, au plus une fois par
 * jour, au passage d'une demande : pas de minuterie à faire tourner.
 *
 * La route exige la connexion comme le reste de l'API : le navigateur la
 * demande par le client authentifié, pas par une simple balise `<img>`. Elle
 * ne joint que le serveur FreshRSS du compte (`targetBelongsToServer`), par le
 * même chemin que le proxy (`fetchUpstream` : garde anti-SSRF à chaque saut,
 * réécritures internes), sans aucun jeton : FreshRSS sert ses icônes sans
 * connexion. Elle a son propre plafond : les icônes ne prennent plus rien au
 * quota du proxy.
 */

export const FAVICON_RECHECK_MS = 7 * 24 * 60 * 60 * 1000;
export const FAVICON_UNUSED_MS = 30 * 24 * 60 * 60 * 1000;
/** La plus grosse icône réelle mesurée pesait 274 Ko. */
export const FAVICON_MAX_BYTES = 1024 * 1024;
/** Lignes gardées au plus, toutes instances de FreshRSS confondues. */
export const FAVICON_MAX_ROWS = 20_000;
/** Demandes à FreshRSS en même temps, pour toute l'instance. */
const FAVICON_UPSTREAM_CONCURRENCY = 6;
const FAVICON_FETCH_TIMEOUT_MS = 15_000;
const SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;
/**
 * Deux semaines dans le cache du navigateur. À l'échéance, chaque appareil
 * retélécharge ses icônes (Safari en entier : il ne garde pas d'ETag pour une
 * réponse authentifiée) ; deux semaines plutôt qu'une divisent ce trafic par
 * deux (décision du mainteneur, 2026-12-01). Le serveur, lui, revérifie chaque
 * semaine : une icône changée lui arrive vite, aux appareils en deux semaines
 * au plus.
 */
export const FAVICON_BROWSER_MAX_AGE_S = 14 * 24 * 60 * 60;
/** Une icône n'exécute rien, même SVG, même ouverte seule. */
const ICON_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

interface FaviconRow {
  content_type: string;
  body: Buffer;
  checked_at: number;
  used_at: number;
}

const selectRow = db.prepare('SELECT content_type, body, checked_at, used_at FROM favicons WHERE url = ?');
const upsertRow = db.prepare(`
  INSERT INTO favicons (url, content_type, body, checked_at, used_at) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(url) DO UPDATE SET content_type = excluded.content_type, body = excluded.body, checked_at = excluded.checked_at
`);
const markChecked = db.prepare('UPDATE favicons SET checked_at = ? WHERE url = ?');
const markUsed = db.prepare('UPDATE favicons SET used_at = ? WHERE url = ?');

/**
 * Retire les icônes que personne n'a demandées depuis `FAVICON_UNUSED_MS`,
 * puis, au-delà de `maxRows`, les moins récemment demandées.
 */
export function sweepFavicons(now = Date.now(), maxRows = FAVICON_MAX_ROWS): void {
  db.prepare('DELETE FROM favicons WHERE used_at < ?').run(now - FAVICON_UNUSED_MS);
  const { c } = db.prepare('SELECT COUNT(*) AS c FROM favicons').get() as { c: number };
  if (c > maxRows) {
    db.prepare('DELETE FROM favicons WHERE url IN (SELECT url FROM favicons ORDER BY used_at ASC LIMIT ?)').run(c - maxRows);
  }
}

let lastSweep = 0;
function sweepNowAndThen(now: number): void {
  if (now - lastSweep < SWEEP_EVERY_MS) return;
  lastSweep = now;
  try { sweepFavicons(now); } catch (err) { console.error('Favicon sweep failed:', err); }
}

// ── Demandes à FreshRSS : une par adresse, quelques-unes à la fois ──
const inFlight = new Map<string, Promise<boolean>>();
let active = 0;
const waiting: Array<() => void> = [];
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (active >= FAVICON_UPSTREAM_CONCURRENCY) await new Promise<void>((r) => waiting.push(r));
  active++;
  try { return await work(); } finally { active--; waiting.shift()?.(); }
}

/** Le corps, s'il tient dans `max` octets ; sinon `null`. */
async function readBounded(resp: Response, max: number): Promise<Buffer | null> {
  const declared = Number(resp.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) { resp.body?.cancel().catch(() => {}); return null; }
  if (!resp.body) return Buffer.alloc(0);
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Demande l'icône à FreshRSS et la garde. Rend vrai si elle est gardée. */
function fetchAndStore(url: string): Promise<boolean> {
  const known = inFlight.get(url);
  if (known) return known;
  const run = slot(async () => {
    try {
      const resp = await fetchUpstream(url, {
        headers: { Accept: 'image/*' },
        signal: AbortSignal.timeout(FAVICON_FETCH_TIMEOUT_MS),
      });
      const type = (resp.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (!resp.ok || !type.startsWith('image/')) { resp.body?.cancel().catch(() => {}); return false; }
      const body = await readBounded(resp, FAVICON_MAX_BYTES);
      if (!body || body.length === 0) return false;
      const now = Date.now();
      upsertRow.run(url, type, body, now, now);
      return true;
    } catch {
      return false;
    }
  }).finally(() => inFlight.delete(url));
  inFlight.set(url, run);
  return run;
}

const router = Router();
router.use(requireAuth);
// Un nouvel appareil demande toutes ses icônes d'un coup : 1000 flux, 1000
// demandes, la plupart servies depuis la table. Ce plafond n'arrête qu'un
// compte qui boucle ; FreshRSS, lui, est protégé par la limite ci-dessus.
router.use(rateLimit({
  windowMs: 60_000,
  max: 3000,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user.id),
  message: { error: 'Too many favicon requests, please slow down' },
}));

router.get('/', async (req, res) => {
  const s = typeof req.query.s === 'string' ? req.query.s : '';
  const u = typeof req.query.u === 'string' ? req.query.u : '';
  if (!/^\d{1,12}$/.test(s) || !u || u.length > 2048 || !/^https?:\/\//i.test(u)) {
    return res.status(400).json({ error: 'Invalid favicon request' });
  }
  const srv = db.prepare('SELECT url FROM servers WHERE id = ? AND user_id = ?').get(Number(s), req.user.id) as { url: string } | undefined;
  if (!srv) return res.status(404).json({ error: 'Server not found' });
  if (!targetBelongsToServer(srv.url, u) || hasDotSegment(u)) {
    return res.status(400).json({ error: 'Favicon URL is not on this server' });
  }

  const now = Date.now();
  sweepNowAndThen(now);

  let row = selectRow.get(u) as FaviconRow | undefined;
  if (!row) {
    await fetchAndStore(u);
    row = selectRow.get(u) as FaviconRow | undefined;
    if (!row) {
      res.set('Cache-Control', 'no-store');
      return res.status(404).json({ error: 'No favicon' });
    }
  } else {
    if (now - row.checked_at > FAVICON_RECHECK_MS && !inFlight.has(u)) {
      // Rendue tout de suite ; revérifiée en arrière-plan. Un échec garde
      // l'ancienne et repousse le prochain essai d'une semaine.
      void fetchAndStore(u).then((stored) => { if (!stored) markChecked.run(Date.now(), u); });
    }
    // Une écriture par icône et par jour au plus.
    if (now - row.used_at > SWEEP_EVERY_MS) markUsed.run(now, u);
  }

  res.set('Cache-Control', `private, max-age=${FAVICON_BROWSER_MAX_AGE_S}`);
  res.set('Content-Security-Policy', ICON_CSP);
  res.type(row.content_type);
  // `send` d'un Buffer pose l'ETag et répond 304 au navigateur qui l'a déjà.
  res.send(row.body);
});

export default router;
