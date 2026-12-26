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
