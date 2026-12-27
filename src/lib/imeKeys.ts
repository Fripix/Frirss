/**
 * Touches prises par une saisie en cours (chinois, japonais, coréen).
 *
 * Pendant une composition, Entrée valide le mot, Échap l'annule, les flèches et
 * Tab parcourent les propositions. Le navigateur envoie quand même `keydown` :
 * la palette lançait son premier résultat, un renommage partait avec « xin wen ».
 * Plus de vingt écouteurs lisent ces touches (React et `document`) ; un seul,
 * posé avant eux, les leur retire. Rien n'est annulé : la saisie suit son cours.
 *
 * `keyCode` 229 est la marque de la norme pour une touche traitée par la saisie,
 * y compris dans Safari, où `isComposing` est déjà faux à ce moment. Android
 * l'envoie pour presque toutes les touches, mais sans leur nom
 * (`Unidentified`), et son Entrée porte 13, parfois avec `isComposing` quand le
 * clavier souligne encore le mot : elle doit agir. `isComposing` seul ne compte
 * donc que sans écran tactile.
 */
const IME_KEYS = /^(?:Enter|Escape|Tab|Arrow(?:Up|Down|Left|Right))$/;

export function takenByIme(e: KeyboardEvent, touch = (navigator.maxTouchPoints ?? 0) > 0): boolean {
  return IME_KEYS.test(e.key) && (e.keyCode === 229 || (e.isComposing && !touch));
}

/** À poser avant le premier rendu (`main.tsx`). Rend de quoi l'enlever. */
export function installImeKeys(): () => void {
  const onKey = (e: KeyboardEvent) => { if (takenByIme(e)) e.stopImmediatePropagation(); };
  window.addEventListener('keydown', onKey, true);
  return () => window.removeEventListener('keydown', onKey, true);
}
