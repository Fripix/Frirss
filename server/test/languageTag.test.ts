import { describe, it, expect } from 'vitest';
import { languageTag, LANGUAGE_TAG_MAX } from '../languageTag.js';
import { languageTag as clientLanguageTag } from '../../src/lib/languageTag.js';

// La langue que la page déclare (`<html lang>`) part dans un attribut du DOM
// du volet de lecture : seule une étiquette BCP 47 bien formée passe, sinon
// rien (idée I4, campagne 1.11.5-r3). Le client revérifie avec la même règle.
const KEPT: Array<[string, string]> = [
  ['en', 'en'],
  ['fr', 'fr'],
  ['pt-BR', 'pt-BR'],
  ['en-US', 'en-US'],
  ['zh-Hant', 'zh-Hant'],
  ['zh-Hant-TW', 'zh-Hant-TW'],
  ['sr-Latn-RS', 'sr-Latn-RS'],
  ['es-419', 'es-419'],
  ['de-CH-1996', 'de-CH-1996'],
  ['ast', 'ast'],
  ['  fr-CA  ', 'fr-CA'],
  ['en-US-x-twain', 'en-US-x-twain'],
];

const REFUSED: Array<[string, unknown]> = [
  ['absente', null],
  ['vide', ''],
  ['blancs seuls', '   '],
  ['pas une chaîne', 42],
  ['un nom de langue (« english »)', 'english'],
  ['soulignés à la place des tirets (en_US)', 'en_US'],
  ['une liste (en-tête Content-Language)', 'fr, en'],
  ['une injection d’attribut', 'en" onmouseover="alert(1)'],
  ['des chevrons', '<script>'],
  ['un tiret final', 'en-'],
  ['un double tiret', 'en--US'],
  ['une sous-étiquette de plus de huit caractères', 'en-abcdefghi'],
  ['un singleton sans suite', 'en-a'],
  ['une langue d’une lettre', 'e'],
  ['seulement une étiquette privée', 'x-klingon'],
  ['indéterminée (und)', 'und'],
  ['plusieurs langues (mul)', 'mul'],
  ['sans contenu linguistique (zxx)', 'zxx'],
  ['bien formée mais trop longue', `en-x-${'abcdefgh-'.repeat(4)}abcdefgh`],
];

describe('languageTag — la langue déclarée par la page, vérifiée', () => {
  for (const [input, out] of KEPT) {
    it(`garde « ${input.trim()} »`, () => {
      expect(languageTag(input)).toBe(out);
    });
  }
  for (const [label, input] of REFUSED) {
    it(`ne rend rien pour ${label}`, () => {
      expect(languageTag(input)).toBeUndefined();
    });
  }
  it(`borne la longueur à ${LANGUAGE_TAG_MAX} caractères`, () => {
    const atMax = 'en-x-' + 'a'.repeat(8) + '-' + 'b'.repeat(8) + '-' + 'c'.repeat(8) + '-de';
    expect(atMax.length).toBeLessThanOrEqual(LANGUAGE_TAG_MAX);
    expect(languageTag(atMax)).toBe(atMax);
    expect(languageTag(atMax + 'f'.repeat(LANGUAGE_TAG_MAX))).toBeUndefined();
  });
  it('le client applique exactement la même règle', () => {
    for (const [input] of KEPT) expect(clientLanguageTag(input)).toBe(languageTag(input));
    for (const [, input] of REFUSED) expect(clientLanguageTag(input)).toBe(languageTag(input));
  });
});
