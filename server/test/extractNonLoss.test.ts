import { describe, it, expect, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { extractArticle, extractWithoutGuard, guardForTests, resolveLazyImages, withoutRepeatsForTests } from '../extract.js';
import { repeatLedePageHtml, repeatLightboxPageHtml } from '../../src/test/repeatPageFixtures.js';
import { headerPageHtml, heroPageHtml, ledePageHtml, shortLandingPageHtml, TOC_ONLY_HEADING, tocPageHtml } from '../../src/test/guardPageFixtures.js';
import { defineContainerGuardCases } from '../../src/test/containerGuardCases.js';
import { defineMediaCases } from '../../src/test/mediaGuardCases.js';
import { defineImageAddressCases } from '../../src/test/imageAddressCases.js';
import { defineFidelityCases } from '../../src/test/fidelityCases.js';
import { defineRecoveredTextCases } from '../../src/test/recoveredTextCases.js';

// ── Garde de non-perte (REG-220 à REG-222, cycle 1.9.0) ──────────────
// Le nettoyage et la réunion du corps réparti changeaient le bloc que choisit
// Readability : le chapeau, l'image ou la légende d'en-tête, frères du corps,
// sortaient. La garde compare le résultat à la page lue intacte (le témoin) et
// remet, dans le conteneur de l'article, ce qui précède le corps — ou le suit,
// quand le résultat est sous le seuil.

const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
const textOf = (html: string) => norm(parseHTML(`<html><body>${html}</body></html>`).document.body.textContent);
const pick = (html: string, selector: string, n = 0) => parseHTML(html).document.querySelectorAll(selector)[n] as Element | undefined;
const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

describe('extractArticle — garde de non-perte : pages réelles (REG-220, REG-221)', () => {
  it('garde le chapeau et l’image d’en-tête que le nettoyage laissait hors du choix de Readability (structure The Verge)', () => {
    const html = ledePageHtml();
    const dek = norm(pick(html, 'div.duet--article--lede p.duet--article--dangerously-set-cms-markup')?.textContent);
    const hero = pick(html, 'div.duet--article--lede img')!.getAttribute('src')!;
    expect(dek.length).toBeGreaterThan(50);
    const out = extractArticle('https://example.com/verge', html)!;
    const text = textOf(out.content);
    expect(text).toContain(dek);
    expect(occurrences(text, dek)).toBe(1);
    expect(out.content).toContain(`https://example.com${hero}`);
    // Le chapeau ouvre l'article, avant le corps.
    const body = norm(pick(html, 'div.duet--article--article-body-component p')?.textContent);
    expect(text.indexOf(dek)).toBeLessThan(text.indexOf(body));
    // REG-140 tient : ni la lettre d'information ni le bloc « Related ».
    for (const form of Array.from(parseHTML(html).document.querySelectorAll('form')) as Element[]) {
      expect(text).not.toContain(norm(form.textContent).slice(0, 60));
    }
    expect(text).not.toContain(norm(pick(html, 'div.duet--article--related')?.textContent).slice(0, 60));
  });

  it('garde le chapeau et l’image d’en-tête d’un corps réuni (structure du blog de Google)', () => {
    const html = heroPageHtml();
    const abstract = norm(pick(html, 'p.uni-article-hero__abstract')?.textContent);
    const hero = pick(html, 'img.uni-article-hero__image')!.getAttribute('src')!;
    const out = extractArticle('https://example.com/google', html)!;
    const text = textOf(out.content);
    expect(text).toContain(abstract);
    // Ni le nom ni la fonction de l'auteur (RG-04 : la fonction revenait seule).
    expect(text).not.toContain(norm(pick(html, '.uni-article-hero__author-name')?.textContent));
    expect(text).not.toContain(norm(pick(html, '.uni-article-hero__author-title')?.textContent));
    expect(out.content).toContain(`https://example.com${hero}`);
    // Tout le corps réparti reste, après l'en-tête.
    const blocks = (Array.from(parseHTML(html).document.querySelectorAll('div.rich-text p')) as Element[]).map((p) => norm(p.textContent)).filter((t) => t.length > 40);
    expect(blocks.length).toBeGreaterThan(5);
    for (const block of blocks) expect(text).toContain(block);
    expect(text.indexOf(abstract)).toBeLessThan(text.indexOf(blocks[0]));
  });

  it('garde le chapeau et la légende d’en-tête d’un corps réuni, sans la notice de l’auteur ni le compteur de commentaires (structure Ars Technica)', () => {
    const html = headerPageHtml();
    const dek = norm(pick(html, 'article > header p.text-gray-550')?.textContent);
    const caption = norm(pick(html, 'div.caption-content', 1)?.textContent);
    const out = extractArticle('https://example.com/ars', html)!;
    const text = textOf(out.content);
    expect(text).toContain(dek);
    expect(text).toContain(caption);
    // REG-175 tient : ni notice ni compteur.
    expect(text).not.toContain(norm(pick(html, '.author-mini-bio')?.textContent).slice(-60));
    expect(text).not.toContain(norm(pick(html, 'a.view-comments', 1)?.textContent));
    // Tout le corps réparti reste.
    for (const block of Array.from(parseHTML(html).document.querySelectorAll('div.post-content p')) as Element[]) {
      const t = norm(block.textContent);
      if (t.length > 40) expect(text).toContain(t);
    }
  });

  it('rend, sous le seuil, ce que le conteneur de la page porte aussi après le résultat (page courte)', () => {
    const html = shortLandingPageHtml();
    const { document } = parseHTML(html);
    const intro = norm(pick(html, 'div.header p')?.textContent);
    const question = norm(pick(html, 'main > h2')?.textContent);
    // Chaque palier, ses intitulés courts compris (RG-01 : seuls les blocs à
    // phrase suivie revenaient, « 2 GB » et ses deux lignes manquaient).
    const tiers = (Array.from(document.querySelectorAll('div.donate h2, div.donate li')) as Element[]).map((el) => norm(el.textContent));
    expect(tiers).toHaveLength(9);
    const out = extractArticle('https://example.com/', html)!;
    const text = textOf(out.content);
    expect(text).toContain(intro);
    expect(text).toContain(question);
    let from = text.indexOf(question);
    for (const tier of tiers) {
      const at = text.indexOf(tier, from);
      expect(at, tier).toBeGreaterThan(from);
      from = at;
    }
    // Dans l'ordre de la page, et sans le pied.
    expect(text.indexOf(intro)).toBeLessThan(text.indexOf(question));
    expect(text).not.toContain(norm(pick(html, 'footer')?.textContent).slice(0, 20));
  });
});

describe('stripBoilerplate — sommaire de l’article (REG-222)', () => {
  it('garde le sommaire, seul endroit où se lit un intertitre dont l’id porte « header »', () => {
    const out = extractArticle('https://example.com/billet', tocPageHtml())!;
    expect(textOf(out.content)).toContain(TOC_ONLY_HEADING);
  });

  it('retire toujours un menu de site, un « Aller au contenu » et une navigation vers des repères qui ne sont pas des titres', () => {
    const para = '<p>Un paragraphe d’article inventé, assez long pour que Readability le retienne comme le corps de la page entière.</p>';
    const page = `<!doctype html><html><body><main><article>
      <nav class="menu"><a href="/">Accueil</a> <a href="/blog/">Blog</a></nav>
      <nav class="skip"><a href="#corps">Aller au contenu inventé de la page</a></nav>
      <nav class="ancres"><a href="#corps">Vers le corps de la page inventée</a> <a href="#haut">Vers le haut de la page inventée</a></nav>
      <div id="haut"></div><div id="corps">${para.repeat(4)}</div></article></main></body></html>`;
    const text = textOf(extractArticle('https://example.com/menu', page)!.content);
    expect(text).not.toContain('Accueil');
    expect(text).not.toContain('Aller au contenu');
    expect(text).not.toContain('Vers le haut');
  });
});

// La garde de non-perte « la page vérifie Readability » (REG-229 à REG-233) :
// les cas partagés avec le repli du navigateur (`src/test/containerGuardCases.ts`).
defineContainerGuardCases({
  prefix: '',
  extractArticle,
  extractWithoutGuard,
  guardForTests,
  parse: (html) => parseHTML(html).document as unknown as Document,
});

// Les médias de l'article (REG-239 à REG-243) : cas partagés avec le repli
// du navigateur (`src/test/mediaGuardCases.ts`).
defineMediaCases({
  prefix: '',
  extractArticle,
  guardForTests,
  resolveLazyImages,
  parse: (html) => parseHTML(html).document as unknown as Document,
});

// Les adresses des images, quelle que soit la casse de leurs attributs
// (REG-343) : cas partagés avec le repli du navigateur.
defineImageAddressCases({
  prefix: '',
  extractArticle,
  guardForTests,
  parse: (html) => parseHTML(html).document as unknown as Document,
});

// ── Doublons de l'article complet (REG-225, REG-226) ─────────────────
// Une page porte parfois deux exemplaires d'un même bloc, dont sa feuille de
// style ne montre qu'un : le chapeau et la photo d'en-tête de The Verge, une
// fois par mise en page ; la légende d'Ars Technica, dans la visionneuse puis
// dans le `<figcaption>`. Le HTML ne dit pas lequel est masqué (classes
// hachées, feuille externe) : deux exemplaires qui se suivent, sans rien de
// lisible entre eux, n'en font qu'un.

describe('extractArticle — doublons : pages réelles (REG-225, REG-226)', () => {
  it('rend une fois le chapeau et la photo d’en-tête que la page porte pour deux mises en page (structure The Verge)', () => {
    const html = repeatLedePageHtml();
    const dek = norm(pick(html, 'div.duet--ledes--standard-lede p.duet--article--dangerously-set-cms-markup')?.textContent);
    expect(dek.length).toBeGreaterThan(50);
    expect(occurrences(textOf(html), dek)).toBe(2);
    const out = extractArticle('https://example.com/verge', html)!;
    expect(occurrences(textOf(out.content), dek)).toBe(1);
    const heroes = (Array.from(parseHTML(out.content).document.querySelectorAll('img')) as Element[]).filter((img) => /\/img\/2\.jpg/.test(img.getAttribute('src') || ''));
    expect(heroes).toHaveLength(1);
  });

  it('rend une fois la légende que la visionneuse double, et garde le `<figcaption>` (structure Ars Technica)', () => {
    const html = repeatLightboxPageHtml();
    const out = extractArticle('https://example.com/ars', html)!;
    const doc = parseHTML(out.content).document;
    const captions = Array.from(doc.querySelectorAll('figcaption')) as Element[];
    expect(captions.length).toBe(2);
    for (const caption of captions) {
      const line = norm(caption.textContent).slice(0, 80);
      expect(line.length).toBeGreaterThan(40);
      expect(occurrences(textOf(out.content), line)).toBe(1);
    }
    expect(doc.querySelectorAll('div.pswp-caption-content').length).toBe(0);
    // Les deux figures, et l'image d'en-tête, rangée dans un lien
    // d'agrandissement : elle revient depuis REG-244 (une seule fois).
    const srcs = Array.from(doc.querySelectorAll('img')).map((img) => (img as Element).getAttribute('src'));
    expect(srcs).toEqual(['https://example.com/img/2.jpg', 'https://example.com/img/6.jpg', 'https://example.com/img/7.jpg']);
  });
});

describe('doublons — formes qui pourraient casser (REG-225, REG-226)', () => {
  const s = (word: string) => `${word} : une phrase inventée assez longue pour compter comme une phrase suivie.`;
  const p = (word: string) => `<p>${s(word)}</p>`;
  const dedupe = (inner: string) => withoutRepeatsForTests(`<div id="readability-page-1" class="page">${inner}</div>`);

  it('deux exemplaires qui se suivent n’en font qu’un ; le premier reste', () => {
    const out = dedupe(`<div><p class="un">${s('Chapeau')}</p></div><div><div><p class="deux">${s('Chapeau')}</p><p>Par Camille</p></div></div>${p('Corps')}`);
    expect(occurrences(textOf(out), s('Chapeau'))).toBe(1);
    expect(out).toContain('class="un"');
    expect(textOf(out)).toContain('Par Camille');
    expect(textOf(out)).toContain(s('Corps'));
  });

  it('une même phrase dans une liste puis dans un tableau reste deux fois (avis du CERT-FR)', () => {
    const line = 'Bulletin de sécurité Exemple 123 du 02 novembre 2026';
    const out = dedupe(`<table><tr><th>Source(s)</th><td>${line}</td></tr></table><ul><li><p>${line}</p></li></ul>`);
    expect(occurrences(textOf(out), line)).toBe(2);
    const listThenTable = dedupe(`<ul><li>${line}</li></ul><table><tr><td>${line}</td></tr></table>`);
    expect(occurrences(textOf(listThenTable), line)).toBe(2);
  });

  it('une citation reprise plus loin, après d’autre texte, reste (exergue)', () => {
    const out = dedupe(`${p('Citation')}${p('Corps un')}<blockquote>${s('Citation')}</blockquote>${p('Corps deux')}`);
    expect(occurrences(textOf(out), s('Citation'))).toBe(2);
  });

  it('deux paragraphes voisins qui ne sont pas identiques restent tous deux', () => {
    const out = dedupe(`${p('Début')}<p>${s('Début')} Et une suite qui le prolonge.</p>`);
    expect(occurrences(textOf(out), s('Début'))).toBe(2);
  });

  it('du code répété reste tel quel', () => {
    const code = 'const valeur = calculer(une, deux, trois); // assez long';
    const out = dedupe(`<pre><code>${code}</code></pre><pre><code>${code}</code></pre>`);
    expect(occurrences(textOf(out), code)).toBe(2);
  });

  it('la légende de la visionneuse sort, le `<figcaption>` et l’image restent', () => {
    const out = dedupe(`<figure><div class="lightbox"><a href="/a.jpg"><img src="https://example.com/a.jpg"></a><div class="cap">${s('Légende')}<div>Crédit : Exemple</div></div></div><figcaption><div>${s('Légende')} <span>Crédit : Exemple</span></div></figcaption></figure>`);
    expect(occurrences(textOf(out), s('Légende'))).toBe(1);
    expect(out).toContain('<figcaption>');
    expect(out).toContain('https://example.com/a.jpg');
    expect(out).not.toContain('class="cap"');
  });

  it('un bloc qui porte une image n’est jamais retiré pour son texte, ni avant ni après son double', () => {
    const before = dedupe(`<div><img src="https://example.com/a.jpg">${s('Légende')}</div><p>${s('Légende')}</p>`);
    expect(before).toContain('https://example.com/a.jpg');
    const after = dedupe(`<p>${s('Légende')}</p><div><img src="https://example.com/a.jpg">${s('Légende')}</div>`);
    expect(after).toContain('https://example.com/a.jpg');
    expect(occurrences(textOf(after), s('Légende'))).toBe(2);
  });

  it('deux images de même adresse mais de textes de remplacement différents restent deux', () => {
    const out = dedupe(`<img src="https://example.com/x.jpg" alt="Première vue"><img src="https://example.com/x.jpg" alt="Seconde vue">`);
    expect(out.match(/<img/g)).toHaveLength(2);
  });

  it('une légende courte en visionneuse que le `<figcaption>` ne reprend qu’en partie reste', () => {
    const out = dedupe(`<figure><div><img src="https://example.com/a.jpg"><div>${s('Légende de la visionneuse')}</div></div><figcaption>${s('Autre légende')}</figcaption></figure>`);
    expect(textOf(out)).toContain(s('Légende de la visionneuse'));
    const outside = dedupe(`<p>${s('Paragraphe')}</p><figure><img src="https://example.com/a.jpg"><figcaption>${s('Paragraphe')} Crédit : Exemple</figcaption></figure>`);
    expect(occurrences(textOf(outside), s('Paragraphe'))).toBe(2);
  });

  it('la même photo en deux largeurs côte à côte n’en fait qu’une', () => {
    const out = dedupe(`<div><div><img src="https://example.com/une.jpg?w=1080&amp;crop=a"></div><div><img src="https://example.com/une.jpg?w=2400&amp;crop=a"></div></div>${p('Corps')}`);
    expect(out.match(/une\.jpg/g)).toHaveLength(1);
  });

  it('une galerie où la même photo revient après une autre, ou après sa légende, la garde à chaque fois', () => {
    const gallery = dedupe(`<img src="https://example.com/a.jpg"><img src="https://example.com/b.jpg"><img src="https://example.com/a.jpg">`);
    expect(gallery.match(/a\.jpg/g)).toHaveLength(2);
    const captioned = dedupe(`<figure><img src="https://example.com/a.jpg"><figcaption>Avant</figcaption></figure><figure><img src="https://example.com/a.jpg"><figcaption>Après</figcaption></figure>`);
    expect(captioned.match(/a\.jpg/g)).toHaveLength(2);
  });

  it('une photo et sa miniature dans un `srcset` restent une seule image, intacte', () => {
    const html = `<img src="https://example.com/a.jpg" srcset="https://example.com/a-300x200.jpg 300w, https://example.com/a.jpg 1200w">${p('Corps')}`;
    expect(dedupe(html).match(/<img/g)).toHaveLength(1);
    expect(dedupe(html)).toContain('a-300x200.jpg 300w');
  });

  it('rien de répété : le HTML est rendu tel quel', () => {
    const html = `<div id="readability-page-1" class="page">${p('Un')}${p('Deux')}<img src="https://example.com/a.jpg"></div>`;
    expect(withoutRepeatsForTests(html)).toBe(html);
  });
});

// Relecture du correctif (RD-01 à RD-07) : rien de l'article ne doit manquer,
// un doublon vaut mieux qu'une perte. Le texte ne se retire que dans
// l'en-tête (avant le premier paragraphe du corps) et dans une figure.
describe('doublons — relecture (RD-01 à RD-07)', () => {
  const s = (word: string) => `${word} : une phrase inventée assez longue pour compter comme une phrase suivie.`;
  const p = (word: string) => `<p>${s(word)}</p>`;
  const corps = `<p>${s('Premier paragraphe du corps')} ${s('Et sa deuxième phrase')}</p>`;
  const dedupe = (inner: string) => withoutRepeatsForTests(`<div id="readability-page-1" class="page">${inner}</div>`);

  it('RD-01 : un refrain, une anaphore ou une réplique répétée dans le corps reste deux fois', () => {
    const refrain = `<p>Et je chante encore sous la pluie de novembre, mon amour.</p>`;
    expect(occurrences(textOf(dedupe(`${corps}${refrain}${refrain}${p('Fin')}`)), 'Et je chante encore')).toBe(2);
    expect(occurrences(textOf(dedupe(`${corps}${p('Jamais')}${p('Jamais')}`)), s('Jamais'))).toBe(2);
  });

  it('RD-01 : un refrain répété reste deux fois dans un vrai article', () => {
    const filler = Array.from({ length: 8 }, (_, i) => `<p>Paragraphe de corps numéro ${i}, qui raconte la soirée avec assez de détails pour que Readability retienne le texte.</p>`).join('');
    const refrain = '<p>Et je chante encore sous la pluie de novembre, mon amour,<br>Et la ville se tait quand tu passes près de moi.</p>';
    const html = `<html><head><title>Chanson</title></head><body><article><h1>Chanson</h1>${filler}${refrain}${refrain}<p>Fin de la chanson, et un dernier mot de l’auteur pour conclure.</p>${filler}</article></body></html>`;
    expect(occurrences(textOf(extractArticle('https://example.com/chanson', html)!.content), 'Et je chante encore')).toBe(2);
  });

  it('RD-01 : deux répliques qui ne diffèrent que par la ponctuation ou la casse restent deux, même en tête', () => {
    const out = dedupe('<p>— Tu viens avec nous au concert de ce soir ?</p><p>— Tu viens avec nous au concert de ce soir !</p>' + corps);
    expect(occurrences(textOf(out), 'au concert de ce soir')).toBe(2);
    const casse = dedupe(`<p>${s('Chapeau')}</p><p>${s('Chapeau').toUpperCase()}</p>${corps}`);
    expect(textOf(casse)).toContain(s('Chapeau').toUpperCase());
  });

  it('RD-01 : le chapeau doublé en tête, avant le premier paragraphe du corps, n’apparaît qu’une fois', () => {
    const out = dedupe(`<div>${p('Chapeau')}</div><div>${p('Chapeau')}<p>Par Camille</p></div>${corps}${p('Chapeau')}`);
    // En tête : une fois ; repris plus loin dans le corps : il reste.
    expect(occurrences(textOf(out), s('Chapeau'))).toBe(2);
    expect(textOf(out).indexOf(s('Chapeau'))).toBeLessThan(textOf(out).indexOf('Par Camille'));
  });

  it('RD-04 : un bloc qui enveloppe un tableau, une liste ou du code n’est jamais retiré', () => {
    const line = 'CERTFR-2026-AVI-0001 bulletin de sécurité Exemple du mois';
    const wrapped = dedupe(`<div class="w"><table><tr><td>${line}</td></tr></table></div><div class="w"><ul><li>${line}</li></ul></div>`);
    expect(occurrences(textOf(wrapped), line)).toBe(2);
    const code = 'pip install requests beautifulsoup4 lxml --upgrade';
    const tabs = dedupe(`<div class="highlight"><pre><code>${code}</code></pre></div><div class="highlight"><pre><code>${code}</code></pre></div>`);
    expect(occurrences(textOf(tabs), code)).toBe(2);
  });

  it('RD-05 : trois exemplaires en tête, chacun dans sa mise en page, n’en font qu’un', () => {
    const out = dedupe(`<div class="a">${p('Chapeau')}</div><div class="b">${p('Chapeau')}</div><div class="c">${p('Chapeau')}</div>${corps}`);
    expect(occurrences(textOf(out), s('Chapeau'))).toBe(1);
  });

  it('RD-01 : deux paragraphes frères identiques, même en tête, restent deux (répétition écrite)', () => {
    const out = dedupe(`${p('Encore')}${p('Encore')}${corps}`);
    expect(occurrences(textOf(out), s('Encore'))).toBe(2);
  });

  it('RD-05 : l’exemplaire qui porte un lien reste', () => {
    const out = dedupe(`${p('Chapeau')}<p><a href="https://example.com/rapport">${s('Chapeau')}</a></p>${corps}`);
    expect(occurrences(textOf(out), s('Chapeau'))).toBe(1);
    expect(out).toContain('https://example.com/rapport');
  });

  it('RD-05 : un intertitre n’est jamais retiré', () => {
    const titre = '<h2>Mise à jour du 5 novembre à 14 heures, ce qui change</h2>';
    expect(occurrences(textOf(dedupe(`${titre}${titre}${corps}`)), 'Mise à jour du 5 novembre')).toBe(2);
  });

  it('RD-05 : une légende placée avant l’image reste, la copie de la visionneuse sort', () => {
    const out = dedupe(`<figure><figcaption>${s('Légende')}</figcaption><div class="cap">${s('Légende')}</div><img src="https://example.com/a.jpg"></figure>${corps}`);
    expect(occurrences(textOf(out), s('Légende'))).toBe(1);
    expect(out).toContain('<figcaption>');
  });

  it('RD-05 : une légende et le paragraphe du corps qui la reprend, hors de la figure, restent', () => {
    const out = dedupe(`${corps}<figure><img src="https://example.com/a.jpg"><figcaption>${s('Le pont au coucher du soleil')}</figcaption></figure>${p('Le pont au coucher du soleil')}`);
    expect(occurrences(textOf(out), s('Le pont au coucher du soleil'))).toBe(2);
  });

  it('RD-02 : deux images d’une même adresse qui ne diffèrent que par un paramètre d’identité restent deux', () => {
    const out = dedupe(`<figure><img src="https://example.com/step.png?step=1" alt=""></figure><figure><img src="https://example.com/step.png?step=2" alt=""></figure>`);
    expect(out.match(/<img/g)).toHaveLength(2);
  });

  it('RD-02 : une image sans texte de remplacement n’est pas retirée face à une image qui en a un', () => {
    expect(dedupe(`<img src="https://example.com/x.jpg" alt=""><img src="https://example.com/x.jpg" alt="Vue de près">`).match(/<img/g)).toHaveLength(2);
    expect(dedupe(`<img src="https://example.com/x.jpg"><img src="https://example.com/x.jpg" alt="Vue de près">`).match(/<img/g)).toHaveLength(2);
  });

  it('RD-03 : deux images au même repli mais aux `srcset` différents restent deux', () => {
    const out = dedupe(`<img src="https://example.com/fallback.jpg" srcset="https://example.com/a.jpg 800w"><img src="https://example.com/fallback.jpg" srcset="https://example.com/b.jpg 800w">`);
    expect(out.match(/<img/g)).toHaveLength(2);
    const lazy = dedupe(`<img src="https://example.com/fallback.jpg" data-lazy-src="https://example.com/a.jpg"><img src="https://example.com/fallback.jpg" data-lazy-src="https://example.com/b.jpg">`);
    expect(lazy.match(/<img/g)).toHaveLength(2);
  });

  it('RD-05 : une suite de N copies de la même photo n’en laisse qu’une', () => {
    const imgs = Array.from({ length: 5 }, () => '<div><img src="https://example.com/a.jpg?w=800" alt="A"></div>').join('');
    expect(dedupe(`${imgs}${corps}`).match(/<img/g)).toHaveLength(1);
  });

  // RD-07 : chaque retrait relisait tous les enfants du parent — 20 000
  // images d'un même bloc coûtaient 4,5 s. Le travail se compte : il doit
  // croître comme la page, pas comme son carré.
  it('RD-07 : le travail croît comme le nombre d’images, pas comme son carré', () => {
    const work = (n: number) => {
      const stats = { visits: 0 };
      withoutRepeatsForTests(`<div><p>${s('Introduction')}</p>${'<img src="https://example.com/a.jpg">'.repeat(n)}</div>`, undefined, stats);
      return stats.visits;
    };
    const small = work(1000);
    const big = work(4000);
    expect(small).toBeGreaterThan(0);
    expect(big).toBeLessThan(small * 4 * 1.5);
  });
});

// L'article complet rend ce que la page montre (campagne 1.11.5-r3) : cas
// partagés avec le repli du navigateur (`src/test/fidelityCases.ts`).
defineFidelityCases({
  prefix: '',
  extractArticle,
  guardForTests,
  resolveLazyImages,
  parse: (html) => parseHTML(html).document as unknown as Document,
});

// Le texte perdu ou montré en trop (campagne 1.12.0-r3) : mêmes cas des deux côtés.
defineRecoveredTextCases({
  prefix: '',
  extractArticle,
  guardForTests,
  resolveLazyImages,
  parse: (html) => parseHTML(html).document as unknown as Document,
});

/*
 * Le JSON-LD d'une page est du texte étranger : imbriqué à l'extrême, il est
 * écarté avant l'analyse, comme tout JSON reçu (`jsonTooDeep`), et vaut un
 * JSON-LD illisible. Au serveur seulement. Les 527 du corpus ont 7 niveaux au plus.
 */
describe('garde de non-perte — un JSON-LD imbriqué à l’extrême n’est pas analysé', () => {
  const sentence = (topic: string) => `${topic} : une phrase inventée assez longue pour que la garde la suive comme du texte d’article.`;
  // Assez long : un résultat court fait revenir toute la suite, sans preuve.
  const body = Array.from({ length: 20 }, (_, i) => `<p>${sentence(`Corps ${i}`)}</p>`).join('');
  const page = (scripts: string) => `<!doctype html><html><head><title>Titre</title>${scripts}</head><body><main><article><h1>Titre</h1><div class="corps">${body}</div><div class="resume"><p>${sentence('Résumé certifié')}</p></div></article></main></body></html>`;
  const ld = (json: string) => `<script type="application/ld+json">${json}</script>`;
  const article = (extra: string) => `{"@type":"NewsArticle","description":"${sentence('Résumé certifié')}","extra":${extra}}`;
  const deep = (levels: number) => `${'['.repeat(levels)}${']'.repeat(levels)}`;
  const read = (scripts: string) => {
    const parse = vi.spyOn(JSON, 'parse');
    try {
      const { content } = guardForTests({ page: page(scripts), result: `<div id="readability-page-1" class="page">${body}</div>`, title: 'Titre', base: 'https://example.com/a' });
      return { found: textOf(content).includes(sentence('Résumé certifié')), parsed: parse.mock.calls.length };
    } finally { parse.mockRestore(); }
  };

  it('au-delà de 64 niveaux : écarté sans analyse, comme un JSON-LD illisible ; un autre script de la page compte toujours', () => {
    expect(read(ld(article(deep(64))))).toEqual({ found: false, parsed: 0 });
    expect(read(ld(article(deep(90_000))))).toEqual({ found: false, parsed: 0 });
    expect(read(ld('{"@type":"NewsArticle",'))).toEqual({ found: false, parsed: 1 });
    expect(read(ld(article(deep(90_000))) + ld(article('1')))).toEqual({ found: true, parsed: 1 });
  });

  it('un vrai JSON-LD se lit comme avant : `@graph`, 63 niveaux, crochets dans un texte, CDATA', () => {
    for (const json of [
      `{"@context":"https://schema.org","@graph":[{"@type":"WebSite"},${article('{"author":[{"@type":"Person","sameAs":["https://example.com"]}]}')}]}`,
      article(deep(63)),
      article(`"${'['.repeat(500)} \\" ${'{'.repeat(500)}"`),
      `<![CDATA[${article('1')}]]>`,
    ]) expect(read(ld(json)), json.slice(0, 60)).toEqual({ found: true, parsed: 1 });
  });
});
