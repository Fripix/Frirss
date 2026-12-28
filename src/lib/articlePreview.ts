import { mathAsPlain } from './mathText';
import { decodeEntities } from './searchMatch';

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

/**
 * L'aperçu d'une carte, en texte : les balises retirées, puis les entités
 * décodées par le décodeur de l'extrait de recherche (`decodeEntities`). Sans
 * le décodage, « Health &amp; Bioscience » s'affichait tel quel (M-14). Le
 * décodage vient APRÈS le retrait : `&lt;b&gt;` est du texte, pas une balise.
 * Une balise au fil du texte s'efface sans laisser d'espace : « <b>mot</b>. » ne
 * devient pas « mot . ». Celle d'un bloc en laisse une : « abonnez-vous.</p><p>La
 * suite » s'affichait « abonnez-vous.La suite ». Les blancs sont réduits.
 */
export function previewText(html: string | undefined): string {
  if (!html) return '';
  const text = mathAsPlain(html).replace(TAG, (_tag, block) => (block ? ' ' : '')).replace(/[ \t\r\n\f]+/g, ' ').trim();
  return decodeEntities(text.slice(0, DECODE_WINDOW)).slice(0, PREVIEW_LENGTH);
}
