import { Router } from 'express';
import express from 'express';
import rateLimit from 'express-rate-limit';
import type { Response as ExpressResponse } from 'express';
import { Readable } from 'stream';
import dns from 'dns';
import db from '../db.js';
import { decrypt } from '../crypto.js';
import { requireAuth } from '../middleware/auth.js';
import { cacheEnabled, cacheGet, cacheSet, cacheDel, cacheKey, serverCacheIdentity, cacheableEntry, claimCacheRead, MAX_CACHED_ENTRY_BYTES } from '../cache.js';
import { parseId, stripTrailingSlashes } from '../validate.js';
import { EXTRACT_USER_AGENT } from '../userAgent.js';
import {
  WRITE_TOKEN_PLACEHOLDER, MAX_WRITE_TOKEN_BYTES, WriteTokenRefusedError,
  isWriteTokenPath, hasDotSegment, isGreaderWrite, isSignableContentType, writeTokenUrl, signFormBody,
  isStaleWriteTokenStatus, parseWriteToken, cachedWriteToken, forgetWriteToken, fetchWriteTokenOnce,
} from '../writeToken.js';

const router = Router();

// Same-origin proxy for the FreshRSS Google Reader API (reads + writes +
// favicons) and full-article extraction. Routing through the backend avoids
// cross-origin CORS/preflight failures in production and removes the need for
// FreshRSS to expose CORS headers.
//
// The caller authenticates with the FriRSS JWT (Authorization: Bearer …, via
// requireAuth) — so this is NOT an open proxy. The FreshRSS token is injected
// server-side and ONLY server-side: the client sends X-Server-Id, we look up
// that server's encrypted token and forward it as a GoogleLogin header, only
// toward the server's own origin (see targetBelongsToServer). The real target
// is given in X-Proxy-Target.
//
// A client-supplied credential header is deliberately NOT honoured. An
// X-Freshrss-Auth fallback used to exist "for setup, before a server row
// exists", but nothing ever sent it: the setup flow passes credentials in the
// ClientLogin body and then stores the token through /api/servers. All it did
// was let any authenticated account attach an Authorization of its choosing to
// any allowed target.

const TIMEOUT_MS = 30_000;

/**
 * Échéance TOTALE d'une requête `/api/proxy` : en-têtes ET corps, tous les
 * sauts de redirection et le repli vers l'URL publique compris.
 *
 * `TIMEOUT_MS` ne borne qu'UN saut, et seulement jusqu'aux en-têtes : un amont
 * qui envoie ses en-têtes puis retient son corps, ou qui enchaîne six
 * redirections lentes, n'était arrêté que par le `proxy_read_timeout` de
 * nginx (120 s). Or le client (`src/lib/requestTimeouts.ts`) doit TOUJOURS
 * recevoir une réponse avant d'abandonner : un abandon sans réponse est lu
 * comme une coupure amont (`isUpstreamCut`, `src/lib/aiErrorKey.ts`). Son
 * délai par défaut (75 s) est donc posé au-dessus de celle-ci — un test relit
 * cette ligne pour le vérifier.
 *
 * La garde par résolution d'un saut (`LOOKUP_TIMEOUT_MS`, 5 s) n'écoute pas le
 * signal : au pire, l'échéance est constatée au saut suivant, 65 s après le
 * départ. Toujours sous les 75 s du client.
 *
 * Elle appartient à la ROUTE, pas à `fetchUpstream` : le worker de
 * synchronisation et les autres appelants gardent leurs propres bornes.
 */
export const PROXY_TOTAL_TIMEOUT_MS = 60_000;

/** L'erreur que `finishError` traduit en 504 « Upstream timeout ». */
function deadlineError(): Error {
  return new DOMException('Proxy deadline reached', 'AbortError');
}

/** Les « Tout lu » que FreshRSS traite encore, par compte et serveur. */
const bulkMarks = new Map<string, Set<Promise<void>>>();
function bulkMarkStarted(key: string): () => void {
  const running = bulkMarks.get(key) ?? new Set();
  let end = () => {};
  const mark = new Promise<void>((resolve) => { end = resolve; });
  bulkMarks.set(key, running.add(mark));
  return () => {
    running.delete(mark);
    if (!running.size) bulkMarks.delete(key);
    end();
  };
}
async function bulkMarksDone(key: string, signal: AbortSignal): Promise<void> {
  const running = bulkMarks.get(key);
  if (!running) return;
  await Promise.race([
    Promise.all(running),
    new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true })),
  ]);
}
const isBulkMark = (target: string) => /\/mark-all-as-read(?:\?|$)/.test(target);
/** Un `edit-tag` qui pose ou retire « lu » ; une étoile ou une étiquette n'attend pas. */
const isReadWrite = (target: string, body: unknown) => /\/edit-tag(?:\?|$)/.test(target)
  && Buffer.isBuffer(body) && ['a', 'r'].some((k) => new URLSearchParams(body.toString('utf8')).getAll(k).some((v) => v.endsWith('/state/com.google/read')));

/**
 * Octets qu'une lecture mise en cache peut accumuler. Elle est lue EN ENTIER
 * avant d'être renvoyée : sans borne, un amont rapide remplissait la mémoire de
 * l'unique processus pendant les 60 s de l'échéance. Une page de flux greader
 * pèse quelques Mo au plus.
 *
 * C'est la borne de la LECTURE : ce qui entre dans Redis a la sienne, bien plus
 * basse (`MAX_CACHED_ENTRY_BYTES`, `server/cache.ts`).
 */
export const MAX_CACHED_BODY_BYTES = 32 * 1024 * 1024;

/**
 * Plafond d'une image relayée pour la préparation hors ligne
 * (`X-Proxy-Image`). Le client la garde ENTIÈRE en mémoire avant de
 * l'enregistrer : une `<img>` qui pointait vers une vidéo, relayée en flux
 * pendant l'échéance totale, faisait grossir l'onglet d'environ 50 Mo/s
 * jusqu'à ce qu'Android le tue. Une vraie photo d'article en pèse rarement
 * plus de quelques Mo ; un gros GIF animé tient encore sous ce plafond.
 */
export const MAX_PROXIED_IMAGE_BYTES = 25 * 1024 * 1024;

/**
 * Ce qu'une requête d'image accepte de relayer : une image, ou une réponse
 * dont le type ne dit pas le contraire — des CDN servent leurs images sans
 * type ou en `application/octet-stream`.
 */
function isImageLikeType(ctype: string | null): boolean {
  const t = (ctype ?? '').split(';')[0].trim().toLowerCase();
  return t === '' || t.startsWith('image/') || t === 'application/octet-stream' || t === 'binary/octet-stream';
}

/**
 * Lit tout le corps de `resp`, ou rejette avec une `AbortError` dès que
 * `signal` tombe. `resp.arrayBuffer()` n'écoutait aucun signal : le délai par
 * saut de `fetchUpstream` est levé aux en-têtes, un corps retenu attendait
 * donc indéfiniment.
 */
export async function readBodyText(resp: Response, signal: AbortSignal, maxBytes = MAX_CACHED_BODY_BYTES): Promise<string> {
  if (!resp.body) return '';
  const reader = resp.body.getReader();
  // Annuler le lecteur règle la lecture en attente (`done`) et ferme la
  // connexion amont : rien ne reste suspendu derrière la réponse 504.
  const onAbort = () => { reader.cancel().catch(() => {}); };
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw deadlineError();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('Upstream response too large');
      }
      chunks.push(value);
    }
  } catch (err) {
    // Selon l'implémentation, l'annulation termine la lecture OU la fait
    // rejeter : dans les deux cas c'est l'échéance, donc un 504, pas un 502.
    throw signal.aborted ? deadlineError() : err;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Plafond de requêtes proxifiées, par utilisateur et par minute.
 *
 * Un compte authentifié peut faire émettre au backend autant de requêtes
 * sortantes qu'il le demande : sans plafond, le proxy est un relais
 * anonymisant et un amplificateur de bande passante offerts avec chaque
 * compte.
 *
 * Le défaut est délibérément haut. La préparation hors-ligne est de loin le
 * plus gros consommateur — une extraction plus jusqu'à `perArticle` images par
 * article, à 4 requêtes simultanées (`BATCH`, `src/lib/imageCache.ts`) : avec
 * le préréglage *standard*, de l'ordre de 400 requêtes par minute. Un plafond
 * serré casserait la fonctionnalité sans gêner un abus, qui se contente d'être
 * patient : 600 laisse la marge nécessaire tout en fermant le robinet.
 *
 * ⚠️ Ce commentaire a annoncé « sous la centaine » jusqu'au 2026-09-04, chiffre
 * d'avant l'extraction côté serveur. Depuis, un balayage sur un appareil dont
 * les images sont déjà en cache n'est plus freiné que par la latence : il
 * DÉPASSE le plafond. C'est pour cela que `extractFullContent` honore
 * `Retry-After` au lieu de laisser tomber l'article en silence.
 *
 * `0` désactive complètement le contrôle, pour l'opérateur qui sait ce qu'il
 * fait. Une valeur illisible retombe sur le défaut : un plafond mal saisi ne
 * doit jamais verrouiller le proxy.
 */
export const DEFAULT_PROXY_RATE_LIMIT = 600;

export function proxyRateLimit(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.FRIRSS_PROXY_RATE_LIMIT;
  if (raw == null || raw === '') return DEFAULT_PROXY_RATE_LIMIT;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_PROXY_RATE_LIMIT;
}

// ── Ordre des middlewares : l'authentification D'ABORD ───────────────
// `express.raw` mettait jusqu'à 5 Mo en mémoire avant que qui que ce soit ait
// prouvé son identité — un inconnu pouvait donc faire allouer 5 Mo par
// requête pour finir sur un 401. L'identité se lit dans les en-têtes, elle n'a
// jamais eu besoin du corps. ⚠️ Cela ne vaut que pour les corps NON JSON : le
// lecteur JSON global (`server/index.ts`) lit et analyse un corps JSON avant
// toute route, donc avant l'authentification (un JSON malformé sans jeton
// répond 400, pas 401) — et un POST JSON relayé ici arrive vide à la cible ;
// greader n'envoie que des formulaires.
//
// De qui vient la réponse (`src/lib/upstreamMark.ts`) : `0`, FriRSS lui-même,
// jusqu'à ce que la route relaie celle de FreshRSS (`1`). Posé avant
// l'authentification, pour que ses 401 portent la marque aussi : un 401 sans
// elle vient d'un portail placé devant FriRSS.
const UPSTREAM_MARK = 'X-FriRSS-Upstream';
router.use((_req, res, next) => { res.set(UPSTREAM_MARK, '0'); next(); });
router.use(requireAuth);

// Ensuite seulement la cadence : la clé est l'identifiant de l'utilisateur, pas
// son IP — plusieurs personnes derrière un même NAT ne doivent pas se partager
// un seau, et après `requireAuth` on dispose d'une clé bien meilleure.
//
// Le middleware est EXPORTÉ, et `/api/extract` réutilise cette instance-là.
// `rateLimit()` s'alloue un `MemoryStore` neuf à chaque appel : deux appels,
// même valeur de plafond, donnent deux seaux indépendants indexés par le même
// identifiant d'utilisateur — donc le double du plafond annoncé pour un compte,
// et la protection contournable en changeant d'URL. Une seule instance
// partagée = un seul magasin, donc un seul seau : `FRIRSS_PROXY_RATE_LIMIT`
// borne ce qu'un compte peut faire émettre au backend par `/api/proxy`,
// `/api/extract`, `/api/ai`, `/api/instapaper` et la relève (`POST /api/servers/:id/actualize`,
// qui y échappait jusqu'en 1.8.0 ; le test du jeton maître passe par elle).
// Les appels sortants du SSO n'y sont pas : le retour du fournisseur est
// anonyme et a sa propre limite, par adresse (`/api/auth/oidc/callback`).
const PROXY_RATE_LIMIT = proxyRateLimit();
export const proxyRateLimiter = PROXY_RATE_LIMIT > 0
  ? rateLimit({
    windowMs: 60_000,
    max: PROXY_RATE_LIMIT,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => String(req.user.id),
    message: { error: 'Too many proxied requests, please slow down' },
  })
  : null;
if (proxyRateLimiter) router.use(proxyRateLimiter);

// Capture the raw body for any content type (greader writes are urlencoded)
// `inflate: false`, comme le lecteur JSON global : un corps compressé
// contourne la limite (elle porte sur le corps décompressé).
router.use(express.raw({ type: '*/*', limit: '5mb', inflate: false }));

// Optional public→internal target rewrites, so the backend reaches FreshRSS
// directly over the Docker network (e.g. http://freshrss:80) instead of
// hair-pinning through the public domain + reverse proxy + TLS.
//   PROXY_REWRITES="https://rss.example.com=http://freshrss:80,https://b=http://c"
const REWRITES: [string, string][] = (process.env.PROXY_REWRITES || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((pair): [string, string] | null => {
    const i = pair.indexOf('=');
    return i > 0 ? [pair.slice(0, i), pair.slice(i + 1)] : null;
  })
  .filter((p): p is [string, string] => p !== null);

/**
 * Ce qu'un journal a le droit de retenir d'une URL : son origine et son chemin.
 *
 * La requête ne sort JAMAIS, quel que soit le nom du paramètre. Une liste de
 * paramètres secrets (`token`, le jeton maître de la relève, voir
 * `../actualizeRequest.ts`) en oubliait toujours un : `sig=`,
 * `X-Amz-Signature=` des images préchargées, `q=` d'une recherche personnelle.
 * Le chemin reste : un journal réduit est utile, un journal muet ne l'est pas.
 * `URL.origin` retire au passage un identifiant écrit devant l'hôte. Une URL
 * illisible (elle peut passer le filtre `^https?://`) est coupée à la main.
 */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname === '/' ? u.origin : `${u.origin}${u.pathname}`;
  } catch {
    // Illisible : rien ne dit où s'arrête un mot de passe qui contient `/`,
    // `?` ou `#`. Avec un `@`, seul le schéma sort.
    if (url.includes('@')) return `${url.match(/^[a-z][a-z0-9+.-]*:/i)?.[0] ?? ''}//<illisible>`;
    return url.split(/[?#]/, 1)[0];
  }
}

/**
 * Ce que le journal a le droit de retenir d'une cible d'extraction : l'ORIGINE,
 * jamais le chemin.
 *
 * Le chemin d'une cible d'extraction est l'URL d'un article, donc une donnée de
 * lecture — exactement ce que le journal d'accès a cessé d'écrire
 * (`server/accessLog.ts`). Le laisser passer par `finishError` défaisait ce
 * choix sur les chemins qui se répètent le plus : un domaine d'article mort
 * (`ENOTFOUND`) est le refus le plus fréquent de cette route, et un balayage
 * hors ligne en rencontre des dizaines.
 *
 * Ce que la trace garde : l'hôte visé, qui est ce qui compte pour un balayage
 * SSRF comme pour une panne d'amont.
 */
export function loggableTarget(url: string): string {
  try { return new URL(url).origin; } catch { return '<url invalide>'; }
}

/** Une règle lue : origine et préfixe de chemin normalisés (`new URL`). */
const REWRITE_RULES = REWRITES.flatMap(([from, to]) => {
  try {
    const u = new URL(from);
    return [{ origin: u.origin, path: u.pathname.replace(/\/+$/, ''), to: to.replace(/\/+$/, '') }];
  } catch { return []; }
});

/**
 * Réécrit une URL sur la règle dont elle relève, comparées une fois analysées.
 * Par préfixe de chaîne, trois pannes : `https://rss…:8443/x` devenait
 * `http://freshrss:80:8443/x`, une URL invalide, et une cible refusée ne se
 * replie jamais (403 sur toute lecture) ; une règle à barre finale faisait
 * `http://freshrss:80x` ; une majuscule ou `:443` passaient par l'URL publique,
 * jeton maître de la relève compris. Le chemin s'arrête à une frontière : la
 * règle `/freshrss` ne couvre pas `/freshrss-autre`.
 */
export function rewriteTarget(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { return url; }
  for (const { origin, path, to } of REWRITE_RULES) {
    if (u.origin !== origin) continue;
    if (u.pathname !== path && !u.pathname.startsWith(`${path}/`)) continue;
    return to + u.pathname.slice(path.length) + u.search + u.hash;
  }
  return url;
}

// ── SSRF guard ───────────────────────────────────────────────────────
// Client-supplied targets (X-Proxy-Target) reach arbitrary external article
// URLs for "full content" extraction — that's intended. But we must NOT let a
// logged-in user point the backend at internal services (databases, cloud
// metadata, other containers). So: public hosts are allowed; private/internal
// hosts are blocked UNLESS explicitly trusted.
//
// Deux niveaux de confiance, volontairement différents :
//  - `PROXY_REWRITES` : l'ORIGINE exacte de chaque côté (schéma, hôte, port).
//    Le nom public n'a besoin d'être de confiance que pour le repli vers l'URL
//    publique, qui vise exactement cette origine. Par son nom seul, en
//    split-DNS, il ouvrait tous les ports du reverse proxy (et un côté interne
//    écrit en IP littérale tous les ports de cette IP) à tout compte.
//  - `PROXY_INTERNAL_HOSTS` : l'hôte, tous ports confondus. C'est le contrat de
//    cette variable, que l'opérateur remplit à la main.
const REWRITE_ORIGINS = new Set<string>();
for (const [from, to] of REWRITES) {
  for (const u of [from, to]) {
    try { REWRITE_ORIGINS.add(new URL(u).origin); } catch { /* ignore */ }
  }
}
const ALLOWED_INTERNAL = new Set<string>();
(process.env.PROXY_INTERNAL_HOSTS || '')
  .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  .forEach((h) => ALLOWED_INTERNAL.add(h));

/** La cible est-elle de confiance d'office ? `host` : `URL.hostname`, en minuscules et sans crochets. */
function explicitlyTrusted(target: URL, host: string): boolean {
  return ALLOWED_INTERNAL.has(host) || REWRITE_ORIGINS.has(target.origin);
}

// True if an IP *literal* is loopback / private / link-local / ULA — i.e. must
// not be reachable from a user-supplied target. Covers IPv4, IPv6 and
// IPv4-mapped IPv6 (::ffff:a.b.c.d).
export function isPrivateIp(ip: string): boolean {
  const s = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    if ([a, b, c, d].some((n) => n > 255)) return true;   // malformed → unsafe
    return a === 0 || a === 10 || a === 127                // this-net, private, loopback
      || (a === 169 && b === 254)                          // link-local + cloud metadata (169.254.169.254)
      || (a === 172 && b >= 16 && b <= 31)                 // private
      || (a === 192 && b === 168)                          // private
      || (a === 192 && b === 0 && c === 0)                 // réservé IETF (192.0.0.192 : métadonnées d'Oracle Cloud)
      || a >= 224                                          // multicast, réservé, diffusion
      // Pas 198.18.0.0/15 : des routeurs à proxy transparent y font pointer
      // tous les noms publics, plus aucun flux n'y passerait.
      || (a === 100 && b >= 64 && b <= 127);               // CGNAT
  }
  if (s === '::1' || s === '::') return true;              // loopback / unspecified
  if (s.startsWith('fc') || s.startsWith('fd')) return true; // unique local
  if (/^fe[89ab]/.test(s)) return true;                    // link-local, fe80::/10 en entier
  if (/^fe[c-f]/.test(s)) return true;                     // site-local (déprécié, fec0::/10)
  // Une IPv4 embarquée dans une IPv6 — mappée (::ffff:), compatible (::) ou
  // NAT64 (64:ff9b::) — se juge comme l'IPv4 qu'elle porte, en notation
  // pointée OU hexadécimale : `new URL()` normalise `[::ffff:127.0.0.1]` en
  // `[::ffff:7f00:1]`, que seule la forme pointée était reconnue.
  const embedded = s.match(/^(?:::ffff:|::|64:ff9b::)(?:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/);
  if (embedded) {
    if (embedded[1]) return isPrivateIp(embedded[1]);
    const hi = parseInt(embedded[2], 16), lo = parseInt(embedded[3], 16);
    return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return false;
}

// A host literal that is internal WITHOUT needing DNS: localhost, a bare name
// (Docker service, or a non-dotted form like a decimal IP), or a private IP.
export function isInternalHostLiteral(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (!h.includes('.') && !h.includes(':')) return true;  // bare name / decimal-encoded IP
  return isPrivateIp(h);
}

// Fast, synchronous literal check for the request handler (obvious internal
// targets → immediate 403). The authoritative resolve-based check runs in
// fetchUpstream, on every request AND every redirect hop.
export function targetAllowedLiteral(rawTarget: string): boolean {
  let target: URL;
  try { target = new URL(rawTarget); } catch { return false; }
  const host = target.hostname;
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (explicitlyTrusted(target, h)) return true;
  return !isInternalHostLiteral(host);
}

/**
 * Le jeton FreshRSS de `serverUrl` a-t-il le droit d'accompagner `rawTarget` ?
 *
 * La question se pose à chaque requête proxifiée, et la réponse doit être NON
 * pour toute cible que l'utilisateur n'a pas lui-même choisie. Or les URL
 * d'images d'articles et de favicons viennent du CONTENU DES FLUX : celui qui
 * publie un flux choisit donc la cible, et `client.ts` attache `X-Server-Id` à
 * toutes ses requêtes sans distinction.
 *
 * D'où une comparaison d'ORIGINES ANALYSÉES, jamais de préfixe de chaîne. Un
 * `startsWith(srv.url)` acceptait deux hôtes étrangers :
 *   - `https://rss.example.com.attacker.tld/` — un sous-domaine de l'attaquant
 *     qui commence par la chaîne attendue ;
 *   - `https://rss.example.com@attacker.tld/` — où tout ce qui précède le « @ »
 *     n'est qu'un userinfo, l'hôte réel étant `attacker.tld`.
 * Dans les deux cas le jeton greader — un accès complet au compte FreshRSS de
 * la victime — partait chez un tiers.
 *
 * Le chemin est comparé avec une frontière explicite, pour la même raison en
 * plus petit : un serveur déclaré sous `/freshrss` ne couvre pas
 * `/freshrss-public`.
 */
export function targetBelongsToServer(serverUrl: string, rawTarget: string): boolean {
  let target: URL;
  let server: URL;
  try {
    target = new URL(rawTarget);
    server = new URL(serverUrl);
  } catch {
    return false;
  }
  if (target.origin !== server.origin) return false;
  const base = stripTrailingSlashes(server.pathname);
  return target.pathname === base || target.pathname.startsWith(`${base}/`);
}

/**
 * Cible refusée. Exportée pour que `/api/extract` lève EXACTEMENT le même
 * échec que le proxy et le fasse repartir par `finishError` : un seul 403, un
 * seul corps, une seule ligne de journal, décrits à un seul endroit.
 */
export class BlockedTargetError extends Error {}

/**
 * Résolution SANS RÉPONSE : le résolveur n'a rien dit du tout, ni « publique »
 * ni « privée ». Une réponse DÉFINITIVE « ce nom n'existe pas » n'en est pas
 * une — voir `lookupFailure`, qui fait le tri.
 *
 * C'est une SOUS-CLASSE de `BlockedTargetError`, et délibérément : sur le
 * chemin de l'appel SORTANT, rien ne change. `fetchUpstream` ne se replie
 * toujours pas dessus — un hôte qu'on ne sait pas situer n'est jamais joint.
 *
 * ⚠️ **Le statut rendu, lui, diffère depuis le 2026-09-04 : 503, pas 403.**
 * L'argument d'oracle qui justifiait de les confondre (« un code à part
 * apprendrait par différence qu'un 403 signifie : cet hôte résout vers le
 * réseau interne ») ne tient pas à la relecture. Ce type-ci ne se produit QUE
 * lorsque le résolveur n'a rien dit du tout ; il n'est donc pas une
 * classification de la cible mais un fait sur le résolveur, et il ne révèle
 * rien de la topologie interne — d'autant qu'un attaquant qui sonde un hôte
 * dont il tient le DNS connaît déjà le classement qu'il en attend.
 *
 * Le coût de la confusion, lui, était réel et régulier : sous musl (la libc de
 * l'image de production) une seule tentative de résolution dure déjà
 * `LOOKUP_TIMEOUT_MS`, donc un paquet DNS perdu — qui aboutissait autrefois au
 * second essai — rend `ETIMEDOUT`, et l'écran de rattachement d'un serveur
 * FreshRSS annonçait alors à l'utilisateur que **son hôte est refusé**, avec la
 * marche à suivre de `PROXY_INTERNAL_HOSTS` en prime. Une erreur qui accuse une
 * cause qu'elle n'a pas vérifiée : exactement ce que ce dépôt s'interdit.
 *
 * Le type sert donc à deux postes : ici, pour que la réponse dise la vérité, et
 * dans la garde pré-cache de `/api/extract`, qui sert quand même son cache
 * quand le résolveur bafouille.
 */
export class UnresolvedTargetError extends BlockedTargetError {}

/**
 * Adresse ILLISIBLE : une espace dans le nom, un port hors limites. Refusée
 * comme les autres (403), mais dite pour ce qu'elle est : l'écran accusait le
 * réseau interne et conseillait `PROXY_INTERNAL_HOSTS`. Elle ne révèle rien :
 * le refus vient de l'écriture seule, sans regarder où elle mène.
 */
export class UnreadableTargetError extends BlockedTargetError {}

/**
 * Attente maximale d'une résolution avant de la tenir pour sans réponse.
 *
 * `dns.promises.lookup` n'accepte aucun délai : la borne réelle est le budget
 * de reprise du résolveur du système — sous musl, la libc de l'image de
 * production, 5 s par tentative et 2 tentatives par serveur de noms, soit une
 * dizaine de secondes d'immobilité. La garde étant désormais devant CHAQUE
 * extraction, y compris celles que le cache aurait servies sans réseau, ce
 * n'est plus une attente acceptable.
 *
 * Ce que ce plafond borne : UNE résolution, pas la réponse rendue à
 * l'appelant. Une requête qui en déclenche plusieurs les additionne — un échec
 * de cache sur `/api/extract` en fait deux (la garde pré-cache, puis
 * `fetchUpstream`, plus une par saut de redirection) : 10 s avant la première
 * ligne du corps SANS redirection, et jusqu'à ~35 s au bout des
 * `MAX_REDIRECTS` (5) sauts, qui portent le compte à 1 + 6 résolutions. Le
 * chiffre de 10 s seul, longtemps écrit ici trois mots après la clause qui
 * énumère les sauts, décrivait le meilleur cas comme s'il était le plafond.
 * Ce qu'il ne borne PAS non plus : le fil de `libuv`. `dns.lookup` s'exécute
 * sur le pool de threads (4 par défaut — `UV_THREADPOOL_SIZE` n'est fixé nulle
 * part — et partagé avec les entrées-sorties fichier et la cryptographie), et
 * abandonner l'attente ne rend pas le fil, qui reste pris jusqu'à ce que le
 * résolveur abandonne à son tour.
 * Un résolveur en panne continue donc de coûter des fils occupés ; il ne coûte
 * plus des requêtes immobiles. Le refermer complètement demanderait de passer
 * à `dns.promises.resolve4/6` (c-ares, hors pool), qui ignore `/etc/hosts` et
 * ne suit pas les règles de résolution du système : à ne pas troquer à la
 * légère dans la fonction qui garde toutes les sorties du backend.
 */
export const LOOKUP_TIMEOUT_MS = 5_000;

/**
 * `dns.promises.lookup(host, { all: true })`, borné dans le temps.
 *
 * Le perdant de la course garde ses gestionnaires (`Promise.race` en attache
 * un à chacune) : une résolution qui échoue après le délai ne devient pas un
 * rejet non traité.
 *
 * Le rejet du minuteur porte un `code`, comme celui d'un vrai échec de
 * résolution : c'est `lookupFailure` qui classe les deux, et un rejet sans
 * code y passerait pour un nom inexistant.
 */
async function lookupWithTimeout(host: string): Promise<dns.LookupAddress[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      dns.promises.lookup(host, { all: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(Object.assign(new Error('dns lookup timed out'), { code: 'ETIMEDOUT' })),
          LOOKUP_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Codes de résolution qui disent « réessaie » — les seuls à valoir une panne.
 *
 * Ce sont les trois seuls que ce chemin puisse recevoir pour une absence de
 * réponse : `EAI_AGAIN` (rcode SERVFAIL, ou délai total épuisé), `EAI_FAIL`
 * (les autres rcodes d'échec — FORMERR, NOTIMP, et surtout REFUSED, celui d'un
 * résolveur filtrant qui redémarre) et le dépassement de `LOOKUP_TIMEOUT_MS`,
 * dont le rejet porte `ETIMEDOUT`.
 *
 * Le reste est une réponse DÉFINITIVE : le résolveur a parlé. Ses deux formes —
 * NXDOMAIN, et « ce nom existe mais n'a pas d'adresse » — arrivent ici sous un
 * SEUL code, `ENOTFOUND` : Node relabellise `UV_EAI_NONAME` et `UV_EAI_NODATA`
 * avant qu'aucun appelant ne les voie. C'est ce qui rend la liste ci-dessus
 * sûre — aucun de ses codes ne peut accompagner une réponse du résolveur.
 *
 * `ESERVFAIL` en a été retiré le 2026-09-04 : c'est un code de **c-ares**, que
 * seul `dns.resolve*` produit — jamais appelé dans ce dépôt — et qui ne figure
 * même pas dans la table d'erreurs de libuv (`util.getSystemErrorMap()`). Il
 * n'a donc jamais rien classé : la liste réelle se réduisait à `EAI_AGAIN` et
 * au délai, et une panne rendant `EAI_FAIL` valait un 403.
 */
const TRANSIENT_LOOKUP_CODES = new Set(['EAI_AGAIN', 'EAI_FAIL', 'ETIMEDOUT']);

/**
 * Classe un échec de résolution : panne du résolveur, ou nom inexistant ?
 *
 * La distinction ne sert QUE la garde pré-cache d'`/api/extract` (voir
 * `UnresolvedTargetError`), et elle y est décisive. Un nom qui n'existe pas
 * n'est pas un hoquet : c'est l'état STABLE d'un hôte interne au nom pointé
 * qu'on vient de retirer de `PROXY_REWRITES`, ou dont le conteneur ne voit
 * plus le résolveur interne. C'est aussi — et bien plus souvent, dans un
 * lecteur de flux — l'état stable d'un hôte d'article PUBLIC dont le domaine a
 * expiré ou déménagé : son entrée de cache chaude, autrefois rendue hors
 * ligne, répond désormais 403. Ce 403-là est le plus fréquent de la route, et
 * il est voulu. Tout ranger dans « on ne sait pas » faisait
 * ressortir son entrée de cache — écrite du temps où il était autorisé — en
 * 200 vers n'importe quel compte de l'instance pendant tout `CACHE_TTL` :
 * exactement le trou pour lequel la garde a été avancée devant le cache.
 *
 * D'où un tri par liste POSITIVE : seuls les codes transitoires deviennent une
 * panne ; un code inconnu est traité comme un refus. Le troc est asymétrique —
 * refuser un nom qui n'existe pas ne coûte qu'une lecture de cache qu'on
 * n'aura pas, le servir peut livrer un contenu interne.
 *
 * ⚠️ **Réserve, à connaître** : une panne franche n'est pas toujours reconnue
 * pour telle. Sous musl — la libc de l'image de production — un échec d'ENVOI
 * de la requête (`resolv.conf` illisible, socket refusé, aucun serveur de noms
 * configuré) rend `EAI_SYSTEM`, que libuv ne transmet pas tel quel : sa
 * traduction le remplace par l'`errno` du moment, donc par un code quelconque,
 * absent de la liste ci-dessus. Cette panne-là est donc classée en refus, et
 * une extraction répond 403 là où le cache aurait suffi. Le troc est assumé
 * dans ce sens-là : c'est la disponibilité qui cède, jamais la garde.
 *
 * *(La réserve écrite ici jusqu'au 2026-09-04 nommait `EAI_NONAME` — une chaîne
 * que ce code ne reçoit jamais, Node la relabellisant en `ENOTFOUND` — et
 * prêtait à musl un repliement qu'elle ne fait pas : `EAI_NONAME` est sa
 * réponse NXDOMAIN, le cas définitif, pas un échec replié.)*
 *
 * ⚠️ **Et dans l'autre sens, la fenêtre n'est pas close** : sur la branche
 * transitoire, le repli sert le cache d'extraction — global à l'instance — y
 * compris pour un hôte interne AUTREFOIS autorisé, la seule classe d'entrées
 * qui puisse porter du contenu interne (`explicitlyTrusted` court-circuite la
 * résolution au moment de l'écriture). Le tri par liste positive a ramené cette
 * fenêtre de « toujours » à « tant que le résolveur bafouille » ; il ne la
 * referme pas. Limite connue et acceptée.
 */
function lookupFailure(host: string, err: unknown): BlockedTargetError {
  const code = (err as { code?: unknown } | null)?.code;
  return TRANSIENT_LOOKUP_CODES.has(String(code))
    ? new UnresolvedTargetError(host)
    : new BlockedTargetError(host);
}

// Throws BlockedTargetError if `rawUrl` must not be fetched. Trusted targets
// (origins of PROXY_REWRITES, hosts of PROXY_INTERNAL_HOSTS) pass. Otherwise the host is
// rejected if it is an internal literal, OR if it RESOLVES to a private IP —
// which defeats `10.x.x.x.nip.io` and DNS records aimed at the internal
// network (a string-only check missed those).
//
// Exportée : `/api/extract` doit refuser une cible AVANT de lire son cache
// (clé globale à l'instance, voir sa route), et `targetAllowedLiteral` ne
// suffit pas à ce poste — il ne connaît que `localhost`, les noms SANS point et
// les IP littérales. Un hôte interne au nom POINTÉ (`nas.example.com`, un
// `.lan`, un `*.svc.cluster.local`) lui est invisible ; seule la résolution
// ci-dessous sait le classer.
//
// `trustedHosts` : hôtes de confiance propres à CET appel, en plus de
// `PROXY_INTERNAL_HOSTS` — l'émetteur OIDC fixé par l'administrateur
// (`server/oidc.ts`), que le split-DNS d'un réseau local résout en IP privée
// depuis le conteneur. La confiance porte sur l'hôte nommé, pas sur la
// requête : un saut de redirection vers un autre hôte privé reste refusé.
export async function assertTargetSafe(rawUrl: string, trustedHosts: readonly string[] = []): Promise<void> {
  let target: URL;
  try { target = new URL(rawUrl); } catch { throw new UnreadableTargetError('bad-url'); }
  const host = target.hostname;
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (explicitlyTrusted(target, h)) return;
  if (trustedHosts.some((t) => t.toLowerCase() === h)) return;
  if (isInternalHostLiteral(host)) throw new BlockedTargetError(host);
  let addrs: dns.LookupAddress[];
  try {
    addrs = await lookupWithTimeout(host);
  } catch (err) {
    // Résolution ratée, on ne sait pas où l'on va : on n'y va pas. Le TYPE de
    // l'erreur dit seulement POURQUOI, et seule la garde pré-cache
    // d'`/api/extract` s'en sert — elle qui, justement, ne va nulle part.
    // Partout ailleurs c'est un refus comme un autre : même 403, même journal,
    // aucun repli.
    throw lookupFailure(host, err);                       // unresolvable → block
  }
  if (addrs.some((a) => isPrivateIp(a.address))) throw new BlockedTargetError(host);
}

// A greader READ endpoint whose response is worth caching (article lists,
// subscription list, unread counts, tag list). Excludes the CSRF write token.
// Jugé sur le CHEMIN : la chaîne brute laissait passer toute URL publique qui
// portait `/reader/api/0/` dans sa requête.
function isCacheableRead(method: string, target: string): boolean {
  if (method !== 'GET') return false;
  let path: string;
  try { path = new URL(target).pathname; } catch { return false; }
  return path.includes('/reader/api/0/') && !path.includes('/reader/api/0/token');
}

export interface FetchUpstreamOpts {
  method?: string;
  headers?: Record<string, string>;
  body?: Buffer | string;
  /** Aborts the request (and any redirect hop still in flight) when triggered. */
  signal?: AbortSignal;
  /** Per-hop timeout override. Defaults to TIMEOUT_MS when omitted. */
  timeoutMs?: number;
  /** Hosts this call may reach even if they resolve privately — see `assertTargetSafe`. */
  trustedHosts?: readonly string[];
  /**
   * When false, a 3xx response is returned as-is instead of being chased.
   * Defaults to true (existing behaviour). Sensitive non-GET calls that carry
   * credentials in the body should pass false: chasing a redirect can
   * downgrade the request to a bodyless GET (see the 301/302/303 handling
   * below), silently dropping those credentials from the retried request.
   */
  followRedirects?: boolean;
  /**
   * When true, a redirect that leaves the starting origin (other than the
   * http → https upgrade of the same host) is returned as-is instead of being
   * chased. For a body that carries a secret — a greader write signed with the
   * write token: a 307/308 keeps the body, and dropping `Authorization` does
   * not drop it.
   */
  bodyStaysOnOrigin?: boolean;
  /**
   * When false, an unreachable internal target (`PROXY_REWRITES`) is NOT
   * retried at its public URL. For calls that carry a secret IN the URL (the
   * refresh's master token): the rewrite exists to keep it off the public
   * reverse proxy, whose access log the fallback would have filled.
   */
  publicFallback?: boolean;
}

/**
 * Fetch an upstream URL with the public→internal rewrite and an automatic
 * fallback to the original (public) URL if the internal target is unreachable.
 * Reused by the background sync worker. Returns the fetch Response or throws.
 */
const MAX_REDIRECTS = 5;

export async function fetchUpstream(
  rawTarget: string,
  { method = 'GET', headers = {}, body, signal, timeoutMs, followRedirects = true, trustedHosts = [], publicFallback = true, bodyStaysOnOrigin = false }: FetchUpstreamOpts = {}
): Promise<Response> {
  const target = rewriteTarget(rawTarget);

  // Follow redirects manually so we can re-run the SSRF check on every hop
  // (a public page must not be able to bounce us into the internal network).
  async function attempt(startUrl: string): Promise<Response> {
    let url = startUrl;
    let curMethod = method;
    let curHeaders = { ...headers };
    let curBody = body;
    // Renseigné APRÈS le premier `assertTargetSafe` : `new URL()` levait ici un
    // `TypeError` brut pour une URL malformée (`https://`, qui passe pourtant
    // le filtre `^https?://`), avant que `BlockedTargetError` puisse être
    // levée — l'appelant classait alors en 502 ce que le proxy classe en 403.
    let startOrigin = '';

    for (let hop = 0; ; hop++) {
      await assertTargetSafe(url, trustedHosts);
      if (hop === 0) startOrigin = new URL(url).origin;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs ?? TIMEOUT_MS);
      // Combine the caller's signal into this hop's controller so a caller
      // abort (or the caller's own timeout) cancels the in-flight request too.
      const onCallerAbort = () => controller.abort(signal!.reason);
      if (signal) {
        if (signal.aborted) controller.abort(signal.reason);
        else signal.addEventListener('abort', onCallerAbort);
      }
      let resp: Response;
      try {
        resp = await fetch(url, { method: curMethod, headers: curHeaders, body: curBody as BodyInit | undefined, redirect: 'manual', signal: controller.signal });
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onCallerAbort);
      }

      const loc = resp.status >= 300 && resp.status < 400 ? resp.headers.get('location') : null;
      if (!loc || hop >= MAX_REDIRECTS || !followRedirects) return resp;

      const next = new URL(loc, url);
      // Don't leak the FreshRSS token on redirect. It follows the same origin,
      // and the upgrade http → https on the same host and default ports (a
      // server saved as http:// behind a proxy that redirects, as Caddy always
      // does). Anything else drops it — an https → http hop on the same host
      // included, which comparing hosts used to let through in clear.
      const prev = new URL(startOrigin);
      const upgrade = prev.protocol === 'http:' && next.protocol === 'https:'
        && prev.hostname === next.hostname && prev.port === '' && next.port === '';
      // Le corps signé ne suit pas : la redirection est rendue telle quelle.
      if (next.origin !== startOrigin && !upgrade && bodyStaysOnOrigin && curBody !== undefined) return resp;
      // The redirect's own body is never read: cancel it, or undici holds the
      // socket until garbage collection (see `routes/extract.ts`).
      resp.body?.cancel().catch(() => {});
      if (next.origin !== startOrigin && !upgrade) delete curHeaders.Authorization;
      startOrigin = next.origin;
      // Per fetch semantics: 303 (and 301/302 on a non-GET) → GET without body.
      if (resp.status === 303 || ((resp.status === 301 || resp.status === 302) && curMethod !== 'GET' && curMethod !== 'HEAD')) {
        curMethod = 'GET';
        curBody = undefined;
      }
      url = next.toString();
    }
  }

  try {
    return await attempt(target);
  } catch (err) {
    if (err instanceof BlockedTargetError) throw err;     // never fall back a blocked target
    const e = err as { name?: string; cause?: { code?: string }; message?: string };
    if (target !== rawTarget && e.name !== 'AbortError' && publicFallback) {
      console.warn('Proxy rewrite unreachable (%s), falling back to public:', e.cause?.code || e.name, redactUrl(target));
      return await attempt(rawTarget);
    }
    // Repli interdit (le jeton est dans l'URL de la relève) : sans cette ligne,
    // l'opérateur ne voyait qu'un « fetch failed », sans savoir que l'adresse
    // interne de `PROXY_REWRITES` en était la cause.
    if (target !== rawTarget && e.name !== 'AbortError') {
      console.warn('Proxy rewrite unreachable (%s), no public fallback for this request:', e.cause?.code || e.name, redactUrl(target));
    }
    throw err;
  }
}

router.all('/', async (req, res) => {
  const rawTarget = req.header('x-proxy-target');
  if (!rawTarget || !/^https?:\/\//i.test(rawTarget)) {
    return res.status(400).json({ error: 'Invalid or missing X-Proxy-Target' });
  }
  // SSRF guard (fast literal pre-check; the resolve-based check runs in
  // fetchUpstream, on the real target and every redirect hop).
  //
  // Le refus passe par `finishError` — et pas par un `res.status(403)` écrit
  // ici — pour qu'il soit JOURNALISÉ comme celui de la garde par résolution.
  // C'est ce pré-contrôle qui attrape les sondes les plus bruyantes
  // (`http://127.0.0.1:6379/`, un nom de service nu, une IP privée) : les
  // laisser repartir en silence vidait de son sens la trace promise côté
  // serveur. Le corps, lui, ne nomme toujours pas la cible.
  if (!targetAllowedLiteral(rawTarget)) {
    return finishError(res, URL.canParse(rawTarget) ? new BlockedTargetError(rawTarget) : new UnreadableTargetError(rawTarget), rawTarget);
  }

  const headers: Record<string, string> = {};
  // ── FreshRSS auth: injected server-side from the DB ──
  // The token never leaves the backend. The client only sends X-Server-Id;
  // we look up that server's (encrypted) token and attach it — but ONLY when
  // the target is that server's own URL, never an external article URL
  // (extraction), so the token can't leak to third-party sites.
  const serverId = parseId(req.header('x-server-id'));
  // La cible est-elle un serveur du compte ? Décide aussi de la mise en cache.
  let ownServerTarget = false;
  // Empreinte de ce qui produit le jeton d'écriture (voir `../writeToken.ts`).
  let tokenStamp = '';
  // Clé de la mémoire des jetons : l'id LU EN BASE, pas l'en-tête. SQLite
  // fait correspondre « 01 », « 1.0 », « 1e0 » au serveur 1 ; chaque variante
  // aurait créé une entrée et évincé les jetons des autres comptes.
  let writeTokenKey = '';
  // L'id du serveur lu en base et son identité (adresse, utilisateur FreshRSS)
  // à cet instant : ils entrent dans la clé du cache des listes.
  let cacheServerId = 0;
  let cacheIdentity = '';
  if (serverId) {
    const srv = db.prepare('SELECT id, url, freshrss_user, freshrss_token FROM servers WHERE id = ? AND user_id = ?')
      .get(serverId, req.user.id) as { id: number; url: string; freshrss_user: string; freshrss_token: string | null } | undefined;
    if (srv) { writeTokenKey = `${req.user.id}:${srv.id}`; cacheServerId = srv.id; cacheIdentity = serverCacheIdentity(srv.url, srv.freshrss_user); }
    ownServerTarget = !!srv && targetBelongsToServer(srv.url, rawTarget);
    if (srv && srv.freshrss_token && ownServerTarget) {
      const tok = decrypt(srv.freshrss_token);
      if (tok) headers.Authorization = `GoogleLogin auth=${tok}`;
      tokenStamp = `${srv.freshrss_token}\n${srv.url}`;
    }
  }

  // ── Un chemin qui remonte d'un segment ne part pas vers le serveur du compte ──
  // `reader/api/0/x/..%2Ftoken` : l'analyseur d'URL y voit un seul segment,
  // nginx décode `%2F` puis résout `..`, et FreshRSS rendait le VRAI jeton
  // d'écriture (C-02). Refusé avant tout envoi, quel que soit le verbe : il
  // pouvait aussi sortir du préfixe du serveur avec `Authorization`.
  if (ownServerTarget && hasDotSegment(rawTarget)) {
    return res.status(400).json({ error: 'X-Proxy-Target path contains a dot segment' });
  }

  // ── Jeton d'écriture : son corps ne sort jamais du serveur ──
  // FreshRSS le calcule comme la partie secrète de `Auth=` : le relayer
  // redonnait le jeton FreshRSS complet au navigateur (L-38). Un client resté
  // sur l'ancien code le lit encore : il reçoit un jeton factice, que la
  // signature ci-dessous remplace. Tout verbe, toute forme du chemin
  // (`isWriteTokenPath`) : FreshRSS ne regarde ni l'un ni l'autre.
  if (headers.Authorization && isWriteTokenPath(rawTarget)) {
    res.set('Cache-Control', 'no-store');
    res.type('text/plain');
    return res.status(200).send(`${WRITE_TOKEN_PLACEHOLDER}\n`);
  }
  const accept = req.header('x-proxy-accept');
  if (accept) headers.Accept = accept;
  // La page d'un article que le repli du navigateur demande quand le serveur
  // n'a pas pu la lire : même agent que l'extraction (`../userAgent.ts`),
  // sans quoi Node envoie « node », que TechCrunch refuse (#18). Les autres
  // usages du proxy (flux, API, images) gardent le leur.
  if (accept && /^\s*text\/html\b/i.test(accept)) headers['User-Agent'] = EXTRACT_USER_AGENT;
  // Offline image prefetch: many CDNs refuse a bare server-side request
  // (hotlink protection answers 403 unless the Referer looks like the image's
  // own site). The Referer is derived from the target itself, never taken from
  // the client, so this cannot be used to forge an arbitrary one.
  if (req.header('x-proxy-image')) {
    try {
      const origin = new URL(rawTarget).origin;
      headers.Referer = `${origin}/`;
      headers['User-Agent'] =
        'Mozilla/5.0 (compatible; FriRSS offline prefetch; +https://github.com/Fripix/Frirss)';
    } catch { /* target already validated above; ignore */ }
  }
  const ct = req.header('content-type');
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && req.body && req.body.length;
  if (hasBody && ct) headers['Content-Type'] = ct;
  // Écriture greader vers un serveur du compte : le serveur la signe (voir
  // plus bas). L'URL de `/token` voisine, ou `null` si l'écriture ne se signe pas.
  const tokenUrl = headers.Authorization && isGreaderWrite(req.method, rawTarget) && isSignableContentType(ct)
    ? writeTokenUrl(rawTarget)
    : null;

  // Seule la lecture d'un serveur du compte : le chemin seul décidait, et
  // n'importe quel hôte qui servait `/reader/api/0/` écrivait jusqu'à
  // `MAX_CACHED_BODY_BYTES` par URL dans le Redis — partagé avec l'hôte. Ce
  // n'est pas une preuve de confiance (un compte enregistre l'hôte qu'il veut) :
  // ce qui entre vraiment dans Redis passe aussi par `cacheableEntry`.
  const cacheable = cacheEnabled && ownServerTarget && isCacheableRead(req.method, rawTarget);
  // La clé porte le serveur : deux serveurs du compte à la même adresse (deux
  // utilisateurs FreshRSS) partageaient sinon leurs listes (M-09). Et son
  // identité au départ : une réponse de l'ancien compte, arrivée après un
  // changement d'utilisateur et sa purge, tombe sous une clé que personne ne
  // relit (relecture 1.9.0, voir `cacheKey`).
  const key = cacheable ? cacheKey(req.user.id, cacheServerId, cacheIdentity, rawTarget) : null;

  // ── Cache-only read: instant paint, no FreshRSS round-trip ──
  //
  // EXCEPTION assumée au principe « refuser avant de lire le cache » que
  // `/api/extract` applique : ici, seul le pré-contrôle littéral ci-dessus est
  // passé, `assertTargetSafe` ne tourne pas, et un hôte interne au nom POINTÉ
  // retiré de `PROXY_INTERNAL_HOSTS` peut donc encore se faire rendre son
  // entrée. Ce qui la rend étroite, contrairement au cache d'extraction : la
  // clé porte l'identifiant de l'utilisateur et celui de SON serveur
  // (`cacheKey(req.user.id, cacheServerId, cacheIdentity, …)`) et
  // `isCacheableRead` exige un GET sur `/reader/api/0/` — l'appelant ne peut
  // donc relire que ce que SON compte a lui-même mis en cache du temps où
  // l'hôte était autorisé, jamais le travail d'un autre. Y placer la garde
  // complète coûterait une résolution DNS sur le chemin de peinture instantanée
  // de l'application, celui qui doit répondre sans réseau : le troc n'en vaut
  // pas la peine pour ce périmètre-là.
  if (req.header('x-cache-only')) {
    if (!key) return res.status(204).end();
    const cached = await cacheGet(key);
    if (cached == null) return res.status(204).end();
    res.set('Content-Type', 'application/json');
    res.set('X-From-Cache', '1');
    return res.status(200).send(cached);
  }

  // ── Live request ──
  // Échéance totale (voir `PROXY_TOTAL_TIMEOUT_MS`). Avant les en-têtes, le
  // signal fait rejeter `fetchUpstream` (saut en cours, sauts suivants et
  // repli compris) et `finishError` répond 504. Pendant une lecture
  // bufferisée, `readBodyText` rejette de même : les en-têtes ne sont pas
  // encore partis, le 504 reste possible. Pendant un corps relayé en flux, en
  // revanche, le statut amont est DÉJÀ parti : un 504 n'est plus exprimable,
  // on coupe donc le flux et la connexion — le client voit une réponse
  // tronquée, ce qui vaut toujours mieux qu'une attente sans fin.
  const deadline = new AbortController();
  let relay: Readable | null = null;
  const timer = setTimeout(() => {
    deadline.abort(deadlineError());
    if (!relay) return;
    relay.destroy();
    if (res.headersSent) {
      console.warn('Proxy error:', 'timeout →', loggableTarget(rawTarget));
      res.destroy();
    } else finishError(res, deadlineError(), rawTarget);
  }, PROXY_TOTAL_TIMEOUT_MS);
  // `close` suit aussi une réponse terminée normalement : le minuteur est alors
  // levé. Un client parti en route d'une LECTURE libère l'amont au passage, au
  // lieu de laisser un corps retenu tenir la connexion jusqu'à l'échéance.
  //
  // Une ÉCRITURE, jamais : FreshRSS traite peut-être encore un `edit-tag` ou un
  // « tout marquer lu », et le navigateur coupe souvent juste après le geste
  // (PWA iOS passée en arrière-plan, bascule wifi → réseau mobile). Avant
  // l'échéance totale, le serveur menait l'écriture à terme quoi qu'il arrive ;
  // l'annuler ici la laisserait à moitié faite. Le minuteur reste armé : c'est
  // lui qui borne ce cas.
  const releasable = req.method === 'GET' || req.method === 'HEAD';
  res.on('close', () => {
    if (res.writableFinished) { clearTimeout(timer); return; }
    if (!releasable) return;
    clearTimeout(timer);
    relay?.destroy();
    deadline.abort(deadlineError());
  });

  // « Lu » ou « non lu » derrière un « Tout lu » que FreshRSS n'a pas fini : la page
  // qui l'a demandé attend d'elle-même, mais rechargée entre-temps elle n'en sait
  // plus rien, et la fin du marquage effaçait le « non lu » fait après lui.
  // Dans l'échéance de cette requête : dépassée, le geste reste à renvoyer.
  if (tokenUrl && isReadWrite(rawTarget, req.body)) await bulkMarksDone(writeTokenKey, deadline.signal);
  if (deadline.signal.aborted) return finishError(res, deadlineError(), rawTarget);
  const markDone = tokenUrl && isBulkMark(rawTarget) ? bulkMarkStarted(writeTokenKey) : null;

  let upstream: Response;
  try {
    upstream = tokenUrl
      ? await signedWrite(rawTarget, tokenUrl, writeTokenKey, tokenStamp)
      : await fetchUpstream(rawTarget, {
        method: req.method,
        headers,
        body: hasBody ? req.body : undefined,
        signal: deadline.signal,
      });
  } catch (err) {
    if (err instanceof WriteTokenRefusedError) {
      res.set(UPSTREAM_MARK, '1'); // son statut est celui de FreshRSS
      return res.status(err.status).json({ error: 'FreshRSS refused the write token request' });
    }
    return finishError(res, err, rawTarget);
  } finally {
    markDone?.();
  }
  if (tokenUrl && upstream.status >= 300 && upstream.status < 400) {
    // Redirection vers une autre origine : le corps signé ne l'a pas suivie
    // (`bodyStaysOnOrigin`). Relayée, le navigateur la suivrait lui-même.
    upstream.body?.cancel().catch(() => {});
    console.warn('Proxy: signed write redirected off its origin →', redactUrl(rawTarget));
    return res.status(502).json({ error: 'Upstream request failed' });
  }

  /**
   * Écriture signée par le serveur, avec une seule reprise. Le `T` du client
   * (factice ou absent) est remplacé. Un jeton pris en MÉMOIRE et refusé est
   * redemandé, et l'écriture rejouée une fois — seulement s'il a changé :
   * FreshRSS le dérive des identifiants, le même jeton reposerait le même
   * refus et doublerait l'écriture. Si le nouveau ne peut pas être obtenu,
   * c'est le refus d'ORIGINE qui est rendu : lui seul décrit l'écriture.
   */
  async function signedWrite(target: string, url: string, key: string, stamp: string): Promise<Response> {
    const obtain = () => fetchWriteTokenOnce(key, stamp, () => requestWriteToken(url, headers.Authorization ?? '', deadline.signal));
    const send = (token: string) => fetchUpstream(target, {
      method: req.method,
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: signFormBody(hasBody ? req.body : undefined, token),
      signal: deadline.signal,
      bodyStaysOnOrigin: true,
    });
    const remembered = cachedWriteToken(key, stamp);
    const first = await send(remembered ?? await obtain());
    if (remembered === null || !isStaleWriteTokenStatus(first.status)) return first;
    forgetWriteToken(key);
    let fresh: string;
    try {
      fresh = await obtain();
    } catch (err) {
      if (deadline.signal.aborted) { first.body?.cancel().catch(() => {}); throw err; }
      return first;
    }
    if (fresh === remembered) return first;
    first.body?.cancel().catch(() => {});
    return send(fresh);
  }
  if (deadline.signal.aborted) {
    // En-têtes arrivés à l'instant même de l'échéance : le corps n'est pas lié
    // au signal (le délai par saut s'arrête aux en-têtes), il faut le libérer.
    upstream.body?.cancel().catch(() => {});
    return finishError(res, deadlineError(), rawTarget);
  }

  const ctype = upstream.headers.get('content-type');
  // Requête d'image : une image et rien d'autre, bornée (voir
  // `MAX_PROXIED_IMAGE_BYTES`). Refusée sur les en-têtes quand elle le permet,
  // pour ne pas tirer un octet de plus de l'amont.
  const image = !!req.header('x-proxy-image');
  if (image && !upstream.ok) {
    // Le client n'a besoin que de l'échec : le corps d'une page d'erreur
    // (parfois la même vidéo) n'est pas relayé, il serait gardé en mémoire.
    upstream.body?.cancel().catch(() => {});
    if (ownServerTarget) res.set(UPSTREAM_MARK, '1');
    return res.status(upstream.status).end();
  }
  if (image) {
    const declared = Number(upstream.headers.get('content-length'));
    const refusal = !isImageLikeType(ctype) ? 415 : declared > MAX_PROXIED_IMAGE_BYTES ? 413 : 0;
    if (refusal) {
      upstream.body?.cancel().catch(() => {});
      return res.status(refusal).json({ error: refusal === 415 ? 'Not an image' : 'Image too large' });
    }
  }
  if (ctype) res.set('Content-Type', ctype);

  const claim = cacheable && upstream.ok ? claimCacheRead(req.user.id) : null;
  if (claim) {
    // Buffer so we can store a trimmed copy; send the full response untouched.
    let text: string;
    try {
      text = await readBodyText(upstream, deadline.signal);
    } catch (err) {
      claim.done(0);
      return finishError(res, err, rawTarget);
    }
    claim.done(Buffer.byteLength(text));
    res.set(UPSTREAM_MARK, '1'); // `cacheable` : c'est le serveur enregistré
    res.status(upstream.status);
    // `send(texte)` analyse le type pour y poser le charset, et lève, avant
    // d'avoir rien envoyé, sur un type mal formé (`application/json;;`) : les
    // octets partent alors avec le type tel quel, comme en flux plus bas.
    try { res.send(text); } catch (err) {
      if (res.headersSent) throw err;
      res.send(Buffer.from(text));
    }
    if (key) {
      // Une page devenue trop grosse retire l'ancienne : elle restait servie
      // jusqu'au TTL, peinte à chaque ouverture avant la revalidation. Pas un
      // corps illisible : une page de maintenance en 200, le temps d'un
      // incident, ne coûte pas la bonne entrée (une panne en 502 non plus).
      const entry = cacheableEntry(text);
      if (entry !== null) cacheSet(key, entry); // fire-and-forget
      else if (Buffer.byteLength(text) > MAX_CACHED_ENTRY_BYTES) cacheDel(key);
    }
    return;
  }

  // Non-cacheable → stream through (faster first byte, no buffering).
  if (ownServerTarget) res.set(UPSTREAM_MARK, '1');
  res.status(upstream.status);
  if (!upstream.body) { res.end(); return; }
  const stream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
  relay = stream;
  stream.on('error', () => { if (!res.headersSent) res.sendStatus(502); res.destroy(); });
  if (image) {
    // Sans longueur annoncée (flux de webcam, réponse en morceaux), on compte :
    // le statut est déjà parti, couper la connexion est le seul refus possible.
    let seen = 0;
    stream.on('data', (chunk: Buffer) => {
      seen += chunk.length;
      if (seen > MAX_PROXIED_IMAGE_BYTES) { stream.destroy(); res.destroy(); }
    });
  }
  stream.pipe(res);
});

/**
 * Demande le jeton d'écriture à FreshRSS, côté serveur. Un refus garde son
 * statut (rendu tel quel, comme quand le navigateur le demandait) ; une
 * réponse illisible — page de maintenance en 200 — vaut une panne amont.
 */
async function requestWriteToken(url: string, authorization: string, signal: AbortSignal): Promise<string> {
  const resp = await fetchUpstream(url, { headers: { Authorization: authorization }, signal });
  if (!resp.ok) {
    resp.body?.cancel().catch(() => {});
    throw new WriteTokenRefusedError(resp.status >= 400 ? resp.status : 502);
  }
  const token = parseWriteToken(await readBodyText(resp, signal, MAX_WRITE_TOKEN_BYTES));
  if (!token) throw new WriteTokenRefusedError(502);
  return token;
}

/**
 * Traduit l'échec d'un appel sortant en réponse HTTP, de façon identique pour
 * toutes les routes qui passent par `fetchUpstream`.
 *
 * Partagé (et non recopié) exprès : deux routes qui décrivent différemment le
 * même échec — cible refusée, délai dépassé, panne amont — fabriquent un
 * client qui doit connaître la route pour comprendre la réponse. `label`
 * n'existe que pour situer la ligne de journal.
 *
 * Le corps ne dit jamais quelle cible a été refusée ni pourquoi : ce serait
 * offrir un scanner de réseau interne à qui essaie des URL.
 *
 * `target` n'existe QUE pour la ligne de journal. `redactUrl` en retire
 * toujours la requête ; à l'appelant d'en retirer davantage si son chemin en dit
 * trop. `/api/proxy` passe l'URL entière : le chemin greader qui a échoué est
 * ce qu'on relit en exploitation. `/api/extract` ne passe que l'ORIGINE : son
 * chemin est l'URL d'un article, donc un historique de lecture, et la route la
 * plus fréquente à échouer (un domaine d'article mort) en aurait déposé un plein
 * journal.
 */
export function finishError(res: ExpressResponse, err: unknown, target: string, label = 'Proxy error:') {
  // Avant le refus : une panne de résolveur n'est pas une cible refusée, et le
  // dire l'un pour l'autre fait accuser l'hôte de l'utilisateur (voir
  // `UnresolvedTargetError`). 503 — réessayez — et non 403.
  if (err instanceof UnresolvedTargetError) {
    // `redactUrl` comme les deux autres branches, et pas par symétrie
    // décorative : `/api/proxy` passe ici l'URL fournie par le client, et le
    // préchargement d'images hors ligne (`x-proxy-image`) y fait passer des
    // URL de CDN tierces, dont beaucoup sont signées par leur requête.
    console.warn(label, 'unresolved target →', redactUrl(target));
    return res.status(503).json({ error: 'Target host unresolved' });
  }
  if (err instanceof BlockedTargetError) {
    // Une cible refusée est journalisée : un balayage SSRF doit laisser une
    // trace côté serveur, même si le client, lui, n'apprend rien.
    console.warn(label, 'blocked target →', redactUrl(target));
    if (err instanceof UnreadableTargetError) return res.status(403).json({ error: 'Target address unreadable' });
    return res.status(403).json({ error: 'Target host not allowed' });
  }
  const e = err as { name?: string; cause?: { code?: string }; message?: string };
  if (e.name === 'AbortError') {
    // L'origine seule, même pour `/api/proxy` : le chemin d'une image porte
    // souvent le titre de l'article. Un client parti annule aussi sa lecture :
    // le site n'y est alors pour rien.
    if (!res.destroyed) console.warn(label, 'timeout →', loggableTarget(target));
    return res.status(504).json({ error: 'Upstream timeout' });
  }
  // Jamais `e.message` : `fetch` y recopie l'URL entière, mot de passe et
  // requête compris, juste avant le `redactUrl` de la même ligne.
  console.error(label, e.cause?.code || e.name || 'error', '→', redactUrl(target));
  res.status(502).json({ error: 'Upstream request failed' });
}

export default router;
