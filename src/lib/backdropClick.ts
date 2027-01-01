import type { MouseEvent } from 'react';

/** Où le dernier appui a commencé, un seul écouteur pour tous. */
let pressed: EventTarget | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => { pressed = e.target; }, true);
}

/**
 * Un clic sur le voile lui-même, appui compris. Du texte sélectionné à la souris
 * dans la boîte et relâché dehors donne aussi un clic au voile, leur ancêtre
 * commun : la boîte se fermait, saisie perdue. Un clic sans appui (`detail` 0,
 * lecteur d'écran) compte.
 */
export function isBackdropClick({ target, currentTarget, detail }: MouseEvent): boolean {
  return target === currentTarget && (detail === 0 || pressed === currentTarget);
}
