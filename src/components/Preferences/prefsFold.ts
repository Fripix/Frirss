/**
 * Les parties repliées des Préférences (`PrefFold`). Leur contenu reste monté,
 * caché : la recherche de réglages le lit dans la page comme le reste.
 */
export const UNFOLD = 'frirss:unfold';

/**
 * Ouvre les parties repliées qui cachent `el`. Dans la page d'abord (l'appelant
 * la mesure juste après), puis la partie reçoit l'événement et s'en souvient.
 */
export function revealFolds(el: HTMLElement): void {
  for (let fold = el.closest<HTMLElement>('[data-pref-fold][hidden]'); fold; fold = fold.parentElement?.closest<HTMLElement>('[data-pref-fold][hidden]') ?? null) {
    fold.hidden = false;
    fold.dispatchEvent(new CustomEvent(UNFOLD));
  }
}
