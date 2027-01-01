import { describe, expect, it } from 'vitest';
import { fitKeywords, type KeywordRoom } from './keywordFit';

const room = (o: Partial<KeywordRoom>): KeywordRoom => ({ keywords: [], more: 30, width: 300, used: 0, after: 0, gap: 6, ...o });
const many = (n: number, w = 50) => Array.from({ length: n }, () => w);

describe('fitKeywords — les mots-clés d’un article sur une ligne', () => {
  it('sans mot-clé, rien à replier', () => {
    expect(fitKeywords(room({}))).toEqual({ shown: 0, maxWidth: null });
  });

  it('tout montre quand tout tient, au pixel près', () => {
    expect(fitKeywords(room({ keywords: many(3), width: 162 }))).toEqual({ shown: 3, maxWidth: null });
    expect(fitKeywords(room({ keywords: many(1) }))).toEqual({ shown: 1, maxWidth: null });
  });

  it('en montre autant que la largeur le permet, la place du « +N » gardée', () => {
    // 4 × 50 + 4 × 6 + 30 = 254 ; le cinquième porterait la ligne à 310.
    expect(fitKeywords(room({ keywords: many(40) })).shown).toBe(4);
    expect(fitKeywords(room({ keywords: many(40), width: 1000 })).shown).toBe(17);
  });

  it('un dernier mot-clé pas plus large que le « +1 » se montre à sa place', () => {
    expect(fitKeywords(room({ keywords: [50, 50, 30], width: 142 })).shown).toBe(3);
    // Premier mot-clé coupé : le « +1 » ne prend pas non plus la place d'un plus court que lui.
    expect(fitKeywords(room({ keywords: [900, 28], width: 200 }))).toEqual({ shown: 2, maxWidth: 200 });
  });

  it('un mot-clé trop long est coupé à la place qui reste', () => {
    expect(fitKeywords(room({ keywords: [900] }))).toEqual({ shown: 1, maxWidth: 300 });
    expect(fitKeywords(room({ keywords: [900, 50, 50] }))).toEqual({ shown: 1, maxWidth: 300 });
  });

  it('à côté des étiquettes si un mot-clé entier y tient, sinon sur leur propre ligne', () => {
    expect(fitKeywords(room({ keywords: many(5), used: 120 })).shown).toBe(2);
    // 300 − 280 : rien ne tient à côté ; toute la ligne suivante.
    expect(fitKeywords(room({ keywords: many(10), used: 280 })).shown).toBe(4);
  });

  it('garde la place de « Résumer » sur la ligne', () => {
    expect(fitKeywords(room({ keywords: many(10), after: 90 })).shown).toBe(3);
    expect(fitKeywords(room({ keywords: [900], after: 90 }))).toEqual({ shown: 1, maxWidth: 204 });
  });

  it('« Résumer » passe dessous plutôt que de réduire le seul mot-clé à rien', () => {
    expect(fitKeywords(room({ keywords: [900, 50], after: 230 }))).toEqual({ shown: 1, maxWidth: 300 });
  });

  it('largeur inconnue (volet masqué) : tout, sans rien couper', () => {
    expect(fitKeywords(room({ keywords: many(40), width: 0 }))).toEqual({ shown: 40, maxWidth: null });
  });
});
