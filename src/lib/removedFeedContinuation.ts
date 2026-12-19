import type { Article } from '../types';
import { entryIdUsec } from './entryId';

/**
 * La suite d'une liste dont un flux vient d'être retiré (désabonnement).
 *
 * La suite de FreshRSS est l'identifiant du dernier article envoyé, et
 * FreshRSS jette TOUJOURS le premier article de la page qui suit, sans
 * vérifier que c'est bien lui (voir `allLabelsStream.ts`). Si cet article
 * appartenait au flux retiré, il n'est plus dans le flux de FreshRSS : c'est
 * un article jamais montré qui était jeté, et « Charger la suite » sautait le
 * premier non-lu (campagne 1.11.5-r2, anomalie 16).
 *
 * La borne passe alors au dernier article resté qui est encore dans le flux
 * (`inStream` : non lu sous Non lus…) — le plus ancien des Récents d'abord, le
 * plus récent des Plus anciens d'abord. Tout ce qui le suit jusqu'à l'ancienne
 * borne était affiché, ou n'est plus dans le flux. Sans un tel article, la vue
 * se relit depuis le début : rien d'affiché ne serait perdu. Les suites
 * composées (tri par publication, vue des étiquettes) ne se réécrivent pas ;
 * elles ne se relisent que si plus rien n'est affiché.
 */
export function continuationAfterRemoval(o: {
  continuation: string | null;
  kept: readonly Article[];
  removed: readonly Article[];
  /** Le sens de lecture de FreshRSS : `true` pour Plus anciens d'abord. */
  ascending: boolean;
  inStream: (a: Article) => boolean;
}): { continuation: string | null } | { reload: true } {
  const { continuation } = o;
  if (continuation === null) return { continuation };
  if (!/^\d+$/.test(continuation)) return o.kept.length ? { continuation } : { reload: true };
  if (!o.removed.some((a) => entryIdUsec(a.id) === continuation)) return { continuation };
  let bound: bigint | null = null;
  for (const a of o.kept) {
    if (!o.inStream(a)) continue;
    const usec = entryIdUsec(a.id);
    if (usec === null) continue;
    const id = BigInt(usec);
    if (bound === null || (o.ascending ? id > bound : id < bound)) bound = id;
  }
  return bound === null ? { reload: true } : { continuation: bound.toString() };
}
