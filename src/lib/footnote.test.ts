// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { footnoteOf } from './footnote';

function note(html: string, pick = 'a') {
  const body = document.createElement('div');
  body.innerHTML = html;
  return footnoteOf(body.querySelector(pick)!, body, 'https://ex.org/billet');
}

describe('footnoteOf — la note qu’un appel vise', () => {
  it('liste de notes : le texte, sans la flèche de retour ni les ancres', () => {
    const r = note('<p>Texte<sup id="r1"><a href="#fn1">1</a></sup>.</p><ol><li id="fn1"><p>La <em>note</em>. <a href="#r1">↩</a></p></li><li id="fn2">Autre</li></ol>');
    expect(r).toContain('La <em>note</em>.');
    expect(r).not.toMatch(/↩|id=|Autre/);
  });

  it('Wikipédia : « [12] », retour « ↑ » et lien vers le livre cité, rendu en texte', () => {
    const r = note('<p>x<sup><a href="#cite_note-3">[12]</a></sup></p><ol><li id="cite_note-3"><a href="#cite_ref-3">↑</a> <a href="#Dupont">Dupont 2001</a>, <a href="https://ex.org">site</a></li></ol>');
    expect(r).not.toContain('↑');
    expect(r).toContain('Dupont 2001');
    expect(r).not.toContain('#Dupont');
    expect(r).toContain('https://ex.org');
  });

  it('ancre vide en tête de la note', () => {
    expect(note('<p>x<sup><a href="#_ftn1">1</a></sup></p><p><a name="_ftn1"></a>[1] Le détail.</p>')).toContain('Le détail.');
  });

  // Ce qui entourait la note se perdait, ou elle était coupée au premier paragraphe.
  it('Word : tous les paragraphes de la note', () => {
    const r = note('<p>x<a href="#_ftn1" name="_ftnref1">[1]</a></p><div id="ftn1"><p><a href="#_ftnref1" name="_ftn1">[1]</a> Premier.</p><p>Second.</p></div>');
    expect(r).toContain('Premier.');
    expect(r).toContain('Second.');
    expect(r).not.toContain('[1]');
  });

  it('Wikipédia, note appelée deux fois : ni « ^ », ni « ↑ et »', () => {
    const calls = '<p>x<sup id="cite_ref-3_0"><a href="#cite_note-3">[3]</a></sup> y<sup id="cite_ref-3_1"><a href="#cite_note-3">[3]</a></sup></p>';
    const links = (sep: string) => `<sup><a href="#cite_ref-3_0">a</a></sup>${sep}<sup><a href="#cite_ref-3_1">b</a></sup>`;
    expect(note(`${calls}<ol><li id="cite_note-3">^ ${links(' ')} Dupont.</li></ol>`)!.replace(/<[^>]*>/g, '').trim()).toBe('Dupont.');
    expect(note(`${calls}<ol><li id="cite_note-3"><span>↑ ${links(' et ')}</span> Dupont.</li></ol>`)!.replace(/<[^>]*>/g, '').trim()).toBe('Dupont.');
  });

  it('un renvoi court vers une autre note ou une figure reste dans le texte', () => {
    const r = note('<p>x<sup id="r1"><a href="#fn1">1</a></sup></p><p id="fig4">Figure</p><ol><li id="fn1">Voir la note <a href="#fn2">2</a> et la figure <a href="#fig4">4</a>. <a href="#r1">↩</a></li><li id="fn2">B</li></ol>');
    expect(r).toContain('Voir la note 2 et la figure 4.');
  });

  // Dans le texte d'un flux, FreshRSS rend les liens absolus et renomme les ancres.
  it('texte du flux : liens absolus, ancres `data-sanitized-id`', () => {
    const r = note('<p>x<sup data-sanitized-id="fnref:1"><a href="https://ex.org/billet#fn:1">1</a></sup></p><ol><li data-sanitized-id="fn:1"><p>Le détail, <a href="https://ailleurs.org/#a">lien</a>. <a href="https://ex.org/billet#fnref:1">↩</a></p></li><li data-sanitized-id="fn:2"><p>Autre</p></li></ol>');
    expect(r).toContain('Le détail');
    expect(r).toContain('https://ailleurs.org/#a');
    expect(r).not.toMatch(/↩|data-sanitized|Autre/);
    expect(note('<p>x<sup><a href="https://ailleurs.org/p#fn1">1</a></sup></p><ol><li id="fn1">Note</li></ol>')).toBeNull();
  });

  it('un lien vers une autre page du même site n’ouvre pas la note d’ici', () => {
    const li = '<ol><li id="fn1">Note d’ici</li></ol>';
    expect(note(`<p>x<sup><a href="https://ex.org/partie-1#fn1">1</a></sup></p>${li}`)).toBeNull();
    expect(note(`<p>x<sup><a href="https://ex.org/#fn1">1</a></sup></p>${li}`)).toContain('Note d’ici');
  });

  it('WordPress : identifiant sans nom de note, mais la note renvoie à son appel', () => {
    expect(note('<p>x<sup><a href="#ab12-cd" id="ab12-cd-link">1</a></sup></p><ol><li id="ab12-cd">Le détail. <a href="#ab12-cd-link">↩︎</a></li></ol>')).toContain('Le détail.');
  });

  it('terme et définition', () => {
    expect(note('<p>x<sup><a href="#fn1">1</a></sup></p><dl><dt id="fn1">1</dt><dd>Un.</dd><dt id="fn2">2</dt><dd>Deux.</dd></dl>')).toBe('Un.');
  });

  it('paragraphes voisins, une note chacun', () => {
    expect(note('<p>x<sup><a href="#fn1">1</a></sup></p><p id="fn1">1. Un.</p><p id="fn2">2. Deux.</p>')).toBe('1. Un.');
  });

  it.each([
    ['une suite qui n’est peut-être pas dans le paragraphe', '<p>x<sup><a href="#fn1">1</a></sup></p><p id="fn1">1. Un.</p><blockquote>cité</blockquote><p>Suite.</p>'],
    ['un paragraphe qui ne porte que le numéro', '<p>x<sup><a href="#fn1">1</a></sup></p><p id="fn1">1</p><p>Le détail.</p>'],
    ['un tableau en deux colonnes', '<p>x<sup><a href="#fn1">1</a></sup></p><table><tr><td><a name="fn1">1</a></td><td>Le détail.</td></tr></table>'],
    ['deux notes Word dans un paragraphe', '<p>x<a href="#_ftn1">[1]</a> y<a href="#_ftn2">[2]</a></p><p><a name="_ftn1"></a>1. Un.<br><a name="_ftn2"></a>2. Deux.</p>'],
    ['une ancre au milieu de son bloc', '<p>x<sup><a href="#fn1">1</a></sup></p><p>Autre chose. <a name="fn1"></a>1. Un.</p>'],
    ['un commentaire', '<p>x<sup><a href="#comment-3">3</a></sup></p><div id="comment-3">Bravo !</div>'],
    ['un sommaire', '<p><a href="#s1">1. Début</a></p><h2 id="s1">Début</h2><p>…</p>'],
    ['un chiffre sans nom de note ni exposant', '<p><a href="#p2">2</a></p><div id="p2">Page deux</div>'],
    ['le retour, plus haut que lui', '<p><sup id="r1">x</sup> texte</p><ol><li id="fn1">Note <sup><a href="#r1">1</a></sup></li></ol>'],
    ['un titre de section', '<p><sup><a href="#fn1">1</a></sup></p><h2 id="fn1">Notes</h2>'],
    ['une cible absente', '<p><sup><a href="#fn9">9</a></sup></p>'],
    ['une cible vide', '<p><sup><a href="#fn1">1</a></sup></p><p id="fn1"></p>'],
    ['une ancre qui précède plusieurs notes du même bloc', '<p><sup><a href="#fn1">1</a></sup></p><div><a id="fn1"></a>Un<br><a id="fn2"></a>Deux</div>'],
    ['une note trop longue pour une bulle', `<p><sup><a href="#fn1">1</a></sup></p><p id="fn1">${'mot '.repeat(600)}</p>`],
  ])('%s : pas de bulle', (_n, html) => {
    expect(note(html, 'a[href]')).toBeNull();
  });
});
