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
/** Écrits sans espaces : une coupure entre deux signes n'y coupe pas un mot visible. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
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

/** `at` tombe-t-il dans un mot, ou dans un nombre (« 24|.1 ») ? L'accent écrit à part est dans le mot. */
function insideWord(chars: readonly string[], at: number): boolean {
  const before = chars[at - 1] ?? '';
  const here = chars[at] ?? '';
  if (UNSPACED.test(before) || UNSPACED.test(here)) return false;
  if (/[.,]/.test(here)) return /\p{N}/u.test(before) && /\p{N}/u.test(chars[at + 1] ?? '');
  if (/[.,]/.test(before)) return /\p{N}/u.test(here) && /\p{N}/u.test(chars[at - 2] ?? '');
  return /[\p{L}\p{N}\p{M}]/u.test(before) && /[\p{L}\p{N}\p{M}]/u.test(here);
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
  // Un titre long que le flux coupe, ou qui finit autrement : la suite repart du
  // début du mot (« développeuses de jeux… »), pas de son milieu. Un signe écrit à
  // part (accent, voyelle du hindi) finit la lettre d'avant.
  let from = end;
  while (/\p{M}/u.test(chars[from] ?? '')) from++;
  while (from > 0 && insideWord(chars, from)) from--;
  const rest = chars.slice(from).join('').replace(/^[^\p{L}\p{N}«“"'‘([{]+/u, '').trim();
  return Array.from(rest).length < MIN_REST ? '' : rest;
}
