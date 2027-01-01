import { useEffect, useState, type RefObject } from 'react';

/** En deçà, c'est une barre du navigateur qui va et vient, pas un clavier. */
const KEYBOARD_MIN_PX = 120;

/**
 * Un clavier est-il ouvert à l'écran, par-dessus la page ? Non avec un clavier
 * posé sur la tablette. Non aussi dans le doute : un navigateur qui raccourcit la
 * page elle-même, ou une page agrandie au pincement.
 */
export function screenKeyboardOpen(): boolean {
  const viewport = window.visualViewport;
  return !!viewport && viewport.scale < 1.05
    && document.documentElement.clientHeight - viewport.height >= KEYBOARD_MIN_PX;
}

/**
 * La place que prend le clavier d'un téléphone au bas de `rootRef` (un calque
 * `fixed` sur toute la page), et la hauteur qui reste ; `null` sans clavier.
 *
 * iOS et Chrome Android ouvrent le clavier PAR-DESSUS la page, sans la
 * raccourcir : ce qui est posé en bas disparaît dessous. Seul
 * `visualViewport` le dit. Mesuré seulement quand un champ de la surface a le
 * focus, et pas sur une page agrandie au pincement, qui réduit la même mesure.
 */
export function useKeyboardInset(rootRef: RefObject<HTMLElement | null>, active: boolean): { bottom: number; height: number } | null {
  const [inset, setInset] = useState<{ bottom: number; height: number } | null>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    let settled: number | undefined;
    const measure = () => {
      const root = rootRef.current;
      const field = document.activeElement;
      const typing = !!root && !!field && root.contains(field) && field.matches('input, textarea, select');
      const bottom = typing && viewport.scale < 1.05
        ? Math.round(root.getBoundingClientRect().bottom - viewport.offsetTop - viewport.height)
        : 0;
      const height = Math.round(viewport.height);
      setInset((was) => {
        if (bottom < KEYBOARD_MIN_PX) return null;
        return was?.bottom === bottom && was.height === height ? was : { bottom, height };
      });
      // App installée sur iPhone : iOS remonte la page, mais les zones de toucher du
      // calque restent 62 px trop haut (la barre d'état) jusqu'à la mise en page
      // suivante. Toucher le champ tombait sur « Annuler » : on en force une. Une
      // fois la page posée seulement : plus tôt, le curseur s'affiche 62 px trop bas.
      window.clearTimeout(settled);
      if (!root || !typing || viewport.offsetTop <= 0) return;
      settled = window.setTimeout(() => {
        root.style.bottom = '1px';
        void root.offsetHeight;
        root.style.bottom = '';
      }, 200);
    };
    measure();
    viewport.addEventListener('resize', measure);
    viewport.addEventListener('scroll', measure);
    return () => {
      window.clearTimeout(settled);
      viewport.removeEventListener('resize', measure);
      viewport.removeEventListener('scroll', measure);
      setInset(null);
    };
  }, [rootRef, active]);
  return inset;
}
