import type { KeyboardEvent } from 'react';

/**
 * Entrée ouvre-t-elle l'article de cette ligne ? Seulement tapée sur la ligne ou
 * sur son titre. Ses boutons et « Ouvrir à la source » gardent leur touche, et ce qu'un portail
 * remonte (« nouvelle catégorie ») n'est pas dans la ligne à l'écran.
 */
export function enterOpensRow(e: KeyboardEvent<HTMLElement>): boolean {
  if (e.key !== 'Enter') return false;
  const target = e.target as HTMLElement;
  return target === e.currentTarget || (e.currentTarget.contains(target) && !!target.closest('[data-row-link]'));
}
