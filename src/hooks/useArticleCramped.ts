import { useEffect, useState } from 'react';
import { edgeInsets } from '../lib/clampToViewport';

/** Sous 320 px, la largeur du plus petit téléphone pris en charge, un article ne se lit plus. */
export const MIN_ARTICLE = 320;

/**
 * Un téléphone, dans les deux sens : tactile, et moins de 600 px sur son petit
 * côté. L'ÉCRAN et non la fenêtre : un clavier ouvert ou un écran partagé ne
 * fait pas d'un iPad un téléphone.
 */
function onPhone(): boolean {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse)').matches
    && Math.min(window.screen.width, window.screen.height) < 600;
}

/**
 * Trois colonnes forcées sur un téléphone : ce que prennent la barre latérale
 * et la liste (`taken`) laisse-t-il trop peu à l'article ? Toujours faux
 * ailleurs : sur un iPad ou un ordinateur, les colonnes sont au choix du lecteur.
 */
export function useArticleCramped(taken: number): boolean {
  const [phone] = useState(onPhone);
  const [width, setWidth] = useState(() => window.innerWidth);

  useEffect(() => {
    if (!phone) return;
    let tid: ReturnType<typeof setTimeout>;
    // Même délai que `useBreakpoint`.
    const onResize = () => {
      clearTimeout(tid);
      tid = setTimeout(() => setWidth(window.innerWidth), 100);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      clearTimeout(tid);
    };
  }, [phone]);

  if (!phone) return false;
  const edge = edgeInsets();
  return width - edge.left - edge.right - taken < MIN_ARTICLE;
}
