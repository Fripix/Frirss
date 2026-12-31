import { normalizeImageUrl } from './imageAspect';
import { escapeAttributeMarkup } from './tagAttributes';

// Un bouton de partage n'est pas une vignette (Slashdot, dont le flux n'a pas
// d'autre image que « Tweet » et Facebook). Il se reconnaît à son lien, vers la
// page de partage d'un réseau, jamais à l'image : ni sa taille, ni son nom, ni
// son format ne la distinguent d'une vraie petite image.
const SHARE_LINK = /^(?:https?:)?\/\/(?:www\.|mobile\.|m\.)?(?:(?:twitter|x)\.com\/(?:home\/?\?(?:[^#]*&)?status=|share(?![\w-])|intent\/(?:tweet|post)(?![\w-]))|facebook\.com\/(?:sharer(?![\w-])|share\.php|dialog\/(?:share|feed)(?![\w-]))|linkedin\.com\/(?:shareArticle|sharing\/share-offsite|cws\/share)(?![\w-])|reddit\.com\/submit(?![\w-])|(?:t|telegram)\.me\/share(?![\w-])|api\.whatsapp\.com\/send(?![\w-])|bsky\.app\/intent\/compose(?![\w-]))/i;
/** Une image déclarée au moins de cette taille est une photo, même dans un tel lien. */
const SHARE_BUTTON_MAX = 100;

const declaredPhoto = (tag: string) =>
  Array.from(tag.matchAll(/\s(?:width|height)\s*=\s*["']?(\d+)/gi)).some((m) => Number(m[1]) >= SHARE_BUTTON_MAX);

/**
 * First <img> src found in an article's HTML body, share buttons aside, or
 * null. Read from the raw HTML, the value keeps its entities: `&amp;` would
 * reach the server as is.
 */
export function extractImageFromContent(content: string): string | null {
  if (!content) return null;
  const html = escapeAttributeMarkup(content);
  let href = '';
  let read = 0;
  for (const match of html.matchAll(/<img[^>]+src=["']([^"']+)["'][^>]*/gi)) {
    // Le lien ouvert autour de l'image : la dernière balise `<a>` ou `</a>` avant elle.
    for (const link of html.slice(read, match.index).matchAll(/<(\/?)a(?=[\s>])([^<>]*)>/gi)) {
      href = link[1] ? '' : /(?:^|\s)href\s*=\s*["']?\s*([^"'\s>]+)/i.exec(link[2])?.[1] ?? '';
    }
    read = match.index + match[0].length;
    if (!SHARE_LINK.test(normalizeImageUrl(href)) || declaredPhoto(match[0])) return normalizeImageUrl(match[1]);
  }
  return null;
}

/** Uppercase first letter of a source name, for the no-image card fallback. */
export function sourceInitial(source: string): string {
  // `Array.from` découpe par caractère entier : `[0]` ne rendait que la moitié
  // d'un emoji.
  const c = Array.from(source?.trim() ?? '')[0];
  return c ? c.toUpperCase() : '?';
}
