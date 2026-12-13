/**
 * Le tri par date de publication, page par page.
 *
 * FreshRSS sert toujours ses pages dans l'ordre de RÉCEPTION : l'identifiant
 * d'une entrée encode l'instant où il l'a insérée (voir entryId.ts). Un
 * article publié il y a un mois mais reçu à l'instant arrive donc en tête de
 * liste. Pour trier par publication sans tout charger, on trie chaque page et
 * on retient en réserve ce dont la place finale n'est pas encore sûre.
 *
 * Le raisonnement : la clé d'un article est sa date de publication, bornée par
 * son arrivée (un article n'est pas publié après avoir été reçu). Tout ce qui
 * reste à charger est arrivé avant le plus ancien de la page, donc sa clé est
 * en dessous de cette arrivée : ce qui a une clé au-dessus peut sortir.
 */
import { entryIdUsec } from './entryId';

export interface Dated {
  id: string;
  /** Secondes, comme `GReaderItem`. */
  published?: number;
}

/** Nombre minimal d'articles à rendre avant de s'arrêter de lire des pages. */
export const PUBLISHED_MIN_OUT = 20;
/** Taille maximale de la réserve : au-delà, on cesse de la porter. */
export const PUBLISHED_HELD_MAX = 2000;
/** Tailles de page demandées successivement quand la réserve avale tout. */
export const PUBLISHED_READ_SIZES = [50, 200, 1000] as const;

/** L'instant de réception, en secondes entières, ou `null` si l'id est illisible. */
export function arrivalSec(id: string): number | null {
  const usec = entryIdUsec(id);
  if (usec === null) return null;
  return Number(BigInt(usec) / 1000000n);
}

/**
 * La clé de tri, en secondes. Une date absente (0) ou postérieure à l'arrivée
 * ne vaut rien : on retombe sur l'arrivée. Sans arrivée lisible, on garde la
 * publication telle quelle, faute de mieux (0 si elle manque aussi).
 */
export function sortKeySec(item: Dated): number {
  const arrival = arrivalSec(item.id);
  const published = item.published && item.published > 0 ? item.published : null;
  if (arrival === null) return published ?? 0;
  return published === null ? arrival : Math.min(published, arrival);
}

/** Ordre total et déterministe : clé, puis réception, puis id, tous décroissants. */
export function comparePublished(a: Dated, b: Dated): number {
  const k = sortKeySec(b) - sortKeySec(a);
  if (k !== 0) return k;
  const r = (arrivalSec(b.id) ?? -1) - (arrivalSec(a.id) ?? -1);
  if (r !== 0) return r;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * Ajoute une page (en ordre de réception) à la réserve et rend ce qui peut
 * sortir, trié, avec ce qui reste en réserve. `hasMore` : FreshRSS a encore des
 * pages derrière celle-ci.
 */
export function releasePage<T extends Dated>(
  held: readonly T[],
  page: readonly T[],
  hasMore: boolean,
): { out: T[]; held: T[] } {
  const pool = [...held, ...page].sort(comparePublished);
  if (!hasMore) return { out: pool, held: [] as T[] };
  // Le seuil : l'arrivée la plus ancienne de la page. Tout ce qui reste à charger est arrivé
  // avant, donc sa clé est strictement en dessous. Sans arrivée lisible, rien ne sort.
  const arrivals = page.map((a) => arrivalSec(a.id));
  if (!arrivals.length || arrivals.some((s) => s === null)) return { out: [] as T[], held: pool };
  const threshold = Math.min(...(arrivals as number[]));
  // Strictement au-dessus : l'article qui porte le seuil est l'ancre de la suite de FreshRSS,
  // il reste en réserve et sort avec la page suivante.
  return {
    out: pool.filter((a) => sortKeySec(a) > threshold),
    held: pool.filter((a) => sortKeySec(a) <= threshold),
  };
}

export interface PublishedCursor {
  /** La continuation de FreshRSS, telle quelle. */
  c: string;
  /** Les ids en réserve, à recharger avec la page suivante. */
  held: string[];
}

/** Préfixe de la continuation : rien d'autre ne la produit. */
const PREFIX = 'pub1:';

export function encodePublishedCursor(cursor: PublishedCursor): string {
  return PREFIX + encodeURIComponent(JSON.stringify(cursor));
}

/** `null` si la continuation n'est pas la nôtre ou est illisible. */
export function decodePublishedCursor(continuation: string | null): PublishedCursor | null {
  if (!continuation || !continuation.startsWith(PREFIX)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeURIComponent(continuation.slice(PREFIX.length)));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const { c, held } = parsed as Record<string, unknown>;
  if (typeof c !== 'string' || !Array.isArray(held) || !held.every((h) => typeof h === 'string')) return null;
  return { c, held: held as string[] };
}

/**
 * La continuation porte-t-elle notre préfixe, lisible ou non ? Pour la lecture
 * ordinaire, qui ne doit jamais l'envoyer telle quelle à FreshRSS.
 */
export function hasPublishedPrefix(continuation: string | null): boolean {
  return !!continuation && continuation.startsWith(PREFIX);
}

export function isPublishedCursor(continuation: string | null): boolean {
  return decodePublishedCursor(continuation) !== null;
}
