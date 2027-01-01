import type { Article } from '../types';
import { isOlderEntry } from './entryId';
import { articleHaystack, decodeEntities, normalizeForSearch } from './searchMatch';

/**
 * Mots masqués (Préférences → Lecture) : un article qui arrive et en contient
 * un est marqué lu. L'examen vit dans `feedStore` (`muteArrivals`).
 */
export type MutedWhere = 'title' | 'all';

export const normalizeMutedWhere = (v: unknown): MutedWhere => (v === 'all' ? 'all' : 'title');

export const MAX_MUTED_WORDS = 100;

const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u;
// Écrites sans espaces : « mot entier » n'y veut rien dire.
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script_Extensions=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const bounded = (char: string) => WORD_CHAR.test(char) && !NO_SPACES.test(char);

// Recomposé : une syllabe coréenne décomposée contiendrait la voisine.
const flat = (text: string) => normalizeForSearch(text).normalize('NFC').replace(/\s+/g, ' ');
/** Le mot tel qu'il se compare ; vide s'il ne reste rien à chercher. */
const keyOf = (word: string) => {
  const key = flat(word).trim();
  return key.replace(/\*+$/, '').trim() ? key : '';
};

/** La liste arrive aussi d'un autre appareil : ce qui n'est pas lisible est écarté. */
export function mutedWordsOf(words: readonly string[]): string[] {
  return Array.isArray(words) ? words.filter((w) => typeof w === 'string' && !!keyOf(w)) : [];
}

/** En tête, le dernier ajouté se voit. La même liste si le mot y est déjà, est vide ou de trop. */
export function addMutedWord(words: readonly string[], word: string): readonly string[] {
  const key = keyOf(word);
  if (!key || words.length >= MAX_MUTED_WORDS || words.some((w) => keyOf(w) === key)) return words;
  return [word.trim().replace(/\s+/g, ' '), ...words];
}

export function removeMutedWord(words: readonly string[], word: string): string[] {
  return words.filter((w) => w !== word);
}

/**
 * Deux tables de repères (`mutedUpTo`) pour un même compte. Le plus récent quand
 * les deux en ont un : reculer ferait marquer lus des articles déjà vus. Absent
 * d'un côté, il a été oublié exprès (un mot ajouté) : il le reste, et l'examen
 * repartira de maintenant.
 */
export function latestMarks(ours: Record<string, string>, theirs: unknown): Record<string, string> {
  const other = (theirs && typeof theirs === 'object' ? theirs : {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(ours ?? {}).flatMap(([id, a]) => {
    const b = other[id];
    return typeof a === 'string' && typeof b === 'string' ? [[id, isOlderEntry(a, b) ? b : a]] : [];
  }));
}

interface Term { text: string; start: boolean; end: boolean }

function termOf(word: string): Term {
  const key = keyOf(word);
  const text = key.replace(/\*+$/, '').trim();
  const chars = [...text];
  return { text, start: bounded(chars[0]), end: text === key && bounded(chars[chars.length - 1]) };
}

function contains(text: string, { text: term, start, end }: Term): boolean {
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1)) {
    const before = start ? [...text.slice(Math.max(0, at - 2), at)].pop() : undefined;
    const after = end ? [...text.slice(at + term.length, at + term.length + 2)][0] : undefined;
    if (!(before && bounded(before)) && !(after && bounded(after))) return true;
  }
  return false;
}

/** « Cet article contient-il un de ces mots ? », ou `null` sans mot. */
export function mutedMatcher(words: readonly string[], where: MutedWhere): ((article: Article) => boolean) | null {
  const terms = mutedWordsOf(words).map(termOf);
  if (!terms.length) return null;
  return (article) => {
    const text = flat(where === 'all' ? articleHaystack(article) : decodeEntities(article.title));
    return terms.some((term) => contains(text, term));
  };
}
