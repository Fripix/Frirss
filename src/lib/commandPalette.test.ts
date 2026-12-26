import { describe, it, expect } from 'vitest';
import { normalizeForSearch } from './searchMatch';
import { matchScore, rankCommands, paletteOptionId, type Command } from './commandPalette';

const cmd = (id: string, label: string, group = 'feeds'): Command =>
  ({ id, label, group, run: () => {} });

describe('normalizeForSearch', () => {
  it('folds case', () => {
    expect(normalizeForSearch('Sécurité')).toBe(normalizeForSearch('SÉCURITÉ'));
  });

  it('folds accents, so a French label is reachable from a plain keyboard', () => {
    expect(normalizeForSearch('Sécurité')).toBe('securite');
    expect(normalizeForSearch('À lire plus tard')).toBe('a lire plus tard');
  });
});

describe('matchScore', () => {
  it('has no score when the query is absent', () => {
    expect(matchScore('zzz', 'Tech FR')).toBeNull();
  });

  it('scores a prefix above a word start, and a word start above the middle', () => {
    const prefix = matchScore('tech', 'Tech FR')!;
    const wordStart = matchScore('fr', 'Tech FR')!;
    const middle = matchScore('ech', 'Tech FR')!;
    expect(prefix).toBeGreaterThan(wordStart);
    expect(wordStart).toBeGreaterThan(middle);
  });

  it('ignores accents and case in both directions', () => {
    expect(matchScore('securite', 'Sécurité')).not.toBeNull();
    expect(matchScore('SÉCU', 'securite')).not.toBeNull();
  });

  it('matches everything on an empty query, so the palette opens full', () => {
    expect(matchScore('', 'anything')).not.toBeNull();
  });
});

describe('rankCommands', () => {
  const list = [
    cmd('a', 'Tech FR'),
    cmd('b', 'Tech EN'),
    cmd('c', 'Sécurité'),
    cmd('d', 'Marquer tout comme lu', 'actions'),
  ];

  it('keeps only what matches', () => {
    expect(rankCommands(list, 'tech').map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('puts the better match first', () => {
    const ranked = rankCommands([cmd('a', 'Vieux Tech'), cmd('b', 'Tech FR')], 'tech');
    expect(ranked[0].id).toBe('b');
  });

  it('keeps the original order between equal scores, so the list does not jump', () => {
    const ranked = rankCommands([cmd('a', 'Tech FR'), cmd('b', 'Tech EN')], 'tech');
    expect(ranked.map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('returns everything, in order, on an empty query', () => {
    expect(rankCommands(list, '  ').map((c) => c.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('caps the result list', () => {
    const many = Array.from({ length: 100 }, (_, i) => cmd(`c${i}`, `Feed ${i}`));
    expect(rankCommands(many, 'feed', 12)).toHaveLength(12);
  });

  it('finds an accented label from an unaccented query', () => {
    expect(rankCommands(list, 'securite').map((c) => c.id)).toEqual(['c']);
  });

  // Campagne r3, I1 : « Tout lu » (le bouton) ne se trouvait pas sous
  // « Tout marquer comme lu », le nom de son raccourci.
  describe('keywords — other names a command is known by', () => {
    const allRead = { ...cmd('all', 'Tout lu', 'actions'), keywords: ['Tout marquer comme lu'] };
    const read = cmd('read', 'Marquer lu', 'actions');

    it('a command is found by a keyword its label does not contain', () => {
      expect(rankCommands([cmd('x', 'Tech'), allRead], 'tout marquer').map((c) => c.id)).toEqual(['all']);
    });

    it('still found by its label', () => {
      expect(rankCommands([allRead], 'tout lu').map((c) => c.id)).toEqual(['all']);
    });

    it('takes the better of label and keywords: a label start beats a keyword word start', () => {
      expect(rankCommands([allRead, read], 'marquer').map((c) => c.id)).toEqual(['read', 'all']);
    });

    it('keywords are folded like labels (case, accents)', () => {
      const prefs = { ...cmd('p', 'Réglages'), keywords: ['Préférences'] };
      expect(rankCommands([prefs], 'PREFERENCES').map((c) => c.id)).toEqual(['p']);
    });

    it('an empty keyword list, or none, changes nothing', () => {
      const none = { ...cmd('n', 'Tech'), keywords: [] };
      expect(rankCommands([none, cmd('m', 'Tech EN')], 'tech').map((c) => c.id)).toEqual(['n', 'm']);
      expect(rankCommands([none], 'zzz')).toEqual([]);
    });
  });
});

// Un id HTML ne contient aucun blanc : une étiquette « Mon étiquette » ou un
// flux `feed/12` donnaient des ids que `aria-activedescendant` et un sélecteur
// CSS ne savent pas viser proprement (relecture 1.9.0).
describe('paletteOptionId', () => {
  it('garde tels quels les ids simples', () => {
    expect(paletteOptionId('view:unread')).toBe('palette-view:unread');
    expect(paletteOptionId('toolbar:newLabel')).toBe('palette-toolbar:newLabel');
  });

  it('ne laisse passer ni blanc, ni barre oblique, ni caractère hors ASCII', () => {
    const id = paletteOptionId('label:user/-/label/Mon étiquette');
    expect(id).toMatch(/^[A-Za-z0-9:_.-]+$/);
  });

  it('reste injectif : deux commandes distinctes ne partagent jamais un id', () => {
    const ids = ['label:a b', 'label:a_b', 'label:a/b', 'label:a_20_b', 'feed:feed/1', 'feed:feed_1'].map(paletteOptionId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
