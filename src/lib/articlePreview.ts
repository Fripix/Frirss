import { isFeedTrailer } from './feedTrailer';
import { mathAsPlain } from './mathText';
import { decodeEntities } from './searchMatch';
import { escapeAttributeMarkup } from './tagAttributes';

/** Longueur de l'aperçu d'une carte, en caractères décodés. */
export const PREVIEW_LENGTH = 200;

/**
 * Le texte retenu avant décodage. Assez pour {@link PREVIEW_LENGTH} caractères
 * même dans un texte riche en entités ; borné parce que le résumé d'un flux
 * porte souvent l'article entier, et que le balayage de la recherche normalise
 * des milliers d'articles.
 */
const DECODE_WINDOW = PREVIEW_LENGTH * 8;

/** Une balise ; groupe 1 quand elle ouvre ou ferme un bloc, ou passe à la ligne. */
const TAG = /<(\/?(?:address|article|aside|blockquote|br|caption|center|dd|details|div|dl|dt|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)(?=[\s/>]))?[^<>]*>/gi;

/** Une balise, son nom et ses attributs. */
const ANY_TAG = /<(\/?)([a-z][a-z0-9]*)(?=[\s/>])([^<>]*)>/gi;
const CLASS = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
/**
 * La légende d'une photo sans `<figcaption>` : WordPress d'avant les blocs,
 * Blogger, MediaWiki, SPIP. Des classes exactes : une classe qui ne fait que
 * contenir « caption » peut porter un article entier.
 */
const CAPTION_CLASS = /(?:^|\s)(?:wp-caption-text|tr-caption|thumbcaption|(?:wp-element|gallery|image|photo|img|media)-caption|spip_doc_(?:titre|legende|descriptif|credits))(?=\s|$)/i;
const MAY_HAVE_CAPTION = /<figcaption|caption|spip_doc_/i;
/** Une balise sans contenu ne contient pas de légende (`<img class="photo-caption">`). */
const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
/** Un paragraphe resté ouvert se ferme au bloc suivant, comme dans le navigateur. */
const CLOSES_PARAGRAPH = /^(?:p|div|figure|h[1-6]|ul|ol|dl|table|blockquote|section|article|pre)$/i;

const isCaption = (name: string, attrs: string): boolean => {
  if (name === 'figcaption') return true;
  if (VOID.test(name) || !attrs) return false;
  const at = CLASS.exec(attrs);
  return !!at && CAPTION_CLASS.test(at[1] ?? at[2] ?? at[3]);
};

/**
 * Le HTML sans les légendes de ses photos. Une seule lecture du texte. Une
 * légende finit à sa balise fermante, ou à la fin de sa figure ; jamais fermée,
 * elle reste, plutôt que d'emporter l'article.
 */
function withoutCaptions(html: string): string {
  if (!MAY_HAVE_CAPTION.test(html)) return html;
  let out = '';
  let kept = 0; // tout ce qui précède est déjà dans `out`
  let open: { name: string; from: number; depth: number } | null = null;
  const drop = (from: number, to: number) => { out += `${html.slice(kept, from)} `; kept = to; open = null; };
  ANY_TAG.lastIndex = 0;
  for (let tag = ANY_TAG.exec(html); tag; tag = ANY_TAG.exec(html)) {
    const name = tag[2].toLowerCase();
    const closing = tag[1] === '/';
    const caption = open as { name: string; from: number; depth: number } | null;
    if (caption) {
      if (closing && name === caption.name) {
        if (--caption.depth === 0) drop(caption.from, ANY_TAG.lastIndex);
        continue;
      }
      const cut = closing ? name === 'figure' : caption.name === 'p' && CLOSES_PARAGRAPH.test(name);
      if (!cut) {
        if (!closing && name === caption.name) caption.depth++;
        continue;
      }
      drop(caption.from, tag.index);
    }
    if (!closing && isCaption(name, tag[3])) open = { name, from: tag.index, depth: 1 };
  }
  return out + html.slice(kept);
}

/** Un lien dont tout le texte est 💾. */
const DISK_LINK = /<a\b([^<>]*)>\s*💾\s*<\/a>/giu;

/**
 * Sans le lien « 💾 » que FreshRSS ajoute à chaque pièce jointe (`<a download>`) :
 * un aperçu n'a pas de lien, et celui d'une vidéo YouTube commençait par « 💾 ».
 */
const withoutDiskLinks = (html: string): string =>
  html.replace(DISK_LINK, (link, attrs: string) => (/\sdownload\b/i.test(attrs) ? '' : link));

/** Les balises retirées, les blancs réduits ; les entités restent à décoder. */
const bareText = (html: string): string =>
  html.replace(TAG, (_tag, block) => (block ? ' ' : '')).replace(/[ \t\r\n\f]+/g, ' ').trim();

/**
 * Reste-t-il une phrase de l'article ? Un bloc suffit, même court. Ne comptent
 * pas : un bloc sans lettre ni chiffre (`&nbsp;`, « * * * »), et ce que le flux
 * ajoute de lui-même (« The post… appeared first on… », « Lire la suite »).
 */
const hasArticleText = (html: string): boolean =>
  html.replace(/\s+/g, ' ').replace(TAG, (_tag, block) => (block ? '\n' : '')).split('\n').some((block) => {
    const text = decodeEntities(block.slice(0, DECODE_WINDOW)).replace(/^[^\p{L}\p{N}]+/u, '');
    return text !== '' && !isFeedTrailer(text);
  });

/**
 * L'aperçu d'une carte, en texte : les balises retirées, puis les entités
 * décodées par le décodeur de l'extrait de recherche (`decodeEntities`). Sans
 * le décodage, « Health &amp; Bioscience » s'affichait tel quel (M-14). Le
 * décodage vient APRÈS le retrait : `&lt;b&gt;` est du texte, pas une balise.
 * Une balise au fil du texte s'efface sans laisser d'espace : « <b>mot</b>. » ne
 * devient pas « mot . ». Celle d'un bloc en laisse une : « abonnez-vous.</p><p>La
 * suite » s'affichait « abonnez-vous.La suite ». Les blancs sont réduits.
 *
 * La légende d'une photo n'est pas l'article (« Photo : Marie Dupont Il est un
 * peu… ») : elle part, sauf si l'entrée n'a rien d'autre à dire (dessin, photo ;
 * {@link hasArticleText}).
 */
export function previewText(html: string | undefined): string {
  if (!html) return '';
  const source = withoutDiskLinks(mathAsPlain(escapeAttributeMarkup(html)));
  const body = withoutCaptions(source);
  const text = bareText(body === source || hasArticleText(body) ? body : source);
  return decodeEntities(text.slice(0, DECODE_WINDOW)).slice(0, PREVIEW_LENGTH);
}
