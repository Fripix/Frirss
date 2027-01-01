import type { PointerEvent } from 'react';

/**
 * `onPointerEnter` d'un texte coupé par une ellipse : son texte entier devient
 * la bulle de survol (`HoverTip`), seulement quand il ne tient pas.
 *
 * Mesuré à l'arrivée de la souris, jamais au rendu : mille lignes montées, et
 * une largeur de colonne qui change sans elles. L'attribut est posé à la main,
 * React ne le connaît pas ; `pointerenter` passe avant le `mouseover` que la
 * bulle écoute.
 */
export function tipWhenCut({ currentTarget: el, pointerType }: PointerEvent<HTMLElement>): void {
  if (pointerType !== 'touch' && el.scrollWidth > el.clientWidth) el.setAttribute('data-tip', el.textContent ?? '');
  else el.removeAttribute('data-tip');
}
