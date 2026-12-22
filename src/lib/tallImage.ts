// Une image très haute garde sa largeur (issue #46).
//
// Le volet plafonne les images du corps à `max-height: 80vh`, `width: auto`
// (`index.css`) : sans plafond, une infographie verticale occupait trois écrans
// et coupait la lecture en deux. Mais sous ce plafond, une image beaucoup plus
// haute que large se réduit en largeur dans la même proportion : l'infographie
// de 300 × 5000 de l'issue sortait à une quarantaine de pixels de large, son
// texte illisible. Une image « haute » perd donc le plafond (classe
// `tall-image`) : elle garde sa largeur naturelle, bornée à la colonne, et se
// lit en défilant, comme sur le site d'origine. Les autres le gardent.
//
// Le seuil, 2,5 hauteurs pour une largeur, laisse plafonnés tous les formats
// courants d'une photo ou d'un écran : paysage, portrait 2:3 et 3:4, story
// 9:16 (1,78), captures de téléphone 9:19,5 à 9:21 (2,17 à 2,33). Au-delà, ce
// sont des infographies, des bandes dessinées verticales, des captures
// défilées : là, le plafond rendait une bande illisible (2,5 sur un écran de
// 900 px : 288 px de large au lieu de la colonne).
//
// Deux moments de décision, dans cet ordre :
//  1. à l'assainissement (`markTallImages`, appelée par `sanitizeArticleBody`)
//     : d'après les attributs `width`/`height`, sinon la mesure du réchauffage
//     — la même source que la place réservée (`reserveImgAspect`), pour que la
//     boîte d'avant le chargement et l'image arrivée s'accordent. La largeur
//     retenue est posée aussi (`--tall-w`) : sans dimensions naturelles, une
//     image en `width: auto` prend toute la colonne, et la boîte réservée
//     d'une 300 × 5000 montait à 11 667 px dans une colonne de 700 avant de
//     retomber à 5000 (vu dans Chromium) ;
//  2. au chargement (`watchTallImages`) : les dimensions naturelles ont le
//     dernier mot, dans un sens comme dans l'autre (attributs absents ou
//     faux). Une marque ne change pas les dimensions naturelles : pas de
//     boucle possible.
//
// La carte de lien et la façade vidéo ont leur propre mise en page (vignette
// recadrée, 16:9) : leurs images ne sont jamais marquées.

import { measuredImageSize, type ImageMeasure } from './imageAspect';

/** Hauteur, en nombre de largeurs, à partir de laquelle une image échappe au plafond de 80vh. */
export const TALL_IMAGE_RATIO = 2.5;

/** La classe qui retire le plafond (`.article-content img.tall-image`, `index.css`). */
export const TALL_IMAGE_CLASS = 'tall-image';

/** Une image de ces dimensions est-elle « haute » ? Une dimension nulle ou absurde ne l'est jamais. */
export function isTallImage(width: number, height: number): boolean {
  return width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height)
    && height >= TALL_IMAGE_RATIO * width;
}

/**
 * Un attribut `width`/`height` qui est une taille en pixels (`300`, `300px`),
 * sinon `null`. Plus strict que la place réservée : un `width="100%"` lu
 * comme 100 px marquerait haute une photo paysage, et sa boîte d'avant le
 * chargement perdrait le plafond.
 */
const pixels = (value: string | null): number | null => {
  const m = value?.match(/^\s*(\d{1,5})(?:px)?\s*$/i);
  return m ? Number(m[1]) : null;
};

/** Les dimensions annoncées par la balise, sinon `null`. */
function declaredSize(img: Element): ImageMeasure | null {
  const width = pixels(img.getAttribute('width'));
  const height = pixels(img.getAttribute('height'));
  return width && height ? { width, height } : null;
}

/** Les images que nous mettons en page nous-mêmes : carte de lien, façade vidéo. */
const OWN_LAYOUT = '.link-card, .yt-facade';

/**
 * Marquer, AVANT leur chargement, les images de l'arbre assaini qu'on sait
 * déjà hautes : attributs d'abord, mesure du réchauffage ensuite (l'ordre de
 * `aspectDecl`). Sans l'un ni l'autre, rien : le chargement décidera.
 * À appeler après `markLinkCards`. Seuls `class` et `style` sont complétés,
 * jamais retirés ni reposés (voir `sanitizeArticleBody`).
 */
export function markTallImages(body: Element): void {
  for (const img of Array.from(body.querySelectorAll('img'))) {
    if (img.closest(OWN_LAYOUT)) continue;
    const src = img.getAttribute('src');
    const size = declaredSize(img) ?? (src ? measuredImageSize(src) : null);
    if (!size || !isTallImage(size.width, size.height)) continue;
    img.classList.add(TALL_IMAGE_CLASS);
    const style = img.getAttribute('style');
    const decl = `--tall-w:${size.width}px`;
    img.setAttribute('style', style ? `${style};${decl}` : decl);
  }
}

/**
 * Une image arrivée : ses dimensions naturelles décident. Une image cassée ou
 * sans taille propre (0 × 0) garde la décision prise avant.
 */
export function classifyLoadedImage(img: HTMLImageElement): void {
  if (img.closest(OWN_LAYOUT)) return;
  const { naturalWidth: width, naturalHeight: height } = img;
  if (!(width > 0 && height > 0)) return;
  img.classList.toggle(TALL_IMAGE_CLASS, isTallImage(width, height));
}

/**
 * Classer les images d'un corps déjà arrivées (sorties du cache). À rappeler
 * quand le corps est réécrit, avant qu'il ne soit peint : leur `load` viendra
 * aussi, mais une image plus tard.
 */
export function classifyArrivedImages(root: ParentNode): void {
  for (const img of Array.from(root.querySelectorAll('img'))) {
    if (img.complete) classifyLoadedImage(img);
  }
}

/**
 * Classer les images d'un corps affiché : celles déjà arrivées (cache) tout
 * de suite, les autres à leur `load` — écouté en capture sur le conteneur,
 * puisque `load` ne remonte pas, ce qui couvre aussi les images différées et
 * celles qu'une réécriture du corps pose plus tard. Rend de quoi se détacher.
 */
export function watchTallImages(root: HTMLElement): () => void {
  classifyArrivedImages(root);
  const onLoad = (e: Event) => {
    if (e.target instanceof HTMLImageElement) classifyLoadedImage(e.target);
  };
  root.addEventListener('load', onLoad, true);
  return () => root.removeEventListener('load', onLoad, true);
}
