// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeArticleBody, sanitizeTranslation } from '../utils/sanitizeHtml';
import { segmentArticle } from './articleSegments';
import { expectLinearCpu } from '../../server/test/workMeasures';

/*
 * Les listes d'un article n'avaient ni puce ni numéro : la remise à zéro de
 * Tailwind (`ol, ul, menu { list-style: none }`) n'était défaite nulle part.
 * « Voir l'étape 4 », l'appel de note 3 ou l'ordre d'un classement se
 * perdaient. Le navigateur dessine de nouveau ses marques ; sont marquées
 * `no-marker` les listes où elles feraient double emploi.
 */

const IMG = '<img src="https://example.com/a.png" alt="">';

function render(html: string, translated = false): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = sanitizeArticleBody(html, 2, { translated }).html;
  return el;
}
/** `true` par liste du HTML, dans l'ordre : elle montre ses marques. */
const marked = (html: string) => [...render(html).querySelectorAll('ul, ol')].map((l) => !l.classList.contains('no-marker'));
const ul = (...items: string[]) => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
const ol = (...items: string[]) => `<ol>${items.map((i) => `<li>${i}</li>`).join('')}</ol>`;

describe('listes qui gardent leurs puces ou leurs numéros', () => {
  it.each<[string, string, boolean[]]>([
    ['texte', ul('Un disque', 'Un tournevis'), [true]],
    // Un nombre collé à un mot par un tiret n'est pas un numéro.
    ['une seule entrée, « 10-year »', ul('10-year bonds rose again.'), [true]],
    ['une seule entrée numérotée, « 3–fois »', ol('3–fois champion du monde'), [true]],
    ['étapes numérotées', ol('Arrêter', 'Repérer'), [true]],
    ['listes imbriquées', ul(`Une sauvegarde :${ul('les photos', `la configuration :${ol('partages', 'tâches')}`)}`, 'Un tournevis'), [true, true, true]],
    ['liens vers d’autres pages', ul('<a href="https://example.com/1">Un</a>', '<a href="https://example.com/2">Deux</a>'), [true]],
    ['liens vers une ancre de pages différentes', ul('<a href="https://example.com/1#a">Un</a>', '<a href="https://example.com/2#a">Deux</a>'), [true]],
    ['un seul lien vers l’ancre d’une autre page', ul('<a href="https://example.com/doc#install">Installer</a>'), [true]],
    ['liens vers plusieurs ancres d’une autre page (bulletins de Tailscale)', ul('<a href="https://example.com/b#ts-1">TS-1</a>', '<a href="https://example.com/b#ts-2">TS-2</a>'), [true]],
    ['liens vides `#`', ul('<a href="#">Un</a>', '<a href="#">Deux</a>'), [true]],
    ['notes de bas de page numérotées', ol('<a href="#ref1">↑</a> Une grappe n’est pas une sauvegarde.', '<a href="#ref2">↑</a> Durée mesurée.'), [true]],
    ['sommaire numéroté', ol('<a href="#a">Un</a>', '<a href="#b">Deux</a>'), [true]],
    ['texte dont chaque entrée s’ouvre sur un lien interne', ul('<a href="#a">RAID</a> : une grappe de disques.', '<a href="#b">NAS</a> : un serveur de fichiers.'), [true]],
    ['texte avec une image au milieu de la liste', ul('Un', `Deux ${IMG}`, 'Trois'), [true]],
    ['texte dont une sous-liste porte les images', ul(`Un${ul(IMG, IMG)}`, `Deux${ul(IMG, IMG)}`), [true, false, false]],
    ['classement illustré', ol(`${IMG} Premier`, `${IMG} Deuxième`), [true]],
    ['années en tête', ul('2024. Sortie', '2025. Refonte'), [true]],
    ['quantités décimales', ul('1.5 L d’eau', '2.5 L de lait'), [true]],
    ['nombres qui ne se suivent pas', ul('3. Ligue', '1. FC Köln'), [true]],
    ['nombres négatifs', ul('-5 °C la nuit', '-2 °C le jour'), [true]],
    ['une seule entrée tapée d’une puce', ul('• Un', 'Deux'), [true]],
    ['arabe', ul('بطارية كبيرة', 'كاميرا قوية'), [true]],
    ['une seule entrée', ul('Une remarque'), [true]],
    ['une seule entrée, à lien', ul('<a href="https://example.com/1">Lire aussi : le test</a>'), [true]],
    ['deux entrées visibles et des vides', ul('Un', '', 'Deux', ''), [true]],
    ['une étape seule, suivie de vides, à partir de 4', '<ol start="4"><li>Relancer</li><li></li></ol>', [true]],
    ['une entrée et une autre qui n’est qu’une sous-liste', ul('Un', ul('Sous-liste', 'Suite')), [true, true]],
    ['une entrée et une image pas encore chargée', ul('Un', '<img data-src="https://example.com/a.png" alt="">'), [true]],
    ['une entrée et une vidéo', ul('Un', '<video src="https://example.com/a.mp4"></video>'), [true]],
  ])('%s', (_name, html, expected) => {
    expect(marked(html)).toEqual(expected);
  });
});

describe('listes sans marque : elle ferait double emploi', () => {
  it.each<[string, string, boolean[]]>([
    ['sommaire de la page', ul('<a href="#a">Un</a>', '<p><a href="#b">Deux</a></p>'), [false]],
    ['sommaire à deux niveaux', ul(`<a href="#a">Un</a>${ul('<a href="#b">1.1</a>')}`, '<a href="#c">Deux</a>'), [false, false]],
    ['sommaire d’un flux : ancres absolues, cibles renommées par FreshRSS', `${ul('<a href="https://example.com/p#a">Un</a>', '<a href="https://example.com/p#b">Deux</a>')}<h2 data-sanitized-id="a">Un</h2>`, [false]],
    ['sommaire dont une cible manque (direct de Numerama)', ul('<a href="#a"><time>16:02</time> <span>– Un</span></a>', '<a href="https://example.com/p#b">Deux</a>'), [false]],
    ['menu, numéroté ou non', `<nav>${ul('<a href="https://example.com">Un</a>')}<div>${ol('Deux')}</div></nav>`, [false, false]],
    ['galerie d’images, légendes et entrée vide comprises', ul(IMG, `<figure>${IMG}<figcaption>Légende</figcaption></figure>`, ''), [false]],
    ['cartes', ul(`<a href="https://example.com/1">${IMG}<h3>Un</h3></a>`, `<a href="https://example.com/2"><h3>Deux</h3>${IMG}</a>`), [false]],
    ['un seul numéro tapé', ol('1. Un'), [false]],
    ['un seul numéro tapé, autres formes', `${ul('5) Cinq')}${ul('(2) Deux')}${ul('4: Quatre')}${ul('1- Un')}`, [false, false, false, false]],
    ['numéros tapés, tiret collé', ul('1-Un', '2-Deux'), [false]],
    ['numéros déjà tapés', ol('1. Arrêter', '<strong>2.</strong> Repérer', '3) Relancer'), [false]],
    ['numéros tapés dans une liste à puces', ul('1. Arrêter', '2. Repérer'), [false]],
    ['numéros arabes tapés', ol('١. شحن الجهاز', '٢- توصيل الجهاز'), [false]],
    ['puces déjà tapées', ul('• Un', '• Deux'), [false]],
    ['tirets déjà tapés', ul('– Un', '- Deux'), [false]],
    ['émojis en guise de puces', ul('✅ Un', '🚀 Deux', '3️⃣ Trois', '🇨🇭 Quatre'), [false]],
    ['une sous-liste dans une entrée sans texte, seule', ul(ul('Un', 'Deux')), [false, true]],
    ['entrées toutes vides', ul('', '<br>'), [false]],
    ['nom de l’auteur, boutons de suivi vidés (The Verge)', ul('Jay Peters', '', '<span> </span>'), [false]],
    ['« Share: », boutons de partage vidés', ul('', 'Share:', '<a href="https://example.com/share"></a>'), [false]],
    ['une image seule, le reste vide', ul(IMG, ''), [false]],
    ['une vidéo seule, le reste vide', ul('<video src="https://example.com/a.mp4"></video>', ''), [false]],
  ])('%s', (_name, html, expected) => {
    expect(marked(html)).toEqual(expected);
  });

  it('une liste numérotée garde ses numéros devant une puce tapée', () => {
    expect(marked(ol('• Un', '• Deux'))).toEqual([true]);
  });

  it('entrée par entrée : case à cocher, entrée vide, entrée qui n’est qu’une sous-liste', () => {
    const el = render(ul('<input type="checkbox" checked disabled> Fait', 'Texte', '', `${ul('Sous-liste')}`));
    const top = [...el.firstElementChild!.children];
    expect(top.map((li) => li.classList.contains('no-marker'))).toEqual([true, false, true, true]);
    expect(marked(ul('<input type="checkbox"> Fait', 'Texte'))).toEqual([true]);
    // Une étape vide garde son numéro : sinon la suite paraît sauter.
    expect([...render(ol('Un', '', 'Trois')).querySelectorAll('.no-marker')]).toEqual([]);
  });
});

describe('numérotation d’origine', () => {
  it('`start`, `reversed` et `value` restent', () => {
    const el = render('<ol start="4" reversed><li value="7">Un</li><li>Deux</li></ol>');
    expect(el.querySelector('ol')!.getAttribute('start')).toBe('4');
    expect(el.querySelector('ol')!.hasAttribute('reversed')).toBe(true);
    expect(el.querySelector('li')!.getAttribute('value')).toBe('7');
  });

  // `list-style: revert` défait aussi l'indice de présentation `type` de la
  // liste ; celui d'une entrée reste. La casse compte (`a` et `A`).
  it.each(['a', 'A', 'i', 'I', '1'])('`<ol type="%s">` : le type passe à ses entrées, pas à une sous-liste', (type) => {
    const el = render(`<ol type="${type}"><li>Un${ol('Sous')}</li><li type="1">Deux</li></ol>`);
    expect([...el.querySelectorAll('li')].map((li) => li.getAttribute('type'))).toEqual([type, null, '1']);
  });

  it('un `type` inconnu ou celui d’une autre liste ne passe pas', () => {
    expect(render('<ol type="x&quot;y"><li>Un</li></ol>').querySelector('li')!.hasAttribute('type')).toBe(false);
    expect(render('<ol type="square"><li>Un</li></ol>').querySelector('li')!.hasAttribute('type')).toBe(false);
    expect(render('<ul type="square"><li>Un</li></ul>').querySelector('li')!.getAttribute('type')).toBe('square');
  });

  it.each<[string, string, string | null]>([
    ['deux chiffres', `<ol>${'<li>x</li>'.repeat(99)}</ol>`, null],
    ['trois chiffres', `<ol>${'<li>x</li>'.repeat(100)}</ol>`, '3'],
    ['`start`', '<ol start="1500"><li>x</li></ol>', '4'],
    ['`value`', '<ol><li value="250">x</li><li>x</li></ol>', '3'],
    ['compte à rebours', '<ol start="101" reversed><li>x</li><li>x</li></ol>', '3'],
    ['nombre énorme', '<ol start="999999999"><li>x</li></ol>', '5'],
  ])('place pour le numéro : %s', (_name, html, digits) => {
    expect(render(html).querySelector('ol')!.getAttribute('data-digits')).toBe(digits);
  });
});

describe('traduction et volet', () => {
  it('un corps traduit suit la même règle', () => {
    const el = render(`${ol('Stop', 'Find')}${ul('<a href="#a">One</a>')}`, true);
    expect([...el.querySelectorAll('ul, ol')].map((l) => l.classList.contains('no-marker'))).toEqual([false, true]);
  });

  it('la vraie chaîne de traduction garde `type`, `start` et la photo de Reddit, et marque comme la source', () => {
    const photo = `<table><tr><td><a href="https://www.reddit.com/r/x">${IMG}</a></td><td><div><p>Bonjour</p></div></td></tr></table>`;
    const source = `${photo}<ol type="a" start="3"><li>Un</li></ol>${ul('<a href="#s">Section</a>')}<h2 id="s">Section</h2>`;
    const s = segmentArticle('Titre', source);
    // Le modèle ne rend ni style ni classe : celles du lecteur viennent après.
    const el = render(s.apply(s.segments.map((x) => `<b class="fixed">${x}</b>`), sanitizeTranslation), true);
    expect(el.querySelectorAll('table.photo-table')).toHaveLength(1);
    expect(el.querySelector('ol')!.getAttribute('start')).toBe('3');
    expect(el.querySelector('ol > li')!.getAttribute('type')).toBe('a');
    expect(el.querySelector('ul')!.className).toBe('no-marker');
    expect(el.querySelector('.fixed')).toBeNull();
  });

  it.each([
    ['blancs en tête d’une adresse', (n: number) => ul(`<a href="${'&nbsp;'.repeat(n / 6)}x">Un</a>`)],
    ['blancs et crochets en tête d’une entrée', (n: number) => ul(`${'( ['.repeat(n / 3)}x`)],
    ['chevrons sans fin', (n: number) => ul('&lt;p '.repeat(n / 6))],
  ])('texte piégé lu en temps linéaire : %s', (_name, make) => {
    expectLinearCpu((html) => sanitizeArticleBody(html, 2), make, 240_000);
  });

  it('beaucoup d’entrées très imbriquées : chaque nœud n’est lu que par sa liste', () => {
    let html = 'fond';
    for (let i = 0; i < 200; i++) html = ul(`niveau ${i}${html}`);
    expect(marked(html).every(Boolean)).toBe(true);
  });
});

describe('feuille de style des listes', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../styles/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  it('rend au navigateur ses marques, sauf `no-marker`', () => {
    expect(css.match(/\.article-content :is\(ul, ol\)\s*\{([^}]*)\}/)?.[1]).toMatch(/list-style:\s*revert/);
    expect(css.match(/\.article-content \.no-marker\s*\{([^}]*)\}/)?.[1]).toMatch(/list-style:\s*none/);
  });
  it('jamais hors du corps de l’article (barres, menus, Préférences)', () => {
    for (const [sel] of css.matchAll(/[^{}]*\{[^}]*list-style:\s*revert[^}]*\}/g)) expect(sel).toMatch(/\.article-content/);
  });
});
