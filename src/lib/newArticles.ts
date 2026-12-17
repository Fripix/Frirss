import type { Filter } from '../types';
import { inMainStream } from './mainStream';
import type { FeedPriority } from '../types';
import type { ArticleOrder, ListOrder } from './effectiveOrder';

/**
 * Pastille « N nouveaux articles » (discussion #14) : quels flux comptent pour
 * la vue affichée, et combien d'articles y sont arrivés.
 * Spec : docs/superpowers/specs/2026-09-17-new-articles-pill-design.md
 */
export interface ViewDescriptor {
  /** Id du flux, de la catégorie ou de l'étiquette sélectionnés ; `null` pour l'accueil. */
  feedId: string | null;
  filter: Filter;
  /** Une recherche est en cours. */
  searching: boolean;
}

const LABEL_PREFIX = 'user/-/label/';

/**
 * Flux dont les arrivées comptent pour la vue, ou `null` si la vue n'a pas de
 * pastille. Catégories et étiquettes partagent le préfixe `user/-/label/` : une
 * étiquette, qu'aucun abonnement ne porte comme catégorie, rend donc `null`.
 */
export function viewFeedIds(
  view: ViewDescriptor,
  subscriptions: ReadonlyArray<{ id: string; priority?: FeedPriority; categories?: ReadonlyArray<{ id: string }> }>,
): string[] | null {
  if (view.searching) return null;
  if (view.filter === 'starred' || view.filter === 'readlater') return null;
  // The home view shows the main stream only: a feed FreshRSS keeps in its
  // category must not count as an arrival "in view".
  if (view.feedId === null) return subscriptions.filter(inMainStream).map((s) => s.id);
  if (view.feedId.startsWith('feed/')) return [view.feedId];
  if (view.feedId.startsWith(LABEL_PREFIX)) {
    const ids = subscriptions
      .filter((s) => s.categories?.some((c) => c.id === view.feedId))
      .map((s) => s.id);
    return ids.length ? ids : null;
  }
  return null;
}

/** Somme des arrivées (`computeRefreshDelta().newByFeed`) des flux de la vue. */
export function countNewInView(newByFeed: Record<string, number>, feedIds: readonly string[]): number {
  let total = 0;
  for (const id of feedIds) total += newByFeed[id] ?? 0;
  return total;
}

/**
 * Décalage des séparateurs de date sous le bandeau « N nouveaux articles ».
 * Le bandeau et les séparateurs collent tous deux en haut du conteneur
 * défilant ; l'emplacement du bandeau garde sa hauteur nulle (il se pose
 * par-dessus la première ligne, voulu), c'est donc le séparateur qui descend
 * sous lui tant qu'il s'affiche. La hauteur vient de la même variable que
 * celle du bandeau (`--new-articles-banner-height`, 40 px, 44 px sous
 * `pointer: coarse`, `index.css`) : pas de second nombre à tenir à jour.
 * À poser sur le conteneur défilant ; `.date-separator` le lit.
 */
export function newArticlesOffsetStyle(bannerShown: boolean): Record<string, string> {
  return { '--new-articles-offset': bannerShown ? 'var(--new-articles-banner-height)' : '0px' };
}

/**
 * Où sont les nouveautés par rapport à la liste affichée (issue #44) :
 * - `above` : en haut (plus récents d'abord) ; le clic recharge et remonte ;
 * - `below` : juste sous la liste, chargée jusqu'au bout (plus anciens
 *   d'abord) ; le clic les ajoute et y descend ;
 * - `end` : à la fin d'une liste pas encore chargée jusque-là ; défiler y
 *   mène, le clic ferme le bandeau.
 * Une liste vide n'a ni haut ni bas : la recharger suffit.
 */
export type NewArticlesPlacement = 'above' | 'below' | 'end';

export function newArticlesPlacement(o: { order: ArticleOrder; randomView: boolean; empty: boolean; hasContinuation: boolean }): NewArticlesPlacement {
  if (o.order !== 'oldest' || o.randomView || o.empty) return 'above';
  return o.hasContinuation ? 'end' : 'below';
}

/**
 * Le compte du bandeau après une page reçue en défilant (#44, campagne 1.11.5).
 * « Plus anciens d'abord », les nouveautés sont à la fin : la page qui finit la
 * liste a lu le flux jusqu'au bout, elle contient donc tout ce qui était
 * arrivé quand elle a été demandée (`countedBefore`). Le bandeau restait sinon
 * au-dessus d'articles déjà à l'écran, et son clic ne faisait que le fermer.
 * Ce qui est arrivé pendant la lecture garde son compte. Dans l'autre sens,
 * les nouveautés sont en haut : défiler vers le bas n'y mène pas.
 */
export function arrivalsLeftAfterPage(o: { order: ListOrder; listEnded: boolean; now: number; countedBefore: number }): number {
  if (o.order !== 'oldest' || !o.listEnded) return o.now;
  return Math.max(0, o.now - o.countedBefore);
}
