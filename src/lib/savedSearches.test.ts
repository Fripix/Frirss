import { describe, it, expect } from 'vitest';
import { savedSearchesOf, toggleSavedSearch, isSavedSearch, MAX_SAVED_SEARCHES, type SavedSearch } from './savedSearches';

const at = (q: string, over: Partial<SavedSearch> = {}): SavedSearch => ({ q, server: '1', ...over });

describe('recherches enregistrées', () => {
  it('s’ajoute à la fin, se retire, et se reconnaît malgré la casse', () => {
    const one = toggleSavedSearch(toggleSavedSearch([], at('Linux')), at('IA'));
    expect(one.map((s) => s.q)).toEqual(['Linux', 'IA']);
    expect(isSavedSearch(one, at(' linux '))).toBe(true);
    expect(toggleSavedSearch(one, at('linux')).map((s) => s.q)).toEqual(['IA']);
  });

  it('la même requête dans un autre flux, un autre filtre ou un autre serveur est une autre recherche', () => {
    const all = [at('x')];
    for (const over of [{ view: { id: 'feed/1', title: 'F' } }, { filter: 'starred' as const }, { server: '2' }]) {
      expect(isSavedSearch(all, at('x', over))).toBe(false);
    }
    expect(savedSearchesOf([at('x'), at('y', { server: '2' })], 2).map((s) => s.q)).toEqual(['y']);
  });

  it('plafonnée : la plus ancienne cède sa place ; une valeur reçue illisible est écartée', () => {
    const full = Array.from({ length: MAX_SAVED_SEARCHES }, (_, i) => at(`q${i}`));
    const more = toggleSavedSearch(full, at('neuve'));
    expect(more).toHaveLength(MAX_SAVED_SEARCHES);
    expect(more.at(-1)!.q).toBe('neuve');
    expect(savedSearchesOf('abc' as never, '1')).toEqual([]);
    expect(savedSearchesOf([null, { q: 3 }, at('ok')] as never, '1').map((s) => s.q)).toEqual(['ok']);
  });

  it('le plafond est par serveur : en garder une ici n’en efface aucune ailleurs', () => {
    const full = (server: string) => Array.from({ length: MAX_SAVED_SEARCHES }, (_, i) => at(`q${i}`, { server }));
    const more = toggleSavedSearch([...full('1'), ...full('2')], at('neuve', { server: '2' }));
    expect(savedSearchesOf(more, '1')).toEqual(full('1'));
    expect(savedSearchesOf(more, '2').map((s) => s.q)).toEqual([...full('2').slice(1).map((s) => s.q), 'neuve']);
    // Au plafond, en retirer une ne touche à rien d'autre.
    expect(toggleSavedSearch(full('1'), at('q5'))).toEqual(full('1').filter((s) => s.q !== 'q5'));
  });
});
