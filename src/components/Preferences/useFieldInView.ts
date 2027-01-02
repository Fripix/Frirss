import { useEffect, type RefObject } from 'react';

/** Après `SETTLE_MS` de `useKeepPlace`, qui remet d'abord la ligne lue, et le clavier posé. */
const SETTLED_MS = 600;
const MARGIN_PX = 8;
/** La hauteur d'un champ sur téléphone. */
const FIELD_PX = 44;

/**
 * Le champ en saisie reste à l'écran quand la place change (téléphone tourné,
 * clavier plus haut) : le navigateur ne le montre qu'au moment où on le touche, et
 * couché, le clavier couvrait le code couleur qu'on tapait.
 */
export function useFieldInView(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let timer = 0;
    let { width, height } = viewport;
    const show = () => {
      // Le clavier s'est fermé, le champ restant actif (Android) : le lecteur a pu défiler.
      const freed = viewport.width === width && viewport.height > height;
      ({ width, height } = viewport);
      if (freed) return;
      const pane = ref.current;
      const field = document.activeElement;
      if (!pane || !field || !pane.contains(field) || viewport.scale >= 1.05) return;
      if (!field.matches('textarea, input:not([type=range], [type=checkbox], [type=radio], [type=color], [type=file])')) return;
      // Ce qui se voit, compté comme les positions des éléments : iOS, clavier ouvert,
      // remonte la page et met ce déplacement dans `scrollY` aussi.
      const top = viewport.pageTop - window.scrollY;
      // Safari couché, barre d'onglets ouverte, annonce une hauteur négative.
      const bottom = top + Math.max(viewport.height, FIELD_PX);
      const box = pane.getBoundingClientRect();
      const hiddenBy = () => {
        const at = field.getBoundingClientRect();
        const seen = at.top >= Math.max(top, box.top) + MARGIN_PX && at.bottom <= Math.min(bottom, box.bottom) - MARGIN_PX;
        return seen ? 0 : (at.top + at.bottom) / 2 - (top + bottom) / 2;
      };
      if (!hiddenBy()) return;
      const at = field.getBoundingClientRect();
      pane.scrollTop += (at.top + at.bottom) / 2 - (box.top + box.bottom) / 2;
      // Encore sous le clavier : la page remonte, comme iOS le fait quand on touche un champ.
      const rest = hiddenBy();
      if (rest > 0) window.scrollTo(0, window.scrollY + rest);
    };
    const onResize = () => { window.clearTimeout(timer); timer = window.setTimeout(show, SETTLED_MS); };
    viewport.addEventListener('resize', onResize);
    return () => { window.clearTimeout(timer); viewport.removeEventListener('resize', onResize); };
  }, [ref]);
}
