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

describe('formatExactDate — le fuseau de l\'appareil change sans rechargement', () => {
  it('suit le nouveau fuseau, comme toLocaleDateString', () => {
    const tz = process.env.TZ;
    const ms = Date.UTC(2026, 5, 15, 14, 5);
    try {
      process.env.TZ = 'UTC';
      const utc = formatExactDate(ms, 'fr');
      expect(utc).toBe(before(ms, 'fr'));
      process.env.TZ = 'Asia/Tokyo';
      const tokyo = formatExactDate(ms, 'fr');
      expect(tokyo).toBe(before(ms, 'fr'));
      expect(tokyo).not.toBe(utc);
    } finally {
      if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
    }
  });
});

/*
 * `Intl.DateTimeFormat.format` lève `RangeError: Invalid time value` sur une
 * date que `Date` ne sait pas porter (NaN, au-delà de ±8,64e15 ms), dans V8
 * comme dans JavaScriptCore ; `toLocaleDateString` rendait « Invalid Date ».
 * Une ligne de la liste qui la formatait faisait tomber toute l'application.
 * Une date hors limites rend un texte vide ; les dates extrêmes mais valides
 * gardent leur sortie.
 */
describe('formatExactDate — une date que `Date` ne sait pas porter', () => {
  it.each(locales)('%s : texte vide, sans exception', (locale) => {
    for (const ms of [Number.NaN, Infinity, -Infinity, 8.64e15 + 1, -8.64e15 - 1, 8_640_009_504_000_000]) {
      expect(formatExactDate(ms, locale)).toBe('');
    }
  });

  it.each(locales)('%s : les extrêmes valides gardent la sortie de toLocaleDateString', (locale) => {
    for (const ms of [8.64e15, -8.64e15, -62_135_596_800_000, 253_402_300_799_000, 0]) {
      expect(formatExactDate(ms, locale)).toBe(before(ms, locale));
    }
  });
});
