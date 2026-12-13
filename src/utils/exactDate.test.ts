import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatExactDate } from './exactDate';

// Toutes les langues livrées (`src/locales`), dont deux écritures non latines
// (uk, zh) ; aucune langue de droite à gauche n'est livrée aujourd'hui.
const locales = readdirSync(resolve(__dirname, '../locales'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.replace(/\.json$/, ''));

// L'ancienne mise en forme, recopiée telle quelle : la sortie ne doit pas changer d'un octet.
const before = (ms: number, locale: string) => new Date(ms).toLocaleDateString(locale, {
  day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

const instants = [
  Date.UTC(2026, 0, 1, 0, 0),
  Date.UTC(2026, 5, 15, 14, 5),
  Date.UTC(2026, 11, 31, 23, 59),
  1_700_000_000_000,
];

describe('formatExactDate — un formateur gardé par langue, même sortie', () => {
  it('les langues livrées comprennent fr, en, uk et zh', () => {
    expect(locales).toEqual(expect.arrayContaining(['fr', 'en', 'uk', 'zh']));
  });

  it.each(locales)('%s : identique, octet pour octet, à toLocaleDateString', (locale) => {
    for (const ms of instants) {
      expect(formatExactDate(ms, locale)).toBe(before(ms, locale));
      // Deuxième appel : le formateur gardé rend la même chose.
      expect(formatExactDate(ms, locale)).toBe(before(ms, locale));
    }
  });
});
