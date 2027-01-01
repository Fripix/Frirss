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

// « Command &amp; Conquer » se lisait tel quel sous le titre, et le toucher ne
// trouvait rien : la recherche, elle, lit « Command & Conquer ».
describe('shownTags — les entités HTML d’un flux', () => {
  it('se lisent comme du texte', () => {
    expect(shownTags(['Command &amp; Conquer', 'L&#8217;IA', '&lt;dialog&gt;', '&quot;Linux&quot;']))
      .toEqual(['Command & Conquer', 'L’IA', '<dialog>', '"Linux"']);
  });
  it('un « & » ordinaire reste, même devant un nom d’entité sans point-virgule', () => {
    const tags = ['R&D', 'AT&T', 'News&copyright', 'a && b', 'x < y', '&', '100 % C++'];
    expect(shownTags(tags)).toEqual(tags);
  });
  it('une seule couche : « &amp;lt; » écrit « &lt; », le nom de l’entité', () => {
    expect(shownTags(['&amp;lt;'])).toEqual(['&lt;']);
  });
  it('la même étiquette avec et sans entité n’apparaît qu’une fois ; une espace insécable seule, jamais', () => {
    expect(shownTags(['R&amp;D', 'R&D', 'r&#38;d', '&nbsp;'])).toEqual(['R&D']);
  });
});
