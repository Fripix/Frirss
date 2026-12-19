// Défilement de la liste d'articles vers un article, mesures du DOM en entrée.
//
// Les positions viennent de `getBoundingClientRect` (repère de la fenêtre du
// navigateur) : `viewTop`/`viewBottom` sont les bords du conteneur qui défile,
// `rowTop`/`rowBottom` ceux de la ligne ou de la carte. Le résultat est un
// `scrollTop` à poser sur CE conteneur, et sur lui seul : `scrollIntoView`
// ferait aussi défiler ses ancêtres (la pile mobile, la page).

import type { ListOrder } from './effectiveOrder';

/**
 * Où défiler pour que la ligne choisie soit visible, ou `null` si elle l'est
 * déjà. Le moins possible (comme `block: 'nearest'`) : ↓ fait avancer la liste
 * d'une ligne, pas d'un écran. Plus haute que la fenêtre, la ligne garde son
 * début visible.
 *
 * Sans lui, ↓/↑ changeaient l'article ouvert sans faire défiler la liste : la
 * ligne surlignée sortait de l'écran (L-15, 1.9.0).
 */
export function revealScrollTop(o: {
  scrollTop: number;
  viewTop: number;
  viewBottom: number;
  rowTop: number;
  rowBottom: number;
  /** Hauteur de ce qui colle en haut de la liste (bande de date). */
  topInset?: number;
}): number | null {
  const top = o.viewTop + (o.topInset ?? 0);
  if (o.rowTop < top) return o.scrollTop - (top - o.rowTop);
  if (o.rowBottom > o.viewBottom) {
    return o.scrollTop + Math.min(o.rowBottom - o.viewBottom, o.rowTop - top);
  }
  return null;
}

/** L'article qui ouvre la fenêtre, et de combien il dépasse au-dessus. */
export interface ListAnchor { id: string; offset: number }

/**
 * Le premier article encore visible en haut de la fenêtre. Les lignes sont
 * dans l'ordre du DOM, donc de haut en bas.
 */
export function listAnchor(rows: readonly { id: string; top: number; bottom: number }[], viewTop: number): ListAnchor | null {
  for (const row of rows) {
    if (row.bottom > viewTop) return { id: row.id, offset: row.top - viewTop };
  }
  return null;
}

/**
 * L'index du premier article encore visible en haut (le même que `listAnchor`),
 * sans lire toutes les lignes : relevé à chaque défilement, il ne lit que
 * quelques rectangles. Les bas sont dans l'ordre du DOM, donc croissants
 * (une rangée de grille partage le sien). `-1` si rien n'est visible.
 */
export function firstVisibleIndex(count: number, bottomOf: (i: number) => number, viewTop: number): number {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bottomOf(mid) > viewTop) hi = mid;
    else lo = mid + 1;
  }
  return lo < count ? lo : -1;
}

/**
 * Le `scrollTop` qui remet l'article d'ancrage à son décalage d'avant. Passer
 * de la liste à la grille gardait le décalage en pixels : une grille est bien
 * plus courte qu'une liste, et l'article 47 devenait le 80 (Idée, 1.9.0).
 */
export function anchoredScrollTop(o: { scrollTop: number; viewTop: number; rowTop: number; offset: number }): number {
  return o.scrollTop + (o.rowTop - o.viewTop) - o.offset;
}

/**
 * La clé de la position de défilement (et de la tranche montée) : la liste
 * affichée. L'ordre en fait partie, critère de tri compris : la même vue lue
 * dans l'autre sens, ou triée par publication, est une autre liste. Sans lui,
 * passer à « Plus anciens d'abord » ouvrait la nouvelle liste à la position de
 * l'ancienne, ses premiers articles cachés au-dessus (C6, campagne 1.11.5).
 * Le serveur aussi : « Tous les flux » porte le même identifiant sur chaque
 * serveur, et `feed/12` nomme un autre flux ailleurs ; changer de serveur
 * ouvrait la liste à la position de l'autre (campagne 1.11.5-r2, anomalie 9).
 * `randomDraw` : le numéro du tirage affiché, `null` hors tirage.
 */
export function listViewKey(v: {
  serverId: number | string | null;
  feedId: string;
  filter: string;
  searchQuery: string;
  randomDraw: number | null;
  order: ListOrder;
}): string {
  return `${v.serverId ?? ''}|${v.feedId}:${v.filter}:${v.searchQuery}${v.randomDraw !== null ? `:random${v.randomDraw}` : ''}:${v.order}`;
}
