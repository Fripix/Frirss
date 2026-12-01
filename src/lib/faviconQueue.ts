/*
 * File d'attente des icônes de flux demandées au serveur.
 *
 * Chaque icône coûte une requête à `/api/proxy`, et ces requêtes comptent dans
 * le quota du compte (`FRIRSS_PROXY_RATE_LIMIT`, 600 par minute, partagé avec
 * la lecture, l'extraction d'articles, l'IA et Instapaper). Elles partaient
 * toutes ensemble : au premier chargement, à la revérification de la semaine,
 * au changement de version. Au-delà de 550 flux environ, un seul chargement
 * épuisait le quota : des icônes étaient refusées, et avec elles toute autre
 * requête du compte jusqu'à la fin de la minute (mesuré à 700 flux, issue #37).
 *
 * Ici, les icônes ne prennent jamais plus de la moitié du quota. Le serveur
 * l'annonce dans chaque réponse (`RateLimit-Limit`, `-Remaining`, `-Reset`) :
 * dès que le restant passe sous la moitié — quel que soit ce qui l'a consommé,
 * un autre onglet compris —, la file attend la remise à zéro annoncée. Sous
 * 300 flux, rien ne change ; à 1000, les icônes arrivent en un peu plus de
 * trois minutes au lieu de casser la minute en cours.
 *
 * Quatre requêtes à la fois : un navigateur n'en ouvre que six par serveur en
 * HTTP/1.1, il en reste deux pour ce que l'utilisateur fait.
 */

export const FAVICON_CONCURRENCY = 4;
/** Pause après un refus du serveur (429) qui ne dit pas combien attendre. */
export const FAVICON_REFUSED_PAUSE_MS = 60_000;

export interface FaviconQuota {
  /** Requêtes permises au compte par fenêtre. */
  limit: number;
  /** Ce qu'il en reste dans la fenêtre en cours. */
  remaining: number;
  /** Délai avant la remise à zéro. */
  resetMs: number;
}

export interface FaviconAnswer {
  /** L'icône en `data:`, ou `null` (pas une image, ou échec). */
  value: string | null;
  /** Le quota annoncé par le serveur, s'il en annonce un. */
  quota?: FaviconQuota;
  /** Le serveur a refusé la requête (429). */
  refused?: boolean;
}

interface Job {
  url: string;
  fetchImage: (url: string) => Promise<FaviconAnswer>;
  resolve: (value: string | null) => void;
  urgent: boolean;
}

const waiting: Job[] = [];
/** Adresses en attente ou en cours : une seule requête par adresse. */
const asked = new Map<string, Promise<string | null>>();
let active = 0;
let pausedUntil = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Le quota annoncé par une réponse du serveur ; `get` rend un en-tête par son nom en minuscules. */
export function quotaFromHeaders(get: (name: string) => unknown): FaviconQuota | undefined {
  const read = (name: string) => {
    const raw = get(name);
    return raw === undefined || raw === null || raw === '' ? NaN : Number(raw);
  };
  const limit = read('ratelimit-limit');
  const remaining = read('ratelimit-remaining');
  const reset = read('ratelimit-reset');
  if (![limit, remaining, reset].every(Number.isFinite)) return undefined;
  return { limit, remaining, resetMs: reset * 1000 };
}

function pause(ms: number): void {
  pausedUntil = Math.max(pausedUntil, Date.now() + ms);
}

function note(answer: FaviconAnswer): void {
  const { quota } = answer;
  if (answer.refused) pause(quota?.resetMs || FAVICON_REFUSED_PAUSE_MS);
  else if (quota && quota.limit > 0 && quota.remaining <= quota.limit / 2) pause(quota.resetMs);
}

function pump(): void {
  const wait = pausedUntil - Date.now();
  if (wait > 0) {
    if (!timer) timer = setTimeout(() => { timer = null; pump(); }, wait);
    return;
  }
  while (active < FAVICON_CONCURRENCY && waiting.length) {
    const job = waiting.shift()!;
    active++;
    job.fetchImage(job.url)
      .catch((): FaviconAnswer => ({ value: null }))
      .then((answer) => {
        active--;
        asked.delete(job.url);
        note(answer);
        job.resolve(answer.value);
        pump();
      });
  }
}

/**
 * Demande une icône au serveur, à son tour. Rend son `data:`, ou `null`.
 * `urgent` : rien n'est affiché à sa place (une pastille-lettre attend), elle
 * passe avant les revérifications, dont l'ancienne icône reste à l'écran.
 */
export function queueFavicon(
  url: string,
  fetchImage: (url: string) => Promise<FaviconAnswer>,
  { urgent = false }: { urgent?: boolean } = {},
): Promise<string | null> {
  const known = asked.get(url);
  if (known) return known;
  const promise = new Promise<string | null>((resolve) => {
    const job: Job = { url, fetchImage, resolve, urgent };
    const firstCalm = urgent ? waiting.findIndex((j) => !j.urgent) : -1;
    if (firstCalm === -1) waiting.push(job);
    else waiting.splice(firstCalm, 0, job);
  });
  asked.set(url, promise);
  pump();
  return promise;
}

/** Tests : oublie la file et sa pause. */
export function resetFaviconQueue(): void {
  waiting.length = 0;
  asked.clear();
  active = 0;
  pausedUntil = 0;
  if (timer) clearTimeout(timer);
  timer = null;
}
