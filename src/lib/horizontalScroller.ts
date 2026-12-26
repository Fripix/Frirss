/**
 * Le geste horizontal né en `target` appartient-il à un bloc qui défile de
 * côté (tableau large, `<pre>`), entre `target` et `boundary` exclu ?
 *
 * Le balayage du volet (article précédent / suivant) prenait tout geste
 * horizontal et l'annulait (`preventDefault`) : au doigt, un bloc défilant ne
 * défilait pas (M-11). Il lui laisse désormais le geste — mais seulement
 * **dans le sens où il peut encore défiler** : arrivé au bout, le geste qui va
 * plus loin revient au volet, comme une page qui défile dans une autre.
 *
 * `dx` : déplacement du doigt (négatif vers la gauche, qui fait défiler vers
 * la fin en écriture de gauche à droite ; l'inverse de droite à gauche, où
 * `scrollLeft` va de 0 au début à une valeur négative au bout).
 */
export function scrollsHorizontallyWithin(target: Element | null, boundary: Element, dx: number): boolean {
  if (dx === 0) return false;
  for (let n: Element | null = target; n && n !== boundary; n = n.parentElement) {
    if (!(n instanceof HTMLElement) || !scrollsSideways(n)) continue;
    const max = n.scrollWidth - n.clientWidth;
    const rtl = getComputedStyle(n).direction === 'rtl';
    const pos = rtl ? -n.scrollLeft : n.scrollLeft;
    const towardEnd = rtl ? dx > 0 : dx < 0;
    if (towardEnd ? pos < max - 1 : pos > 1) return true;
  }
  return false;
}

/** Déborde de côté, et défile au lieu d'être rogné. */
function scrollsSideways(n: HTMLElement): boolean {
  return n.scrollWidth - n.clientWidth > 1 && /^(?:auto|scroll)$/.test(getComputedStyle(n).overflowX);
}

/**
 * Le focus est-il sur un bloc du corps de l'article qui défile de côté, ou
 * dedans ? Au clavier, ← et → lui reviennent, où qu'il en soit.
 */
export function inSidewaysScroller(target: Element | null): boolean {
  const body = target?.closest?.('.article-content');
  if (!body) return false;
  for (let n = target; n && n !== body; n = n.parentElement) {
    if (n instanceof HTMLElement && scrollsSideways(n)) return true;
  }
  return false;
}
