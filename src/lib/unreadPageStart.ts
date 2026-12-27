import type { Article } from '../types';
import { entryIdUsec } from './entryId';

/**
 * D'où demander la suite de « Non lus » quand son dernier article a été lu.
 *
 * La suite de FreshRSS est l'identifiant du dernier article envoyé : il relit
 * les non-lus à partir de lui, lui compris (`id <= c`, ou `id >= c` des Plus
 * anciens d'abord), puis, jusqu'à la 1.31.0, jette TOUJOURS le premier, sans
 * vérifier que c'est lui. Lu entre-temps, il n'y est plus : c'est un non-lu
 * jamais montré qui part à sa place (campagne 1.12.0-r5, B1-6).
 *
 * On repart alors du dernier article affiché avant lui et encore non lu : c'est
 * lui que FreshRSS jettera. Si tout ce qui est affiché est lu, on repart du
 * début (`from: null`), où FreshRSS ne jette rien. Dans les deux cas, la page
 * peut porter des articles d'avant la suite (arrivés depuis, ou une lecture pas
 * encore reçue par FreshRSS) : seuls ceux d'après elle comptent (`isBeyond`).
 * La 1.31.1, qui ne jette que la borne elle-même, rend la même page.
 *
 * `null` : la suite est bonne telle quelle, ou n'est pas un identifiant (tri
 * par publication, vue des étiquettes).
 */
export function unreadPageStart(o: {
  continuation: string | null;
  articles: readonly Article[];
  /** Le sens de lecture de FreshRSS : `true` pour Plus anciens d'abord. */
  ascending: boolean;
}): { from: string | null; isBeyond: (articleId: string) => boolean } | null {
  const { continuation, articles, ascending } = o;
  if (continuation === null || !/^\d+$/.test(continuation)) return null;
  const end = BigInt(continuation);
  const isAfter = (id: bigint, ref: bigint) => (ascending ? id > ref : id < ref);
  let from: bigint | null = null;
  for (const a of articles) {
    if (a.read) continue;
    const usec = entryIdUsec(a.id);
    if (usec === null) continue;
    const id = BigInt(usec);
    if (id === end) return null;
    if (isAfter(id, end)) continue;
    if (from === null || isAfter(id, from)) from = id;
  }
  return {
    from: from === null ? null : from.toString(),
    // Un identifiant illisible reste : dans le doute, l'article se montre.
    isBeyond: (articleId) => {
      const usec = entryIdUsec(articleId);
      return usec === null || isAfter(BigInt(usec), end);
    },
  };
}
