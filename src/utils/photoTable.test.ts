// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeArticleBody } from './sanitizeHtml';

/*
 * Flux de Reddit : la photo et le texte d'une publication sont les deux cases
 * d'un tableau d'une ligne. Côte à côte, la case de la photo se refermait : 0 px
 * dès qu'une adresse ou du code élargit le texte, un timbre sinon, à toutes les
 * largeurs, dans Chrome et dans Safari. La photo passe au-dessus du texte.
 */

const IMG = '<img src="https://preview.redd.it/a.jpeg?width=640&amp;crop=smart" alt="Un titre" title="Un titre">';
const AR = 'أعلنت الشركة اليوم عن منتج جديد في السوق العربية وسوف يصل إلى المتاجر خلال الشهر القادم';
/** La forme du flux de Reddit ; `md` vide : une photo sans texte. */
const reddit = (md: string, img = IMG) =>
  `<table> <tr><td> <a href="https://www.reddit.com/r/exemple/comments/1a/titre/"> ${img} </a> </td><td> ` +
  `${md ? `<!-- SC_OFF --><div class="md">${md}</div><!-- SC_ON -->` : ''} &#32; submitted by &#32; ` +
  `<a href="https://www.reddit.com/user/x"> /u/x </a> <br/> <span><a href="https://www.reddit.com/gallery/1a">[link]</a></span> &#32; ` +
  `<span><a href="https://www.reddit.com/r/exemple/comments/1a/titre/">[comments]</a></span> </td></tr></table>`;

function render(html: string, translated = false): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = sanitizeArticleBody(html, 2, { translated }).html;
  return el;
}
const stacked = (el: Element) => el.querySelectorAll('table.photo-table').length;

describe('publication de Reddit : la photo au-dessus du texte', () => {
  it('photo et texte, photo seule, traduction : le tableau est empilé', () => {
    for (const html of [reddit('<p>Mon petit serveur.</p>'), reddit('')]) {
      for (const translated of [false, true]) expect(stacked(render(html, translated))).toBe(1);
    }
  });

  it('empilé, il n’a pas d’enveloppe qui défile ; un tableau de données ou de code dans le texte garde la sienne', () => {
    const el = render(reddit('<p>Mesures :</p><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table><pre><code>a\nb</code></pre>'));
    expect(el.querySelector('table.photo-table')!.closest('.article-scroll-x')).toBeNull();
    const boxes = [...el.querySelectorAll('.article-scroll-x')];
    expect(boxes).toHaveLength(1);
    expect(boxes[0].querySelector('table')!.rows).toHaveLength(2);
    expect(stacked(el)).toBe(1);
  });

  it('dans la case d’un autre tableau : la publication est empilée, l’autre tableau intact et enveloppé une fois', () => {
    const el = render(`<table><tr><td>${reddit('<p>Texte</p>')}</td></tr><tr><td>Autre</td></tr></table>`);
    expect(stacked(el)).toBe(1);
    expect(el.querySelector('.article-scroll-x > table')!.classList.contains('photo-table')).toBe(false);
    expect(el.querySelectorAll('.article-scroll-x')).toHaveLength(1);
  });

  it('en arabe : empilé, le corps reste de droite à gauche, aucun `ltr` posé', () => {
    const { html, dir } = sanitizeArticleBody(reddit(`<p>${AR}</p>`), 2);
    expect(dir).toBe('rtl');
    expect(html).toContain('photo-table');
    expect(html).not.toContain('dir="ltr"');
  });

  it('le texte, les liens et la photo restent les mêmes', () => {
    const el = render(reddit('<p>Mon petit serveur.</p>'));
    expect(el.textContent).toContain('Mon petit serveur.');
    expect([...el.querySelectorAll('a')].map((a) => a.textContent!.trim())).toEqual(['', '/u/x', '[link]', '[comments]']);
    expect(el.querySelector('img')!.getAttribute('src')).toContain('preview.redd.it');
  });
});

describe('les autres tableaux ne bougent pas', () => {
  const linked = `<a href="https://example.com/1">${IMG}</a>`;
  it.each([
    ['tableau de données', '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>'],
    ['une ligne de données', '<table><tr><td>Prix</td><td>199 €</td></tr></table>'],
    ['petites icônes sur trois lignes', `<table>${`<tr><td>${linked}</td><td>Option</td></tr>`.repeat(3)}</table>`],
    ['fiche produit à trois cases', `<table><tr><td>${linked}</td><td>Produit</td><td>199 €</td></tr></table>`],
    ['galerie de deux photos liées', `<table><tr><td>${linked}</td><td>${linked}</td></tr></table>`],
    ['deux photos dans la première case', `<table><tr><td>${linked}${linked}</td><td>Texte</td></tr></table>`],
    ['photo légendée dans sa case', `<table><tr><td>${linked} Légende</td><td>Texte</td></tr></table>`],
    ['photo non liée', `<table><tr><td>${IMG}</td><td>Texte</td></tr></table>`],
    ['texte à gauche, photo à droite', `<table><tr><td>Texte</td><td>${linked}</td></tr></table>`],
    ['en-tête et cellule', `<table><tr><th>${linked}</th><td>Texte</td></tr></table>`],
    ['tableau légendé', `<table><caption>Mesures</caption><tr><td>${linked}</td><td>Texte</td></tr></table>`],
    ['courriel mis en page', `<table width="600"><tr><td><table><tr><td>${IMG}</td></tr></table></td></tr><tr><td><p>Texte</p></td></tr></table>`],
  ])('%s', (_name, html) => {
    const el = render(html);
    expect(stacked(el)).toBe(0);
    expect(el.querySelector('.article-scroll-x > table')).not.toBeNull();
  });

  it('une classe `photo-table` déjà dans le corps ne compte pas', () => {
    const el = render('<table class="photo-table x"><tr><td>Prix</td><td>199 €</td></tr></table>');
    expect(stacked(el)).toBe(0);
    expect(el.querySelector('.article-scroll-x > table.x')).not.toBeNull();
  });

  it('un tableau entier dans un lien : le lien du dehors ne compte pas', () => {
    expect(stacked(render(`<a href="https://example.com">x<table><tr><td>${IMG}</td><td>Texte</td></tr></table></a>`))).toBe(0);
  });
});

// jsdom ne met rien en page : la règle se lit dans la feuille de style, la
// mesure dans Chromium est décrite dans `docs/FEATURES.md`.
describe('feuille de style de la publication empilée', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../styles/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  it('le tableau, sa ligne et ses cases sont des blocs, sans bordure', () => {
    const block = css.match(/\.article-content \.photo-table,[^{]*\{([^}]*)\}/);
    expect(block?.[0]).toContain('.article-content .photo-table > tbody > tr > td');
    expect(block?.[1]).toMatch(/display:\s*block/);
    expect(css.match(/\}\s*\.article-content \.photo-table > tbody > tr > td\s*\{([^}]*)\}/)?.[1]).toMatch(/border:\s*0/);
  });
  it('un bloc de code dans une case garde ses retours à la ligne', () => {
    expect(css.match(/\.article-content :is\(td, th\) pre code\s*\{([^}]*)\}/)?.[1]).toMatch(/white-space:\s*inherit/);
  });
  it('le code en ligne du texte empilé se coupe ; celui d’un tableau de données dedans, non', () => {
    const wrap = css.match(/\.article-content \.photo-table > tbody > tr > td code:not\(([^)]*)\)\s*\{([^}]*)\}/);
    expect(wrap?.[1]).toBe('.photo-table table code, pre code');
    expect(wrap?.[2]).toMatch(/white-space:\s*normal/);
  });
});
