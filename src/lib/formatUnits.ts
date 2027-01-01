/** L'espace fine d'`Intl` se voit à peine dans les polices du système : « 13Mo ». */
const unitText = (n: number, lang: string, options: Intl.NumberFormatOptions) =>
  new Intl.NumberFormat(lang, { style: 'unit', unitDisplay: 'short', ...options }).format(n).replace(/\u202f/g, '\u00a0');

/** Une durée en deux unités au plus (« 3 j 4 h »), dans la langue affichée. */
export function formatDuration(seconds: number, lang: string): string {
  const minutes = Math.max(1, Math.floor(seconds / 60));
  const parts: [number, string][] = [[Math.floor(minutes / 1440), 'day'], [Math.floor(minutes / 60) % 24, 'hour'], [minutes % 60, 'minute']];
  const first = parts.findIndex(([n]) => n > 0);
  return parts.slice(first, first + 2).filter(([n]) => n > 0)
    .map(([n, unit]) => unitText(n, lang, { unit })).join(' ');
}

/** Une taille de fichier (« 1,5 Mo »), dans la langue affichée. */
export function formatBytes(bytes: number, lang: string): string {
  const [size, unit] = bytes < 1e6 ? [1e3, 'kilobyte'] : bytes < 1e9 ? [1e6, 'megabyte'] : [1e9, 'gigabyte'];
  const n = Math.max(1, bytes / (size as number));
  return unitText(n, lang, { unit: unit as string, maximumFractionDigits: unit === 'kilobyte' || n >= 100 ? 0 : 1 });
}
