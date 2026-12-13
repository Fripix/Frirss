/**
 * Date et heure complètes, telles que le volet de lecture les affiche. Dans son
 * propre fichier, sans lien avec `i18n` : la carte de la liste en dépend, et
 * ses tests ne montent pas l'internationalisation.
 */
export function formatExactDate(timestampMs: number, locale: string): string {
  return new Date(timestampMs).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
