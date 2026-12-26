/** Au-delà, ce n'est plus un nom mais une biographie : coupé. */
const MAX_LENGTH = 80;

/**
 * Ce que Readability prend parfois pour un auteur : le chemin d'un fichier
 * (légende d'un extrait de code chez OpenAI, « Drapescarf/costume.py »), le
 * titre de l'encart de l'auteur (Smashing Magazine). « AFP/Reuters » reste.
 * `[^\s/]*` : la première barre, et elle seule, sépare. Deux `\S+` de part et
 * d'autre essayaient toutes les barres, en temps quadratique.
 */
const NOT_A_NAME = /^(?:\S[^\s/]*\/\S+\.(?:py|ipynb|[cm]?[jt]sx?|rb|rs|go|java|kt|swift|cs?|cc|cpp|hpp|h|php|sh|sql|lua|vue|s?css|html?|json|ya?ml|toml|md|txt)|about the authors?:?)$/i;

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
  // Avant le motif : la page fournit ce texte, et rien n'en borne la longueur.
  if (text.length > MAX_LENGTH) return `${text.slice(0, MAX_LENGTH).trimEnd()}…`;
  return NOT_A_NAME.test(text) ? '' : text;
}
