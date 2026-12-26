/**
 * Sens d'écriture d'un texte dont on connaît la langue (code BCP 47), pour
 * l'attribut `dir` (M-15 : un résumé persan affiché de gauche à droite).
 * `dir="auto"` ne suffit pas seul : il suit le premier caractère fort, et un
 * résumé persan qui commence par « iPhone » partait de gauche à droite.
 *
 * Une liste plutôt qu'`Intl.Locale#textInfo` : celui-ci manque à Firefox, et le
 * sens doit être le même partout. La sous-étiquette d'écriture, quand elle est
 * là, l'emporte sur la langue (`ku-Arab`, `ar-Latn`).
 */
const RTL_LANGUAGES = new Set(['ar', 'fa', 'he', 'iw', 'ur', 'ps', 'yi', 'ji', 'dv', 'ug', 'sd', 'ckb', 'syr', 'prs', 'azb', 'mzn', 'glk', 'lrc', 'bal', 'ks']);
const RTL_SCRIPTS = new Set(['arab', 'hebr', 'thaa', 'syrc', 'nkoo', 'adlm', 'rohg', 'mand', 'samr', 'yezi']);

/** `rtl` / `ltr` selon la langue ; `auto` (le navigateur décide) si elle est inconnue ou illisible. */
export function languageDir(lang: string | null | undefined): 'rtl' | 'ltr' | 'auto' {
  if (!lang || !/^[A-Za-z]{2,8}(?:[-_][A-Za-z0-9]{1,8})*$/.test(lang)) return 'auto';
  const [primary, ...rest] = lang.toLowerCase().split(/[-_]/);
  const script = rest.find((p) => p.length === 4 && /^[a-z]{4}$/.test(p));
  if (script) return RTL_SCRIPTS.has(script) ? 'rtl' : 'ltr';
  return RTL_LANGUAGES.has(primary) ? 'rtl' : 'ltr';
}

// ── Corps d'article, de langue inconnue (REG-446) ─────────────────────
// `dir="auto"` suit le premier caractère fort (« Meta تطلق… » partait de gauche
// à droite), ignore les descendants qui portent un `dir`, et donne `ltr` sans
// caractère fort. On pose donc `rtl` là où il manque, jamais `ltr` sur un bloc :
// des noms de produits latins ne prouvent pas qu'un texte n'est pas arabe.

/** Écritures de droite à gauche (hébreu, arabe, syriaque, thâna, n'ko, adlam…). Plages de code : un `\p{Script=…}` inconnu d'un vieux moteur ferait échouer le module. */
const RTL = String.raw`\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}`;
const RTL_LETTER = new RegExp(`(?=\\p{L})[${RTL}]`, 'gu');
/** Le premier caractère fort (lettre, ou marque LRM, RLM, ALM) est de droite à gauche. */
const RTL_FIRST = new RegExp(`^[^\\p{L}\\u200E\\u200F\\u061C]*(?:[\\u200F\\u061C]|(?=\\p{L})[${RTL}])`, 'u');
const RTL_ANY = new RegExp(`[\\u200F${RTL}]`, 'u');
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

export const opensRtl = (text: string): boolean => RTL_FIRST.test(text);
export const mostlyRtl = (text: string): boolean =>
  (text.match(RTL_LETTER)?.length ?? 0) * 2 > (text.match(/\p{L}/gu)?.length ?? 0);
/** Un caractère de droite à gauche, chiffres arabes compris. */
export const hasRtl = (text: string): boolean => RTL_ANY.test(text);
export const plainLtr = (text: string): boolean => LETTER_OR_DIGIT.test(text) && !hasRtl(text);

/** `prose` : le texte sans le code ; `ownProse` : sans ses blocs non plus. `seen` : ce que lit son `dir="auto"`. */
export interface DirTexts { prose: string; ownProse: string; seen: string }

/**
 * Un bloc a-t-il besoin d'un `rtl` explicite ? Entouré de droite à gauche
 * (`around`), `auto` donnerait `ltr`, et il est surtout arabe ou sans lettre ni
 * chiffre (une image ; « +41 22 » en `rtl` se lirait « 22 41+ »). Il se juge sur
 * son propre texte, ou sur ses blocs s'il n'en a pas (une citation) : s'ouvrir en arabe
 * suffit alors, comme pour un `auto` qui les lirait.
 */
export const needsRtl = ({ prose, ownProse, seen }: DirTexts, around: boolean): boolean =>
  around && !opensRtl(seen) && (LETTER_OR_DIGIT.test(seen) ? mostlyRtl(ownProse) : opensRtl(prose) || mostlyRtl(prose) || !LETTER_OR_DIGIT.test(prose));
