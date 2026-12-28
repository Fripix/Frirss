/**
 * La signature automatique de WordPress, « The post X appeared first on Y »,
 * dans la langue du site.
 */
const POSTED_FIRST =
  /^(?:the post|l[’']\s?article|cet article|der beitrag|el artículo|la entrada|l[’']articolo|het bericht|o post|artykuł|التدوينة)\s.+?\s(?:appeared first on|first appeared on|est apparu en premier sur|est paru en premier sur|erschien zuerst auf|apareció primero en|se publicó primero en|è apparso per la prima volta su|proviene da|verscheen eerst op|apareceu primeiro em|pochodzi z serwisu|ظهرت أولاً على)\s.+/i;
const READ_MORE =
  /^(?:(?:next|previous) (?:article|post)\s*:|(?:read more|continue reading|keep reading|read the (?:full|rest of the|whole) (?:article|story|post)|read full (?:article|story)|lire la suite|lire l[’']article|la suite|weiterlesen|leer más|seguir leyendo|continua a leggere|leia mais)\b)/i;

/**
 * Ce qu'un flux ajoute à l'article et qui n'en est pas : la signature
 * WordPress « The post X appeared first on Y », les liens « Read more »,
 * « Continue reading », « Lire la suite », et la navigation « Next article: … »
 * / « Previous article: … » (go.dev). `text` est un seul bloc, déjà décodé.
 */
export function isFeedTrailer(text: string): boolean {
  const t = text.trim();
  if (POSTED_FIRST.test(t)) return true;
  return READ_MORE.test(t) && t.length <= 200;
}
