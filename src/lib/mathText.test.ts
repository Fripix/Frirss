// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { mathAsHtml, mathAsPlain } from './mathText';
import { sanitizeArticleBody, sanitizeHtml, sanitizeTranslation } from '../utils/sanitizeHtml';
import { sanitizeExtracted } from '../utils/extractContent';
import { buildArticleBody, displayedHtml } from './articleBody';
import { articleHaystack, stripHtml } from './searchMatch';
import { previewText } from './articlePreview';
import { segmentArticle } from './articleSegments';
import type { Article } from '../types';

const NS = 'xmlns="http://www.w3.org/1998/Math/MathML"';
const BETA = `<math ${NS}><mrow><mi>β</mi><mo>=</mo><mn>0.2</mn></mrow></math>`;
/** La formule seule, sans son enveloppe. */
const formula = (inner: string, attrs = '') => {
  const out = mathAsHtml(`<p><math ${NS}${attrs}>${inner}</math></p>`);
  return /^<p><bdi class="math-text" dir="ltr">([\s\S]*)<\/bdi><\/p>$/.exec(out)?.[1] ?? out;
};
const textOf = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.textContent;

describe('une formule MathML devient du texte simple', () => {
  it('la phrase garde sa formule, à chaque sortie de l’assainissement', () => {
    const html = `<p>Soit ${BETA} le pas.</p>`;
    for (const clean of [sanitizeHtml, sanitizeTranslation, sanitizeExtracted, (h: string) => sanitizeArticleBody(h, 2).html]) {
      const out = clean(html);
      expect(textOf(out)).toBe('Soit β = 0.2 le pas.');
      expect(out).not.toContain('<math');
    }
  });

  it('laisse un HTML sans formule intact, au caractère près', () => {
    const html = '<p>a &lt;math&gt; b</p><pre>\n\nx</pre>';
    expect(mathAsHtml(html)).toBe(html);
    expect(mathAsPlain(html)).toBe(html);
  });

  it('indices, exposants, fractions, racines', () => {
    expect(formula('<msup><mi>x</mi><mn>2</mn></msup><mo>+</mo><msub><mi>y</mi><mi>i</mi></msub>')).toBe('x<sup>2</sup> + y<sub>i</sub>');
    expect(formula('<msubsup><mi>A</mi><mi>i</mi><mrow><mo>(</mo><mi>e</mi><mo>)</mo></mrow></msubsup>')).toBe('A<sub>i</sub><sup>(e)</sup>');
    expect(formula('<mfrac><mn>1</mn><mn>3</mn></mfrac><mi>x</mi>')).toBe('1/3 x');
    expect(formula('<mfrac><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow><mrow><mn>2</mn><mi>c</mi></mrow></mfrac>')).toBe('(a + b)/(2c)');
    expect(formula('<mfrac><mrow><mo>(</mo><mi>a</mi><mo>+</mo><mi>b</mi><mo>)</mo></mrow><mn>2</mn></mfrac>')).toBe('(a + b)/2');
    expect(formula('<mfrac><mrow><mo>(</mo><mi>a</mi><mo>)</mo><mo>(</mo><mi>b</mi><mo>)</mo></mrow><mn>2</mn></mfrac>')).toBe('((a)(b))/2');
    expect(formula('<msup><mfrac><mi>a</mi><mi>b</mi></mfrac><mn>2</mn></msup>')).toBe('(a/b)<sup>2</sup>');
    expect(formula('<msqrt><mi>x</mi><mo>+</mo><mn>1</mn></msqrt>')).toBe('√(x + 1)');
    expect(formula('<msqrt><mn>2</mn></msqrt><mi>π</mi>')).toBe('√2 π');
    expect(formula('<mroot><mi>x</mi><mn>3</mn></mroot>')).toBe('∛x');
    expect(formula('<mroot><mi>x</mi><mi>n</mi></mroot>')).toBe('<sup>n</sup>√x');
  });

  it('une racine à une puissance et un trait sur une somme gardent leur sens', () => {
    const root = '<msqrt><mi>x</mi></msqrt>';
    const union = '<mrow><mi>A</mi><mo>∪</mo><mi>B</mi></mrow>';
    expect(formula(`<msup>${root}<mn>2</mn></msup>`)).toBe('(√x)<sup>2</sup>');
    expect(formula(`<msup><mrow>${root}</mrow><mn>2</mn></msup>`)).toBe('(√x)<sup>2</sup>');
    expect(formula('<msup><mroot><mi>x</mi><mn>3</mn></mroot><mn>2</mn></msup>')).toBe('(∛x)<sup>2</sup>');
    expect(formula(`<mover accent="true">${union}<mo stretchy="true">‾</mo></mover>`)).toBe('(A ∪ B)<sup>‾</sup>');
    expect(formula('<mover accent="true"><mrow><mo>(</mo><mi>a</mi><mo>+</mo><mi>b</mi><mo>)</mo></mrow><mo>^</mo></mover>')).toBe('(a + b)<sup>^</sup>');
    expect(formula(`${root}<mi>y</mi>`)).toBe('√x y');
  });

  it('signe moins, fonctions, sommes et limites', () => {
    expect(formula('<mo>-</mo><mi>x</mi><mo>-</mo><mn>1</mn>')).toBe('−x − 1');
    expect(formula('<mi>a</mi><mo>=</mo><mo>−</mo><mi>b</mi>')).toBe('a = −b');
    expect(formula('<mn>0.2</mn><mi>min</mi><mo>\u2061</mo><mo stretchy="false">(</mo><mn>1</mn><mo separator="true">,</mo><mi>T</mi><mi mathvariant="normal">/</mi><msub><mi>L</mi><mi>e</mi></msub><mo stretchy="false">)</mo>')).toBe('0.2 min(1, T/L<sub>e</sub>)');
    expect(formula('<mi>π</mi><mo stretchy="false">(</mo><mo>⋅</mo><mo>∣</mo><mi>x</mi><mo stretchy="false">)</mo>')).toBe('π(⋅ ∣ x)');
    expect(formula('<mi>sin</mi><mo>\u2061</mo><mi>x</mi>')).toBe('sin x');
    expect(formula('<munder><mo>∑</mo><mrow><mi>e</mi><mo>∈</mo><mi>E</mi></mrow></munder><mi>x</mi>')).toBe('∑<sub>e∈E</sub> x');
    expect(formula('<munderover><mo>∑</mo><mrow><mi>i</mi><mo>=</mo><mn>1</mn></mrow><mi>n</mi></munderover><msub><mi>x</mi><mi>i</mi></msub>')).toBe('∑<sub>i=1</sub><sup>n</sup> x<sub>i</sub>');
    expect(formula('<mi>a</mi><mover><mo>=</mo><mtext>def</mtext></mover><mi>b</mi>')).toBe('a =<sup>def</sup> b');
  });

  it('accents, primes et degrés', () => {
    expect(formula('<mover accent="true"><mi>A</mi><mo>^</mo></mover>')).toBe('Â');
    expect(formula('<mover accent="true"><mi>x</mi><mo>ˉ</mo></mover>')).toBe('x\u0304');
    expect(formula('<mover><mrow><mi>A</mi><mi>B</mi></mrow><mo>→</mo></mover>')).toBe('AB<sup>→</sup>');
    expect(formula('<msup><mi>f</mi><mo>′</mo></msup><mo>(</mo><mi>x</mi><mo>)</mo>')).toBe('f′(x)');
    expect(formula('<msup><mn>90</mn><mo>∘</mo></msup>')).toBe('90°');
  });

  it('matrices, systèmes et équations alignées', () => {
    const cell = (x: string) => `<mtd><mi>${x}</mi></mtd>`;
    const table = `<mtable><mtr>${cell('a')}${cell('b')}</mtr><mtr>${cell('c')}${cell('d')}</mtr></mtable>`;
    expect(formula(`<mo>[</mo>${table}<mo>]</mo>`)).toBe('[a, b; c, d]');
    expect(formula(table)).toBe('a b; c d');
    expect(formula(table, ' display="block"')).toBe('a b<br>c d');
    expect(formula('<mo>(</mo><mfrac linethickness="0px"><mi>n</mi><mi>k</mi></mfrac><mo>)</mo>')).toBe('(n; k)');
  });

  it('jette le doublon LaTeX, mais le garde quand la formule n’a que lui', () => {
    const tex = '<annotation encoding="application/x-tex">\\beta = 0.2</annotation>';
    expect(formula(`<semantics><mrow><mi>β</mi></mrow>${tex}</semantics>`)).toBe('β');
    expect(formula(`<semantics>${tex}</semantics>`)).toBe('\\beta = 0.2');
    expect(formula('', ' alttext="\\beta"')).toBe('\\beta');
    // Hugging Face : l'annotation dépouillée de sa balise.
    expect(formula('<mrow><mi>β</mi><mo>=</mo><mn>0.2</mn></mrow>\\beta = 0.2')).toBe('β = 0.2');
    expect(formula('<mrow><mi>a</mi><mo>−</mo><mi>b</mi></mrow>a-b')).toBe('a − b');
    expect(formula('\\beta')).toBe('\\beta');
  });

  it('une balise jamais refermée ne mange pas la phrase', () => {
    expect(textOf(mathAsHtml(`<p>Soit <math ${NS}><mi>x</mi> et la suite de la phrase.</p><p>Après.</p>`)))
      .toBe('Soit x et la suite de la phrase.Après.');
  });

  it('une formule vide disparaît sans laisser de trace', () => {
    expect(mathAsHtml(`<p>a<math ${NS}><mrow></mrow></math>b</p>`)).toBe('<p>ab</p>');
  });

  it('MathML d’avant : mfenced, mmultiscripts, mspace, mphantom', () => {
    expect(formula('<mi>f</mi><mfenced><mi>x</mi><mi>y</mi></mfenced>')).toBe('f(x, y)');
    expect(formula('<mmultiscripts><mi>C</mi><none/><none/><mprescripts/><none/><mn>14</mn></mmultiscripts>')).toBe('<sup>14</sup>C');
    expect(formula('<mi>x</mi><mspace width="1em"></mspace><mtext>if</mtext><mphantom><mi>z</mi></mphantom>')).toBe('x if');
  });
});

describe('jamais deux fois la même formule', () => {
  const katex = (hidden = ' aria-hidden="true"') => `<span class="katex"><span class="katex-mathml"><math ${NS}><semantics><mrow><mi>β</mi><mo>=</mo><mn>0.2</mn></mrow><annotation encoding="application/x-tex">\\beta=0.2</annotation></semantics></math></span><span class="katex-html"${hidden}><span class="strut"></span><span>β</span><span>=</span><span>\u200b</span><span>0.2</span></span></span>`;

  it('KaTeX : le rendu visuel posé à côté part', () => {
    expect(textOf(mathAsHtml(`<p>Soit ${katex()} le pas.</p>`))).toBe('Soit β = 0.2 le pas.');
    // Sans `aria-hidden` ni classe, rien ne dit que c'est un rendu : les deux restent.
    expect(textOf(mathAsHtml(`<p>Soit ${katex('').replace(/ class="[^"]*"/g, '')} le pas.</p>`))).toBe('Soit β = 0.2β=\u200b0.2 le pas.');
  });

  it('MathJax : le rendu visuel est avant la formule', () => {
    const mj2 = `<span class="MathJax"><nobr aria-hidden="true"><span>x</span><span>2</span></nobr><span class="MJX_Assistive_MathML" role="presentation"><math ${NS}><msup><mi>x</mi><mn>2</mn></msup></math></span></span>`;
    expect(textOf(mathAsHtml(`<p>a ${mj2} b</p>`))).toBe('a x2 b');
    const mj3 = `<mjx-container><mjx-math aria-hidden="true"><mjx-c></mjx-c></mjx-math><mjx-assistive-mml><math ${NS}><mi>x</mi></math></mjx-assistive-mml></mjx-container>`;
    expect(textOf(sanitizeHtml(`<p>a ${mj3} b</p>`))).toBe('a x b');
  });

  /*
   * Le flux, tel que FreshRSS le livre (1.30.4) : `class` et `id` renommés,
   * `style` retiré, `<semantics>` et `<annotation>` retirés autour de leur
   * contenu (le LaTeX reste en texte nu), `aria-hidden` gardé. Le rendu visuel
   * est celui de KaTeX : le dénominateur est écrit avant le numérateur.
   */
  const seen = (parts: string) => parts.split(' ').map((c) => `<span data-sanitized-class="mord">${c}</span>`).join('');
  const fraction = '<mfrac><mi>a</mi><mrow><mi>b</mi><mo>+</mo><mi>c</mi></mrow></mfrac>';
  const samples: Array<[string, string, string, string]> = [
    ['a/(b + c)', fraction, '\\frac{a}{b+c}', 'b + c a \u200b'],
    ['√x', '<msqrt><mi>x</mi></msqrt>', '\\sqrt{x}', 'x \u200b'],
    ['∛(x + 1)', '<mroot><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow><mn>3</mn></mroot>', '\\sqrt[3]{x+1}', '3 x + 1 \u200b'],
    ['x̂', '<mover accent="true"><mi>x</mi><mo>^</mo></mover>', '\\hat{x}', 'x ^'],
    ['x̄ + ỹ', '<mover accent="true"><mi>x</mi><mo>ˉ</mo></mover><mo>+</mo><mover accent="true"><mi>y</mi><mo>~</mo></mover>', '\\bar{x}+\\tilde y', 'x ˉ + y ~'],
    ['a ≠ b', '<mi>a</mi><mo mathvariant="normal">≠</mo><mi>b</mi>', 'a\\neq b', 'a \ue020 = b'],
    ['lim<sub>x→0</sub> (sin x)/x', '<munder><mi>lim</mi><mrow><mi>x</mi><mo>→</mo><mn>0</mn></mrow></munder><mfrac><mrow><mi>sin</mi><mo>\u2061</mo><mi>x</mi></mrow><mi>x</mi></mfrac>', '\\lim_{x\\to 0}\\frac{\\sin x}{x}', 'lim x → 0 \u200b x s i n x \u200b'],
    ['1/(old)', '<mfrac><mn>1</mn><mrow><mo>(</mo><mtext>old</mtext><mo>)</mo></mrow></mfrac>', '\\frac{1}{(\\text{old})}', '( o ld ) 1 \u200b'],
    // Hugging Face : quatre jetons dans le MathML, un seul morceau dans le rendu.
    ['1/(GRPO)', '<mfrac><mn>1</mn><mrow><mo>(</mo><mi mathvariant="normal">G</mi><mi mathvariant="normal">R</mi><mi mathvariant="normal">P</mi><mi mathvariant="normal">O</mi><mo>)</mo></mrow></mfrac>', '\\frac{1}{(\\mathrm{GRPO})}', '( GRPO ) 1 \u200b'],
    ['f′(x)', '<msup><mi>f</mi><mo mathvariant="normal">′</mo></msup><mo>(</mo><mi>x</mi><mo>)</mo>', "f'(x)", 'f ′ ( x )'],
  ];

  it.each(samples)('dans le flux de FreshRSS, KaTeX et MathJax 2 : %s', (text, inner, tex, visual) => {
    const math = (note: string) => `<math><mrow>${inner}</mrow>${note}</math>`;
    for (const note of ['', tex]) {
      const katexFeed = `<span data-sanitized-class="katex"><span data-sanitized-class="katex-mathml">${math(note)}</span><span aria-hidden="true" data-sanitized-class="katex-html">${seen(visual)}</span></span>`;
      const mathjaxFeed = `<span data-sanitized-class="MathJax_Preview"></span><span data-sanitized-class="MathJax"><nobr aria-hidden="true">${seen(visual)}</nobr><span role="presentation" data-sanitized-class="MJX_Assistive_MathML">${math(note)}</span></span>`;
      for (const feed of [katexFeed, mathjaxFeed]) {
        expect(textOf(sanitizeArticleBody(`<p>Soit ${feed} ici.</p>`, 2).html)).toBe(`Soit ${textOf(text)} ici.`);
        expect(stripHtml(`<p>Soit ${feed} ici.</p>`)).toBe(`Soit ${text.replace(/<sub>(.*)<\/sub>/, '_($1)')} ici.`);
      }
    }
  });

  /** La formule et son voisin, seuls dans une enveloppe. */
  const beside = (inner: string, neighbour: string) => textOf(mathAsHtml(`<p><span><math><mrow>${inner}</mrow></math>${neighbour}</span></p>`));
  const AB = '<mi>A</mi><mi>B</mi>';

  it('dans le doute, le voisin caché reste : il dit plus, moins, ou autre chose que la formule', () => {
    const hidden = (parts: string) => `<span aria-hidden="true">${seen(parts)}</span>`;
    expect(beside(fraction, hidden('b + c a'))).toBe('a/(b + c)');
    expect(beside(fraction, hidden('b + c a (1)'))).toBe('a/(b + c)b+ca(1)');
    expect(beside(fraction, hidden('a'))).toBe('a/(b + c)a');
    expect(beside(fraction, hidden('📋'))).toBe('a/(b + c)📋');
    // Un autre signe, un autre ordre, un mot fait des mêmes lettres.
    expect(beside('<mi>a</mi><mo>+</mo><mi>b</mi>', hidden('a − b'))).toBe('a + ba−b');
    expect(beside(AB, hidden('B A'))).toBe('ABBA');
    expect(beside('<mfrac><mi>A</mi><mi>B</mi></mfrac>', hidden('BA'))).toBe('A/BBA');
    expect(beside('<mo>⇒</mo>', hidden('→'))).toBe('⇒→');
  });

  it('un voisin que le lecteur voit n’est jamais retiré', () => {
    expect(beside(AB, ' <em>BA</em>')).toBe('AB BA');
    expect(beside(AB, ' <em>AB</em>')).toBe('AB AB');
    expect(beside(AB, ' <a href="https://e.com">AB</a>')).toBe('AB AB');
    expect(beside('<mn>1</mn>', '<sup><a href="#fn1">1</a></sup>')).toBe('11');
    expect(beside('<mn>1</mn>', '<sup>1</sup>')).toBe('11');
    // Même caché : un lien ou un appel de note n'est pas un rendu de formule.
    expect(beside('<mn>1</mn>', '<sup aria-hidden="true">1</sup>')).toBe('11');
    expect(beside('<mn>1</mn>', '<span aria-hidden="true"><a href="#fn1">1</a></span>')).toBe('11');
  });

  it.each([
    ['∣x∣', '<mi mathvariant="normal">∣</mi><mi>x</mi><mi mathvariant="normal">∣</mi>', '|x|'],
    ['P(A∣B)', '<mi>P</mi><mo>(</mo><mi>A</mi><mi mathvariant="normal">∣</mi><mi>B</mi><mo>)</mo>', 'P(A|B)'],
    ['{1, 2}', '<mo>{</mo><mn>1</mn><mo>,</mo><mn>2</mn><mo>}</mo>', '\\{1,2\\}'],
    ['50%', '<mn>50</mn><mi mathvariant="normal">%</mi>', '50\\%'],
    ['2,000', '<mn>2</mn><mi mathvariant="normal">,</mi><mn>000</mn>', '2{,}000'],
    ['∥x∥', '<mi mathvariant="normal">∥</mi><mi>x</mi><mi mathvariant="normal">∥</mi>', '\\|x\\|'],
    ['y = x', '<mi>y</mi><mo>=</mo><mi>x</mi>', 'yxy=x'],
    ['si x', '<mtext>si </mtext><mi>x</mi>', '\\text{si }x'],
    ['(a, b; c, d)', '<mo>(</mo><mtable><mtr><mtd><mi>a</mi></mtd><mtd><mi>b</mi></mtd></mtr><mtr><mtd><mi>c</mi></mtd><mtd><mi>d</mi></mtd></mtr></mtable><mo>)</mo>', '\\begin{pmatrix}a&amp;b\\\\c&amp;d\\end{pmatrix}'],
  ])('le LaTeX que FreshRSS laisse à nu part : %s', (text, inner, tex) => {
    expect(formula(`<mrow>${inner}</mrow>${tex}`)).toBe(text);
  });

  it('ce que LaTeXML ajoute à côté du LaTeX part aussi (arXiv)', () => {
    const square = '<mrow><msup><mi>x</mi><mn>2</mn></msup></mrow>';
    for (const bare of ['superscript𝑥2x^{2}', '\n superscript 𝑥 2 \n x^{2} \n italic_x start_POSTSUPERSCRIPT 2 end_POSTSUPERSCRIPT']) {
      expect(formula(`${square}${bare}`)).toBe('x<sup>2</sup>');
    }
  });

  it('un texte nu qui n’est pas ce LaTeX reste', () => {
    expect(formula('<mrow><mi>x</mi></mrow> voir ma_variable')).toBe('x voir ma_variable');
    expect(formula(`<mrow>${AB}</mrow>BA`)).toBe('AB BA');
    expect(formula(`<mrow>${AB}</mrow>B`)).toBe('AB B');
    expect(formula(`<mrow><mi>x</mi></mrow> la variable ma_variable du programme`)).toBe('x la variable ma_variable du programme');
  });

  it('Wikipédia : l’image de la formule suffit ; en texte seul, la formule reste', () => {
    const wiki = `<span><span><math ${NS} alttext="{\\displaystyle E=mc^{2}}"><semantics><mrow><mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup></mrow><annotation encoding="application/x-tex">{\\displaystyle E=mc^{2}}</annotation></semantics></math></span><img src="https://wikimedia.org/api/rest_v1/media/math/render/svg/9f" aria-hidden="true" alt="{\\displaystyle E=mc^{2}}"></span>`;
    const out = mathAsHtml(`<p>Selon ${wiki}, tout.</p>`);
    expect(out).toContain('<img');
    expect(textOf(out)).toBe('Selon , tout.');
    expect(textOf(mathAsPlain(`<p>Selon ${wiki}, tout.</p>`))).toBe('Selon E = mc^2, tout.');
  });

  it('un voisin qui dit autre chose reste', () => {
    const icon = `<span>${BETA}<span aria-hidden="true">copier la formule</span></span>`;
    expect(textOf(mathAsHtml(`<p>${icon}</p>`))).toBe('β = 0.2copier la formule');
    const photo = `<span>${BETA}<img src="https://e.com/a.png" alt="La courbe"></span>`;
    const out = mathAsHtml(`<p>${photo}</p>`);
    expect(out).toContain('<img');
    expect(textOf(out)).toBe('β = 0.2');
    // Deux formules voisines et égales sont deux formules.
    expect(textOf(mathAsHtml(`<p><span>${BETA} ${BETA}</span></p>`))).toBe('β = 0.2 β = 0.2');
  });
});

describe('place et sens de lecture', () => {
  it('une formule en bloc passe à la ligne quand du texte la touche', () => {
    const block = BETA.replace('<math', '<math display="block"');
    expect(mathAsHtml(`<p>La perte ${block} où β est le pas.</p>`)).toMatch(/^<p>La perte <br><bdi [^>]*>β = 0\.2<\/bdi><br> où/);
    expect(mathAsHtml(`<p>Avant.</p><p><span>${block}</span></p>`)).not.toContain('<br>');
    expect(mathAsHtml(`<p>${block}${block}</p>`).match(/<br>/g)).toHaveLength(1);
  });

  it('en arabe, la formule garde son sens et l’article le sien', () => {
    const long = `<math ${NS}><mrow><mi>alpha</mi><mo>+</mo><mi>beta</mi><mo>=</mo><mi>gamma</mi></mrow></math>`;
    const { html, dir } = sanitizeArticleBody(`<p>قيمة ${long} هي</p><p>${long}</p>`, 2);
    expect(dir).toBe('rtl');
    expect(html).toContain('<bdi class="math-text" dir="ltr">alpha + beta = gamma</bdi>');
    // Un paragraphe fait d'une seule formule suit le sens de l'article.
    expect(html).toMatch(/<p dir="rtl"><bdi/);
    expect(mathAsHtml(`<p><math ${NS} dir="rtl"><mi>س</mi></math></p>`)).toContain('<bdi class="math-text" dir="rtl">س</bdi>');
  });
});

describe('partout où le corps est repris', () => {
  const html = `<p>Soit ${BETA} le pas de la descente.</p>`;
  const squared = `<p>On prend <math ${NS}><msup><mn>10</mn><mn>6</mn></msup><mo>+</mo><msub><mi>x</mi><mrow><mi>i</mi><mo>+</mo><mn>1</mn></mrow></msub></math> pas.</p>`;

  it('volet : flux et article complet', () => {
    const labels = { play: 'Lire', open: 'Ouvrir', lang: 'fr' };
    for (const input of [{ rssHtml: html }, { rssHtml: '', extractedHtml: html }]) {
      expect(textOf(buildArticleBody({ ...input, inlineVideos: true, videoLabels: labels }).html)).toBe('Soit β = 0.2 le pas de la descente.');
    }
  });

  it('recherche et aperçu de la liste', () => {
    expect(stripHtml(squared)).toBe('On prend 10^6 + x_(i+1) pas.');
    expect(articleHaystack({ title: 'T', content: html } as Article)).toContain('soit β = 0.2 le pas');
    expect(previewText(squared)).toBe('On prend 10^6 + x_(i+1) pas.');
  });

  it('résumé : un extrait déjà converti s’écrit aussi sans balise d’exposant', () => {
    expect(textOf(mathAsPlain(sanitizeExtracted(squared)))).toBe('On prend 10^6 + x_(i+1) pas.');
    // Un exposant hors formule ne change pas.
    expect(mathAsPlain(`<p>1<sup>er</sup> ${BETA}</p>`)).toBe('<p>1<sup>er</sup> β = 0.2</p>');
  });

  it('traduction : la phrase part entière, une formule seule ne part pas', () => {
    const { segments } = segmentArticle('T', displayedHtml(`${html}<p>${BETA}</p>`));
    expect(segments).toHaveLength(2);
    expect(textOf(segments[1])).toBe('Soit β = 0.2 le pas de la descente.');
  });
});

describe('entrée hostile', () => {
  it('rien d’autre que du texte et des balises connues ne sort d’une formule', () => {
    const hostile = [
      `<math ${NS}><mtext><img src=x onerror=alert(1)><b onclick=alert(1)>gras</b><script>alert(1)</script></mtext></math>`,
      `<math ${NS}><mi href="javascript:alert(1)">x</mi><annotation-xml encoding="text/html"><svg onload=alert(1)></svg></annotation-xml></math>`,
      `<math ${NS}><mi>&lt;img src=x onerror=alert(1)&gt;</mi></math>`,
      `<math ${NS}><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;"></table></mtext></math>`,
      `<math ${NS} alttext="&lt;img src=x onerror=alert(1)&gt;"></math>`,
      `<math ${NS} dir="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"><mi>x</mi></math>`,
    ];
    for (const html of hostile) {
      const body = new DOMParser().parseFromString(sanitizeArticleBody(`<p>a ${html} b</p>`, 2).html, 'text/html').body;
      for (const el of body.querySelectorAll('*')) {
        for (const attr of el.attributes) expect(attr.name).not.toMatch(/^on/);
        expect(el.localName).not.toMatch(/^(?:script|style|svg|math|iframe)$/);
      }
      for (const el of body.querySelectorAll('.math-text *')) expect(['sub', 'sup', 'br']).toContain(el.localName);
    }
  });

  it('une imbrication sans fin garde son texte, sans déborder', () => {
    const deep = `<math ${NS}>${'<msup><mrow>'.repeat(200)}<mi>x</mi>${'</mrow><mn>2</mn></msup>'.repeat(200)}</math>`;
    const out = mathAsHtml(`<p>a ${deep} b</p>`);
    expect(textOf(out)).toMatch(/^a x2+ b$/);
    expect(out.match(/<sup>/g)!.length).toBeLessThan(100);
  });
});

describe('coût (relecture du lot, E-1)', () => {
  /** Appels de `proto[name]` pendant `run`. */
  const calls = (proto: object, name: string, run: () => void) => {
    const spy = vi.spyOn(proto as Record<string, () => unknown>, name);
    try { run(); return spy.mock.calls.length; } finally { spy.mockRestore(); }
  };

  it('du texte libre entre les jetons : le double de formule coûte le double', () => {
    const trapped = (n: number) => `<p><math>${Array.from({ length: n }, (_, i) => `<mi>${String.fromCharCode(0x4e00 + i)}</mi>${i}q`).join('')}</math></p>`;
    const work = (n: number) => calls(Map.prototype, 'set', () => mathAsHtml(trapped(n)));
    expect(work(1000)).toBeLessThan(work(500) * 3);
  });

  it('beaucoup de formules à côté d’un gros bloc vide : le bloc n’est pas relu sans fin', () => {
    const page = (n: number) => `<div><span><span>${'<b></b>'.repeat(n)}</span>${`<span><math display="block"><mi>x</mi></math></span>`.repeat(n)}</span></div>`;
    const work = (n: number) => calls(TreeWalker.prototype, 'nextNode', () => mathAsHtml(page(n)));
    const limit = work(1500);
    expect(work(3000)).toBeLessThan(limit * 3);
    expect(textOf(mathAsHtml(page(300)))).toBe('x'.repeat(300));
  });

  it('un blanc géant à côté de beaucoup de formules n’est pas relu pour chacune', () => {
    const blank = ' '.repeat(3900);
    const shapes = [
      (n: number) => `<div><span>${' '.repeat(n * 100)}${'<span><math display="block"><mi>x</mi></math></span>'.repeat(n)}</span></div>`,
      (n: number) => `<div><span>${`${blank}<b></b>`.repeat(4)}${'<span><math display="block"><mi>x</mi></math></span>'.repeat(n)}</span></div>`,
      (n: number) => `<div><span><b>${' '.repeat(n * 100)}</b>${'<span><math display="block"><mi>x</mi></math></span>'.repeat(n)}</span></div>`,
    ];
    /** Caractères donnés aux expressions régulières. */
    const read = (html: string) => {
      const exec = RegExp.prototype.exec;
      let total = 0;
      const spy = vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (this: RegExp, text: string) {
        total += String(text).length;
        return exec.call(this, text);
      });
      try { mathAsHtml(html); return total; } finally { spy.mockRestore(); }
    };
    for (const shape of shapes) {
      const html = shape(800);
      expect(read(html)).toBeLessThan(html.length * 40);
    }
  });

  it('beaucoup de petites formules : en texte seul, remplacées de la fin vers le début', () => {
    // Dans Chromium, remplacer 40 000 balises par du texte prend 2,8 s dans l'autre sens, 6 ms dans celui-ci.
    const order: string[] = [];
    const replaceWith = Element.prototype.replaceWith;
    const spy = vi.spyOn(Element.prototype, 'replaceWith').mockImplementation(function (this: Element, ...nodes) {
      if (this.localName === 'bdi') order.push(this.textContent ?? '');
      replaceWith.apply(this, nodes);
    });
    try {
      expect(mathAsPlain(`<p>${['a', 'b', 'c'].map((x) => `<math><mi>${x}</mi></math>`).join(' ')}</p>`)).toBe('<p>a b c</p>');
    } finally { spy.mockRestore(); }
    expect(order).toEqual(['c', 'b', 'a']);
    const nested = '<bdi class="math-text">a<sup>b<bdi class="math-text">c<sub>d</sub></bdi></sup></bdi>';
    expect(mathAsPlain(`<p>${nested} e</p>`)).toBe('<p>a^(bc_d) e</p>');
  });

  it('l’indentation ne compte pas dans la borne', () => {
    const cell = '\n            <mtd>\n            <msub>\n            <mi>a</mi>\n            <mn>12</mn></msub></mtd>';
    const matrix = `<mo>[</mo><mtable>${`<mtr>${cell.repeat(20)}</mtr>`.repeat(20)}</mtable><mo>]</mo>`;
    expect(formula(matrix)).toMatch(/^\[a<sub>12<\/sub>, a<sub>12<\/sub>, .*; a<sub>12<\/sub>, .*\]$/);
  });

  it('dans un long article, aucune des formules n’est doublée', () => {
    const one = `<span><span><math><mfrac><mi>a</mi><mi>b</mi></mfrac></math></span><span aria-hidden="true">${'<span></span>'.repeat(30)}<span>b</span><span>a</span></span></span>`;
    expect(textOf(mathAsHtml(`<p>${one.repeat(1000)}</p>`))).toBe('a/b'.repeat(1000));
  });

  it('au-delà de la borne, une formule est écrite en texte simple, en entier', () => {
    const n = 15_000;
    const huge = `<p>Avant <math>${'<msup><mi>x</mi><mn>2</mn></msup> mot '.repeat(n)}</math> après.</p>`;
    const out = textOf(mathAsHtml(huge))!;
    expect(out.match(/x2/g)).toHaveLength(n);
    expect(out.match(/mot/g)).toHaveLength(n);
    expect(out).toMatch(/^Avant x2 mot .* après\.$/);
  });

  it('un délimiteur plein de blancs est resserré', () => {
    const blanks = `${' '.repeat(3000)}x`;
    expect(formula(`<mfenced open="${blanks}" close="${blanks}"><mi>a</mi></mfenced>`)).toBe('xax');
  });

  it('exposants imbriqués d’un corps déjà converti : le texte reste entier', () => {
    const nested = `<bdi class="math-text" dir="ltr">a${'<sup>b'.repeat(300)}${'</sup>'.repeat(300)}</bdi>`;
    const out = textOf(mathAsPlain(`<p>${nested}</p>`))!;
    expect(out.match(/b/g)).toHaveLength(300);
    expect(out.startsWith('a^(b^(b^(')).toBe(true);
  });
});
