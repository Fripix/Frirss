/**
 * FreshRSS ne lit que le premier Mio du corps (`greader.php`, `$ORIGINAL_INPUT`)
 * et coupe le reste sans le dire : un fichier plus gros arriverait illisible.
 */
export const MAX_OPML_BYTES = 1024 * 1024;

export type OpmlProblem = 'invalid' | 'empty' | 'tooLarge';

/**
 * Les adresses de flux d'un fichier OPML, pour dire combien il en apporte avant
 * de l'envoyer. Seule cette liste en sort : c'est FreshRSS qui lit le fichier,
 * octet pour octet. Un fichier qui déclare des entités est refusé avant
 * l'analyse : une liste de flux n'en a pas, et elles peuvent gonfler sans fin.
 */
export function readOpml(bytes: ArrayBuffer): { urls: string[] } | { problem: OpmlProblem } {
  if (bytes.byteLength > MAX_OPML_BYTES) return { problem: 'tooLarge' };
  const text = new TextDecoder().decode(bytes);
  if (/<!ENTITY/i.test(text)) return { problem: 'invalid' };
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.documentElement?.localName !== 'opml' || doc.getElementsByTagName('parsererror').length) return { problem: 'invalid' };
  const urls = new Set<string>();
  for (const outline of Array.from(doc.getElementsByTagName('outline'))) {
    const url = outline.getAttribute('xmlUrl')?.trim();
    if (url) urls.add(url);
  }
  return urls.size ? { urls: [...urls] } : { problem: 'empty' };
}

/** `frirss-feeds-AAAA-MM-JJ.opml`, à la date de l'appareil. */
export function opmlFileName(day = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `frirss-feeds-${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}.opml`;
}
