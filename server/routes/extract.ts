import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { assertTargetSafe, fetchUpstream, finishError, proxyRateLimiter, UnresolvedTargetError } from './proxy.js';
import { cacheEnabled, cacheGet, cacheSet, extractKey } from '../cache.js';
import { decodeBody } from '../charset.js';
import { ScriptStripper } from '../stripScripts.js';
import { extractInWorker, ExtractorBusyError, ExtractTimeoutError, ExtractWorkerCrashedError, PageTooComplexError, withExtractSlot } from '../extract.js';

const router = Router();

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
function loggableTarget(url: string): string {
  try { return new URL(url).origin; } catch { return '<url invalide>'; }
}

/**
 * L'agent que l'extraction annonce au site (campagne 1.11.5-r2, #18).
 *
 * Sans `User-Agent`, le `fetch` de Node envoie « node », que TechCrunch
 * refuse (403) : « Article complet indisponible » sur tout le site. FriRSS se
 * nomme, sans se faire passer pour un navigateur : « FriRSS », sans version
 * (stable d'une release à l'autre) ni adresse. Mesuré le 2026-12-19 sur les
 * pages d'accueil d'une centaine de sites d'actualité et de blogs : aucun ne
 * refuse « FriRSS » quand il acceptait « node », TechCrunch l'accepte. Les formes plus longues se
 * faisaient refuser ailleurs : avec une adresse (`+https://…`), Les Échos
 * (403) et le Washington Post (flux HTTP/2 coupé) ; `Mozilla/5.0
 * (compatible; FriRSS…)`, le Guardian (403). Un site qui refuse tout client
 * hors navigateur (Korben, Phoronix, The Hacker News) reste refusé.
 */
export const EXTRACT_USER_AGENT = 'FriRSS';

/**
 * Taille maximale du corps téléchargé avant analyse.
 *
 * `upstream.text()` mettait le corps entier dans une chaîne JS, sans plafond :
 * une URL publique quelconque suffisait à faire avaler plusieurs Go au seul
 * processus Node qui sert toute l'instance, puis à les passer à linkedom et
 * Readability. Une page d'article très riche pèse quelques centaines de Ko.
 * 2 Mo (5 Mo jusqu'en 1.8.0) : une page plate de 4,9 Mo, faite pour coûter
 * cher, coûtait ~3 s d'analyse ; à 2 Mo, une page plate tombe sous la seconde.
 *
 * ⚠️ Ce plafond ne borne PAS la durée de l'analyse : c'est la forme de la page
 * qui coûte, pas sa taille (23 Ko de `<div>` imbriqués coûtaient 17,8 s, M-01).
 * La durée est bornée par le refus rapide et le délai du worker
 * (`server/extract.ts`), et l'analyse ne tourne plus sur la boucle principale.
 *
 * Depuis la 1.11.5 (#43), le plafond porte sur la page SANS ses scripts quand
 * elle le dépasse : des articles ordinaires pèsent 2,1 Mo dont ~96 % de
 * scripts. Une page sous le plafond passe telle quelle. Voir
 * `server/stripScripts.ts` et `MAX_DOWNLOAD_BYTES`.
 */
const MAX_HTML_BYTES = 2_000_000;

/**
 * Téléchargement maximal d'une page dont on retire les scripts. Seul ce qui
 * reste (2 Mo au plus) est gardé en mémoire ; ce plafond borne le temps passé
 * à lire et à trier. Une page Next.js gonflée de 8,8 Mo se lisait en 15 ms
 * d'analyse une fois les scripts retirés (mesuré sur le Mac, 12.2026).
 */
const MAX_DOWNLOAD_BYTES = 10_000_000;

/**
 * Temps maximal passé à lire le corps, en-têtes déjà reçus.
 *
 * Le minuteur de `fetchUpstream` est désarmé dès l'arrivée des en-têtes : il
 * couvre l'établissement de la connexion, pas le corps. Sans ce second
 * plafond, un serveur qui distille son corps octet par octet garde le
 * gestionnaire et la socket indéfiniment. 20 s est très au-dessus du temps de
 * transfert d'un article réel.
 */
const BODY_TIMEOUT_MS = 20_000;

/**
 * Échéance des en-têtes, redirections comprises. Le délai par saut de
 * `fetchUpstream` (30 s) ne bornait qu'un saut : six redirections lentes
 * tenaient l'extraction ~230 s, après nginx (120 s) et le client (20 s).
 * S'y ajoutent la garde par résolution qui la précède (5 s au plus), une
 * résolution en cours à l'échéance qui n'écoute pas le signal (5 s) et la
 * lecture du corps (20 s) : ~75 s au pire, plus l'attente de la file. Le
 * client, lui, abandonne au bout de 20 s.
 */
export const EXTRACT_FETCH_TIMEOUT_MS = 45_000;

/** Types de contenu dont il y a un article à extraire. */
const HTML_TYPES = /^(text\/html|application\/xhtml\+xml)\b/i;

/** Le début d'un document HTML : un `<` après d'éventuels blancs (et BOM), et
 *  aucun octet nul dans le premier Ko. */
function looksLikeMarkup(text: string): boolean {
  const head = text.slice(0, 1024);
  return !head.includes('\0') && /^\uFEFF?\s*</.test(head);
}

/** Plafond dépassé (413) : le client ne se replie pas, son repli a le même plafond. */
class BodyTooLargeError extends Error {}

/**
 * Un dépassement de délai porte le nom qu'`AbortError` porte ailleurs, pour
 * que `finishError` le classe en 504 comme n'importe quel délai amont.
 */
function abortError(): Error {
  return Object.assign(new Error('body read timed out'), { name: 'AbortError' });
}

/**
 * Lit le corps d'une réponse en bornant les octets ET la durée.
 *
 * Le flux est annulé dès qu'une borne est atteinte : la socket est rendue,
 * plutôt que gardée le temps que l'amont daigne finir.
 *
 * Exportée pour être testable avec des bornes minuscules — les vraies valeurs
 * rendraient le test du délai insupportablement lent.
 */
export async function readBoundedText(
  resp: Response, maxBytes: number, timeoutMs: number, maxDownloadBytes = maxBytes,
): Promise<string> {
  const contentType = resp.headers?.get('content-type') ?? undefined;
  // Réponse sans flux (204, ou un double de test minimal) : rien à borner.
  if (!resp.body) return decodeBody(new Uint8Array(await resp.arrayBuffer()), contentType);

  const reader = resp.body.getReader();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    reader.cancel().catch(() => {});
  }, timeoutMs);

  try {
    let total = 0;
    let chunks: Uint8Array[] = [];
    // Passé `maxBytes`, la suite est triée au fil de l'eau : seuls les octets
    // hors script sont gardés, et c'est sur eux que porte le plafond.
    let stripper: ScriptStripper | null = null;
    const tooLarge = async () => {
      await reader.cancel().catch(() => {});
      return new BodyTooLargeError();
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxDownloadBytes) throw await tooLarge();
        if (!stripper && total > maxBytes) {
          stripper = new ScriptStripper();
          for (const chunk of chunks) stripper.push(chunk);
          chunks = [];
        }
        if (!stripper) { chunks.push(value); continue; }
        stripper.push(value);
        if (stripper.overflowed || stripper.keptBytes > maxBytes) throw await tooLarge();
      }
    } catch (err) {
      // L'annulation par le minuteur termine la lecture en cours — selon
      // l'implémentation par un `done`, ou par un rejet. Les deux sont le même
      // événement, et doivent donner le même verdict.
      if (!timedOut || err instanceof BodyTooLargeError) throw err;
    }
    // Sans ce contrôle, un corps tronqué par le minuteur passerait pour un
    // corps complet — et Readability extrairait un demi-article.
    if (timedOut) throw abortError();
    // Décodage APRÈS la lecture bornée : le plafond porte sur des octets, et le
    // jeu de caractères (en-tête, sinon <meta> du début du corps) n'est connu
    // qu'une fois ceux-ci en main. Voir `server/charset.ts`.
    if (!stripper) return decodeBody(Buffer.concat(chunks), contentType);
    const kept = stripper.finish();
    if (stripper.keptBytes > maxBytes) throw new BodyTooLargeError();
    return decodeBody(kept, contentType);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Réponse d'une extraction, telle qu'elle sera rendue à chaque appelant
 * coalescé. `busy` : refusée pour la part de file du compte qui l'a lancée.
 */
interface Outcome { status: number; body: string; busy?: true }

/**
 * Extractions en cours, par URL. Bornée : voir `IN_FLIGHT_MAX`.
 *
 * Ce n'est pas un cache — une entrée ne survit pas à la fin de son extraction,
 * succès comme échec.
 */
const inFlight = new Map<string, { run: Promise<Outcome>; account: string }>();

/**
 * Nombre d'URL distinctes pouvant être coalescées à un instant donné.
 *
 * Chaque entrée ne pèse qu'une promesse, mais la table est indexée par une
 * chaîne fournie par le client : sans borne, une rafale d'URL uniques la ferait
 * enfler dans le seul processus de l'instance. Au-delà, l'extraction a lieu
 * sans coalescence — on perd le partage, jamais la réponse.
 */
const IN_FLIGHT_MAX = 64;

/**
 * Échecs d'ANALYSE gardés par URL (M-01) : une page piégée (refusée pour sa
 * complexité) et une page sans article
 * lisible. Sans cette mémoire, chaque ouverture de l'article — et chaque
 * appareil, chaque préparation hors ligne — retéléchargeait la page et relançait
 * un worker pour jusqu'à 10 s de calcul.
 *
 * Seuls ces échecs-là y entrent : ils tiennent à la page, et ils ont coûté une
 * analyse. Une panne réseau, un délai amont, un refus du site, une file pleine,
 * un délai du worker dépassé (un serveur chargé peut le dépasser sur une page
 * ordinaire — relecture 1.9.0), un worker mort sans réponse
 * ne disent rien de la page et ne sont jamais gardés.
 *
 * Bornée dans le temps (`EXTRACT_FAILURE_TTL_MS`) — une page corrigée par son
 * site redevient extractible en quelques minutes — et en taille
 * (`EXTRACT_FAILURE_MAX`), la clé étant une chaîne fournie par le client.
 * En mémoire du processus : elle protège l'instance, pas besoin de Redis.
 */
const failures = new Map<string, { outcome: Outcome; expires: number }>();

/** Durée pendant laquelle un échec d'analyse est rendu sans recalcul. */
export const EXTRACT_FAILURE_TTL_MS = 5 * 60_000;

/** Nombre d'URL en échec gardées ; au-delà, la plus ancienne sort. */
const EXTRACT_FAILURE_MAX = 500;

function rememberFailure(url: string, outcome: Outcome): void {
  failures.delete(url);
  failures.set(url, { outcome, expires: Date.now() + EXTRACT_FAILURE_TTL_MS });
  if (failures.size > EXTRACT_FAILURE_MAX) {
    const oldest = failures.keys().next().value;
    if (oldest !== undefined) failures.delete(oldest);
  }
}

function recentFailure(url: string): Outcome | null {
  const hit = failures.get(url);
  if (!hit) return null;
  if (hit.expires <= Date.now()) {
    failures.delete(url);
    return null;
  }
  return hit.outcome;
}

/** Vide la mémoire des échecs — pour les tests, et rien d'autre. */
export function forgetExtractFailuresForTests(): void {
  failures.clear();
}

/** Récupère la page et l'extrait. Une seule exécution sert tous les appelants. */
async function produce(url: string, key: string | null, account: string): Promise<Outcome> {
  const json = (status: number, body: unknown): Outcome => ({ status, body: JSON.stringify(body) });

  let html: string;
  try {
    // `fetchUpstream` et pas `fetch` : c'est lui qui porte la garde anti-SSRF
    // et les réécritures PROXY_REWRITES. Un appel direct rouvrirait la porte
    // que le proxy ferme.
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), EXTRACT_FETCH_TIMEOUT_MS);
    let upstream: Response;
    try {
      upstream = await fetchUpstream(url, { headers: { Accept: 'text/html', 'User-Agent': EXTRACT_USER_AGENT }, signal: deadline.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!upstream.ok) {
      // Corps annulé, comme pour un type refusé : sous undici la socket reste
      // retenue jusqu'au ramassage tant que le flux n'est ni lu ni annulé —
      // un amont qui répond 500 en boucle accumulerait les connexions.
      upstream.body?.cancel().catch(() => {});
      // Le statut du SITE, pour que le client ne se replie pas : `/api/proxy`
      // irait se faire refuser par le même site, depuis la même adresse —
      // une requête perdue de plus, et un jeton du seau (campagne 1.9.0).
      // Seul ce 502-ci le porte ; celui de `finishError` (amont injoignable)
      // garde le repli. Le statut d'un site public ne révèle rien : une cible
      // interne n'arrive jamais jusqu'ici (garde anti-SSRF).
      return json(502, { error: 'Upstream request failed', upstreamStatus: upstream.status });
    }
    // Le type est vérifié AVANT de lire quoi que ce soit : une vidéo ou un PDF
    // n'a pas d'article à extraire, et n'a donc aucune raison d'être avalé.
    // Une réponse SANS `Content-Type` est lue comme une page, dans le même
    // plafond. Le 415 reste réservé à un type ANNONCÉ qui n'est pas du HTML :
    // le client ne se replie pas sur un 415 (1.8.0 — son repli lisait une
    // vidéo entière), et une page servie sans type ne s'extrairait sinon plus
    // nulle part.
    const ctype = upstream.headers.get('content-type') || '';
    if (ctype && !HTML_TYPES.test(ctype)) {
      upstream.body?.cancel().catch(() => {});
      return json(415, { error: 'Unsupported content type' });
    }
    html = await readBoundedText(upstream, MAX_HTML_BYTES, BODY_TIMEOUT_MS, MAX_DOWNLOAD_BYTES);
    // Sans type, seul ce qui ressemble à du HTML est une page : un binaire
    // (zip, gz…) donnait un « article » de bruit, mis en cache pour toute
    // l'instance, et un texte brut faisait lever l'analyseur.
    if (!ctype && !looksLikeMarkup(html)) return json(415, { error: 'Unsupported content type' });
  } catch (err) {
    // Dépassement de taille : 413, sur lequel le client ne se replie pas — son
    // repli, plafonné au même 2 Mo, retéléchargeait la page pour échouer.
    // Le reste remonte à l'appelant, qui le passe à `finishError`.
    if (err instanceof BodyTooLargeError) return json(413, { error: 'Upstream response too large' });
    throw err;
  }

  // ── L'analyse passe par la file, puis par un worker ───────────────
  // `parseHTML` + `Readability` coûtent de quelques millisecondes à des
  // minutes selon la FORME de la page (M-01) : ils tournent dans un worker
  // arrêté au bout de 10 s, et la file (`EXTRACT_MAX_PENDING`) borne le nombre
  // de workers. Une file pleine se dit (`busy`) : un échec passager, que le
  // client ne retient pas et dont il ne se replie PAS sur son propre
  // extracteur — l'onglet referait l'analyse refusée ici, sans borne de durée
  // (N-2, vérification 1.9.0).
  let article;
  try {
    // Pour le compte qui a lancé l'extraction : sa part de la file. Ceux qui
    // attendent la même URL (coalescence) n'en prennent pas.
    article = await withExtractSlot(() => extractInWorker(url, html), account);
  } catch (err) {
    if (err instanceof ExtractorBusyError) return { ...json(503, { error: 'Extractor busy', busy: true }), busy: true };
    // Délai du worker dépassé : PAS une page piégée (relecture 1.9.0) — un
    // serveur chargé peut le dépasser sur une page ordinaire. Ni gardé ici,
    // ni retenu par le client, qui peut réessayer ; `timedOut` lui dit
    // seulement de ne pas se replier (l'onglet paierait la même analyse).
    if (err instanceof ExtractTimeoutError) return json(504, { error: 'Extraction timed out', timedOut: true });
    // Worker mort sans réponse : passager, ni gardé ici ni retenu par le
    // client. `crashed` le distingue du 502 nu d'un site injoignable, sur
    // lequel le client se replie : il referait l'analyse dans l'onglet, sans
    // borne de durée. Journalisé (l'origine seule) : un worker qui meurt à
    // chaque analyse — fichier absent après un déploiement — doit se voir.
    if (err instanceof ExtractWorkerCrashedError) {
      console.error('Extract error: worker crashed', err.detail, '→', loggableTarget(url));
      return json(502, { error: 'Extractor crashed', crashed: true });
    }
    // Page piégée (trop imbriquée, trop d'éléments, mémoire du worker
    // épuisée) : échec DÉFINITIF. `tooComplex` dit au client de ne
    // pas se replier — son extracteur relirait la même page — et de la
    // retenir pour la session.
    if (err instanceof PageTooComplexError) {
      const refused = json(422, { error: 'Page too complex', tooComplex: true });
      rememberFailure(url, refused);
      return refused;
    }
    throw err;
  }
  // Pas d'article lisible : on le dit, plutôt qu'un corps vide en 200 que le
  // volet afficherait. Le client ne se replie pas sur son propre extracteur
  // (N-2, vérification 1.9.0) : il relirait le même HTML, analyse comprise,
  // dans l'onglet ; il retient la page pour la session.
  if (!article) {
    const unreadable = json(422, { error: 'Not extractable' });
    rememberFailure(url, unreadable);
    return unreadable;
  }

  const body = JSON.stringify(article);
  // Écriture au mieux : un Redis en panne ne doit pas priver le client de sa
  // réponse, qui est déjà calculée.
  if (key) cacheSet(key, body).catch(() => {});
  return { status: 200, body };
}

// L'authentification d'abord, la cadence ensuite : la clé du seau est
// l'identifiant de l'utilisateur, pas son IP.
router.use(requireAuth);

// LE MÊME seau que `/api/proxy` — l'instance de middleware, pas une copie de
// sa configuration. L'extraction d'article est le plus gros consommateur de ce
// budget et migre du proxy vers cette route ; un second seau de même taille
// doublerait ce qu'un compte peut faire émettre au backend et rendrait la
// protection documentée contournable en changeant d'URL. Une requête ne
// traverse qu'une des deux routes, donc partager l'instance ne compte jamais
// deux fois.
if (proxyRateLimiter) router.use(proxyRateLimiter);

router.get('/', async (req, res) => {
  const url = typeof req.query.url === 'string' ? req.query.url : '';
  // Le message couvre les DEUX cas qu'il refuse — absent, ou présent mais pas
  // http(s). Dire « Missing url » d'un `file:///etc/passwd` bien présent, c'est
  // envoyer chercher le défaut là où il n'est pas.
  if (!url || !/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'Invalid or missing url' });
  // La garde COMPLÈTE — résolution DNS comprise — AVANT la lecture du cache.
  //
  // La clé d'extraction est globale à l'instance : une entrée écrite du temps
  // où un hôte interne était autorisé (`PROXY_INTERNAL_HOSTS`,
  // `PROXY_REWRITES`) continuait, une fois cet hôte retiré, à être servie à
  // tout le monde pendant `CACHE_TTL` — 200, sans refus, sans ligne de journal.
  //
  // Un pré-contrôle `targetAllowedLiteral` ne ferme cette porte qu'à moitié :
  // il ne connaît que `localhost`, les noms SANS point et les IP littérales.
  // Or les deux réglages qui la rouvrent nomment couramment un hôte POINTÉ —
  // `PROXY_INTERNAL_HOSTS=nas.example.com`,
  // `PROXY_REWRITES=https://rss.example.com=http://nas.lan:8080` — et un tel
  // nom lui est invisible : seule `assertTargetSafe` sait le classer. C'est
  // donc elle qu'on attend ici, et non elle seule dans `fetchUpstream`, où elle
  // s'exécute après la lecture du cache.
  //
  // Coût, compté : UNE résolution sur un succès de cache — il n'en fallait
  // aucune — et DEUX sur un échec, le même hôte étant résolu ici puis de
  // nouveau dans `fetchUpstream` (plus une par saut de redirection). Aucune
  // n'est gratuite : l'image de production est bâtie sur alpine, donc musl, qui
  // ne garde AUCUN cache de résolution, et l'étape de production n'installe ni
  // nscd ni résolveur local — chaque appel sort donc du processus, et sort
  // aussi de la machine. Sur un réseau Docker défini par l'utilisateur — le
  // seul cas où le résolveur embarqué existe ; ni le pont par défaut ni
  // `network_mode: host` n'en ont — ce résolveur ne répond localement que les
  // NOMS DE CONTENEURS et transmet tout le reste aux serveurs de l'hôte, sans
  // rien mémoriser. Les cibles d'extraction étant des hôtes d'articles
  // publics, seul le PREMIER saut est un socket local : la requête externe
  // complète reste due, à chaque résolution. La seconde n'est pas évitée : il
  // faudrait mémoriser un verdict, donc le tenir pour valide au-delà de
  // l'instant où il a été établi, dans la fonction qui garde toutes les
  // sorties du backend.
  // Le prix est assumé pour ce qu'il achète : une entrée empoisonnée du cache
  // d'extraction est servie à TOUTE l'instance, en silence, pendant `CACHE_TTL`.
  //
  // Le refus lui-même n'est PAS réécrit ici : même erreur, même `finishError`
  // que `/api/proxy` (voir son gestionnaire) — un seul 403, un seul corps, une
  // seule ligne de journal.
  try {
    await assertTargetSafe(url);
  } catch (err) {
    // Une résolution SANS RÉPONSE n'est pas une cible refusée : c'est une
    // panne de disponibilité. Les confondre à ce poste transformait le moindre
    // hoquet du résolveur (un redémarrage sur le réseau Docker suffit) en
    // « Target host not allowed » sur TOUTES les extractions, y compris celles
    // que Redis pouvait rendre sans toucher au réseau — une erreur qui accuse
    // la cible d'un défaut qui n'est pas le sien. On poursuit donc jusqu'au
    // cache, dont chaque entrée n'a été écrite qu'après un passage COMPLET de
    // cette même garde.
    //
    // Ce repli ne vaut QUE pour une panne, et le tri se fait dans
    // `lookupFailure` : un nom dont le résolveur dit qu'il n'existe pas
    // (`ENOTFOUND`) reste une cible refusée. Ce n'est pas un hoquet mais l'état
    // stable d'un hôte interne retiré de `PROXY_REWRITES` — le servir depuis le
    // cache rouvrait tout entier le trou que cette garde ferme. C'est aussi,
    // et plus souvent, l'état stable d'un hôte d'article PUBLIC dont le
    // domaine a expiré ou déménagé : son entrée de cache chaude répond
    // désormais 403 au lieu d'être rendue hors ligne. Voulu, pas un défaut.
    //
    // Rien n'est perdu en cas d'absence : `fetchUpstream` rejoue la garde et
    // refuse avant le moindre appel sortant. Un hôte qu'on ne sait pas situer
    // n'est donc jamais joint — mais il n'est plus classé en 403 : `finishError`
    // en fait un 503 « Target host unresolved ». Ce code à part ne révèle rien
    // du réseau interrogé, il ne dit que l'état du RÉSOLVEUR : « il n'a pas
    // répondu, réessayez ». Ce sont les trois cas qui dessineraient une carte —
    // littéral interne, nom inexistant, nom qui résout vers une adresse
    // privée — qui restent confondus dans un seul 403, sans code à part et sans
    // corps qui nomme la cible.
    if (!(err instanceof UnresolvedTargetError)) return finishError(res, err, loggableTarget(url), 'Extract error:');
  }

  const key = cacheEnabled ? extractKey(url) : null;
  if (key) {
    const hit = await cacheGet(key);
    if (hit != null) {
      res.set('X-From-Cache', '1');
      res.set('Content-Type', 'application/json');
      return res.send(hit);
    }
  }

  // ── Échec d'analyse récent : rendu sans recalcul (M-01) ───────────
  // Après la garde, comme le cache : une cible refusée depuis reste refusée.
  const failed = recentFailure(url);
  if (failed) {
    res.set('Content-Type', 'application/json');
    return res.status(failed.status).send(failed.body);
  }

  // ── Coalescence des demandes simultanées ──────────────────────────
  // Le cache ne sert que ce qui est DÉJÀ extrait. Dix appareils qui demandent
  // la même URL froide en même temps — le cas typique d'un préchargement
  // partagé, ou de deux téléphones qui ouvrent le même article — produisaient
  // dix extractions et dix requêtes chez le site d'origine : exactement ce que
  // le « une requête au lieu de dix » du README promet d'éviter, et qui ne
  // tenait en réalité que pour des lecteurs décalés dans le temps.
  //
  // La clé est l'URL, comme celle du cache : le résultat ne dépend d'aucun
  // compte, donc le partager entre appelants ne partage rien de privé.
  const shared = inFlight.get(url);
  const account = String(req.user.id);
  let outcome: Outcome;
  try {
    if (shared) {
      outcome = await shared.run;
      // Refusée pour la part du compte qui l'a lancée (#7), pas pour la
      // sienne : un lecteur d'un autre compte retente une fois, sous son
      // compte, sans s'inscrire — sinon il héritait d'un « occupé » alors que
      // la file avait de la place pour lui (relecture du lot, M1).
      if (outcome.busy && shared.account !== account) outcome = await produce(url, key, account);
    } else {
      const run = produce(url, key, account);
      // La table est BORNÉE : au-delà, on extrait sans s'inscrire plutôt que
      // de laisser une rafale d'URL distinctes la faire enfler.
      if (inFlight.size < IN_FLIGHT_MAX) {
        inFlight.set(url, { run, account });
        // Retrait dans les DEUX issues. Un échec qui resterait mémorisé ICI
        // condamnerait l'URL à rendre la même erreur à tout le monde, pour
        // toujours. Les seuls échecs gardés le sont à part, quelques minutes,
        // et seulement s'ils tiennent à la page (`failures`).
        void run.then(() => inFlight.delete(url), () => inFlight.delete(url));
      }
      outcome = await run;
    }
  } catch (err) {
    // Cible refusée, délai, panne amont : classés exactement comme sur
    // `/api/proxy` — deux routes ne doivent pas décrire le même échec de deux
    // façons. Le journal ne reçoit que l'origine (voir `loggableTarget`).
    return finishError(res, err, loggableTarget(url), 'Extract error:');
  }

  res.set('Content-Type', 'application/json');
  res.status(outcome.status).send(outcome.body);
});

export default router;
