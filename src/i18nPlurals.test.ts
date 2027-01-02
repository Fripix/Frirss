// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from 'vitest';
import i18n, { loadLanguage } from './i18n';
import ptTexts from './locales/pt.json';

const flatten = (o: object, at = ''): Record<string, string> => Object.assign({}, ...Object.entries(o).map(([k, v]) =>
  (typeof v === 'string' ? { [at + k]: v } : flatten(v as object, `${at}${k}.`))));

/*
 * En ukrainien, la forme `one` couvre 1, 21, 31, 41… (CLDR : n % 10 = 1 et
 * n % 100 ≠ 11) : une chaîne `_one` qui écrit « 1 » en dur annonçait « 1 дія »
 * pour 41 actions. Et `few` (2-4, 22-24…) veut le nominatif pluriel (дії,
 * akcje), pas le génitif pluriel.
 */
beforeAll(async () => {
  await loadLanguage('uk');
  await loadLanguage('pl');
  await loadLanguage('pt');
});
const uk = (key: string, opts: { count: number }) => i18n.getFixedT('uk')(key, opts);
const pl = (key: string, opts: { count: number }) => i18n.getFixedT('pl')(key, opts);

describe('pluriels ukrainiens', () => {
  it('la forme one porte le vrai nombre', () => {
    expect(uk('connection.pending', { count: 41 })).toBe('41 дія очікує');
    expect(uk('connection.pending', { count: 1 })).toBe('1 дія очікує');
    expect(uk('connection.syncFailed', { count: 21 })).toBe('Не вдалося синхронізувати 21 дію');
  });

  it('l’avertissement de suppression d’une catégorie compte ses flux', () => {
    const text = uk('preferences.categories.deleteWarning', { count: 21 });
    expect(text).toContain('21');
  });

  it('la forme few', () => {
    expect(uk('connection.pending', { count: 2 })).toBe('2 дії очікують');
    expect(uk('connection.pending', { count: 24 })).toBe('24 дії очікують');
  });
});

describe('pluriels polonais', () => {
  it('la forme few', () => {
    expect(pl('connection.pending', { count: 4 })).toBe('4 akcje oczekują');
    expect(pl('connection.pending', { count: 22 })).toBe('22 akcje oczekują');
  });
});

// i18next compte « pt » comme au Brésil, où zéro est au singulier (« 0 artigo »).
describe('pluriels portugais, ceux du Portugal', () => {
  const pt = (key: string, count: number) => i18n.getFixedT('pt')(key, { count });
  it('zéro est au pluriel, un seul au singulier', () => {
    const texts = Object.entries(flatten(ptTexts)).filter(([key]) => key.endsWith('_other')).map(([key, text]) => [key.slice(0, -'_other'.length), text]);
    expect(texts.length).toBeGreaterThan(10);
    for (const [key, text] of texts) expect(pt(key, 0), key).toBe(text.replaceAll('{{count}}', '0'));
    expect(pt('connection.pending', 1)).not.toBe(pt('connection.pending', 0).replace('0', '1'));
  });
  it('les autres langues ne bougent pas', () => {
    const fr = (count: number) => i18n.getFixedT('fr')('sidebar.unreadCount', { count });
    expect(fr(0)).toBe(fr(1).replace('1', '0')); // zéro est au singulier en français
  });
});
