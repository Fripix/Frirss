/**
 * Date et heure complètes, telles que le volet de lecture les affiche. Dans son
 * propre fichier, sans lien avec `i18n` : la carte de la liste en dépend, et
 * ses tests ne montent pas l'internationalisation.
 */
const OPTIONS: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
};

/**
 * Un formateur par langue, gardé : chaque ligne montée de la liste formate deux
 * dates (sa bulle), et `toLocaleDateString` refaisait tout le travail de la
 * langue à chaque appel. Même sortie, octet pour octet (exactDate.test.ts).
 *
 * Le décalage horaire de l'appareil fait partie de la clé : un formateur garde
 * le fuseau du moment où il a été créé, alors que `toLocaleDateString` relisait
 * le fuseau courant. Sans cela, une app restée ouverte pendant un voyage
 * (téléphone, PWA) afficherait les heures de l'ancien fuseau jusqu'au
 * rechargement.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * Un instant que `Date` sait porter : fini, et à ±8,64e15 ms au plus (an
 * 275 760). Au-delà, `Intl.DateTimeFormat.format` lève `RangeError: Invalid
 * time value`, dans V8 comme dans WebKit ; un flux peut dater une entrée de
 * l'an 275 761 et FreshRSS la garde telle quelle. Rendu au cours d'une ligne
 * de la liste, l'erreur faisait tomber toute l'application.
 */
export function isValidTime(timestampMs: number): boolean {
  return Number.isFinite(timestampMs) && Math.abs(timestampMs) <= 8.64e15;
}

/** Texte vide pour un instant que `Date` ne sait pas porter (voir `isValidTime`). */
export function formatExactDate(timestampMs: number, locale: string): string {
  if (!isValidTime(timestampMs)) return '';
  const key = `${locale}|${new Date().getTimezoneOffset()}`;
  let format = formatters.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, OPTIONS);
    formatters.set(key, format);
  }
  return format.format(new Date(timestampMs));
}
