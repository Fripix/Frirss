// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { expectLinearCpu } from '../../server/test/workMeasures';
import { previewText, PREVIEW_LENGTH } from './articlePreview';

describe('previewText', () => {
  // L'aperçu d'une vidéo YouTube commençait par « 💾 » : le lien de
  // téléchargement que FreshRSS ajoute à chaque pièce jointe.
  it('le lien 💾 d’une pièce jointe n’est pas du texte, celui de l’article reste', () => {
    const attached = (type: string, before = '') => `<figure class="enclosure"><p class="enclosure-content">${before}<a download="" href="https://example.com/f" data-type="${type}" title="enclosure">💾</a></p><figcaption>La description entière.</figcaption></figure>`;
    expect(previewText(`<p><img src="v.jpg"></p>${attached('application/x-shockwave-flash')}`)).toBe('La description entière.');
    expect(previewText(`<p>Un épisode.</p>${attached('audio/mpeg', '<audio controls src="e.mp3"></audio> ')}`)).toBe('Un épisode.');
    expect(previewText('<figure class="enclosure"><p class="enclosure-content"><a download="" href="https://example.com/f">💾</a></p></figure>')).toBe('');
    expect(previewText('<p>Sauvegardez 💾 souvent, <a href="/f.zip" download>💾 télécharger</a> ou <a href="/a">💾</a>.</p>')).toBe('Sauvegardez 💾 souvent, 💾 télécharger ou 💾.');
  });

  it('un texte piégé de liens ouverts reste lu en temps linéaire', () => {
    expectLinearCpu(previewText, (size) => '<a download '.repeat(size / 12), 400_000);
    expectLinearCpu(previewText, (size) => `<a download>${' '.repeat(size)}`, 400_000);
  });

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
    ['légende et liens « Lire la suite »', (n: number) => `<figcaption>a</figcaption>${'<p>Lire la suite</p>'.repeat(n / 20)}`],
    ['légende et pied jamais fini', (n: number) => `<figcaption>a</figcaption><p>${'The post a '.repeat(n / 11)}`],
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

  const LONG = 'Une longue légende qui dit tout de la photo : le lac gelé, un soir de décembre, vu du ponton nord.';
  const photo = (caption: string) => `<figure><img src="a.jpg"><figcaption>${caption}</figcaption></figure>`;

  // Le pied automatique de WordPress, souvent plus long que 80 caractères,
  // prenait la place de la seule phrase utile.
  it.each([
    ['anglais', 'The post <a href="/a">Sunset over the lake in winter, a series</a> appeared first on <a href="/">Paysages et Territoires</a>.'],
    ['français', 'L&#8217;article <a href="/a">Coucher de soleil sur le lac, une série</a> est apparu en premier sur <a href="/">Paysages</a>.'],
    ['allemand', 'Der Beitrag <a href="/a">Sonnenuntergang</a> erschien zuerst auf <a href="/">Seen</a>.'],
    ['lire la suite', 'Lire la suite'],
    ['rien de visible', '&nbsp;</p><p>&nbsp;'.repeat(16)],
  ])('photo à longue légende et pied automatique : la légende reste (%s)', (_name, footer) => {
    expect(previewText(`${photo(LONG)}<p>${footer}</p>`).startsWith(LONG)).toBe(true);
  });

  it('plusieurs photos et un pied automatique : les légendes restent', () => {
    const footer = '<p>The post <a href="/a">Winter</a> appeared first on <a href="/">Lakes</a>.</p>';
    expect(previewText(`${photo('Le ponton nord.')}${photo('Le port gelé.')}${footer}`)).toBe('Le ponton nord. Le port gelé. The post Winter appeared first on Lakes.');
  });

  it('une seule phrase, même courte, est l’article : elle passe devant la légende', () => {
    expect(previewText(`${photo('Photo : AFP')}<p>Le lac déborde encore.</p>`)).toBe('Le lac déborde encore.');
    expect(previewText(`${photo(LONG)}<p>Le lac déborde encore.</p>`)).toBe('Le lac déborde encore.');
    expect(previewText(`${photo(LONG)}<p>Le lac déborde.</p><p>The post Lac appeared first on Lakes.</p>`)).toBe('Le lac déborde. The post Lac appeared first on Lakes.');
    expect(previewText(`${photo(LONG)}<p>Le <a href="/l">lac</a> déborde.</p>`)).toBe('Le lac déborde.');
  });

  it('dans le doute, le texte reste : légende jamais fermée, classe voisine, titre de tableau', () => {
    expect(previewText(`<figcaption>Photo<p>${BODY}</p>`)).toBe(`Photo ${BODY}`);
    expect(previewText(`<div class="post has-caption captioned">${BODY}</div>`)).toBe(BODY);
    expect(previewText(`<img class="photo-caption"><p>${BODY}</p>`)).toBe(BODY);
    expect(previewText(`<table><caption>Les prix</caption><tr><td>${BODY}</td></tr></table>`)).toBe(`Les prix ${BODY}`);
  });
});
