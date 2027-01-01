import { useEffect, useReducer, useRef, type RefObject } from 'react';

/**
 * Compte les redimensionnements après lesquels un menu flottant doit se
 * replacer : fenêtre rétrécie, tablette tournée. À mettre dans les dépendances de
 * l'effet qui le place.
 *
 * Pas le clavier virtuel, qui raccourcit la fenêtre sur certains appareils : tant
 * qu'on écrit dans le menu, seule une autre LARGEUR compte. Même repère que `Popover`.
 */
export function useMenuResize(menuRef: RefObject<HTMLElement | null>): number {
  const [count, bump] = useReducer((n: number) => n + 1, 0);
  const width = useRef(window.innerWidth);
  useEffect(() => {
    const onResize = () => {
      const sameWidth = window.innerWidth === width.current;
      width.current = window.innerWidth;
      const field = document.activeElement;
      if (sameWidth && field?.matches('input, textarea, select') && menuRef.current?.contains(field)) return;
      bump();
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [menuRef]);
  return count;
}
