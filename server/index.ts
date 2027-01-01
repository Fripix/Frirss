import { rejectTooDeep, JSON_TOO_DEEP } from './jsonBody.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import { fileURLToPath } from 'url';

import db, { databaseReadable, isPassingRefusal } from './db.js';
import authRoutes from './routes/auth.js';
import serversRoutes from './routes/servers.js';
import preferencesRoutes from './routes/preferences.js';
import adminRoutes from './routes/admin.js';
import proxyRoutes from './routes/proxy.js';
import faviconRoutes from './routes/favicons.js';
import extractRoutes from './routes/extract.js';
import aiRoutes from './routes/ai.js';
import adminAiRoutes from './routes/adminAi.js';
import instapaperRoutes from './routes/instapaper.js';
import { adminBackupRouter, setupBackupRouter, RESTORE_PATH } from './routes/backup.js';
import { migrateEncryptTokens } from './crypto.js';
import { accessLog } from './accessLog.js';
import { startBackgroundSync } from './worker.js';
import { cacheClose } from './cache.js';
import { stopOnSignal } from './shutdown.js';
import { APP_VERSION } from './version.js';

// Encrypt any FreshRSS tokens still stored in plaintext (one-time, idempotent).
// Refus passager (disque plein, base occupée) : `decrypt` lit aussi un jeton
// en clair, le serveur démarre donc et réessaie au démarrage suivant.
try { migrateEncryptTokens(); } catch (e) {
  if (!isPassingRefusal(e)) throw e;
  console.error('[db] FreshRSS tokens not encrypted yet, will try again at the next start:', (e as Error).message);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3001;
// Adresse d'écoute. L'image la fixe à 127.0.0.1 (`docker-entrypoint.sh`) :
// seul nginx, dans le même conteneur, joint Node. En réseau « host » ou avec
// une IP propre, écouter partout rendait le 3001 joignable sans nginx, et
// `trust proxy` croyait alors le `X-Forwarded-For` de n'importe qui (limites
// par IP contournées, M2 de la campagne 1.10.0). Absente (développement,
// `npm run dev`) : toutes les interfaces, comme avant.
const BACKEND_HOST = process.env.FRIRSS_BACKEND_HOST || undefined;

// Behind a reverse proxy (nginx/Traefik) in production → trust the first hop
// so rate-limiting and req.protocol use the real client IP / scheme.
if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// ── Middleware ───────────────────────────────────────────────────────
// Security headers for the API responses. NOTE: in the shipped image nginx
// serves the HTML/static assets directly (only /api is proxied here), so the
// browser-facing security headers for the *document* — CSP, X-Frame-Options,
// nosniff, Referrer-Policy — are set in nginx.conf. CSP is left off here to
// avoid a second, divergent policy on /api. The remaining helmet headers still
// harden the API (and a direct-to-Express deployment without nginx).
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  // Au reverse proxy, qui tient le HTTPS, de décider : helmet y ajoutait un an
  // d'`includeSubDomains`, donc le HTTPS forcé sur tous les sous-domaines.
  strictTransportSecurity: false,
}));

// The frontend is same-origin (Vite proxy in dev, backend-served in prod), so
// CORS is off by default. Set CORS_ORIGIN to enable it for a split deployment.
if (process.env.CORS_ORIGIN) {
  app.use(cors({ origin: process.env.CORS_ORIGIN.split(','), credentials: true }));
}

// Les routes de restauration lisent une sauvegarde entière avec leur propre
// lecteur, monté dans `routes/backup.ts` APRÈS leurs gardes : le global les
// saute. Sans cela, une sauvegarde de plus de 5 Mo s'exportait mais ne se
// restaurait plus ; monté ici, avant les gardes, ce lecteur-là était un déni
// de service anonyme. `nginx.conf` porte la même limite pour ces chemins.
// `inflate: false` : aucun client n'envoie de corps compressé, et un corps
// compressé contourne toute limite de taille (32 octets en brotli donnaient
// 4,9 Mo analysés).
const json = express.json({ limit: '5mb', inflate: false, verify: rejectTooDeep }); // allow logo uploads
app.use((req, res, next) => (RESTORE_PATH.test(req.path) ? next() : json(req, res, next)));

// ── Request logging ──────────────────────────────────────────────────
// Lightweight structured access log: method, path, status, duration.
// Silent during tests; /api/health is skipped to avoid healthcheck noise.
// Le middleware vit dans `server/accessLog.ts`, où il est testable — et il
// l'est, parce que la subtilité qui l'a cassé une fois (le chemin doit être lu
// AVANT le routage) ne se voit pas à la relecture.
if (process.env.NODE_ENV !== 'test') {
  app.use(accessLog());
}

// ── API Routes ──────────────────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/servers', serversRoutes);
app.use('/api/preferences', preferencesRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/admin', adminBackupRouter);
app.use('/api/setup', setupBackupRouter);
app.use('/api/favicon', faviconRoutes);
app.use('/api/proxy', proxyRoutes);
app.use('/api/extract', extractRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/admin', adminAiRoutes);
app.use('/api/instapaper', instapaperRoutes);

// ── Health check ────────────────────────────────────────────────────
const startedAt = Date.now();
app.get('/api/health', (req, res) => {
  const dbOk = databaseReadable();
  res.status(dbOk ? 200 : 503).json({
    status: dbOk ? 'ok' : 'degraded',
    version: APP_VERSION,
    db: dbOk ? 'up' : 'down',
    uptime: Math.floor((Date.now() - startedAt) / 1000),
  });
});

// ── Return to the app after an access proxy's sign-in (issue #47) ────
// When a proxy in front of FriRSS (Cloudflare Access, Authelia…) refuses the
// API, the client navigates the whole page here (`src/lib/outerAuth.ts`). The
// path is under /api/ so the service worker lets it reach the network and the
// proxy sees it even when it only guards the API; after its sign-in, the
// proxy comes back here and we send the browser to the app. Always `/` on
// this host: only the query (article link, `?local=1`) is carried over.
app.get('/api/reauth', (req, res) => {
  const q = req.originalUrl.indexOf('?');
  res.redirect(302, q >= 0 ? `/${req.originalUrl.slice(q)}` : '/');
});

// ── Unknown /api route → JSON 404 ───────────────────────────────────
// Express's default would answer `Cannot GET /api/nope` as an HTML page. Must
// stay after every /api router and before the static/SPA block below.
app.use((req, res, next) => {
  if (req.path === '/api' || req.path.startsWith('/api/')) {
    res.status(404).json({ error: 'not_found' });
  } else {
    next();
  }
});

// ── Production: serve static frontend ───────────────────────────────
if (process.env.NODE_ENV === 'production') {
  const distPath = path.join(__dirname, '..', 'dist');
  app.use(express.static(distPath));

  // SPA fallback — plain middleware (Express 5 / path-to-regexp v8 no longer
  // accepts a bare '*' route pattern, which would crash at startup).
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api/')) {
      res.sendFile(path.join(distPath, 'index.html'));
    } else {
      next();
    }
  });
}

// ── Body-parser errors → JSON ───────────────────────────────────────
// `express.json()` rejects a malformed or oversized body BEFORE any route runs,
// and Express renders that as an HTML page, as it does an undecodable address.
// Anything else is left to Express.
app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
  const type = (err as { type?: string } | null)?.type;
  if (type === 'entity.parse.failed') {
    res.status(400).json({ error: 'invalid_json' });
  } else if (type === JSON_TOO_DEEP) {
    res.status(400).json({ error: 'invalid_json', code: 'too_deep' });
  } else if (type === 'entity.too.large') {
    // Le code dit que le refus vient de FriRSS : un 413 sans code vient d'un
    // proxy placé devant, dont la limite est à relever (`backupErrors.ts`).
    res.status(413).json(RESTORE_PATH.test(req.path)
      ? { error: 'payload_too_large', code: 'too_large' }
      : { error: 'payload_too_large' });
  } else if (type === 'encoding.unsupported' || type === 'charset.unsupported') {
    res.status(415).json({ error: 'unsupported_encoding' });
  } else if (err instanceof URIError && req.path.startsWith('/api/')) {
    // Un identifiant mal encodé (`/api/servers/%zz`), que le routeur décode.
    res.status(400).json({ error: 'invalid_url' });
  } else {
    next(err);
  }
});

// ── Start ───────────────────────────────────────────────────────────
// Skip the listener under test — supertest binds its own ephemeral port.
if (process.env.NODE_ENV !== 'test') {
  // Express 5 y remet aussi l'échec d'écoute (port déjà pris).
  const onListen = (err?: Error) => {
    if (err) throw err;
    console.log(`FriRSS backend listening on ${BACKEND_HOST ?? '*'}:${PORT}`);
  };
  const server = BACKEND_HOST
    ? app.listen(Number(PORT), BACKEND_HOST, onListen)
    : app.listen(PORT, onListen);
  const stopBackgroundSync = startBackgroundSync(); // no-op unless REDIS_URL + CACHE_SYNC_INTERVAL are set
  stopOnSignal(server, async () => {
    stopBackgroundSync();
    await cacheClose();
    // En dernier, et juste avant la sortie : plus rien ne peut s'en servir.
    db.close();
  });
}

export default app;
