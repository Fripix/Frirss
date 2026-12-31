/**
 * Les étiquettes du flux à montrer sous le titre. Un flux publie parfois la même
 * sous deux casses (« Objets connectés », « objets connectés ») : la première
 * écriture reste. Pour le volet et l'aperçu du balayage, qui doivent montrer
 * les mêmes.
 */
export function shownTags(tags: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  return (tags ?? []).filter((tag) => {
    const key = tag.normalize('NFC').trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
