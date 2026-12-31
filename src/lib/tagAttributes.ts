/** Un attribut dont la valeur entre guillemets porte un chevron. */
const SUSPECT = /=\s*(?:"[^"<>]*[<>]|'[^'<>]*[<>])/;
const TAG_START = /<[a-z][a-z0-9]*(?=[\s/])/gi;
const ATTRIBUTE = /[\s/]*[^\s"'<>/=]+(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'<>]+))?/y;
const TAG_END = /[\s/]*>/y;

/**
 * Le HTML, les chevrons bruts de ses attributs rendus en entités :
 * `<img alt="Photo of <em>The Bear</em>">`. C'est permis, un navigateur le lit
 * bien, mais nos lectures par motif arrêtent une balise au premier « > » : The
 * Verge montrait du code à la place de l'extrait, et perdait sa vignette.
 *
 * Seule une balise lue en entier, guillemets fermés, est touchée ; le texte
 * jamais. Rend la même chaîne quand il n'y a rien à faire, le cas courant.
 */
export function escapeAttributeMarkup(html: string): string {
  if (!SUSPECT.test(html)) return html;
  let out = '';
  let kept = 0;
  TAG_START.lastIndex = 0;
  for (let tag = TAG_START.exec(html); tag; tag = TAG_START.exec(html)) {
    const start = tag.index;
    let at = TAG_START.lastIndex;
    let markup = false;
    for (;;) {
      ATTRIBUTE.lastIndex = at;
      const m = ATTRIBUTE.exec(html);
      if (!m) break;
      at = ATTRIBUTE.lastIndex;
      if (m[1] && /[<>]/.test(m[1])) markup = true;
    }
    TAG_END.lastIndex = at;
    // Mal formée : laissée telle quelle, sans relire ce que ses guillemets couvrent.
    if (!TAG_END.test(html)) { if (markup) TAG_START.lastIndex = at; continue; }
    TAG_START.lastIndex = TAG_END.lastIndex;
    if (!markup) continue;
    const end = TAG_END.lastIndex - 1;
    out += html.slice(kept, start + 1) + html.slice(start + 1, end).replace(/</g, '&lt;').replace(/>/g, '&gt;');
    kept = end;
  }
  return kept ? out + html.slice(kept) : html;
}
