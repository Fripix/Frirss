import { describe, it, expect } from 'vitest';
import { displayAuthor } from './articleAuthor';

/*
 * Campagne 1.11.2, m11 : sur l'article complet de worksinprogress.co, « Words
 * by » restait seul, le nom de l'auteur parti. Readability range l'auteur à
 * part (`byline`), et l'interface ne l'affichait nulle part.
 */
describe('displayAuthor — l’auteur de l’en-tête', () => {
  it('l’auteur donné par FreshRSS passe avant', () => {
    expect(displayAuthor('Jane Roe', 'John Doe', true)).toBe('Jane Roe');
  });

  it('sans auteur de FreshRSS, celui de l’article complet affiché', () => {
    expect(displayAuthor(undefined, 'Saloni Dattani', true)).toBe('Saloni Dattani');
    expect(displayAuthor('', 'Saloni Dattani', true)).toBe('Saloni Dattani');
  });

  it('l’article complet pas affiché : rien de plus', () => {
    expect(displayAuthor(undefined, 'Saloni Dattani', false)).toBe('');
  });

  it('blancs et retours à la ligne réduits', () => {
    expect(displayAuthor(undefined, '  Saloni\n\t Dattani  ', true)).toBe('Saloni Dattani');
  });

  it('un auteur vide ou fait de blancs : rien', () => {
    expect(displayAuthor(undefined, '   ', true)).toBe('');
    expect(displayAuthor(undefined, undefined, true)).toBe('');
  });

  it('un bloc démesuré (une biographie entière) est coupé', () => {
    const out = displayAuthor(undefined, 'Saloni Dattani '.repeat(40), true);
    expect(out.length).toBeLessThanOrEqual(81);
    expect(out.endsWith('…')).toBe(true);
  });

  // OpenAI, « Animating worlds » : la légende d'un extrait de code, prise pour
  // l'auteur. Smashing Magazine : le titre de l'encart de l'auteur.
  it('un chemin de fichier ou « About the author » n’est pas un auteur', () => {
    for (const byline of ['Drapescarf/costume.py', ' src/lib/index.TSX ', './a/b/main.rs', 'About The Author', 'about the authors:']) {
      expect(displayAuthor(undefined, byline, true), byline).toBe('');
    }
  });

  it('un vrai nom qui y ressemble reste', () => {
    for (const byline of ['AFP/Reuters', 'Jane Doe / The Verge', 'will.i.am', 'jane.doe@example.com', 'Équipe Node.js', 'Node.js', 'AFP/Reuters.com', 'Jane Doe, About the Author', 'J. Doe / main.py', 'مریم/احمدی']) {
      expect(displayAuthor(undefined, byline, true), byline).toBe(byline);
    }
  });

  it('l’auteur du flux n’est jamais refusé', () => {
    expect(displayAuthor('Drapescarf/costume.py', undefined, true)).toBe('Drapescarf/costume.py');
  });

  it('écrit de droite à gauche : rendu tel quel', () => {
    expect(displayAuthor(undefined, 'مریم احمدی', true)).toBe('مریم احمدی');
  });
});
