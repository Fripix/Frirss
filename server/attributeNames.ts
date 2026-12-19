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
 *
 * En temps linéaire (campagne 1.11.5-r2) : linkedom relit la liste des
 * attributs à chaque `setAttribute` ou `removeAttribute` d'un nom, et
 * retirer puis reposer chacun coûtait N² — 40 000 attributs, de 3 à 7 s,
 * l'extraction entière au-delà du délai du worker. Les nœuds d'attributs sont
 * donc renommés en place (`relabel`) ; seuls partent les doublons, retirés
 * en tête de liste, là où linkedom les trouve sans parcourir les autres.
 */

/** Sous-arbres dont le navigateur ne met pas les attributs en minuscules. */
const FOREIGN = new Set(['svg', 'math']);

export function lowercaseAttributeNames(root: Element): void {
  const stack: Element[] = [root];
  while (stack.length) {
    const el = stack.pop()!;
    if (FOREIGN.has(el.tagName.toLowerCase())) continue;
    const attrs = Array.from(el.attributes);
    if (attrs.some((attr) => attr.name !== attr.name.toLowerCase())) relabel(el, attrs);
    for (let child = el.firstElementChild; child; child = child.nextElementSibling) stack.push(child);
  }
}

/** Le nom d'un nœud d'attribut se réécrit-il ? Chez linkedom, oui : une propriété simple. */
const renamable = (attr: Attr) => Object.getOwnPropertyDescriptor(attr, 'name')?.writable === true;

/** Les attributs de `el` (`attrs`, dans l'ordre) en minuscules, chacun une fois avec sa première valeur. */
function relabel(el: Element, attrs: Attr[]): void {
  const kept: Array<[string, string]> = [];
  const seen = new Set<string>();
  for (const { name, value } of attrs) {
    const lower = name.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      kept.push([lower, value]);
    }
  }
  if (!attrs.every(renamable)) {
    // Un autre analyseur : retirer et reposer (quadratique chez linkedom).
    for (const { name } of attrs) el.removeAttribute(name);
    // linkedom place chaque nouvel attribut en tête : posés à rebours, ils
    // gardent l'ordre de la page.
    for (const [name, value] of kept.slice().reverse()) el.setAttribute(name, value);
    return;
  }
  // Les derniers nœuds prennent, dans l'ordre, les noms et valeurs gardés ;
  // les premiers, en trop quand la page répète un nom, partent : le premier
  // de la liste se retire sans la parcourir.
  const surplus = attrs.length - kept.length;
  kept.forEach(([name, value], i) => {
    const attr = attrs[surplus + i];
    (attr as { name: string }).name = name;
    if (attr.value !== value) attr.value = value;
  });
  for (let i = 0; i < surplus; i++) el.removeAttributeNode(attrs[i]);
  // La classe se relit par `classList`, que linkedom tient à part du nœud :
  // reposée comme `setAttribute` l'aurait fait.
  const className = kept.find(([name]) => name === 'class');
  if (className) el.setAttribute('class', className[1]);
}
