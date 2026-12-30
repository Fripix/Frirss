/**
 * L'aperçu d'une ligne ou d'une carte, sans ce qu'elle dit déjà.
 *
 * Beaucoup de flux commencent leur texte par le titre (Developpez.com : 47
 * articles sur 50), et un agrégateur n'y met que des adresses (« Article URL:
 * https://… ») : deux lignes prises pour rien.
 */

/** Un titre plus court peut n'être que le premier mot d'une phrase (« IA »). */
const MIN_TITLE = 12;
/** En deçà, le titre peut n'être que le début d'une vraie phrase : il faut une coupure. */
const SENTENCE_TITLE = 80;
/** En deçà, une majuscule n'est pas une coupure (« Apple lance l'iPhone Air… »). */
const HEADLINE = 40;
/** Une ponctuation de fin après le titre, et ses guillemets fermants : « Titre : … », « Titre. … ». */
const BREAK = /^[\s»”"’')\]]*(?:$|[。！？：]|[.!?…:|–—•·-]+(?:\s|$))/u;
/** Une nouvelle phrase sans ponctuation avant elle. */
const NEW_SENTENCE = /^[\s»”"’')\]]*\s[«“"‘]?\s*\p{Lu}/u;
/** Ce qui reste après le titre, s'il est plus court, ne vaut pas sa ligne. */
const MIN_REST = 40;

const WORD = /[\p{L}\p{N}]/u;
const URLS = /https?:\/\/\S+/g;
/** hnrss.org : « Article URL: … Comments URL: … Points: 3 # Comments: 0 ». */
const HN = /^Article URL: \S+/;
/** Lobsters et d'autres : le seul mot « Comments », un lien. */
const ONLY_COMMENTS = /^comments$/i;

/** Avance jusqu'à la prochaine lettre ou au prochain chiffre ; la longueur s'il n'y en a plus. */
function nextWordChar(chars: readonly string[], from: number): number {
  let i = from;
  while (i < chars.length && !WORD.test(chars[i])) i++;
  return i;
}

/**
 * Où finit le titre au début de `summary`, ponctuation, espaces et casse mises à
 * part ; `null` s'il n'y est pas. Le flux coupe parfois son titre ou en change
 * une lettre à la fin : les neuf dixièmes suffisent pour un titre long. L'aperçu,
 * coupé lui aussi, peut finir avant le titre.
 */
function endOfTitle(title: string[], summary: string[]): number | null {
  let i = nextWordChar(title, 0);
  let j = nextWordChar(summary, 0);
  let same = 0;
  let end = 0;
  while (i < title.length && j < summary.length && title[i].toLowerCase() === summary[j].toLowerCase()) {
    same++;
    end = j + 1;
    i = nextWordChar(title, i + 1);
    j = nextWordChar(summary, j + 1);
  }
  if (same < MIN_TITLE) return null;
  if (i >= title.length || j >= summary.length) return end;
  let left = 0;
  for (; i < title.length; i = nextWordChar(title, i + 1)) left++;
  return title.length >= SENTENCE_TITLE && left <= same / 9 ? end : null;
}

/** `''` : rien à montrer sous le titre. */
export function previewBeyondTitle(title: string, summary: string): string {
  const text = summary.trim();
  if (!text || HN.test(text) || ONLY_COMMENTS.test(text)) return '';
  if (text.startsWith('http') && !WORD.test(text.replace(URLS, ''))) return '';
  const chars = Array.from(text);
  const end = endOfTitle(Array.from(title), chars);
  if (end === null) return summary;
  const after = chars.slice(end).join('');
  // « Rust 1.90 » puis « Rust 1.90 est sorti… », « Rust 1.90, la version… » : une
  // phrase, pas une répétition. Dans le doute, l'aperçu reste entier.
  if (title.length < SENTENCE_TITLE && !BREAK.test(after) && !(title.length >= HEADLINE && NEW_SENTENCE.test(after))) return summary;
  const rest = after.replace(/^[^\p{L}\p{N}«“"'‘([{]+/u, '').trim();
  return Array.from(rest).length < MIN_REST ? '' : rest;
}
