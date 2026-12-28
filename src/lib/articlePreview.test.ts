// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { expectLinearCpu } from '../../server/test/workMeasures';
import { previewText, PREVIEW_LENGTH } from './articlePreview';

describe('previewText', () => {
  it('retire les balises et décode les entités (M-14)', () => {
    expect(previewText('<p>Health &amp; Bioscience, AT&amp;T&#8217;s</p>')).toBe('Health & Bioscience, AT&T’s');
  });

  it('une balise échappée reste du texte : le décodage vient après le retrait', () => {
    expect(previewText('Vec&lt;String&gt;')).toBe('Vec<String>');
  });

  it('coupe au nombre de caractères décodés, pas à celui du HTML', () => {
    expect(previewText('&eacute;'.repeat(PREVIEW_LENGTH + 10))).toBe('é'.repeat(PREVIEW_LENGTH));
  });

  it('un très long corps ne laisse pas d’entité coupée dans l’aperçu', () => {
    const out = previewText(`<p>${'mot '.repeat(2000)}&amp; fin</p>`);
    expect(out).toHaveLength(PREVIEW_LENGTH);
    expect(out).not.toContain('&');
  });

  // 20 aperçus réels sur 399 : « please subscribe.Subscribe nowHow mat… ».
  it('deux blocs ne collent plus leurs mots', () => {
    expect(previewText('<p>please subscribe.</p><p class="button"><a href="https://e.org"><span>Subscribe now</span></a></p><h2>How</h2>mat')).toBe('please subscribe. Subscribe now How mat');
    expect(previewText('Un<br>deux<BR/>trois<ul><li>quatre</li><li>cinq</li></ul>')).toBe('Un deux trois quatre cinq');
    expect(previewText('<table><tr><th>Prix</th><td>199 €</td></tr></table><blockquote>Fin</blockquote>')).toBe('Prix 199 € Fin');
  });

  it('une balise au milieu d’un mot ou devant un point ne laisse pas d’espace', () => {
    expect(previewText('Un <b>mot</b>, et <em>fin</em>. H<sub>2</sub>O, le <a href="https://e.org">lien</a>.')).toBe('Un mot, et fin. H2O, le lien.');
    // Des noms qui commencent comme celui d'un bloc : ni `p`, ni `li`, ni `br`.
    expect(previewText('a<picture></picture>b<link>c<bdi>d</bdi>e<header-x>f</header-x>')).toBe('abcdef');
  });

  it('blancs réduits, sans espace au bord ; l’espace insécable reste', () => {
    expect(previewText('\n<div>\n\t<p> Un </p>\n\n<p>deux&nbsp;!</p></div>\n')).toBe('Un deux\u00a0!');
    expect(previewText('<p></p><br>')).toBe('');
    expect(previewText('<center>Un</center><form>deux</form><table><caption>trois</caption>')).toBe('Un deux trois');
  });

  it('une suite de blocs vides ne vide pas l’aperçu du texte qui suit', () => {
    expect(previewText(`${'<div>\n    </div>'.repeat(2000)}<p>Texte</p>`)).toBe('Texte');
  });

  it.each([
    ['chevrons ouvrants', (n: number) => '<'.repeat(n)],
    ['balise jamais fermée', (n: number) => `<p ${'a '.repeat(n / 2)}`],
    ['blancs', (n: number) => ' '.repeat(n)],
    ['légendes jamais fermées', (n: number) => '<figcaption>a'.repeat(n / 13)],
    ['légendes vides', (n: number) => '<figcaption></figcaption>'.repeat(n / 25)],
    ['balise au nom sans fin', (n: number) => `<figcaption><${'a'.repeat(n)}`],
    ['classe jamais fermée', (n: number) => `<p ${'class="'.repeat(n / 7)}><i class="photo-caption">`],
  ])('un résumé piégé se lit en temps linéaire : %s', (_name, make) => {
    expectLinearCpu(previewText, make, 400_000);
  });

  it('un « < » de texte et des blocs échappés restent du texte', () => {
    expect(previewText('a &lt;p&gt; b')).toBe('a <p> b');
    expect(previewText('<p>1 < 2</p><p>fin</p>')).toBe('1 < 2 fin');
  });

  it('en arabe aussi', () => {
    expect(previewText('<p>قال الوزير.</p><p>وانتهى</p>')).toBe('قال الوزير. وانتهى');
  });

  it('vide sans résumé', () => {
    expect(previewText(undefined)).toBe('');
    expect(previewText('')).toBe('');
  });
});

describe('previewText — légendes des photos', () => {
  const BODY = 'Il est un peu plus de sept heures quand les premiers curieux arrivent. Le jour se lève à peine.';

  it.each([
    ['figure', `<figure><img src="a.jpg"><figcaption>Photo : Marie Dupont</figcaption></figure><p>${BODY}</p>`],
    ['bloc WordPress', `<figure class="wp-block-image"><img src="a.jpg"><figcaption class="wp-element-caption">Une <em>vue</em> du lac</figcaption></figure><p>${BODY}</p>`],
    ['ancien WordPress', `<div class="wp-caption aligncenter"><img src="a.jpg"><p class="wp-caption-text">Photo : Marie Dupont</p></div><p>${BODY}</p>`],
    ['classe renommée par FreshRSS', `<div><img src="a.jpg"><p data-sanitized-class="wp-caption-text">Photo : Marie Dupont</p></div><p>${BODY}</p>`],
    ['Blogger', `<table class="tr-caption-container"><tbody><tr><td><img src="a.jpg"></td></tr><tr><td class="tr-caption" style="text-align: center;">Photo : Marie Dupont</td></tr></tbody></table>${BODY}`],
    ['Wikipédia', `<div class="thumb"><div class="thumbinner"><img src="a.jpg"><div class="thumbcaption"><div class="magnify"><a></a></div>Le lac</div></div></div><p>${BODY}</p>`],
    ['SPIP', `<dl class="spip_document_1 spip_documents"><dt><img src="a.jpg"></dt><dt class="crayon spip_doc_titre"><strong>Le lac</strong></dt><dd class="spip_doc_descriptif">En hiver</dd></dl><p>${BODY}</p>`],
    ['légende non fermée avant la fin de la figure', `<figure><img src="a.jpg"><figcaption>Photo : Marie Dupont</figure><p>${BODY}</p>`],
    ['paragraphe de légende non fermé', `<div><img src="a.jpg"><p class=wp-caption-text>Photo : Marie Dupont<p>${BODY}</p></div>`],
    ['plusieurs photos', `<figure><img><figcaption>Un</figcaption></figure><figure><img><FIGCAPTION>Deux</FIGCAPTION></figure><p>${BODY}</p>`],
  ])('la légende n’est plus dans l’aperçu : %s', (_name, html) => {
    expect(previewText(html)).toBe(BODY);
  });

  it('une légende entre deux paragraphes part sans coller leurs mots', () => {
    expect(previewText(`<p>${BODY}</p><figure><img><figcaption>Photo</figcaption></figure><p>Suite</p>`)).toBe(`${BODY} Suite`);
    expect(previewText(`${BODY}<figcaption>Photo</figcaption>Suite`)).toBe(`${BODY} Suite`);
  });

  it('une entrée qui n’est qu’une photo ou un dessin garde sa légende', () => {
    expect(previewText('<figure><img src="a.png"><figcaption>Le chat a encore gagné.</figcaption></figure>')).toBe('Le chat a encore gagné.');
    expect(previewText('<figure><img><figcaption>Le chat a encore gagné.</figcaption></figure><p>&nbsp;</p>')).toContain('Le chat a encore gagné.');
  });

  it('un pied de page plus court que la légende ne prend pas sa place', () => {
    const photo = '<figure><img><figcaption>Coucher de soleil sur le lac, vu du ponton nord un soir de décembre.</figcaption></figure>';
    expect(previewText(`${photo}<p>Lire la suite</p>`)).toBe('Coucher de soleil sur le lac, vu du ponton nord un soir de décembre. Lire la suite');
  });

  it('un chapeau court passe devant un crédit plus court que lui', () => {
    expect(previewText('<figure><img><figcaption>Photo : AFP</figcaption></figure><p>Le lac déborde encore.</p>')).toBe('Le lac déborde encore.');
  });

  it('dans le doute, le texte reste : légende jamais fermée, classe voisine, titre de tableau', () => {
    expect(previewText(`<figcaption>Photo<p>${BODY}</p>`)).toBe(`Photo ${BODY}`);
    expect(previewText(`<div class="post has-caption captioned">${BODY}</div>`)).toBe(BODY);
    expect(previewText(`<img class="photo-caption"><p>${BODY}</p>`)).toBe(BODY);
    expect(previewText(`<table><caption>Les prix</caption><tr><td>${BODY}</td></tr></table>`)).toBe(`Les prix ${BODY}`);
  });
});
