import { describe, it, expect } from 'vitest';
import { articleTitle, listTitle, LIST_TITLE_MAX } from './articleTitle';

/*
 * Un article sans titre garde un `title` vide dans le store : le libellé
 * « Sans titre » est posé au rendu, dans la langue du moment. Calculé à la
 * normalisation, il restait figé dans le cache mémoire et la liste hors ligne
 * après un changement de langue, et la recherche l'indexait.
 */
const t = (k: string) => `<${k}>`;

describe('articleTitle', () => {
  it('rend le titre tel quel', () => {
    expect(articleTitle({ title: 'Vec<String> en Rust' }, t)).toBe('Vec<String> en Rust');
  });

  it('un titre vide reçoit le libellé traduit', () => {
    expect(articleTitle({ title: '' }, t)).toBe('<articleList.untitled>');
  });

  it('un titre fait de blancs aussi', () => {
    expect(articleTitle({ title: '  \n ' }, t)).toBe('<articleList.untitled>');
  });

  it('un titre absent (liste rangée par une ancienne version) aussi', () => {
    expect(articleTitle({ title: undefined as unknown as string }, t)).toBe('<articleList.untitled>');
  });
});

// Un titre de 2 000 caractères n'était borné nulle part : une ligne de liste
// de 1 117 px de haut à 320 px. FreshRSS n'en fabrique pas, seul un flux qui
// les envoie ; le volet garde le titre entier.
describe('listTitle', () => {
  const t = (k: string) => k;
  it('borne un titre démesuré, avec une ellipse', () => {
    const out = listTitle({ title: 'X'.repeat(2000) }, t);
    expect(out.length).toBe(LIST_TITLE_MAX + 1);
    expect(out.endsWith('…')).toBe(true);
  });
  it('laisse intact un long titre réel (208 caractères) et un titre au plafond', () => {
    const real = 'Lorem ipsum dolor sit amet, '.repeat(8).slice(0, 208);
    expect(listTitle({ title: real }, t)).toBe(real);
    const exact = 'a'.repeat(LIST_TITLE_MAX);
    expect(listTitle({ title: exact }, t)).toBe(exact);
  });
  it('ne coupe pas un émoji en deux', () => {
    const out = listTitle({ title: '😀'.repeat(LIST_TITLE_MAX + 50) }, t);
    expect(out).toBe('😀'.repeat(LIST_TITLE_MAX) + '…');
  });
  it('sans titre : le libellé traduit, comme articleTitle', () => {
    expect(listTitle({ title: '' }, t)).toBe('articleList.untitled');
  });
  it('coupe au dernier espace proche plutôt qu’au milieu d’un mot, et retire le blanc final', () => {
    const out = listTitle({ title: ('mot ').repeat(200) }, t);
    expect(out.endsWith('mot…')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(LIST_TITLE_MAX + 1);
  });
});
