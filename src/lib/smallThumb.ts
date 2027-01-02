/**
 * Petits logos dans les vignettes de la liste et de la grille.
 *
 * La vignette recadre son image pour se remplir (`object-fit: cover`). Un
 * logo de 60 × 60 ou 56 × 20 était ainsi agrandi deux ou trois fois, donc flou
 * (idée de la campagne 1.9.2). Au-delà d'une fois et demie, l'image est
 * marquée `data-small` et `index.css` la montre à sa taille, centrée sur le
 * fond de la vignette (`object-fit: scale-down`). En deçà, le léger flou vaut
 * mieux qu'un cadre à moitié vide. Une photo, même petite, remplit toujours la
 * carte : la règle ne vaut que pour une image de `SMALL_THUMB_SIDE` au plus (#50).
 *
 * Mesuré une fois, au chargement : une vignette agrandie ensuite au curseur
 * garde le choix fait à sa taille d'alors, jusqu'au prochain rendu de l'image.
 */
export const SMALL_THUMB_SCALE = 1.5;
/** Le plus grand côté d'un « petit logo », en pixels. */
export const SMALL_THUMB_SIDE = 100;

/** Petit logo que le recadrage agrandirait de plus de `SMALL_THUMB_SCALE`. */
export function isSmallThumb(naturalW: number, naturalH: number, boxW: number, boxH: number): boolean {
  if (!(naturalW > 0 && naturalH > 0 && boxW > 0 && boxH > 0)) return false;
  if (Math.max(naturalW, naturalH) > SMALL_THUMB_SIDE) return false;
  return Math.max(boxW / naturalW, boxH / naturalH) > SMALL_THUMB_SCALE;
}

/** À appeler au `load` d'une vignette qui remplit sa boîte. */
export function markSmallThumb(img: HTMLImageElement): void {
  if (isSmallThumb(img.naturalWidth, img.naturalHeight, img.clientWidth, img.clientHeight)) {
    img.setAttribute('data-small', '');
  } else {
    img.removeAttribute('data-small');
  }
}
