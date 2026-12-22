/**
 * Rendre le focus quand le bouton qui l'avait disparaît avec son clic.
 *
 * Renommer ou déplacer dans les Préférences, supprimer un compte : la ligne
 * est redessinée (nouvel identifiant) ou retirée, et le focus retombait sur
 * `<body>` — la tabulation repartait de « Thème », tout en haut. L'appelant
 * donne les candidats dans l'ordre de préférence (la ligne modifiée, un
 * voisin…) ; le premier présent et utilisable reçoit le focus.
 *
 * Seulement si le focus est perdu : un focus posé ailleurs entre-temps n'est
 * pas à nous (même règle que `useArticleFocusReturn` et `ConfirmDialog`).
 */

/** Le focus est perdu : nulle part, sur `<body>`, ou sur un élément sorti de la page. */
export function focusIsLost(doc: Document = document): boolean {
  const active = doc.activeElement;
  return !active || active === doc.body || !active.isConnected;
}

/** Focalise le premier candidat présent et non désactivé, si le focus est perdu. */
export function focusFirstIfLost(candidates: Array<HTMLElement | null | undefined>): HTMLElement | null {
  if (!focusIsLost()) return null;
  const target = candidates.find((el): el is HTMLElement => !!el && el.isConnected && !el.hasAttribute('disabled'));
  if (!target) return null;
  target.focus();
  return target;
}

/**
 * L'élément de `root` dont l'attribut `attr` vaut exactement `value`. Les
 * valeurs sont des identifiants FreshRSS (`user/-/label/<nom>`), avec
 * espaces, guillemets ou barres : comparées telles quelles, sans sélecteur
 * à échapper.
 */
export function byData(root: ParentNode | null | undefined, attr: string, value: string): HTMLElement | null {
  if (!root) return null;
  for (const el of root.querySelectorAll<HTMLElement>(`[${attr}]`)) {
    if (el.getAttribute(attr) === value) return el;
  }
  return null;
}
