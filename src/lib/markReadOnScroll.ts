import type { Article } from '../types';

/**
 * « Marquer lu au défilement » — les décisions, isolées du DOM.
 *
 * C'est l'option attendue par tous ceux qui viennent d'un autre lecteur, et la
 * seule façon de traiter une vue Non lus à trois cents entrées sans cliquer
 * trois cents fois.
 *
 * L'écriture passe par `toggleRead`, l'un des cinq sites d'écriture existants
 * de `feedStore` — pas un sixième. C'est aussi pourquoi `shouldMark` refuse un
 * article déjà lu : `toggleRead` le repasserait non lu, l'exact contraire de
 * ce que le réglage promet.
 */

/** Délai avant de marquer : le temps de remonter si on est allé trop loin. */
export const MARK_READ_DELAY_MS = 1000;

interface Rect { bottom: number }
interface RootRect { top: number }

/**
 * La ligne est-elle sortie par le HAUT ?
 *
 * Remonter la liste fait sortir des lignes par le BAS : celles-là ne doivent
 * jamais être marquées, on ne les a pas dépassées, on y arrive.
 */
export function scrolledPastTop(rect: Rect, rootRect: RootRect | null | undefined): boolean {
  if (!rootRect) return false;
  return rect.bottom <= rootRect.top;
}

/**
 * La ligne a-t-elle été DÉPASSÉE, au sens du réglage ?
 *
 * Sortie par le haut, et encore dans la liste, avec une taille. Une ligne
 * démontée (passage en grille, autre vue) est rapportée par le navigateur avec
 * un rectangle nul : 0 ≤ haut de la liste, elle passait pour dépassée, et
 * passer en grille marquait lu tout l'écran (campagne 1.11.5, C1). Une liste
 * cachée (`display: none`) donne aussi des rectangles nuls : rien n'y est dépassé.
 */
export function leftThroughTop(o: {
  rect: { top: number; bottom: number };
  rootRect: { top: number; bottom: number } | null | undefined;
  attached: boolean;
}): boolean {
  if (!o.attached || !o.rootRect) return false;
  if (o.rect.bottom - o.rect.top <= 0 || o.rootRect.bottom - o.rootRect.top <= 0) return false;
  return scrolledPastTop(o.rect, o.rootRect);
}

/**
 * Ce que « vu » veut dire n'a de sens que dans une même liste, disposée de la
 * même façon. Une autre vue, un autre ordre ou un autre tri (la clé de vue les
 * porte), une autre disposition, densité ou bande de dates : les lignes
 * changent de place sans que personne ait défilé. Le marquage repart alors de
 * zéro — les lignes vues sont oubliées et l'observateur rebranché sur les
 * lignes affichées. Rien d'autre ne doit marquer un article que le défilement.
 */
export function markReadScope(o: { view: string; layout: string; density: string; dateBands: boolean }): string {
  return `${o.view}|${o.layout}|${o.density}|${o.dateBands ? 'dates' : ''}`;
}

/**
 * `seen` = les lignes qui ont été visibles au moins une fois.
 *
 * Indispensable : l'IntersectionObserver rapporte l'état de TOUTES les lignes
 * observées dès son premier appel. Sans cette condition, ouvrir une vue dont
 * la position de défilement est restaurée marquerait lu tout ce qui se trouve
 * au-dessus.
 */
export function shouldMark(article: Article, pastTop: boolean, seen: { has(id: string): boolean }): boolean {
  if (article.read) return false;
  if (!pastTop) return false;
  return seen.has(article.id);
}

/**
 * Où en était la liste quand la ligne a été vue : son défilement, et la
 * distance du bas de la ligne au haut de la liste.
 */
export interface SeenAt {
  scrollTop: number;
  bottom: number;
}

export function seenAt(rect: { bottom: number }, rootRect: { top: number }, scrollTop: number): SeenAt {
  return { scrollTop, bottom: rect.bottom - rootRect.top };
}

/** Arrondis du navigateur (sous-pixels) : pas de quoi expliquer un saut. */
const SCROLL_SLACK_PX = 2;

/**
 * La liste a-t-elle défilé vers le bas d'assez, depuis que la ligne a été vue,
 * pour la faire sortir par le haut ? Une ligne qui remonte sans défilement
 * n'a été dépassée par personne : liste relue sans les lignes du haut (Non
 * lus), autre ordre reçu au rendu suivant, liste élargie quand le lecteur se
 * referme sur tablette. Elles étaient marquées lues (relecture 1.11.5). Le
 * clavier (↓) et l'élan du défilement font défiler la liste : ils comptent.
 */
export function scrolledPast(seen: SeenAt | undefined, scrollTop: number): boolean {
  if (!seen) return false;
  const scrolled = scrollTop - seen.scrollTop;
  return scrolled > 0 && scrolled >= seen.bottom - SCROLL_SLACK_PX;
}

/**
 * Les lignes ont bougé sans défilement : que retenir d'une ligne qui était à
 * l'écran ?
 *
 * - Encore à l'écran (ou posée pile sur son bord du bas) : vue à sa nouvelle
 *   place. Le défilement à venir la fera sortir depuis là.
 * - Sortie par le haut, et le défilement l'explique : gardée, son rapport arrive.
 * - Poussée au-dessus par une LIGNE qui a changé de hauteur (`rowsMoved`) : une
 *   ligne marquée au-dessus passe en graisse normale et perd une ligne de titre,
 *   une seconde après qu'on l'a dépassée, donc pendant qu'on défile. Sans
 *   ancrage du défilement (Safari), ce qui était tout en haut passe au-dessus.
 *   Dépassée si l'on avait défilé depuis qu'elle a été vue et qu'il n'en restait
 *   plus que la moitié à l'écran ; une ligne encore bien visible poussée par une
 *   vignette en erreur, liste immobile, n'a été dépassée par personne.
 * - Sinon (lignes retirées, liste réordonnée ou élargie, sortie par le bas,
 *   liste cachée) : oubliée, personne ne l'a dépassée.
 */
export function seenAfterMove(o: {
  prev: SeenAt | undefined;
  rect: { top: number; bottom: number };
  rootRect: { top: number; bottom: number };
  scrollTop: number;
  rowsMoved: boolean;
}): SeenAt | undefined {
  const { prev, rect, rootRect, scrollTop } = o;
  const height = rect.bottom - rect.top;
  // Le bord du bas compte, comme pour l'IntersectionObserver : une ligne posée
  // pile dessus reste « visible » pour lui, qui ne la rapportera plus avant
  // qu'elle sorte par le haut. L'oublier ici, c'était ne jamais la marquer
  // (WebKit, cycle 4 de 1.11.5-r2, N2).
  if (height > 0 && rect.bottom > rootRect.top && rect.top <= rootRect.bottom) return seenAt(rect, rootRect, scrollTop);
  if (!prev || !leftThroughTop({ rect, rootRect, attached: true })) return undefined;
  if (scrolledPast(prev, scrollTop)) return prev;
  if (!o.rowsMoved) return undefined;
  const scrolled = scrollTop - prev.scrollTop;
  // Ce qu'il en restait à l'écran juste avant le mouvement.
  const leftOnScreen = prev.bottom - scrolled;
  if (scrolled <= 0 || leftOnScreen > height / 2) return undefined;
  // Sa place a bougé, le défilement fait depuis qu'elle a été vue compte encore.
  return { scrollTop: prev.scrollTop, bottom: rect.bottom - rootRect.top + scrolled };
}
