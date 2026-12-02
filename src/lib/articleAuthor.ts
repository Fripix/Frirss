/** Au-delà, ce n'est plus un nom mais une biographie : coupé. */
const MAX_LENGTH = 80;

/**
 * L'auteur de l'en-tête de l'article.
 *
 * Celui de FreshRSS d'abord. Sans lui, quand l'article complet est affiché,
 * celui que Readability a trouvé (`byline`) : il le retire du corps, et
 * l'interface ne le montrait nulle part. Sur worksinprogress.co, « Words by »
 * restait seul, sans le nom (campagne 1.11.2, m11).
 */
export function displayAuthor(feedAuthor: string | undefined, byline: string | undefined, extractShown: boolean): string {
  if (feedAuthor) return feedAuthor;
  if (!extractShown || !byline) return '';
  const text = byline.replace(/\s+/g, ' ').trim();
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH).trimEnd()}…` : text;
}
