import { describe, it, expect } from 'vitest';
import { shownTags } from './feedTags';

// Un flux publie parfois la même étiquette sous deux casses : « Objets
// connectés » et « objets connectés » s'affichaient côte à côte.
describe('shownTags', () => {
  it('garde la première écriture d’une étiquette répétée à la casse près', () => {
    expect(shownTags(['Objets connectés', 'Tech', 'objets connectés', 'TECH'])).toEqual(['Objets connectés', 'Tech']);
  });
  it('accents composés ou décomposés, espaces autour : la même étiquette', () => {
    expect(shownTags(['Été', 'E\u0301te\u0301', ' été '])).toEqual(['Été']);
  });
  it('ne confond pas deux étiquettes différentes', () => {
    const tags = ['C', 'C++', 'C#', 'cote', 'côté', '日本', '#tech', 'tech'];
    expect(shownTags(tags)).toEqual(tags);
  });
  it('sans étiquette, ou faite d’espaces : rien', () => {
    expect(shownTags(undefined)).toEqual([]);
    expect(shownTags(['', '  '])).toEqual([]);
  });
});
