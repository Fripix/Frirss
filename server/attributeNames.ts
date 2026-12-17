/**
 * Les noms d'attributs d'une page en minuscules, comme les lit un navigateur.
 *
 * L'analyseur HTML du navigateur met en minuscules le nom de chaque attribut :
 * le `srcSet` qu'écrit React (Next.js, IamExpat) EST `srcset`. linkedom, lui,
 * garde la casse écrite (`lowerCaseAttributeNames: false`), et tout ce qui lit
 * `srcset`, `src` ou `data-srcset` — Readability, qui rend les adresses
 * absolues, et nos propres règles — manquait l'attribut : le `srcset` restait
 * relatif, et le lecteur le résolvait contre l'adresse de FriRSS (photo
 * d'en-tête cassée, REG-343).
 *
 * Comme le navigateur :
 * - un attribut répété (`srcset` puis `srcSet`) garde sa PREMIÈRE valeur ;
 * - le SVG et le MathML ne sont pas touchés : le navigateur y garde la casse
 *   de `viewBox`, `preserveAspectRatio`… (il la rétablit après la mise en
 *   minuscules), et le lecteur relit de toute façon le HTML rendu.
 * Un élément dont aucun attribut ne porte de majuscule n'est pas touché.
 */

/** Sous-arbres dont le navigateur ne met pas les attributs en minuscules. */
const FOREIGN = new Set(['svg', 'math']);

export function lowercaseAttributeNames(root: Element): void {
  const stack: Element[] = [root];
  while (stack.length) {
    const el = stack.pop()!;
    if (FOREIGN.has(el.tagName.toLowerCase())) continue;
    const attrs = el.attributes;
    let mixed = false;
    for (let i = 0; i < attrs.length && !mixed; i++) mixed = attrs[i].name !== attrs[i].name.toLowerCase();
    if (mixed) {
      const kept = new Map<string, string>();
      const names: string[] = [];
      for (let i = 0; i < attrs.length; i++) {
        const { name, value } = attrs[i];
        names.push(name);
        const lower = name.toLowerCase();
        if (!kept.has(lower)) kept.set(lower, value);
      }
      for (const name of names) el.removeAttribute(name);
      // linkedom place chaque nouvel attribut en tête : posés à rebours, ils
      // gardent l'ordre de la page.
      for (const [name, value] of Array.from(kept).reverse()) el.setAttribute(name, value);
    }
    for (let child = el.firstElementChild; child; child = child.nextElementSibling) stack.push(child);
  }
}
