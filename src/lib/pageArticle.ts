/**
 * La barre d'espace dans l'article ouvert : le clavier la reçoit
 * (`useKeyboardNav`), le volet de lecture, qui tient le défilement, y répond.
 */
export const PAGE_ARTICLE_EVENT = 'frirss:page-article';
export interface PageArticle { up: boolean; repeat: boolean }

/** Ce qui reste à l'écran d'une page à l'autre, pour ne pas perdre sa ligne. */
const OVERLAP = 0.12;

/** Fait défiler d'un écran. Faux : l'article était déjà au bout. */
export function pageArticle(box: HTMLElement, up: boolean): boolean {
  const left = up ? box.scrollTop : box.scrollHeight - box.clientHeight - box.scrollTop;
  // Une taille de texte ou un zoom non entiers laissent un reste d'un pixel.
  if (left <= 2) return false;
  const calm = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  box.scrollBy({ top: (up ? -1 : 1) * box.clientHeight * (1 - OVERLAP), behavior: calm ? 'auto' : 'smooth' });
  return true;
}
