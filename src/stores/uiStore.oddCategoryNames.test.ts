// @vitest-environment jsdom
//
// Les réglages d'IA par catégorie sont rangés par nom de catégorie. Une
// catégorie nommée « __proto__ » ne pouvait en garder aucun : l'écriture
// changeait la nature de l'objet au lieu d'y ajouter une entrée.
import { describe, it, expect, beforeEach } from 'vitest';
import { useUiStore, normalizeAiCategoryBooleans, normalizeAiCategoryProviders } from './uiStore';

const stored = (key: string) => JSON.parse(localStorage.getItem(`frirss_${key}`)!) as Record<string, unknown>;
const setters = [
  ['aiCategoryPanel', 'setAiCategoryPanel'],
  ['aiCategoryAutoSummaryTranslate', 'setAiCategoryAutoSummaryTranslate'],
  ['aiCategoryAutoTranslate', 'setAiCategoryAutoTranslate'],
  ['aiCategoryAutoSummary', 'setAiCategoryAutoSummary'],
] as const;

beforeEach(() => {
  localStorage.clear();
  useUiStore.setState({
    aiCategoryPanel: {}, aiCategoryAutoSummaryTranslate: {}, aiCategoryAutoTranslate: {}, aiCategoryAutoSummary: {}, aiCategoryProviders: {},
  });
});

describe('réglages d’IA d’une catégorie nommée comme une propriété de JavaScript', () => {
  it.each(setters)('%s : le réglage tient, s’enregistre et se retire', (key, setter) => {
    for (const name of ['__proto__', 'constructor', 'Tech']) {
      useUiStore.getState()[setter](name, true);
      expect(Object.hasOwn(useUiStore.getState()[key], name)).toBe(true);
      expect(Object.hasOwn(stored(key), name)).toBe(true);
    }
    useUiStore.getState()[setter]('__proto__', null);
    expect(Object.keys(useUiStore.getState()[key])).toEqual(['constructor', 'Tech']);
  });

  it('aiCategoryProviders : pareil', () => {
    useUiStore.getState().setAiCategoryProvider('__proto__', 3);
    expect(Object.entries(useUiStore.getState().aiCategoryProviders)).toEqual([['__proto__', 3]]);
    expect(Object.entries(stored('aiCategoryProviders'))).toEqual([['__proto__', 3]]);
    useUiStore.getState().setAiCategoryProvider('__proto__', null);
    expect(Object.keys(useUiStore.getState().aiCategoryProviders)).toEqual([]);
  });

  it('relus, ces réglages sont gardés et les valeurs invalides toujours écartées', () => {
    const raw = JSON.parse('{"__proto__": true, "Tech": false, "": true, "X": "oui"}');
    expect(Object.entries(normalizeAiCategoryBooleans(raw))).toEqual([['__proto__', true], ['Tech', false]]);
    const ids = JSON.parse('{"__proto__": 3, "Tech": 0, "": 2, "Dev": 4}');
    expect(Object.entries(normalizeAiCategoryProviders(ids))).toEqual([['__proto__', 3], ['Dev', 4]]);
  });
});
