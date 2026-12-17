/**
 * Lien vers un article, dans l'adresse du navigateur : `?server=2&article=…`.
 *
 * L'article y est toujours en décimal (`entryIdUsec`), car c'est la forme
 * qu'accepte FreshRSS et qui tient dans une URL lisible. Le serveur n'est
 * écrit que s'il y en a plusieurs, pour qu'un lien d'un compte à un seul
 * serveur reste court.
 */
import { entryIdUsec } from './entryId';

export interface ArticleLink {
  /** Identifiant d'entrée en décimal. */
  article: string;
  /** Identifiant du serveur, ou `null` si le lien n'en nomme pas. */
  server: string | null;
}

const PENDING_KEY = 'frirss_pendingArticleLink';
const DEC = /^[0-9]+$/;

/**
 * Lit `?server=…&article=…`. `null` sans paramètre `article` ; `'invalid'`
 * si l'article ou le serveur ne ressemble à rien d'exploitable.
 */
export function parseArticleLink(search: string): ArticleLink | 'invalid' | null {
  const params = new URLSearchParams(search);
  const article = params.get('article');
  if (article === null) return null;

  const server = params.get('server');
  if (server !== null && !DEC.test(server)) return 'invalid';

  // Décimal tel quel, ou forme longue greader (contient un `/`) convertie.
  // L'hexadécimal nu est refusé : on ne devine pas sa base.
  let decimal: string | null = null;
  if (DEC.test(article)) decimal = article;
  else if (article.includes('/')) decimal = entryIdUsec(article);
  if (decimal === null) return 'invalid';

  return { article: decimal, server };
}

/**
 * L'adresse relative vers un article. `serverId` n'apparaît que si le compte
 * a plusieurs serveurs. Un article illisible donne l'accueil : `/`.
 *
 * `currentSearch` (l'adresse actuelle) : seul son `local` est gardé, l'accès
 * de secours au formulaire local d'une instance en SSO seul. Sans lui, la
 * session expirée ne reproposerait plus que le SSO.
 */
export function formatArticleLink(
  articleId: string | null,
  serverId: string | number | null,
  serverCount: number,
  currentSearch = '',
): string {
  const article = articleId === null ? null : entryIdUsec(articleId);
  const local = new URLSearchParams(currentSearch).get('local');

  const params = new URLSearchParams();
  if (article !== null) {
    if (serverId !== null && serverCount > 1) params.set('server', String(serverId));
    params.set('article', article);
  }
  if (local !== null) params.set('local', local);
  const query = params.toString();
  return query ? `/?${query}` : '/';
}

/**
 * Garde un lien le temps de la reconnexion OIDC, qui quitte la page. Rien
 * n'est gardé si le lien est absent ou invalide.
 */
export function stashArticleLink(search: string): void {
  const link = parseArticleLink(search);
  if (link === null || link === 'invalid') return;
  try {
    sessionStorage.setItem(PENDING_KEY, search);
  } catch {
    // Navigation privée : le stockage peut être refusé. Le lien est perdu, sans gravité.
  }
}

/** Relit le lien gardé puis l'efface : il ne sert qu'une fois. */
export function takeStashedArticleLink(): string | null {
  try {
    const search = sessionStorage.getItem(PENDING_KEY);
    sessionStorage.removeItem(PENDING_KEY);
    return search;
  } catch {
    return null;
  }
}
