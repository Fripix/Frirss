import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import db, { withoutWaiting } from '../db.js';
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
 * FreshRSS la sert, sans la retoucher. Une icône neuve est relue une heure
 * plus tard (FreshRSS sert un globe pour une icône qu'il n'a pas encore,
 * REG-256) ; confirmée, le navigateur la garde deux semaines dans son cache
 * ordinaire (`Cache-Control: private`). Passé une semaine, le serveur la rend
 * quand même et la revérifie juste après, en arrière-plan. Une icône que
 * personne n'a demandée depuis un mois s'en va, au plus une fois par jour, au
 * passage d'une demande : pas de minuterie à faire tourner. La place prise a
 * deux plafonds, vérifiés à chaque écriture.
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
/**
 * Une icône neuve, ou qui vient de changer, est relue une heure plus tard :
 * FreshRSS sert un globe tant qu'il n'a pas l'icône du site (REG-256). Elle
 * n'est confirmée que si cette seconde lecture rend la même ; d'ici là, le
 * navigateur ne la garde qu'une heure, et le service worker pas du tout.
 */
export const FAVICON_FIRST_RECHECK_MS = 60 * 60 * 1000;
export const FAVICON_UNUSED_MS = 30 * 24 * 60 * 60 * 1000;
/** La plus grosse icône réelle mesurée pesait 274 Ko. */
export const FAVICON_MAX_BYTES = 1024 * 1024;
/** Lignes gardées au plus, toutes instances de FreshRSS confondues. */
export const FAVICON_MAX_ROWS = 20_000;
/**
 * Place prise au plus, toutes icônes confondues, vérifiée à chaque écriture.
 * Une icône réelle pèse 10,6 Ko en moyenne : de quoi garder environ 6000 flux.
 * Sans ce plafond, un compte pouvait remplir le disque en déclarant n'importe
 * quel site comme serveur FreshRSS (campagne 1.11.2, M1).
 */
export const FAVICON_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
/** Un échec est retenu dix minutes : pas de nouvelle demande d'ici là. */
export const FAVICON_FAILURE_MEMORY_MS = 10 * 60 * 1000;
/** Demandes en même temps, pour toute l'instance, et pour un même serveur. */
const FAVICON_UPSTREAM_CONCURRENCY = 6;
const FAVICON_PER_ORIGIN_CONCURRENCY = 4;
/** En-têtes ET corps : une source qui envoie au compte-gouttes est coupée. */
const FAVICON_FETCH_TIMEOUT_MS = 15_000;
const SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;
/**
 * Deux semaines dans le cache du navigateur, pour une icône confirmée. À
 * l'échéance, chaque appareil retélécharge ses icônes (Safari en entier : il
 * ne garde pas d'ETag pour une réponse authentifiée) ; deux semaines plutôt
 * qu'une divisent ce trafic par deux (décision du mainteneur, 2026-12-01).
 * Le serveur, lui, revérifie chaque semaine : une icône changée chez le site
 * arrive aux appareils en trois semaines au plus.
 */
export const FAVICON_BROWSER_MAX_AGE_S = 14 * 24 * 60 * 60;
/** Une icône n'exécute rien, même SVG, même ouverte seule. */
const ICON_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

interface FaviconRow {
  content_type: string;
  body: Buffer;
  checked_at: number;
  used_at: number;
  settled: number;
}

const selectRow = db.prepare('SELECT content_type, body, checked_at, used_at, settled FROM favicons WHERE url = ?');
const upsertRow = db.prepare(`
  INSERT INTO favicons (url, content_type, body, checked_at, used_at, settled) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(url) DO UPDATE SET content_type = excluded.content_type, body = excluded.body,
    checked_at = excluded.checked_at, settled = excluded.settled
`);
const markChecked = db.prepare('UPDATE favicons SET checked_at = ? WHERE url = ?');
const markUsed = db.prepare('UPDATE favicons SET used_at = ? WHERE url = ?');
const oldestRows = db.prepare('SELECT url, length(body) AS n FROM favicons WHERE url != ? ORDER BY used_at ASC LIMIT 200');
const deleteRow = db.prepare('DELETE FROM favicons WHERE url = ?');

// ── Place prise ──
// Tenue en mémoire : la recompter coûte 14 ms à 20 000 icônes, trop pour
// chaque écriture. Recomptée au démarrage, après chaque ménage et après une
// écriture en échec.
let usage: { rows: number; bytes: number } | null = null;
function currentUsage(): { rows: number; bytes: number } {
  usage ??= db.prepare('SELECT COUNT(*) AS rows, COALESCE(SUM(length(body)), 0) AS bytes FROM favicons').get() as { rows: number; bytes: number };
  return usage;
}

/** Retire les moins récemment demandées jusqu'à repasser sous les plafonds, sans toucher `keep`. */
function trimToLimits(keep: string, maxRows: number, maxBytes: number): void {
  try {
    const u = currentUsage();
    while (u.rows > maxRows || u.bytes > maxBytes) {
      const victims = oldestRows.all(keep) as Array<{ url: string; n: number }>;
      if (victims.length === 0) break;
      db.transaction(() => {
        for (const v of victims) {
          if (u.rows <= maxRows && u.bytes <= maxBytes) break;
          deleteRow.run(v.url);
          u.rows--;
          u.bytes -= v.n;
        }
      })();
    }
  } catch (err) {
    usage = null;
    console.error('Favicon trim failed:', err);
  }
}

/** Garde l'icône ; confirmée si la lecture précédente rendait la même. Lève si l'écriture échoue. */
function store(url: string, type: string, body: Buffer, now: number): void {
  const before = currentUsage();
  const prev = selectRow.get(url) as FaviconRow | undefined;
  const settled = prev && prev.content_type === type && Buffer.compare(prev.body, body) === 0 ? 1 : 0;
  // Perdue, l'icône se redemande : pas de quoi figer le serveur sur une base occupée.
  withoutWaiting(() => upsertRow.run(url, type, body, now, now, settled));
  before.rows += prev ? 0 : 1;
  before.bytes += body.length - (prev?.body.length ?? 0);
  trimToLimits(url, FAVICON_MAX_ROWS, FAVICON_MAX_TOTAL_BYTES);
}

/**
 * Retire les icônes que personne n'a demandées depuis `FAVICON_UNUSED_MS`,
 * puis, au-delà des plafonds, les moins récemment demandées.
 */
export function sweepFavicons(now = Date.now(), maxRows = FAVICON_MAX_ROWS): void {
  db.prepare('DELETE FROM favicons WHERE used_at < ?').run(now - FAVICON_UNUSED_MS);
  usage = null;
  trimToLimits('', maxRows, FAVICON_MAX_TOTAL_BYTES);
}

let lastSweep = 0;
function sweepNowAndThen(now: number): void {
  if (now - lastSweep < SWEEP_EVERY_MS) return;
  lastSweep = now;
  try { sweepFavicons(now); } catch (err) { console.error('Favicon sweep failed:', err); }
}

// ── Échecs retenus ──
// Par serveur déclaré (son adresse complète, chemin compris : un autre compte
// qui déclare un autre chemin du même hôte n'y touche pas) quand il est
// injoignable, en panne ou derrière une authentification frontale ; par
// adresse quand seule cette icône manque, ou qu'elle a dépassé le délai :
// FreshRSS va chercher chez le site une icône qu'il n'a pas encore, et un site
// lent ne fait pas de FreshRSS un serveur muet. Trois délais de suite, si.
const failures = new Map<string, number>();
const TIMEOUTS_BEFORE_SERVER_FAILURE = 3;
const timeoutsInARow = new Map<string, number>();
const FAILURES_KEPT = 5000;
function failedRecently(key: string, now: number): boolean {
  const until = failures.get(key);
  if (until === undefined) return false;
  if (until > now) return true;
  failures.delete(key);
  return false;
}
function rememberFailure(key: string): void {
  failures.delete(key);
  failures.set(key, Date.now() + FAVICON_FAILURE_MEMORY_MS);
  if (failures.size > FAILURES_KEPT) failures.delete(failures.keys().next().value!);
}
function countTimeout(server: string): void {
  const n = (timeoutsInARow.get(server) ?? 0) + 1;
  if (n < TIMEOUTS_BEFORE_SERVER_FAILURE) { timeoutsInARow.set(server, n); return; }
  timeoutsInARow.delete(server);
  rememberFailure(`server ${server}`);
}
const isTimeout = (err: unknown) => {
  const name = (err as { name?: string } | null)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
};
/** Le serveur entier refuse ou ne va pas bien : inutile de demander ses autres icônes. */
const isOriginFailure = (status: number) => status === 401 || status === 403 || status === 407 || status === 429 || status >= 500;

/**
 * `stored` : gardée. `missing` : FreshRSS n'a pas d'icône à cette adresse
 * (404 pour l'appareil, qui n'y revient pas de la session). `unavailable` :
 * une panne, de FreshRSS ou de la base (503 : l'appareil redemandera).
 */
type Outcome = 'stored' | 'missing' | 'unavailable';

// ── Demandes à FreshRSS : une par adresse, quelques-unes à la fois ──
const inFlight = new Map<string, Promise<Outcome>>();
let active = 0;
const activeByOrigin = new Map<string, number>();
const waiting: Array<{ origin: string; go: () => void }> = [];
const hasRoom = (origin: string) => active < FAVICON_UPSTREAM_CONCURRENCY
  && (activeByOrigin.get(origin) ?? 0) < FAVICON_PER_ORIGIN_CONCURRENCY;
function take(origin: string): void {
  active++;
  activeByOrigin.set(origin, (activeByOrigin.get(origin) ?? 0) + 1);
}
function release(origin: string): void {
  active--;
  const left = (activeByOrigin.get(origin) ?? 1) - 1;
  if (left > 0) activeByOrigin.set(origin, left); else activeByOrigin.delete(origin);
  for (let i = 0; i < waiting.length && active < FAVICON_UPSTREAM_CONCURRENCY;) {
    if (!hasRoom(waiting[i].origin)) { i++; continue; }
    const [next] = waiting.splice(i, 1);
    take(next.origin);
    next.go();
  }
}
/** Une place, sans qu'un même serveur les prenne toutes : un serveur muet n'arrête pas les autres. */
async function slot<T>(origin: string, work: () => Promise<T>): Promise<T> {
  if (hasRoom(origin)) take(origin);
  else await new Promise<void>((go) => waiting.push({ origin, go }));
  try { return await work(); } finally { release(origin); }
}

/**
 * Le corps, s'il tient dans `max` octets et arrive en `timeoutMs` ; sinon
 * `null`. Le délai de `fetchUpstream` ne couvre que l'arrivée des en-têtes.
 */
export async function readBounded(resp: Response, max: number, timeoutMs = FAVICON_FETCH_TIMEOUT_MS): Promise<Buffer | null> {
  const declared = Number(resp.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) { resp.body?.cancel().catch(() => {}); return null; }
  if (!resp.body) return Buffer.alloc(0);
  const reader = resp.body.getReader();
  let late = false;
  const timer = setTimeout(() => { late = true; reader.cancel().catch(() => {}); }, Math.max(0, timeoutMs));
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (late) return null;
      if (done) break;
      total += value.byteLength;
      if (total > max) { await reader.cancel().catch(() => {}); return null; }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Demande l'icône à FreshRSS (serveur déclaré `server`) et la garde. */
function fetchAndStore(url: string, server: string): Promise<Outcome> {
  const known = inFlight.get(url);
  if (known) return known;
  const origin = new URL(url).origin;
  const now = Date.now();
  if (failedRecently(`server ${server}`, now) || failedRecently(`slow ${url}`, now)) return Promise.resolve('unavailable');
  if (failedRecently(`url ${url}`, now)) return Promise.resolve('missing');
  const run = slot(origin, async (): Promise<Outcome> => {
    const deadline = Date.now() + FAVICON_FETCH_TIMEOUT_MS;
    let resp: Response;
    try {
      resp = await fetchUpstream(url, {
        headers: { Accept: 'image/*' },
        signal: AbortSignal.timeout(FAVICON_FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      if (isTimeout(err)) {
        rememberFailure(`slow ${url}`);
        countTimeout(server);
      } else {
        rememberFailure(`server ${server}`);
      }
      return 'unavailable';
    }
    try {
      const type = (resp.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (isOriginFailure(resp.status)) {
        resp.body?.cancel().catch(() => {});
        rememberFailure(`server ${server}`);
        return 'unavailable';
      }
      timeoutsInARow.delete(server);
      if (!resp.ok || !type.startsWith('image/')) {
        resp.body?.cancel().catch(() => {});
        rememberFailure(`url ${url}`);
        return 'missing';
      }
      const body = await readBounded(resp, FAVICON_MAX_BYTES, deadline - Date.now());
      if (!body && Date.now() >= deadline) {
        rememberFailure(`slow ${url}`);
        countTimeout(server);
        return 'unavailable';
      }
      if (!body || body.length === 0) {
        rememberFailure(`url ${url}`);
        return 'missing';
      }
      store(url, type, body, Date.now());
      return 'stored';
    } catch (err) {
      // Une écriture refusée (disque plein, volume en lecture seule) : rien
      // de gardé, et surtout rien qui fasse tomber le serveur.
      console.error('Favicon store failed:', err instanceof Error ? err.message : err);
      usage = null;
      return 'unavailable';
    }
  }).finally(() => inFlight.delete(url));
  inFlight.set(url, run);
  return run;
}

/** Revérifie en arrière-plan. Un échec garde l'ancienne et repousse le prochain essai. */
function recheck(url: string, server: string): void {
  void fetchAndStore(url, server)
    .then((outcome) => { if (outcome !== 'stored') withoutWaiting(() => markChecked.run(Date.now(), url)); })
    .catch((err) => console.error('Favicon recheck failed:', err instanceof Error ? err.message : err));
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
  const raw = typeof req.query.u === 'string' ? req.query.u : '';
  if (!/^\d{1,12}$/.test(s) || !raw || raw.length > 2048 || !/^https?:\/\//i.test(raw)) {
    return res.status(400).json({ error: 'Invalid favicon request' });
  }
  // Le fragment n'est jamais envoyé au site : il ne fait pas une icône de plus.
  const u = raw.split('#')[0];
  const srv = db.prepare('SELECT url FROM servers WHERE id = ? AND user_id = ?').get(Number(s), req.user.id) as { url: string } | undefined;
  if (!srv) return res.status(404).json({ error: 'Server not found' });
  if (!targetBelongsToServer(srv.url, u) || hasDotSegment(u)) {
    return res.status(400).json({ error: 'Favicon URL is not on this server' });
  }

  const now = Date.now();
  sweepNowAndThen(now);

  let row = selectRow.get(u) as FaviconRow | undefined;
  let rechecking = false;
  if (!row) {
    const outcome = await fetchAndStore(u, srv.url);
    row = selectRow.get(u) as FaviconRow | undefined;
    if (!row) {
      res.set('Cache-Control', 'no-store');
      // Une panne n'est pas « pas d'icône » : l'appareil redemandera.
      if (outcome === 'unavailable') return res.status(503).json({ error: 'Favicon unavailable' });
      return res.status(404).json({ error: 'No favicon' });
    }
  } else {
    rechecking = now - row.checked_at > (row.settled ? FAVICON_RECHECK_MS : FAVICON_FIRST_RECHECK_MS);
    // Rendue tout de suite ; revérifiée en arrière-plan.
    if (rechecking && !inFlight.has(u)) recheck(u, srv.url);
    // Une écriture par icône et par jour au plus. Refusée, l'icône part quand même.
    if (now - row.used_at > SWEEP_EVERY_MS) {
      try { withoutWaiting(() => markUsed.run(now, u)); } catch (err) { console.error('Favicon use not recorded:', err instanceof Error ? err.message : err); }
    }
  }

  // Provisoire (neuve, changée ou en cours de revérification) : gardée une
  // heure par le navigateur, pas du tout par le service worker, qui ne garde
  // que les réponses marquées `settled` (`vite.config.js`).
  const settled = row.settled === 1 && !rechecking;
  res.set('Cache-Control', `private, max-age=${settled ? FAVICON_BROWSER_MAX_AGE_S : FAVICON_FIRST_RECHECK_MS / 1000}`);
  res.set('X-FriRSS-Icon', settled ? 'settled' : 'provisional');
  res.set('Content-Security-Policy', ICON_CSP);
  res.type(row.content_type);
  // `send` d'un Buffer pose l'ETag et répond 304 au navigateur qui l'a déjà.
  res.send(row.body);
});

export default router;
