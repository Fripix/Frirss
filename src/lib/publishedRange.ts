/**
 * « Tout lu au-dessus / en dessous » dans une liste triée par publication.
 *
 * Dans une telle liste, ce que l'écran montre au-dessus ou en dessous d'une
 * ligne n'est plus ce qui est arrivé après ou avant elle : un article reçu à
 * l'instant mais publié il y a un mois s'affiche tout en bas de ce qui est
 * chargé. L'action suit l'écran, pas l'identifiant d'entrée.
 *
 * Ce qui rend « en dessous » exact : tout ce qui reste à charger est arrivé
 * avant tout ce qui est chargé (lignes affichées et retenus de la réserve), et
 * se trie sous chaque ligne affichée (`publishedOrder.ts`). Les retenus, eux,
 * se trient aussi sous chaque ligne affichée. « En dessous », c'est donc : les
 * lignes affichées après celle cliquée, les retenus, et tout ce qui est arrivé
 * strictement avant l'article chargé le plus anciennement arrivé — ce dernier
 * passe au serveur comme une borne (`markAllAsRead`), qui ne comprend que
 * « tout ce qui est arrivé avant ».
 */
import { decodePublishedCursor, arrivalSec } from './publishedOrder';
import { isOlderEntry } from './entryId';

export interface PublishedRange {
  /**
   * À marquer par identifiant : forme reçue pour les lignes affichées, décimal
   * (celui de `entryIdUsec`) pour les retenus.
   */
  ids: string[];
  /** Tout ce qui est arrivé strictement avant cet article est aussi concerné ; `null` : rien au-delà de `ids`. */
  olderThanId: string | null;
}

/**
 * La plage d'un marquage relatif à `clickedId`, la ligne cliquée n'y étant
 * jamais. `null` si elle n'est pas dans la liste affichée.
 */
export function publishedRange(
  shown: readonly { id: string }[],
  continuation: string | null,
  clickedId: string,
  direction: 'above' | 'below',
): PublishedRange | null {
  const at = shown.findIndex((a) => a.id === clickedId);
  if (at < 0) return null;
  if (direction === 'above') return { ids: shown.slice(0, at).map((a) => a.id), olderThanId: null };

  // Une liste finie n'a rien au-delà de ce qu'elle montre. Une suite qui n'est
  // pas la nôtre ne dit pas ses retenus : on en suppose aucun, la borne ci-dessous
  // couvre alors au plus ce qui est arrivé avant la plus ancienne ligne affichée,
  // qui reste en dessous de toutes.
  const held = continuation ? decodePublishedCursor(continuation)?.held ?? [] : [];
  const ids = [...shown.slice(at + 1).map((a) => a.id), ...held];
  if (!continuation) return { ids, olderThanId: null };

  // Le plus anciennement arrivé parmi tout ce qui est chargé. Une seule arrivée
  // illisible et la borne n'est plus sûre : une ligne affichée AU-DESSUS, arrivée
  // plus tôt sans qu'on puisse le lire, tomberait sous elle et serait marquée
  // par le serveur. L'action ne couvre alors que ce qui est chargé.
  const loaded = [...shown.map((a) => a.id), ...held];
  if (loaded.some((id) => arrivalSec(id) === null)) return { ids, olderThanId: null };
  const oldest = loaded.reduce((min, id) => (isOlderEntry(id, min) ? id : min));
  return { ids, olderThanId: oldest };
}
