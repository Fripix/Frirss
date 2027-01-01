/**
 * Le texte que l'article complet perdait encore, ou montrait en trop
 * (campagne 1.12.0-r3) : cas écrits une fois pour la route serveur
 * (`server/extract.ts`) et le repli du navigateur
 * (`src/utils/extractContent.ts`), qui en porte une copie. Pages écrites à la
 * main d'après les structures relevées sur les pages réelles (Frandroid,
 * LinuxFr, Les Numériques, Docker, CSS-Tricks, blog de Google, OpenAI,
 * tech-wd, Wikipédia, Le Monde Informatique), texte inventé ; les formes « qui
 * pourraient casser » sont celles nommées avant chaque correctif
 * (`docs/TESTING.md`).
 */
import { describe, it, expect } from 'vitest';
import { attributeCharsRead, domWork as countDomWork } from './domWork';
import type { FidelityApi } from './fidelityCases';

const URL_ = 'https://example.com/page';
const TITLE = 'Le titre de l’article';
const sentence = (n: number, topic: string) =>
  `${topic} ${n} : une phrase inventée assez longue pour que l’extraction la suive et la compte comme du texte d’article.`;
const paragraph = (n: number, topic = 'Paragraphe') => `<p>${sentence(n, topic)} ${sentence(n + 100, topic)}</p>`;
const paragraphs = (from: number, count: number, topic?: string) => Array.from({ length: count }, (_, i) => paragraph(from + i, topic)).join('');
const doc = (main: string, head = `<title>${TITLE}</title>`) =>
  `<!doctype html><html><head>${head}</head><body><header><nav><a href="/">Accueil</a></nav></header><main>${main}</main><footer><p>Pied</p></footer></body></html>`;
const result = (inner: string) => `<div id="readability-page-1" class="page">${inner}</div>`;
const post = (inner: string) => doc(`<article><h1>${TITLE}</h1><div class="post-content">${inner}</div></article>`);

export function defineRecoveredTextCases(api: Omit<FidelityApi, 'keepProseButtons'>): void {
  const { prefix, extractArticle, guardForTests, parse } = api;
  const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
  const bodyOf = (html: string) => parse(`<!doctype html><html><body>${html}</body></html>`).body;
  const textOf = (html: string) => norm(bodyOf(html).textContent);
  const all = (html: string, selector: string) => Array.from(bodyOf(html).querySelectorAll(selector)) as Element[];
  const headings = (html: string) => all(html, 'h1, h2, h3, h4, h5, h6').map((h) => norm(h.textContent));
  /** Le travail fait sur le document (`domWork.ts`), sur le DOM du côté testé. */
  const domWork = (run: () => void) => countDomWork(parse('<p>x</p>'), run);
  const occurrences = (text: string, needle: string) => text.split(needle).length - 1;
  const extract = (page: string) => extractArticle(URL_, page)!.content;
  /** La garde seule : `kept` est ce que Readability a gardé du corps `inner`. */
  const guard = (inner: string, kept: string) =>
    guardForTests({ page: post(inner), result: result(kept), title: TITLE, base: URL_ }).content;

  // ── Le chapeau écrit en intertitre, suivi seulement de liens ─────────
  // La règle qui laisse dehors « Email Newsletter » (un intertitre d'en-tête
  // qui ne titre que des liens) prenait aussi un chapeau en `<h2>` que seul
  // suivait l'auteur, une rubrique ou des boutons de partage en lien.
  describe(`${prefix}garde de non-perte — le chapeau en intertitre suivi seulement de liens reste`, () => {
    const lede = 'Le chapeau de l’article, une phrase entière que le lecteur doit trouver avant le texte.';
    const page = (after: string, tag = 'h2', head?: string) =>
      doc(`<article><header><h1>${TITLE}</h1><${tag}>${lede}</${tag}>${after}</header><div class="post-content">${paragraphs(1, 8)}</div></article>`, head);

    for (const [name, after] of [
      ['l’auteur en lien', '<div>By <a href="/a/jean">Jean Dupont</a></div>'],
      ['l’auteur seul en lien', '<div><a href="/a/jean">Jean Dupont</a></div>'],
      ['une rubrique en lien', '<div><a href="/rubrique/sciences">Sciences</a></div>'],
      ['des liens de partage', '<ul><li><a href="https://social.example/share?u=1">Partager sur A</a></li><li><a href="https://autre.example/share?u=1">Partager sur B</a></li></ul>'],
    ]) {
      it(`${name} : le chapeau s’affiche une fois, avant le texte`, () => {
        const text = textOf(extract(page(after)));
        expect(occurrences(text, lede)).toBe(1);
        expect(text.indexOf(lede)).toBeLessThan(text.indexOf(sentence(1, 'Paragraphe')));
      });
    }

    it('un chapeau en `<h3>` suivi de deux rubriques, ou que la description de la page ne reprend pas, reste aussi', () => {
      const two = '<div><a href="/r/a">Sciences</a> <a href="/r/b">Espace</a></div>';
      expect(textOf(extract(page(two, 'h3')))).toContain(lede);
      const other = `<title>${TITLE}</title><meta property="og:description" content="Une autre description, sans rapport avec le chapeau de la page.">`;
      expect(textOf(extract(page('<div><a href="/a/jean">Jean Dupont</a></div>', 'h2', other)))).toContain(lede);
    });

    it('la date écrite hors du bloc du titre ne change rien', () => {
      const html = doc(`<article><header><div><h1>${TITLE}</h1><h2>${lede}</h2><div><a href="/a/jean">Jean Dupont</a></div></div><div>24 décembre 2026</div></header><div class="post-content">${paragraphs(1, 8)}</div></article>`);
      expect(textOf(extract(html))).toContain(lede);
    });

    // Formes qui pourraient casser : les encarts d'en-tête restent dehors.
    it('« Email Newsletter », « Quick links », « Livres blancs », « READ MORE », « Most Popular » restent hors de l’article', () => {
      for (const label of ['Email Newsletter', 'Quick links', 'Livres blancs', 'READ MORE', 'Most Popular']) {
        const box = `<div class="box"><h4>${label}</h4><p><a href="/autre">Un autre contenu du site, sans rapport</a></p></div>`;
        const html = guard(`${box}${paragraphs(1, 4)}`, paragraphs(1, 4));
        expect(headings(html), label).toEqual([]);
        expect(textOf(html), label).not.toContain('Un autre contenu du site');
      }
    });

    it('un intertitre d’en-tête lui-même en lien vers un autre article reste dehors', () => {
      const box = '<div class="box"><h3><a href="/autre">Un autre article du site, au titre long d’une phrase entière</a></h3><p><a href="/autre">Lire cet article</a></p></div>';
      expect(textOf(guard(`${box}${paragraphs(1, 4)}`, paragraphs(1, 4)))).not.toContain('Un autre article du site');
    });
  });

  // ── Un lien dont le texte visible est `aria-hidden` ─────────────────
  // `<a><span aria-hidden="true">$20bn</span><span class="sr-only">twenty
  // billion dollars</span></a>` : le texte réservé sortait parce que le lien
  // « montrait » l'autre, que Readability retire ensuite : plus rien.
  describe(`${prefix}le texte d’un lien reste quand sa version visible est \`aria-hidden\``, () => {
    const hidden = '<span aria-hidden="true">$20bn</span>';
    const reserved = '<span class="sr-only">twenty billion dollars</span>';
    const inBody = (inner: string) => extract(post(`${paragraphs(1, 3)}${inner}${paragraphs(4, 3)}`));

    it('un montant en lien se lit dans sa phrase', () => {
      const html = inBody(`<p>The mayor said that <a href="/x">${hidden}${reserved}</a> would be spent on the new bridge next year.</p>`);
      expect(textOf(html)).toContain('The mayor said that twenty billion dollars would be spent on the new bridge next year.');
      expect(all(html, 'a').some((a) => norm(a.textContent) === 'twenty billion dollars')).toBe(true);
    });

    it('une phrase entière en lien, un intertitre en lien et un appel de note gardent leur texte', () => {
      const whole = 'The whole sentence sits inside this link, and it must not vanish from the article.';
      expect(textOf(inBody(`<p><a href="/x"><span aria-hidden="true">${whole}</span><span class="sr-only">${whole}</span></a></p>`))).toContain(whole);
      expect(headings(inBody('<h2><a href="/x"><span aria-hidden="true">Next</span><span class="sr-only">What happens next</span></a></h2>'))).toContain('What happens next');
      expect(textOf(inBody(`<p>${sentence(20, 'Appel')} <a href="#fn1"><span aria-hidden="true">1</span><span class="sr-only">Footnote 1</span></a></p>`))).toContain('Footnote 1');
    });

    it('le nom réservé reste quand le lien ne porte à côté qu’une icône Material, un `<title>` de SVG, un `<style>`, un élément `hidden` ou `display: none`', () => {
      for (const [name, beside] of [
        ['icône Material', '<span class="material-icons" aria-hidden="true">open_in_new</span>'],
        ['titre de SVG', '<svg viewBox="0 0 1 1"><title>Arrow</title><path d="M0 0"></path></svg>'],
        ['style', '<style>.x{color:red}</style>'],
        ['hidden', '<span hidden>Texte caché</span>'],
        ['display: none', '<span style="display:none">Texte caché</span>'],
        ['flèche', '<span aria-hidden="true">→</span>'],
      ]) expect(textOf(inBody(`<p>${sentence(20, 'Lien')} <a href="/x">${beside}<span class="sr-only">Télécharger le rapport</span></a>.</p>`)), name).toContain('Télécharger le rapport');
    });

    // Formes qui pourraient casser : le texte réservé sort encore quand le lien montre le sien.
    it('le texte réservé sort encore quand le lien montre du texte, à côté d’une flèche, d’une icône ou d’un SVG titré', () => {
      const newWindow = '<span class="sr-only">(opens in a new window)</span>';
      for (const beside of ['', '<span aria-hidden="true">↗</span>', '<span class="material-icons" aria-hidden="true">open_in_new</span>', '<svg viewBox="0 0 1 1"><title>Arrow</title></svg>']) {
        const text = textOf(inBody(`<p>${sentence(20, 'Lien')} Read <a href="/x">the report${beside}${newWindow}</a>.</p>`));
        expect(text).toContain('Read the report');
        expect(text).not.toContain('(opens in a new window)');
      }
    });

    it('« Read more » masqué aux lecteurs d’écran laisse son nom réservé', () => {
      expect(textOf(inBody(`<p>${sentence(20, 'Lien')} <a href="/x"><span aria-hidden="true">Read more</span><span class="sr-only">Read more about the bridge</span></a></p>`))).toContain('Read more about the bridge');
    });
  });

  // ── Un prix ou une note écrit deux fois dans un lien qui dit autre chose ──
  // `<a>chez Untel à <span aria-hidden="true">349 €</span><span
  // class="sr-only">349,00 €</span></a>` : le lien montre « chez Untel à », le
  // texte réservé sortait donc, et Readability retire l'autre : « chez Untel
  // à », puis rien.
  describe(`${prefix}un prix ou une note écrit deux fois dans un lien reste, une fois`, () => {
    const shown = (text: string, attrs = '') => `<span aria-hidden="true"${attrs}>${text}</span>`;
    const read = (text: string, name = 'sr-only') => `<span class="${name}">${text}</span>`;
    const icon = shown('open_in_new', ' class="material-icons"');
    const titled = '<svg viewBox="0 0 1 1" aria-hidden="true"><title>Arrow</title></svg>';
    const inBody = (inner: string) => extract(post(`${paragraphs(1, 3)}${inner}${paragraphs(4, 3)}`));
    /** Ce que l'article montre du lien, dans une phrase. */
    const inLink = (inner: string) => {
      const text = textOf(inBody(`<p>Au rayon audio, notre relevé dit ceci : <a href="/a">${inner}</a> ; il a été fait ce matin en magasin.</p>`));
      return norm(text.slice(text.indexOf('dit ceci : ') + 'dit ceci : '.length, text.indexOf(' ; il a été fait')));
    };

    it('dans une phrase : prix, note, montant en lettres, texte réservé avant le visible, prix barré et prix du jour, enveloppe commune', () => {
      for (const [inner, text] of [
        [`chez Untel à ${shown('349<sup>,99</sup> €')}${read('349,99 €')}`, 'chez Untel à 349,99 €'],
        [`le casque Alpha ${shown('★★★★☆')}${read('4 sur 5', 'visually-hidden')}`, 'le casque Alpha 4 sur 5'],
        [`le casque Alpha ${shown('★★★★☆')}${read('quatre étoiles', 'screen-reader-text')}`, 'le casque Alpha quatre étoiles'],
        [`le casque Alpha ${shown('star star star star', ' class="material-icons"')}${read('4 sur 5')}`, 'le casque Alpha 4 sur 5'],
        [`chez Untel ${read('88,00 €')}${shown('88 €')}`, 'chez Untel 88,00 €'],
        [`le modèle Bêta <s aria-hidden="true">499 €</s>${read('Ancien prix 499,00 €')} ${shown('399 €')}${read('Prix 399,00 €')}`, 'le modèle Bêta Ancien prix 499,00 € Prix 399,00 €'],
        [`une levée de ${shown('$20bn')}${read('twenty billion dollars')}`, 'une levée de twenty billion dollars'],
        [`le casque Alpha ${shown('Gratuit')}${read('0,00 €')}`, 'le casque Alpha 0,00 €'],
        [`le casque Alpha ${shown('12')}${read('12 commentaires')}`, 'le casque Alpha 12 commentaires'],
        [`le casque Alpha ${shown('(2024)')}${read('(2024)')}`, 'le casque Alpha (2024)'],
        [`chez Untel <span class="price">${shown('45 €')}${read('45,00 €')}</span>`, 'chez Untel 45,00 €'],
        [`chez Untel ${shown('66 €')}${read('66,00 €')}${read('(ouvre une nouvelle fenêtre)')}`, 'chez Untel 66,00 €'],
        [`le top 10 des casques, noté ${shown('10')}${read('10 sur 10')}`, 'le top 10 des casques, noté 10 sur 10'],
      ]) expect(inLink(inner), inner).toBe(text);
    });

    it('dans un intertitre, dans une liste, et dans un paragraphe `aria-hidden` que la page montre', () => {
      expect(headings(inBody(`<h2><a href="/a">Casque Delta ${shown('129 €')}${read('129,00 €')}</a></h2>${paragraph(30, 'Delta')}`))).toContain('Casque Delta 129,00 €');
      const list = textOf(inBody(`<ul>${['Un', 'Deux', 'Trois'].map((name, i) => `<li>Le modèle ${name}, très léger, se trouve <a href="/${i}">chez Untel à ${shown(`${i + 5}9 €`)}${read(`${i + 5}9,00 €`)}</a> en ce moment.</li>`).join('')}</ul>`));
      for (const price of ['59,00 €', '69,00 €', '79,00 €']) expect(occurrences(list, `chez Untel à ${price} en ce moment.`), price).toBe(1);
      const hiddenPart = textOf(extract(post(`${paragraphs(1, 6)}<p aria-hidden="true">${sentence(40, 'Suite')} On le trouve <a href="/a">chez Untel à ${shown('349 €')}${read('349,00 €')}</a> en ce moment.</p>`)));
      expect(occurrences(hiddenPart, 'On le trouve chez Untel à 349,00 € en ce moment.')).toBe(1);
    });

    // Formes qui pourraient casser : ce que le lien dit déjà, ou que la page ne montre pas, sort encore.
    it('« nouvelle fenêtre », avec ou sans numéro, ne revient pas : seul, à côté d’une flèche, d’une icône, d’un SVG titré, ou d’un nombre du lien', () => {
      for (const words of ['(ouvre une nouvelle fenêtre)', 'opens in a new window (2)', 'opens in a new window (12) ']) {
        for (const beside of ['', shown('↗'), icon, titled, '<i class="fa fa-external" aria-hidden="true"></i>']) {
          expect(inLink(`la fiche technique ${beside}${read(words)}`), beside + words).toBe('la fiche technique');
          expect(inLink(`la fiche technique ${beside}${read(words)}<b> de 2024</b>`), beside + words).toBe('la fiche technique de 2024');
        }
      }
      expect(inLink(`la fiche technique ${icon}${read('(ouvre une nouvelle fenêtre)')}${read('Version 3')}`)).toBe('la fiche technique');
    });

    it('« Lire la suite de… » ne redit pas le titre que le lien montre, même quand il porte un nombre', () => {
      expect(inLink(`Casque Alpha ${shown('Lire la suite')}${read('Lire la suite de Casque Alpha')}`)).toBe('Casque Alpha');
      expect(inLink(`Test de l’iPhone 17 ${shown('Lire la suite')}${read('Lire la suite de Test de l’iPhone 17')}`)).toBe('Test de l’iPhone 17');
      expect(inLink(`Lire la suite ${read('de « Casque Alpha 3 »')}`)).toBe('Lire la suite');
    });

    it('un prix que la page montre à tous ne vient pas deux fois ; un prix que la page masque ne revient pas', () => {
      expect(inLink(`chez Untel à 349 € ${read('349,00 €')}`)).toBe('chez Untel à 349 €');
      expect(inLink(`chez Untel ${shown('77 €', ' hidden')}${read('77,00 €')}`)).toBe('chez Untel');
      expect(inLink(`chez Untel ${shown('77 €', ' style="display:none"')}${read('77,00 €')}`)).toBe('chez Untel');
      expect(inLink(`chez Untel <span aria-hidden="true">à 77 € ${read('77,00 €')}<span aria-hidden="true">77 €</span></span>`)).toBe('chez Untel');
    });

    it('un long texte voisin de milliers de textes réservés n’est pas relu pour chacun', () => {
      const trap = (n: number) => `<p><a href="/x">Lien ${shown('mot '.repeat(n))}${read('lu').repeat(n)}</a></p>`;
      const work = (n: number) => { const html = post(`${paragraphs(1, 3)}${trap(n)}${paragraphs(4, 3)}`); return domWork(() => { extractArticle(URL_, html); }); };
      expect(work(1000)).toBeLessThan(work(500) * 3);
      // Imbriqués : chaque niveau contient le texte de tous les suivants.
      const nested = (depth: number) => `<p><a href="/x">Lien ${`${read('lu')}<span aria-hidden="true">Lire `.repeat(depth)}${'mot '.repeat(5000)}${'</span>'.repeat(depth)}</a></p>`;
      const deep = (depth: number) => { const html = post(`${paragraphs(1, 3)}${nested(depth)}${paragraphs(4, 3)}`); return domWork(() => { extractArticle(URL_, html); }); };
      expect(deep(160)).toBeLessThan(deep(80) * 1.5);
    }, 60000);
  });

  // ── Une paire « visible `aria-hidden` » + « réservée aux lecteurs d'écran » ──
  // Frandroid écrit chaque prix deux fois : `<span aria-hidden="true">949
  // €</span><span class="sr-only">949,00 €</span>`. La garde ôtait les deux de
  // la copie remise : « Meilleur prix », puis rien. Et un paragraphe que
  // Readability avait rendu avec la version réservée revenait une seconde
  // fois, troué.
  describe(`${prefix}garde de non-perte — un texte écrit deux fois, l’un visible, l’autre pour les lecteurs d’écran (Frandroid)`, () => {
    const pair = (shown: string, read: string) => `<span aria-hidden="true">${shown}</span><span class="sr-only">${read}</span>`;
    /** Le texte entre les deux moitiés du corps, `inner` n'étant pas gardé par Readability. */
    const remitted = (inner: string) => {
      const text = textOf(guard(`${paragraphs(1, 3)}${inner}${paragraphs(4, 3)}`, `${paragraphs(1, 3)}${paragraphs(4, 3)}`));
      return norm(text.slice(text.indexOf(sentence(103, 'Paragraphe')) + sentence(103, 'Paragraphe').length, text.indexOf(sentence(4, 'Paragraphe'))));
    };

    it('le prix d’une offre remise se lit, une fois (Frandroid)', () => {
      const offer = `<div class="offerTexts"><span class="label">Meilleur prix</span><p class="price"><data value="949">${pair('949<span class="currency"> <!-- -->€</span>', '949,00 €')}</data></p><span class="merchant">Un marchand inventé</span></div>`;
      expect(remitted(offer)).toBe('Meilleur prix 949,00 € Un marchand inventé');
    });

    it('un paragraphe que l’article porte déjà avec la version réservée ne revient pas troué', () => {
      for (const [open, close] of [['', ''], ['<a href="/x">', '</a>']]) {
        const text = textOf(extract(post(`${paragraphs(1, 3)}<p>The mayor said that ${open}${pair('$20bn', 'twenty billion dollars')}${close} would be spent on the new bridge next year.</p>${paragraphs(4, 3)}`)));
        expect(occurrences(text, 'The mayor said that')).toBe(1);
        expect(text).toContain('that twenty billion dollars would be spent');
      }
    });

    it('l’ancien et le nouveau prix côte à côte se lisent tous deux, dans l’ordre', () => {
      expect(remitted(`<p>Prix constaté : ${pair('499 €', 'Ancien prix 499,00 €')} ${pair('399 €', 'Nouveau prix 399,00 €')}</p>`)).toBe('Prix constaté : Ancien prix 499,00 € Nouveau prix 399,00 €');
    });

    // Formes qui pourraient casser : ce que la page ne montre pas reste dehors.
    it('un texte réservé sans version visible à côté, ou à côté d’une simple flèche, ne revient pas', () => {
      expect(remitted('<p>Une note du produit testé <span class="sr-only">(texte réservé)</span></p>')).toBe('Une note du produit testé');
      expect(remitted('<p>Une note du produit testé <span aria-hidden="true">↓</span><span class="sr-only">(texte réservé)</span></p>')).toBe('Une note du produit testé');
    });

    it('un texte réservé dont le voisin `aria-hidden` est lui-même masqué, ou que la page masque autrement, ne revient pas', () => {
      expect(remitted('<p>Une note du produit testé <span aria-hidden="true" style="display:none">Lire</span><span class="sr-only">(texte réservé)</span></p>')).toBe('Une note du produit testé');
      expect(remitted('<p>Une note du produit testé <span aria-hidden="true">Lire</span><span class="sr-only" hidden>(texte réservé)</span></p>')).toBe('Une note du produit testé');
    });

    it('deux blocs jumeaux, l’un `aria-hidden`, l’autre réservé (résumé replié de Numerama), restent dehors', () => {
      const twins = `<div aria-hidden="true"><p>${sentence(60, 'Résumé')}</p></div><div class="sr-only"><p>${sentence(60, 'Résumé')}</p></div>`;
      expect(remitted(twins)).toBe('');
      expect(remitted(`<blockquote>${twins}<p>${sentence(61, 'Citation')}</p></blockquote>`)).toBe(sentence(61, 'Citation'));
    });

    // La page sépare le nom et le prix par sa mise en page (`display: flex`), que le lecteur n'a pas.
    const euros = (amount: string) => `<data value="1">${pair(amount.replace(',00', ''), amount)}</data>`;
    /** Le texte remis, ses espaces tels quels. */
    const spaced = (inner: string) => {
      const text = bodyOf(guard(`${paragraphs(1, 3)}${inner}${paragraphs(4, 3)}`, `${paragraphs(1, 3)}${paragraphs(4, 3)}`)).textContent || '';
      return text.slice(text.indexOf(sentence(103, 'Paragraphe')) + sentence(103, 'Paragraphe').length, text.indexOf(sentence(4, 'Paragraphe')));
    };
    it('un prix remis ne se colle pas au nom qui le précède ni au lien qui le suit (Frandroid)', () => {
      for (const [inner, text] of [
        [`<ul><li><div><span><span>Amazon</span></span><span><span>${euros('83,90 €')}</span></span></div></li></ul>`, 'Amazon 83,90 €'],
        [`<ul><li><span>Upway Reconditionné</span><span>${euros('949,00 €')}</span></li></ul>`, 'Upway Reconditionné 949,00 €'],
        [`<ul><li><a href="/jim"><span>O2Feel JIM</span></a>${euros('1 699,00 €')}<a href="/offre"><span>Voir l’offre</span></a></li></ul>`, 'O2Feel JIM 1 699,00 € Voir l’offre'],
        [`<ul><li><a href="/actv"><span>Decathlon Rockrider E-ACTV 900</span></a>${euros('2 699,00 €')}</li></ul>`, 'Decathlon Rockrider E-ACTV 900 2 699,00 €'],
        [`<p>Le prix du modèle chez Amazon<a href="/a">${euros('83,90 €')}</a></p>`, 'Le prix du modèle chez Amazon 83,90 €'],
        [`<p><s>${euros('499,00 €')}</s><ins>${euros('399,00 €')}</ins> chez un marchand inventé</p>`, '499,00 € 399,00 € chez un marchand inventé'],
        [`<p>Best price at Amazon${pair('$83.90', '$83.90')}</p>`, 'Best price at Amazon $83.90'],
        [`<p>أفضل سعر في المتجر${pair('83 €', '83,90 €')}شامل الضريبة</p>`, 'أفضل سعر في المتجر 83,90 € شامل الضريبة'],
      ]) expect(spaced(inner), inner).toBe(text);
      const link = all(guard(`${paragraphs(1, 6)}<p>Le prix du modèle chez Amazon<a href="/a">${euros('83,90 €')}</a></p>`, paragraphs(1, 6)), 'a')[0];
      expect(link.textContent).toBe('83,90 €');
      // Une offre écrite pour deux mises en page ne revient toujours qu'une fois.
      const offer = `<ul><li><span>Un marchand inventé pour cet essai</span>${euros('83,90 €')}</li></ul>`;
      expect(occurrences(spaced(`<div>${offer}</div><div>${offer}</div>`), 'marchand inventé')).toBe(1);
    });

    // Formes qui pourraient casser : aucun espace en trop, ni dans un nombre, ni devant une ponctuation.
    it('un prix déjà séparé, dans une phrase, entre parenthèses, dans une case ou sa monnaie devant ne change pas', () => {
      for (const [inner, text] of [
        [`<p>Le modèle se trouve à <a href="/a">${euros('83,90 €')}</a>. Il est resté à ${euros('83,90 €')}, puis il a baissé.</p>`, 'Le modèle se trouve à 83,90 €. Il est resté à 83,90 €, puis il a baissé.'],
        [`<p>Le modèle se loue (${euros('83,90 €')}) ou bien ${euros('16,90 €')}/mois.</p>`, 'Le modèle se loue (83,90 €) ou bien 16,90 €/mois.'],
        [`<p>Le modèle se trouve à\u00a0${euros('83,90 €')}\u00a0chez Amazon</p>`, 'Le modèle se trouve à\u00a083,90 €\u00a0chez Amazon'],
        [`<p><b>Le modèle chez Amazon </b>${euros('83,90 €')}<a href="/a"> Voir l’offre</a></p>`, 'Le modèle chez Amazon 83,90 € Voir l’offre'],
        [`<p>Le modèle chez Amazon<br>${euros('83,90 €')}<br>Voir l’offre</p>`, 'Le modèle chez Amazon83,90 €Voir l’offre'],
        [`<ul><li><div>Le modèle chez Amazon</div><div>${euros('83,90 €')}</div><div>Voir l’offre</div></li></ul>`, 'Le modèle chez Amazon83,90 €Voir l’offre'],
        [`<table><tr><td>Le modèle chez Amazon</td><td>${euros('83,90 €')}</td><td>Voir l’offre</td></tr></table>`, 'Le modèle chez Amazon83,90 €Voir l’offre'],
        [`<p>The new model costs $${pair('83', '83.90')} or US${pair('$83', '$83.90')} at the store</p>`, 'The new model costs $83.90 or US$83.90 at the store'],
        [`<p>Le modèle se trouve à <span>1</span>${euros('699,00 €')} ou à 1\u00a0${euros('699,00 €')} environ</p>`, 'Le modèle se trouve à 1699,00 € ou à 1\u00a0699,00 € environ'],
        [`<p>Le modèle d’${euros('83,90 €')}<sup>1</sup> et sa note${pair('4/5', '4 sur 5')}</p>`, 'Le modèle d’83,90 €1 et sa note4 sur 5'],
      ]) expect(spaced(inner), inner).toBe(text);
    });

    it('des étoiles et leur note : la note se lit, et le paragraphe ne revient pas troué', () => {
      expect(remitted(`<p>Notre avis sur ce produit ${pair('★★★★☆', '4 étoiles sur 5')}</p>`)).toBe('Notre avis sur ce produit 4 étoiles sur 5');
      const text = textOf(extract(post(`${paragraphs(1, 3)}<p>${sentence(20, 'Avis')} La note : ${pair('★★★★☆', '4 étoiles sur 5')} pour ce modèle, le meilleur du lot cette année.</p>${paragraphs(4, 3)}`)));
      expect(occurrences(text, sentence(20, 'Avis'))).toBe(1);
      expect(text).toContain('La note : 4 étoiles sur 5 pour ce modèle');
    });
  });

  // ── Des intertitres de l'article que Readability écarte sur leur nom ──
  // L'id d'un intertitre reprend souvent son texte. « Comment obtenir un
  // numéro virtuel ? » (`h-comment-obtenir-…`, Frandroid, Les Numériques,
  // LinuxFr) passait pour un bloc de commentaires ; « Proxy header risks »
  // (`proxy-header-risks`, blog de L. Koskela, CSS-Tricks, selfh.st) pour un
  // en-tête de page, et la garde le tenait pour lu dans le sommaire, comme
  // « Conclusion » (Docker) dans une phrase.
  describe(`${prefix}garde de non-perte — un intertitre écarté sur son id revient à sa place`, () => {
    const h2 = (id: string, text: string, cls = '') => `<h2 id="${id}"${cls ? ` class="${cls}"` : ''}>${text}</h2>`;
    const order = (html: string, ...texts: string[]) => {
      const text = textOf(html);
      const at = texts.map((one) => text.indexOf(one));
      expect(at.every((i) => i >= 0), JSON.stringify(at)).toBe(true);
      expect(at).toEqual([...at].sort((a, b) => a - b));
    };

    for (const [site, id, title] of [
      ['Frandroid', 'h-comment-obtenir-son-numero-virtuel', 'Comment obtenir un numéro virtuel ? Fournisseurs et applications'],
      ['Frandroid', 'h-comment-lier-son-numero-virtuel-a-son-compte-whatsapp-ou-viber', 'Comment utiliser son numéro virtuel sur WhatsApp, Viber ou Signal ?'],
      ['Frandroid', 'h-les-numeros-virtuels-c-est-quoi-et-comment-ca-fonctionne', 'Numéro virtuel : c’est quoi et comment ça fonctionne ?'],
      ['Les Numériques', 'comment-supprimer-l-acces-de-google-aux-applications', 'Comment supprimer l’accès de Google aux applications'],
      ['LinuxFr', 'toc-comment-ça-marche', 'Comment ça marche ?'],
      ['en anglais', 'how-to-comment-your-code', 'How to comment your code'],
    ]) {
      it(`« ${title} » (${site}) s’affiche une fois, entre les deux paragraphes qui l’entourent`, () => {
        const html = extract(post(`${paragraphs(1, 3)}${h2(id, title, 'wp-block-heading')}${paragraphs(4, 3)}`));
        expect(headings(html)).toEqual([title]);
        order(html, sentence(3, 'Paragraphe'), title, sentence(4, 'Paragraphe'));
      });
    }

    it('un intertitre que le sommaire de l’article cite aussi revient, court ou long (L. Koskela, CSS-Tricks)', () => {
      const short = 'Proxy header risks';
      const long = 'How to build a scrollspy with modern CSS';
      const toc = `<ul><li><a href="#proxy-header-risks">${short}</a></li><li><a href="#how-to-build-a-scrollspy">${long}</a></li></ul>`;
      const html = extract(post(`${paragraphs(1, 2)}${toc}${paragraphs(3, 2)}${h2('proxy-header-risks', short)}${paragraphs(5, 2)}${h2('how-to-build-a-scrollspy', long, 'wp-block-heading')}${paragraphs(7, 2)}`));
      expect(headings(html)).toEqual([short, long]);
      order(html, sentence(4, 'Paragraphe'), sentence(5, 'Paragraphe'), sentence(7, 'Paragraphe'));
    });

    it('garde seule : un long intertitre qu’une phrase cite, écarté par « header » dans son id, revient (selfh.st)', () => {
      const title = '2026 Self-Host User Survey';
      const intro = `<p>${sentence(30, 'Phrase')} This week we publish the 2026 Self-Host User Survey for everyone to read.</p>`;
      expect(headings(guard(`${intro}${paragraphs(1, 3)}${h2('newsletter-highlights-header', title)}${paragraphs(4, 3)}`, `${intro}${paragraphs(1, 3)}${paragraphs(4, 3)}`))).toEqual([title]);
    });

    it('garde seule : « Conclusion » revient avec la suite remise, même quand une phrase dit « conclusion » (Docker)', () => {
      const kept = `${paragraphs(1, 3)}<p>${sentence(20, 'Phrase')} La conclusion est simple, et elle vient plus loin.</p>`;
      const html = guard(`${kept}${h2('', 'Conclusion', 'wp-block-heading')}${paragraphs(7, 2)}`, kept);
      expect(headings(html)).toEqual(['Conclusion']);
      order(html, 'elle vient plus loin.', 'Conclusion', sentence(7, 'Paragraphe'));
    });

    // Formes qui pourraient casser : les vrais commentaires, et ce qui n'est pas un intertitre du texte.
    it('les intertitres des commentaires restent dehors, par leur classe ou par leur id', () => {
      const talk = `<p>${sentence(70, 'Lecteur')} ${sentence(71, 'Lecteur')}</p>`;
      for (const heading of [
        '<h3 id="comments">Comments</h3>', '<h2 id="comments-title">3 Comments</h2>', '<h3 class="comments-title">Comments on this post</h3>',
        '<h3 id="reply-title" class="comment-reply-title">Leave a comment</h3>', '<h3 id="leave-a-comment">Leave a comment</h3>',
        '<h2 id="commentaires">Commentaires</h2>', '<h3 class="comments-open-header">Comment on this post</h3>', '<h2 id="comment">Comment</h2>',
        '<h2 id="comment-form-12">Votre avis nous intéresse</h2>',
      ]) {
        const html = guard(`${paragraphs(1, 3)}${heading}${talk}`, `${paragraphs(1, 3)}${talk}`);
        expect(headings(html), heading).toEqual([]);
      }
    });

    it('un commentaire de lecteur dont l’id est `comment-12` reste dehors', () => {
      const thread = `<div id="comment-12"><h4 id="comment-12-title">Jean, comment 12</h4><p>${sentence(70, 'Lecteur')}</p></div>`;
      const html = guard(`${paragraphs(1, 6)}${thread}`, paragraphs(1, 6));
      expect(textOf(html)).not.toContain('Lecteur');
      expect(headings(html)).toEqual([]);
    });

    it('le libellé d’une vidéo, l’intertitre lié d’une carte et le nom d’un produit suivi d’un lien restent dehors', () => {
      for (const extra of [
        '<h3 class="video-header">Watch the film</h3><a href="https://video.example/1">La vidéo</a>',
        '<div class="card"><h3><a href="/autre">Un autre article du site, au titre long</a></h3></div>',
        '<h3 class="product-header">Le casque X100</h3><p><a href="https://shop.example/x100">Voir l’offre à 199 €</a></p>',
      ]) {
        // Ses mots se lisent déjà dans une phrase : l'intertitre seul n'apporte rien.
        const said = `<p>${sentence(30, 'Phrase')} Watch the film, ou lisez l’essai : le casque X100 y passe une semaine.</p>`;
        const html = guard(`${said}${paragraphs(1, 3)}${extra}${paragraphs(4, 3)}`, `${said}${paragraphs(1, 3)}${paragraphs(4, 3)}`);
        expect(headings(html), extra).toEqual([]);
      }
    });

    it('un intertitre déjà affiché à sa place ne se double pas, même répété dans deux sections', () => {
      const body = `${paragraphs(1, 2)}<h2>Le premier casque</h2><h3>Verdict</h3>${paragraphs(3, 2)}<h2>Le second casque</h2><h3>Verdict</h3>${paragraphs(5, 2)}`;
      expect(headings(guard(body, body))).toEqual(['Le premier casque', 'Verdict', 'Le second casque', 'Verdict']);
    });
  });

  // ── Les notes de bas de page ─────────────────────────────────────────
  // Le blog de Google range ses notes hors du gabarit du corps
  // (`uni-footnotes`), OpenAI dans un `<ol>` après l'auteur : l'appel « 1 »
  // restait dans le texte, la note non — le prix qui change après la période
  // de lancement ne se lisait nulle part.
  describe(`${prefix}garde de non-perte — la note de bas de page que le texte appelle s’affiche à la fin (blog de Google, OpenAI)`, () => {
    const noteText = 'Après la période de lancement, le prix de 4 $ par million de jetons s’appliquera à tous.';
    const call = (id: string, text = '1') => `<a class="superscript" href="#${id}" id="source-${id}"><sup>${text}</sup></a>`;
    const body = (calls: string) => `${paragraphs(1, 3)}<p>${sentence(20, 'Appel')} Le même prix de lancement${calls} que le modèle précédent.</p>${paragraphs(4, 3)}`;
    const page = (inBody: string, after: string, title = TITLE) =>
      doc(`<article><div class="hero"><h1>${title}</h1></div><div class="post-content">${inBody}</div>${after}</article>`);
    const google = (id: string, text: string, n = '1') => `<div id="${id}" class="uni-footnotes__text"><a class="uni-footnotes__index" title="Jump up" href="#source-${id}"><span>${n}</span></a><div><div class="rich-text"><p><i>${text}</i></p></div></div></div>`;
    const notesBox = (inner: string) => `<uni-footnotes><div class="uni-footnotes__slot">${inner}</div></uni-footnotes>`;
    const kept = (inBody: string) => result(inBody);
    const withNotes = (inBody: string, after: string, title?: string) =>
      guardForTests({ page: page(inBody, after, title), result: kept(inBody), title: TITLE, base: URL_ }).content;

    it('la note s’affiche une fois, après le texte, et l’appel y mène (blog de Google)', () => {
      const html = extract(page(body(call('footnote-1')), notesBox(google('footnote-1', noteText))));
      const text = textOf(html);
      expect(occurrences(text, noteText)).toBe(1);
      expect(text.indexOf(noteText)).toBeGreaterThan(text.indexOf(sentence(106, 'Paragraphe')));
      const link = all(html, 'a').find((a) => norm(a.textContent) === '1' && a.getAttribute('href') === '#footnote-1');
      expect(link).toBeTruthy();
      expect(norm(all(html, '[id="footnote-1"]')[0]?.textContent)).toContain(noteText);
    });

    it('des notes en liste numérotée gardent leur numéro, dans l’ordre, une courte comprise', () => {
      const list = `<div class="after"><h2>Notes</h2><ol><li id="fn1">${noteText} <a href="#source-fn1">↩</a></li><li id="fn2">Ibid. <a href="#source-fn2">↩</a></li></ol></div>`;
      const html = withNotes(body(call('fn1') + call('fn2', '[2]')), list);
      expect(all(html, 'li').map((li) => [li.id, norm(li.textContent)])).toEqual([['fn1', `${noteText} ↩`], ['fn2', 'Ibid. ↩']]);
      const lists = all(html, 'ol');
      expect(lists.length).toBe(1);
      expect(lists[0].getAttribute('start') ?? '1').toBe('1');
    });

    it('la seule note 2 d’une liste garde le numéro 2 ; une note dont le texte porte son numéro ne l’affiche pas deux fois (OpenAI)', () => {
      const two = withNotes(body(call('fn2', '2')), `<div class="after"><ol><li id="fn1">Une note que rien n’appelle, laissée.</li><li id="fn2">${noteText}</li></ol></div>`);
      expect(all(two, 'ol').map((ol) => ol.getAttribute('start'))).toEqual(['2']);
      expect(textOf(two)).not.toContain('Une note que rien n’appelle');
      const own = withNotes(body(call('citation-bottom-2', '2')), `<div class="after"><ol><li id="citation-bottom-2"><span>2</span><div><p>${noteText}</p></div></li></ol></div>`);
      expect(all(own, 'ol, li').length).toBe(0);
      expect(occurrences(textOf(own), noteText)).toBe(1);
    });

    it('la note que le titre de l’article appelle s’affiche aussi (OpenAI, EIM-1)', () => {
      const title = `${TITLE}<sup><span id="citation-top-1"><a href="#citation-bottom-1">1</a></span></sup>`;
      const html = withNotes(paragraphs(1, 6), `<div class="after"><ol><li id="citation-bottom-1"><span>1</span><p>${noteText}</p></li></ol></div>`, title);
      expect(occurrences(textOf(html), noteText)).toBe(1);
    });

    it('une note marquée par une ancre vide revient avec son paragraphe', () => {
      expect(textOf(withNotes(body(call('fn9', '9')), `<div class="after"><p class="foot"><a name="fn9"></a>9. ${noteText}</p></div>`))).toContain(`9. ${noteText}`);
      expect(textOf(withNotes(body(call('fn9', '*')), `<div class="after"><p class="foot"><span id="fn9">*</span> ${noteText}</p></div>`))).toContain(noteText);
    });

    // Formes qui pourraient casser : une note déjà lue, un lien numéroté qui n'appelle pas de note, une note masquée.
    it('une note déjà dans l’article, avec ou sans son ancre, ne se double pas', () => {
      const inside = `${body(call('fn1'))}<p id="fn1">${noteText}</p>`;
      expect(occurrences(textOf(withNotes(inside, '')), noteText)).toBe(1);
      const bare = `${body(call('fn1'))}<p>${noteText}</p>`;
      const html = guardForTests({ page: page(body(call('fn1')), `<aside class="sidenote" id="fn1"><sup>1</sup> <span>${noteText}</span></aside><p>${noteText}</p>`), result: result(bare), title: TITLE, base: URL_ }).content;
      expect(occurrences(textOf(html), noteText)).toBe(1);
    });

    it('une pagination, des onglets numérotés, un compteur de commentaires ne font rien revenir', () => {
      const panel = `<div class="after"><div id="tab-2" class="panel"><p>${noteText}</p></div></div>`;
      expect(textOf(withNotes(body('<a href="#tab-2">2</a>'), panel))).not.toContain(noteText);
      const talk = `<div class="after"><div id="comments"><p>${noteText}</p></div><ol class="comments"><li id="fn1">${noteText}</li></ol></div>`;
      expect(textOf(withNotes(body('<sup><a href="#comments">12</a></sup>'), talk))).not.toContain(noteText);
      expect(textOf(withNotes(body(call('fn1')), talk))).not.toContain(noteText);
    });

    it('un appel absent du texte rendu, une note masquée, une cible qui contient son appel ne font rien revenir', () => {
      const after = notesBox(google('footnote-1', noteText));
      const lost = guardForTests({ page: page(`${paragraphs(1, 6)}`, `<div class="promo"><p>Une réclame${call('footnote-1')}</p></div>${after}`), result: result(paragraphs(1, 6)), title: TITLE, base: URL_ }).content;
      expect(textOf(lost)).not.toContain(noteText);
      expect(textOf(withNotes(body(call('fn1')), `<div class="after" hidden><p id="fn1">${noteText}</p></div>`))).not.toContain(noteText);
      const self = extract(page(`<div id="note-self">${body('<sup><a href="#note-self">1</a></sup>')}</div>`, ''));
      expect(occurrences(textOf(self), sentence(1, 'Paragraphe'))).toBe(1);
    });

    it('le lien de retour « ↩ » ne ramène pas le paragraphe qui appelle, et un lien vers la note d’une autre page ne change rien', () => {
      const inBody = body(call('footnote-1'));
      const html = withNotes(inBody, notesBox(google('footnote-1', noteText)));
      expect(occurrences(textOf(html), sentence(20, 'Appel'))).toBe(1);
      const other = withNotes(body('<sup><a href="https://autre.example/page#fn1">1</a></sup>'), `<div class="after"><p id="fn1">${noteText}</p></div>`);
      expect(textOf(other)).not.toContain(noteText);
    });

    it('des milliers de notes ne coûtent pas le carré', () => {
      const work = (n: number) => {
        const calls = Array.from({ length: n }, (_, i) => `<p>${sentence(i, 'Appel')}${call(`fn${i}`, String(i % 900))}</p>`).join('');
        const notes = `<div class="after"><ol>${Array.from({ length: n }, (_, i) => `<li id="fn${i}">${sentence(i, 'Note')}</li>`).join('')}</ol></div>`;
        const html = page(calls, notes);
        return domWork(() => { extractArticle(URL_, html); });
      };
      expect(work(600)).toBeLessThan(work(300) * 3);
    }, 60000);

    // Des notes qui partagent un bloc : le bloc revient une fois, avec les ancres de toutes ses notes.
    const note = (n: number) => `Auteur ${n}, Ouvrage inventé numéro ${n}, éditions du Bout du Monde, page ${n + 40}.`;
    const numbers = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
    const allCalls = (count: number) => body(numbers(count).map((n) => call(`fn${n}`, String(n))).join(' '));
    const shared: Array<[string, (count: number) => string]> = [
      ['une ancre vide avant chaque paragraphe', (count) => `<div class="refs"><div>${numbers(count).map((n) => `<a id="fn${n}"></a><p>${n}. ${note(n)}</p>`).join('')}</div></div>`],
      ['des ancres et des retours à la ligne dans un paragraphe', (count) => `<div class="refs"><p>${numbers(count).map((n) => `<a name="fn${n}"></a>${n}. ${note(n)}<br>`).join('')}</p></div>`],
      ['des ancres et des retours à la ligne dans une boîte', (count) => `<div class="refs">${numbers(count).map((n) => `<a name="fn${n}"></a>${n}. ${note(n)}<br>`).join('')}</div>`],
      ['un numéro porteur de l’ancre, dans un paragraphe', (count) => `<div class="refs"><p>${numbers(count).map((n) => `<span id="fn${n}">${n}</span> ${note(n)}`).join(' ')}</p></div>`],
      ['un numéro lié au texte', (count) => `<div class="refs"><p>${numbers(count).map((n) => `<a id="fn${n}" href="#source-fn${n}">${n}</a> ${note(n)}`).join('<br>')}</p></div>`],
      ['des ancres dans un encadré', (count) => `<aside>${numbers(count).map((n) => `<a id="fn${n}"></a><p>${n}. ${note(n)}</p>`).join('')}</aside>`],
    ];
    for (const [name, notes] of shared) {
      it(`${name} : 3 ou 40 notes s’affichent une fois chacune, dans l’ordre, et chaque appel y mène`, () => {
        for (const [count, whole] of [[3, true], [3, false], [40, true], [40, false]] as const) {
          // L'extraction entière, puis la garde seule : Readability n'a gardé que le corps.
          const html = whole ? extract(page(allCalls(count), notes(count))) : withNotes(allCalls(count), notes(count));
          const text = textOf(html);
          expect(numbers(count).map((n) => occurrences(text, note(n))), `${count} notes`).toEqual(numbers(count).map(() => 1));
          const places = numbers(count).map((n) => text.indexOf(note(n)));
          expect(places).toEqual([...places].sort((a, b) => a - b));
          if (!whole) for (const n of numbers(count)) {
            expect(all(html, `[id="fn${n}"], a[name="fn${n}"]`).length, `ancre ${n}`).toBe(1);
            expect(all(html, `a[href="#fn${n}"]`).length, `appel ${n}`).toBe(1);
          }
        }
      });
    }

    it('une note dans une autre s’affiche une fois', () => {
      const nested = `<div class="after"><ol><li id="fn1">${note(1)}<ol><li id="fn2">${note(2)}</li><li id="fn3">${note(3)}</li></ol></li><li id="fn4">${note(4)}</li></ol></div>`;
      const html = withNotes(allCalls(4), nested);
      for (const n of numbers(4)) {
        expect(occurrences(textOf(html), note(n)), `note ${n}`).toBe(1);
        expect(all(html, `[id="fn${n}"]`).length, `ancre ${n}`).toBe(1);
      }
    });

    it('une seule note appelée d’un bloc commun le ramène une fois ; le renvoi d’une note à une autre ne l’écarte pas', () => {
      const [, notes] = shared[0];
      const one = withNotes(body(call('fn2', '2')), notes(3));
      expect(occurrences(textOf(one), note(2))).toBe(1);
      const cross = notes(3).replace(note(1), `${note(1)} Voir la note <a href="#fn3">3</a>.`);
      const html = withNotes(allCalls(3), cross);
      expect(numbers(3).map((n) => occurrences(textOf(html), note(n)))).toEqual([1, 1, 1]);
    });

    it('un bloc de notes qui porte l’article, ou une partie de l’article, ne double rien', () => {
      const title = `${TITLE}<sup><a href="#fn1">1</a></sup>`;
      const marks = `<a id="fn1"></a><p>1. ${note(1)}</p><a id="fn2"></a><p>2. ${note(2)}</p>`;
      const article = paragraphs(1, 6);
      const seen = (html: string) => numbers(6).map((n) => occurrences(textOf(html), sentence(n, 'Paragraphe')));
      // Le conteneur de tout l'article, que seul le titre appelle.
      const whole = guardForTests({ page: doc(`<article><h1>${title}</h1><div class="post">${article}${marks}</div></article>`), result: result(article), title: TITLE, base: URL_ }).content;
      expect(seen(whole)).toEqual([1, 1, 1, 1, 1, 1]);
      expect(occurrences(textOf(whole), note(1))).toBeLessThanOrEqual(1);
      // Le même, les appels dans le texte.
      const calls = allCalls(2);
      const inText = extract(doc(`<article><h1>${TITLE}</h1><div class="post">${calls}${marks}</div></article>`));
      expect(occurrences(textOf(inText), sentence(1, 'Paragraphe'))).toBe(1);
      expect(occurrences(textOf(inText), note(1))).toBe(1);
      // Une partie de l'article devant les notes.
      const part = withNotes(allCalls(2), `<div class="end"><p>${sentence(1, 'Paragraphe')}</p>${marks}</div>`);
      expect(occurrences(textOf(part), sentence(1, 'Paragraphe'))).toBe(1);
      expect([1, 2].map((n) => occurrences(textOf(part), note(n)))).toEqual([1, 1]);
      // Une partie de l'article après les notes.
      const tail = withNotes(allCalls(2), `<div class="end">${marks}<p>${sentence(1, 'Paragraphe')}</p></div>`);
      expect(occurrences(textOf(tail), sentence(1, 'Paragraphe'))).toBe(1);
    });

    it('des centaines de notes dans un bloc, ou d’ancres vides dans un paragraphe, ne coûtent pas le carré', () => {
      const cost = (count: number, notes: string) => {
        const calls = numbers(count).map((n) => `<p>${sentence(n, 'Appel')}${call(`fn${n}`, String(n % 900))}</p>`).join('');
        const html = page(calls, notes);
        return domWork(() => { extractArticle(URL_, html); });
      };
      for (const [name, notes] of [...shared, ['des ancres vides', (count: number) => `<div class="refs"><p>${numbers(count).map((n) => `<a id="fn${n}"></a>`).join('')}${note(1)}</p></div>`] as const]) {
        expect(cost(600, notes(600)), name).toBeLessThan(cost(300, notes(300)) * 3);
      }
    }, 120000);

    it('une note dans un `<footer>`, une liste de définitions ou une ligne de tableau revient ; le pied de la page ne vient pas avec elle', () => {
      for (const after of [
        `<footer class="footnotes"><ol><li id="fn1">${noteText}</li></ol></footer>`,
        `<footer><p>Suivez-nous sur nos réseaux.</p><p id="fn1">1. ${noteText}</p></footer>`,
        `<dl><dt id="fn1">1</dt><dd>${noteText}</dd></dl>`,
        `<dl><dt><a id="fn1"></a>1</dt><dd>${noteText}</dd></dl>`,
        `<table><tr id="fn1"><td>1</td><td>${noteText}</td></tr></table>`,
      ]) {
        const html = extract(page(body(call('fn1')), after));
        expect(occurrences(textOf(html), noteText), after).toBe(1);
        expect(textOf(html), after).not.toContain(`1${noteText}`);
        expect(textOf(html), after).not.toContain('Suivez-nous');
        expect(all(html, '[id="fn1"]').length, after).toBe(1);
        expect(all(html, 'a[href="#fn1"]').length, after).toBe(1);
      }
      const comments = `<footer class="comments"><p id="fn1">${noteText}</p></footer>`;
      expect(textOf(extract(page(body(call('fn1')), comments)))).not.toContain(noteText);
    });

    // Un compteur de commentaires en exposant n'est pas un appel de note.
    it('un compteur de commentaires en exposant ne ramène pas les commentaires et ne s’affiche pas seul', () => {
      const reader = 'Marcel dit qu’il n’est pas du tout d’accord avec cet article, écrit trop vite à son goût.';
      for (const [id, title] of [['kommentare', 'Kommentare'], ['discussion', 'Discussion'], ['comentarios', 'Comentarios'], ['reacties', ''], ['kommentare-12', 'Kommentare (12)']]) {
        const section = `<section id="${id}">${title && `<h2>${title}</h2>`}<div><p>${reader}</p></div></section>`;
        const counter = `<sup><a href="#${id}">12</a></sup>`;
        expect(textOf(withNotes(paragraphs(1, 6), section, `${TITLE} ${counter}`)), `${id}, titre`).not.toContain('Marcel');
        expect(textOf(withNotes(body(counter), section)), `${id}, texte`).not.toContain('Marcel');
      }
      for (const sup of ['<sup class="comment-count"><a href="#comments">34</a></sup>', '<sup class="comment-count"><a href="#comment-34">34</a></sup>', '<sup class="social-count"><a href="#partages">34</a></sup>']) {
        const html = extract(post(`<div class="tools">${sup}</div>${paragraphs(1, 6)}`));
        expect(textOf(html), sup).not.toMatch(/(?:^|\s)34(?:\s|$)/);
      }
    });

    it('un appel en exposant dont l’ancre n’a pas un nom de note, mais porte son numéro, ramène sa note (Word, LibreOffice)', () => {
      for (const [id, text] of [['_ftn1', '[1]'], ['sdfootnote1sym', '1'], ['bib7', '7'], ['etoile', '*']]) {
        const html = withNotes(body(`<sup><a href="#${id}">${text}</a></sup>`), `<div class="after"><div id="${id}"><p>${noteText}</p></div></div>`);
        expect(occurrences(textOf(html), noteText), id).toBe(1);
      }
    });
  });

  // ── Le titre lié d'un produit classé ─────────────────────────────────
  // « 1/ <a>La centrale vapeur … à 299,00 € (-29 %)</a> » puis son texte
  // (Les Numériques) : un intertitre fait de liens passait pour une carte, et
  // les quatre textes se suivaient sans dire de quel produit ils parlent.
  describe(`${prefix}garde de non-perte — le titre lié d’un produit numéroté revient avec son texte (Les Numériques)`, () => {
    const text = (n: number) => paragraphs(n, 1, 'Produit');
    const lost = (heading: string, after = text(4)) => guard(`${paragraphs(1, 3)}${heading}${after}${paragraphs(5, 2)}`, `${paragraphs(1, 3)}${after}${paragraphs(5, 2)}`);

    it('« 1/ » puis le nom du produit en lien : le titre s’affiche au-dessus de son texte', () => {
      const html = lost('<h2 class="ed__a-t">1/ <a href="https://example.com/bon-plan-centrale">La centrale vapeur inventée à 299,00 € (-29 %)</a></h2>');
      expect(headings(html)).toEqual(['1/ La centrale vapeur inventée à 299,00 € (-29 %)']);
      expect(textOf(html).indexOf('1/ La centrale')).toBeLessThan(textOf(html).indexOf(sentence(4, 'Produit')));
      for (const rank of ['2.', 'N° 3 :', '#4 –', '5)']) expect(headings(lost(`<h3>${rank} <a href="/p">Un casque inventé</a></h3>`)), rank).toEqual([`${rank} Un casque inventé`]);
    });

    // Formes qui pourraient casser : tout autre intertitre lié reste dehors.
    it('« À lire : », un intertitre lié sans numéro, une icône, une date, un renvoi (The Verge) restent dehors', () => {
      for (const heading of [
        '<h3>À lire : <a href="/autre">Un autre article du site, au titre long</a></h3>',
        '<h2><a href="/autre">Un autre article du site, au titre long</a></h2>',
        '<h2><a href="/autre">1/ Un autre article du site, au titre long</a></h2>',
        '<h3>★ <a href="/autre">Un autre article du site, au titre long</a></h3>',
        '<h3>12/11/2026 <a href="/autre">Un autre article du site, au titre long</a></h3>',
        '<h3>Read our <a href="/autre">full review of this very product</a></h3>',
      ]) expect(headings(lost(heading)), heading).toEqual([]);
    });

    it('un titre numéroté dans une carte, suivi d’un lien ou placé après le corps reste dehors', () => {
      expect(headings(lost('<article class="card"><h3>1/ <a href="/autre">Un autre article du site, au titre long</a></h3></article>'))).toEqual([]);
      const top = '<div class="top"><h3>1/ <a href="/a">Un premier article du site</a></h3><h3>2/ <a href="/b">Un deuxième article du site</a></h3><p><a href="/tous">Tous les articles les plus lus</a></p></div>';
      expect(headings(guard(`${paragraphs(1, 6)}${top}`, paragraphs(1, 6)))).toEqual([]);
      expect(headings(lost(top, ''))).toEqual([]);
    });
  });

  // ── Un bloc remis à côté d'une boîte repliée ─────────────────────────
  // tech-wd : le sommaire est un `<nav><details>` replié en tête du corps, et
  // le chapeau, la date et la photo remis avant lui y entraient : l'article
  // s'ouvrait sur un sommaire fermé qui les cachait. Clubic : la conclusion
  // après la FAQ entrait dans la dernière réponse.
  describe(`${prefix}garde de non-perte — un bloc remis ne tombe pas dans une boîte repliée qui n’est pas la sienne (tech-wd, Clubic)`, () => {
    const lede = `<p class="lede">${sentence(80, 'Chapeau')}</p>`;
    const photo = '<figure><img src="https://example.com/une.jpg" width="1200" height="675"></figure>';
    const toc = (box = 'nav') => `<${box}><details><summary id="toc-title">Dans cet article</summary><ol><li><a href="#a">Une première partie de l’article</a></li><li><a href="#b">Une deuxième partie de l’article</a></li></ol></details></${box}>`;
    const faq = (n: number, answer = `<p>${sentence(n, 'Réponse')}</p>`) => `<details><summary>${sentence(n, 'Question')}</summary>${answer}</details>`;
    const boxed = (html: string, needle: string) => all(html, 'details, nav').some((box) => norm(box.textContent).includes(needle));

    it('le chapeau et la photo remis avant un sommaire replié restent devant lui', () => {
      const inBody = `${toc()}${paragraphs(1, 6)}`;
      const html = guardForTests({ page: doc(`<article><h1>${TITLE}</h1>${lede}${photo}<div class="post-content">${inBody}</div></article>`), result: result(inBody), title: TITLE, base: URL_ }).content;
      expect(textOf(html).startsWith(sentence(80, 'Chapeau'))).toBe(true);
      expect(boxed(html, sentence(80, 'Chapeau'))).toBe(false);
      expect(all(html, 'details img, nav img').length).toBe(0);
      expect(all(html, 'img').length).toBe(1);
    });

    it('un sommaire `<nav>` sans `<details>` ne prend pas non plus le chapeau', () => {
      const nav = '<nav class="toc"><p>Dans cet article, deux parties à lire ce matin</p><ol><li>Une première partie de l’article</li></ol></nav>';
      const inBody = `${nav}${paragraphs(1, 6)}`;
      const html = guardForTests({ page: doc(`<article><h1>${TITLE}</h1>${lede}<div class="post-content">${inBody}</div></article>`), result: result(inBody), title: TITLE, base: URL_ }).content;
      expect(textOf(html).startsWith(sentence(80, 'Chapeau'))).toBe(true);
      expect(boxed(html, sentence(80, 'Chapeau'))).toBe(false);
    });

    it('la conclusion remise après une FAQ reste hors de la dernière réponse, dans l’ordre (Clubic)', () => {
      const inBody = `${paragraphs(1, 5)}${faq(31)}`;
      const html = guard(`${inBody}${paragraphs(40, 2, 'Conclusion')}`, inBody);
      for (const n of [40, 41]) {
        expect(occurrences(textOf(html), sentence(n, 'Conclusion'))).toBe(1);
        expect(boxed(html, sentence(n, 'Conclusion'))).toBe(false);
      }
      const text = textOf(html);
      expect(text.indexOf(sentence(40, 'Conclusion'))).toBeLessThan(text.indexOf(sentence(41, 'Conclusion')));
    });

    // Formes qui pourraient casser : ce qui appartient à la boîte y reste.
    it('la question et la réponse perdues d’une FAQ reviennent dans leur propre boîte', () => {
      const page = `${paragraphs(1, 4)}${faq(30)}${faq(31, `<p>${sentence(31, 'Réponse')}</p><p>${sentence(32, 'Réponse')}</p>`)}${faq(33)}${paragraphs(5, 2)}`;
      const noQuestion = page.replace(`<summary>${sentence(30, 'Question')}</summary>`, '');
      const noAnswer = page.replace(`<p>${sentence(32, 'Réponse')}</p>`, '');
      for (const [kept, back, home] of [[noQuestion, sentence(30, 'Question'), sentence(30, 'Réponse')], [noAnswer, sentence(32, 'Réponse'), sentence(31, 'Réponse')]]) {
        const html = guard(page, kept);
        const box = all(html, 'details').filter((d) => norm(d.textContent).includes(back));
        expect(box.length, back).toBe(1);
        expect(norm(box[0].textContent)).toContain(home);
        expect(all(html, 'details').length).toBe(3);
      }
    });

    it('un bloc remis dans une boîte emboîtée y reste ; un bloc de la boîte du dehors reste hors de celle du dedans', () => {
      const inner = `<details><summary>${sentence(51, 'Question')}</summary><p>${sentence(51, 'Réponse')}</p></details>`;
      const page = `${paragraphs(1, 3)}<details><summary>${sentence(50, 'Question')}</summary><p>${sentence(50, 'Réponse')}</p>${inner}<p>${sentence(52, 'Réponse')}</p></details>${paragraphs(4, 3)}`;
      const html = guard(page, page.replace(`<p>${sentence(52, 'Réponse')}</p>`, ''));
      const [outer, nested] = all(html, 'details');
      expect(norm(outer.textContent)).toContain(sentence(52, 'Réponse'));
      expect(norm(nested.textContent)).not.toContain(sentence(52, 'Réponse'));
    });

    it('un article entier dans un `<details>` y garde le bloc remis', () => {
      const wrap = (inner: string) => `<details open><summary>Lire l’article</summary>${inner}</details>`;
      const html = guard(wrap(`${paragraphs(1, 3)}<p class="lost">${sentence(60, 'Perdu')}</p>${paragraphs(4, 3)}`), wrap(`${paragraphs(1, 3)}${paragraphs(4, 3)}`));
      expect(norm(all(html, 'details')[0].textContent)).toContain(sentence(60, 'Perdu'));
    });
  });

  // ── Un sommaire qui vise le bloc d'une partie, pas son intertitre ────
  // OpenAI (EIM-1) : `<div id="41-a-closer-look">…<h4>2.4.1 A closer look
  // …</h4></div>`. Readability écarte le bloc, la garde remettait l'intertitre
  // sans l'ancre : 36 liens sur 37 quittaient l'article pour la page du site.
  describe(`${prefix}un lien interne vers une partie dont le bloc portait l’ancre reste dans l’article (OpenAI)`, () => {
    const part = (id: string, title: string, from: number, attrs = '') =>
      `<div class="page-header" id="${id}"><div class="col"><div class="wrap"><h2${attrs}><span>${title}</span></h2></div></div></div><div class="col">${paragraphs(from, 2)}</div>`;
    const page = (inner: string) => doc(`<article><h1>${TITLE}</h1><div class="post-content">${inner}</div></article>`);
    const see = (id: string, text = 'cette partie') => `<p>${sentence(90, 'Renvoi')} Voir <a href="#${id}">${text}</a> plus loin.</p>`;
    const link = (html: string, text = 'cette partie') => all(html, 'a').find((a) => norm(a.textContent) === text)?.getAttribute('href');
    /** L'intertitre où mène l'ancre (elle peut être un repère vide posé dedans), ou le bloc visé. */
    const target = (html: string, id: string) => {
      const el = all(html, `[id="${id}"]`)[0];
      return norm((el?.closest('h1, h2, h3, h4, h5, h6') ?? el)?.textContent);
    };

    it('le lien mène à l’intertitre de la partie, dans l’article', () => {
      const html = extract(page(`${see('41-premiere')}${part('41-premiere', 'Une première partie', 1)}${part('42-seconde', 'Une seconde partie', 3)}`));
      expect(link(html)).toBe('#41-premiere');
      expect(target(html, '41-premiere')).toContain('Une première partie');
      expect(headings(html)).toEqual(['Une première partie', 'Une seconde partie']);
    });

    it('un intertitre qui a déjà son ancre la garde, et le lien y mène', () => {
      const html = extract(page(`${see('partie-1')}${part('partie-1', 'Une première partie', 1, ' id="titre-1"')}${part('p2', 'Une seconde partie', 3)}`));
      const href = link(html)!;
      expect(href.startsWith('#')).toBe(true);
      expect(target(html, href.slice(1))).toContain('Une première partie');
    });

    it('un bloc visé dans un bloc visé, et une partie qui s’ouvre sur une image, mènent à leur intertitre', () => {
      const nested = `<div class="page-header" id="dehors"><div class="page-header" id="dedans"><h2>Une première partie</h2></div></div>${paragraphs(1, 2)}`;
      const html = extract(page(`${see('dehors')}${see('dedans', 'ce bloc')}${nested}${paragraphs(3, 3)}`));
      for (const href of [link(html), link(html, 'ce bloc')]) {
        expect(href?.startsWith('#')).toBe(true);
        expect(target(html, href!.slice(1))).toContain('Une première partie');
      }
      const image = `<div class="page-header" id="image"><img src="https://example.com/a.jpg" width="800" height="500"><h2>Une première partie</h2></div>${paragraphs(1, 2)}`;
      expect(link(extract(page(`${see('image')}${image}${paragraphs(3, 3)}`)))).toBe('#image');
    });

    // Formes qui pourraient casser : ne jamais mener au mauvais endroit.
    it('deux parties au même intertitre gardent chacune la leur ; un bloc qui ne s’ouvre pas sur son intertitre, ou absent, ne trompe pas', () => {
      const twice = extract(page(`${see('v2')}${part('v1', 'Verdict', 1)}${part('v2', 'Verdict', 3)}`));
      expect(headings(twice)).toEqual(['Verdict', 'Verdict']);
      expect(link(twice)).toBe('#v2');
      expect(all(twice, 'h2').map((h) => h.getAttribute('id'))).toEqual([null, 'v2']);
      const text = `<div class="page-header" id="bloc"><div><p>${sentence(70, 'Avant')}</p></div><h2>Une première partie</h2></div>${paragraphs(1, 2)}`;
      const html = extract(page(`${see('bloc')}${text}${paragraphs(3, 3)}`));
      expect(['#bloc', `${URL_}#bloc`]).toContain(link(html));
      if (link(html) === '#bloc') expect(target(html, 'bloc')).toContain(sentence(70, 'Avant'));
      expect(link(extract(page(`${see('absente')}${paragraphs(1, 6)}`)))).toBe(`${URL_}#absente`);
    });

    it('un intertitre qui porte l’ancre de sa partie, et un lien vers une autre page, ne changent pas', () => {
      const own = extract(page(`${see('ici')}<h2 id="ici">Une première partie</h2>${paragraphs(1, 6)}`));
      expect(link(own)).toBe('#ici');
      expect(target(own, 'ici')).toBe('Une première partie');
      const away = extract(page(`<p>${sentence(90, 'Renvoi')} Voir <a href="https://example.com/autre#p1">cette partie</a>.</p>${part('p1', 'Une première partie', 1)}${paragraphs(5, 3)}`));
      expect(link(away)).toBe('https://example.com/autre#p1');
    });

    it('des milliers de parties visées ne coûtent pas le carré', () => {
      const html = (n: number) => page(`<ul>${Array.from({ length: n }, (_, i) => `<li><a href="#p${i}">Partie ${i}</a></li>`).join('')}</ul>${Array.from({ length: n }, (_, i) => `<div class="page-header" id="p${i}"><div><h2>Partie numéro ${i}</h2></div></div>${paragraph(i)}`).join('')}`);
      const work = (n: number) => { const source = html(n); return domWork(() => { extractArticle(URL_, source); }); };
      expect(work(400)).toBeLessThan(work(200) * 3);
    }, 60000);
  });

  // ── « Publicité, votre contenu continue ci-dessous » (Les Numériques) ─
  // Le libellé d'un emplacement publicitaire vide, au milieu du texte. Seul un
  // bloc dont c'est TOUT le texte sort, avec l'étiquette « Publicité » qui
  // ferme le même emplacement.
  describe(`${prefix}le libellé « Publicité, votre contenu continue ci-dessous » sort, rien d’autre (Les Numériques)`, () => {
    const notice = 'Publicité, votre contenu continue ci-dessous';
    const slot = (text = notice) => `<div data-ad="300_atf" class="ln__a-dp"> <span class="ln__a-dc__lbl">${text}</span> <div class="ln__a-dc__cntnt" id="300_atf"></div></div>`;
    const inBody = (inner: string) => textOf(extract(post(`${paragraphs(1, 3)}${inner}${paragraphs(4, 3)}`)));

    it('le libellé ne s’affiche plus, le texte autour reste', () => {
      for (const inner of [slot(), slot(` ${notice.replace(' ci', '&nbsp;ci')}\n`), `<p class="ad-label">${notice}</p>`]) {
        const text = inBody(inner);
        expect(text, inner).not.toContain('votre contenu continue');
        for (let n = 1; n <= 6; n++) expect(text).toContain(sentence(n, 'Paragraphe'));
      }
    });

    it('l’étiquette « Publicité » du même emplacement sort avec lui, un « Publicité » d’ailleurs reste', () => {
      const closed = `<div data-ad="300_atf"><span class="ln__a-dc__lbl">${notice}</span> <div id="300_atf"></div> <span class="ln__a-dc__lbl" id="ad-label">Publicité</span></div>`;
      expect(inBody(closed)).not.toContain('Publicité');
      const text = inBody(`${closed}<h2>Publicité</h2><p>${sentence(25, 'Marché')}</p>`);
      expect(occurrences(text, 'Publicité')).toBe(1);
    });

    // Formes qui pourraient casser : la phrase citée, ou collée à un texte de l'article.
    it('la phrase citée dans un paragraphe, une citation, une légende, un intertitre, du code ou une liste reste', () => {
      for (const inner of [
        `<p>${sentence(20, 'Essai')} Le site affiche « ${notice} » entre deux paragraphes.</p>`,
        `<p>Le site affiche <span>${notice}</span> entre deux paragraphes, et c’est tout ce qu’on y voit.</p>`,
        `<blockquote><p>${notice}</p></blockquote>`,
        `<figure><img src="https://example.com/a.jpg" width="800" height="500"><figcaption>${notice}</figcaption></figure>`,
        `<h2>${notice}</h2>`,
        `<pre><code>&lt;b&gt;<span>${notice}</span>&lt;/b&gt;</code></pre>`,
        `<ul><li><span>${notice}</span></li><li>${sentence(21, 'Entrée')}</li></ul>`,
        `<table><caption><span>${notice}</span></caption><tr><td>${sentence(21, 'Case')}</td><td>${sentence(22, 'Case')}</td></tr></table>`,
        `<dl><dt>Le libellé</dt><dd><span>${notice}</span></dd></dl>`,
        `<details><summary><span>${notice}</span></summary><p>${sentence(21, 'Repli')}</p></details>`,
      ]) expect(inBody(inner), inner).toContain(notice);
    });

    it('un bloc qui dit autre chose, même proche, reste', () => {
      for (const other of ['La publicité, votre contenu continue ci-dessous, vue par les lecteurs', 'Votre contenu continue ci-dessous']) expect(inBody(`<p>${other}</p>`)).toContain(other);
    });

    it('des centaines d’emplacements ne coûtent pas le carré', () => {
      const cost = (count: number) => {
        const slots = Array.from({ length: count }, (_, n) => `<div class="slot"><span>${notice}</span><span>Publicité</span></div>${n % 10 ? '' : paragraph(n + 200)}`).join('');
        const html = post(`${paragraphs(1, 6)}${slots}`);
        return domWork(() => { extractArticle(URL_, html); });
      };
      expect(cost(600)).toBeLessThan(cost(300) * 3);
    }, 120000);
  });

  // ── L'encart « Livres blancs » du Monde Informatique ─────────────────
  // `div.bloc-container` > `h3` et une liste de liens `a.title.sponsor`, dans
  // le corps : Readability le gardait au milieu de l'article.
  describe(`${prefix}un encart fait seulement de liens sponsorisés sort de l’article (Le Monde Informatique)`, () => {
    const link = (n: number, cls = 'title sponsor') => `<a class="${cls}" href="https://example.com/livre-blanc/${n}">Livre blanc inventé numéro ${n}, pour les entreprises</a>`;
    const box = (cls?: string) => `<div class="bloc-border-top">\n\t<div class="border"></div>\n\t<div class="bloc-container">\n\t\t<h3>Livres blancs</h3>\n\t\t<ul>${[1, 2, 3].map((n) => `\n\t\t\t<li>${link(n, cls)}</li>`).join('')}\n\t\t</ul>\n\t</div>\n</div>`;
    const inBody = (inner: string) => textOf(extract(post(`${paragraphs(1, 3)}${inner}${paragraphs(4, 3)}`)));

    it('l’encart et son intertitre sortent, le texte autour reste', () => {
      const text = inBody(box());
      expect(text).not.toContain('Livre blanc inventé');
      expect(text).not.toContain('Livres blancs');
      for (let n = 1; n <= 6; n++) expect(text).toContain(sentence(n, 'Paragraphe'));
    });

    // Formes qui pourraient casser : un lien sponsorisé dans l'article, une liste qui est l'article.
    it('un lien sponsorisé dans une phrase, un bloc qui mêle d’autres liens ou du texte, des liens `rel="sponsored"` restent', () => {
      expect(inBody(`<p>${sentence(20, 'Essai')} Voir ${link(7)}.</p>`)).toContain('Livre blanc inventé numéro 7');
      expect(inBody(`<div class="box"><h3>À lire</h3><ul><li>${link(1)}</li><li>${link(2, 'title')}</li></ul><p>${sentence(22, 'Mêlé')}</p></div>`)).toContain('Livre blanc inventé numéro 2');
      expect(inBody(`<div class="box"><h3>Nos choix</h3><p>${sentence(23, 'Avis')}</p><ul><li>${link(1)}</li><li>${link(2)}</li></ul></div>`)).toContain(sentence(23, 'Avis'));
      const shown = extract(post(`${paragraphs(1, 3)}<div class="box"><h3>Livres blancs</h3><img src="https://example.com/schema.jpg" width="800" height="500"><ul><li>${link(1)}</li><li>${link(2)}</li></ul></div>${paragraphs(4, 3)}`));
      expect(all(shown, 'img').length).toBe(1);
      const offers = `<ul>${[1, 2].map((n) => `<li><a rel="sponsored" href="https://shop.example/${n}">Offre ${n}</a> : ${sentence(30 + n, 'Offre')}</li>`).join('')}</ul>`;
      expect(inBody(offers)).toContain(sentence(31, 'Offre'));
    });

    it('un article qui est cette liste de liens la garde', () => {
      const items = Array.from({ length: 12 }, (_, n) => `<li>${link(n)}</li>`).join('');
      const page = doc(`<article><h1>${TITLE}</h1><div class="post-content"><p>${sentence(1, 'Paragraphe')}</p><h3>Les livres blancs du mois</h3><ul>${items}</ul></div></article>`);
      expect(textOf(extract(page))).toContain('Livre blanc inventé numéro 11');
    });

    it('plusieurs encarts dans un court article ne le vident pas ; des centaines de liens, avec ou sans intertitre, ne coûtent pas le carré', () => {
      const boxes = (count: number) => Array.from({ length: count }, (_, n) => `<div class="box"><h3>Livres blancs</h3><ul><li>${link(2 * n)}</li><li>${link(2 * n + 1)}</li></ul></div>`).join('');
      const short = textOf(extract(doc(`<article><h1>${TITLE}</h1><div class="post-content"><p>${sentence(1, 'Paragraphe')}</p>${boxes(6)}</div></article>`)));
      expect(short).toContain(sentence(1, 'Paragraphe'));
      expect(short).toContain('Livre blanc inventé numéro 11');
      const cost = (inner: string) => {
        const html = post(`${paragraphs(1, 6)}${inner}`);
        return domWork(() => { extractArticle(URL_, html); });
      };
      const bare = (count: number) => Array.from({ length: count }, (_, n) => `<div>${link(n)}</div>`).join('');
      for (const many of [boxes, bare]) expect(cost(many(600))).toBeLessThan(cost(many(300)) * 3);
    }, 120000);
  });

  // ── Deux sections égales par hasard ──────────────────────────────────
  // Un comparatif : « Téléphone A », « Prix : 49 euros », « Téléphone B »,
  // « Prix : 49 euros ». La seconde section « Prix », égale à la première,
  // passait pour une copie de mise en page : le téléphone B perdait son prix.
  describe(`${prefix}garde de non-perte — une section égale à une autre par hasard revient quand celle d’avant ne l’est pas`, () => {
    const sec = (title: string, inner: string) => `<h2 class="s">${title}</h2>${inner}`;
    const intro = sec('Présentation', paragraphs(1, 3));
    const phone = (name: string, price = '49') => `<div class="fiche ${name}">${sec(`Téléphone ${name}`, `<p>${sentence(60, `Modèle ${name}`)}</p>`)}${sec('Prix', `<p><b>${price}</b> euros</p>`)}</div>`;
    const plain = (html: string) => html.replace(/ class="[^"]*"/g, '');

    it('le prix du second téléphone revient, égal à celui du premier', () => {
      const html = guard(`${intro}${phone('A')}${phone('B')}`, plain(`${intro}${phone('A')}`));
      expect(headings(html)).toEqual(['Présentation', 'Téléphone A', 'Prix', 'Téléphone B', 'Prix']);
      expect(occurrences(textOf(html), '49 euros')).toBe(2);
    });

    it('trois téléphones au même prix, dont deux perdus : chacun garde le sien', () => {
      const html = guard(`${intro}${phone('A')}${phone('B')}${phone('C')}`, plain(`${intro}${phone('A')}`));
      expect(headings(html).filter((h) => h === 'Prix')).toHaveLength(3);
      expect(occurrences(textOf(html), '49 euros')).toBe(3);
    });

    // Formes qui pourraient casser : les vraies copies de mise en page restent uniques.
    it('deux sections de suite, copiées entières pour le bureau, ne reviennent pas une seconde fois', () => {
      const pair = `${sec('Fiche', `<p>${sentence(70, 'Fiche')}</p>`)}${sec('Prix', '<p><b>49</b> euros</p>')}`;
      const kept = guard(`${intro}<div class="m">${pair}</div><div class="d">${pair}</div>`, plain(`${intro}${pair}`));
      expect(headings(kept)).toEqual(['Présentation', 'Fiche', 'Prix']);
      const lost = guard(`${intro}<div class="m">${pair}</div><div class="d">${pair}</div>`, plain(intro));
      expect(headings(lost)).toEqual(['Présentation', 'Fiche', 'Prix']);
    });

    it('un prix différent revient, et une page sans rien de perdu ne change pas', () => {
      const other = guard(`${intro}${phone('A')}${phone('B', '59')}`, plain(`${intro}${phone('A')}`));
      expect(textOf(other)).toContain('59 euros');
      const whole = plain(`${intro}${phone('A')}${phone('B')}`);
      expect(headings(guard(`${intro}${phone('A')}${phone('B')}`, whole))).toEqual(['Présentation', 'Téléphone A', 'Prix', 'Téléphone B', 'Prix']);
    });
  });

  // ── Le titre répété en tête, hors de l'alphabet latin ────────────────
  // Readability retire l'intertitre qui répète le titre, mais découpe les mots
  // avec `/\W+/` : en arabe, en russe ou en japonais, il n'en trouvait aucun,
  // et l'article s'ouvrait sur son titre, déjà affiché par le lecteur.
  describe(`${prefix}le titre répété en tête de l’article sort aussi hors de l’alphabet latin`, () => {
    const page = (title: string, heading: string, inner = '', suffix = ' - Site') =>
      doc(`<div class="post">${heading}${paragraphs(1, 3)}${inner}${paragraphs(4, 3)}</div>`, `<title>${title}${suffix}</title>`);
    const titles: Array<[string, string]> = [
      ['arabe', 'ميتا تطلق وكيل الذكاء الاصطناعي الجديد في السعودية والإمارات'],
      ['russe', 'Новый телефон получил большую батарею и яркий экран'],
      ['grec', 'Το νέο τηλέφωνο έχει μεγάλη μπαταρία και φωτεινή οθόνη'],
      ['hébreu', 'הטלפון החדש מגיע עם סוללה גדולה ומסך בהיר במיוחד'],
      ['japonais', '新しいスマートフォンは大きな電池と明るい画面を備えています'],
      ['persan, avec un nom latin', 'گوشی جدید iPhone 17 با باتری بزرگ و نمایشگر روشن معرفی شد'],
    ];

    for (const [name, title] of titles) {
      it(`${name} : un \`<h1>\` ou un \`<h2>\` au texte du titre ne s’affiche pas dans l’article`, () => {
        for (const tag of ['h1', 'h2']) {
          const html = extract(page(title, `<${tag}>${title}</${tag}>`));
          expect(headings(html), tag).toEqual([]);
          expect(textOf(html)).toContain(sentence(1, 'Paragraphe'));
        }
      });
    }

    // Formes qui pourraient casser : un intertitre proche du titre, ou fait de quelques-uns de ses mots.
    it('un intertitre fait de quelques mots du titre, ou qui dit autre chose, reste', () => {
      const title = 'مقارنة بين هاتف سامسونج الجديد وهاتف أبل الجديد في السعر والكاميرا';
      const html = extract(page(title, `<h1>${title}</h1>`, `<h2>هاتف سامسونج الجديد</h2>${paragraphs(20, 1)}<h2>كيف تختار الهاتف المناسب لك؟</h2>`));
      expect(headings(html)).toEqual(['هاتف سامسونج الجديد', 'كيف تختار الهاتف المناسب لك؟']);
      const russian = 'Новый телефон получил большую батарею и яркий экран';
      expect(headings(extract(page(russian, '', '<h2>Большую батарею хвалят</h2>')))).toEqual(['Большую батарею хвалят']);
      expect(headings(extract(page('新しいスマートフォンは大きな電池を備えています', '', '<h2>大きな電池</h2>')))).toEqual(['大きな電池']);
    });

    it('un intertitre qui n’est qu’un extrait du titre reste, même long, avec ou sans `<h1>`', () => {
      for (const [title, part] of [
        ['アップル、折りたたみスマートフォンを発表 価格は30万円', '折りたたみスマートフォンを発表'],
        ['苹果发布新款折叠屏手机，售价一万元起', '苹果发布新款折叠屏手机'],
        ['Новый телефон получил большую батарею и яркий экран', 'Новый телефон получил большую батарею'],
        ['ميتا تطلق وكيل الذكاء الاصطناعي الجديد في السعودية والإمارات', 'ميتا تطلق وكيل الذكاء الاصطناعي الجديد'],
        ['애플, 접이식 스마트폰 공개 가격은 이백만 원부터', '애플, 접이식 스마트폰 공개'],
      ]) {
        for (const h1 of ['', `<h1>${title}</h1>`]) expect(headings(extract(page(title, h1, `<h2>${part}</h2>`))), part).toEqual([part]);
      }
    });

    it('un extrait en tête du texte reste, et l’intertitre au texte du titre reste au milieu', () => {
      const title = 'アップル、折りたたみスマートフォンを発表 価格は30万円';
      expect(headings(extract(page(title, '<h2>折りたたみスマートフォンを発表</h2>')))).toEqual(['折りたたみスマートフォンを発表']);
      // Readability coupe un titre à son dernier « : » ou « - » : la partie gardée n'est pas tout le titre.
      for (const [whole, part] of [['苹果公司 - 新款折叠屏手机的完整评测与价格', '苹果公司'], ['Обзор: Новый телефон получил большую батарею', 'Новый телефон получил большую батарею']]) {
        expect(headings(extract(page(whole, '', `<h2>${part}</h2>`, ''))), whole).toEqual([part]);
      }
    });

    it('un intertitre dont seuls les mots latins sont dans le titre reste (« iPhone 17 »)', () => {
      const title = 'گوشی جدید iPhone 17 با باتری بزرگ و نمایشگر روشن معرفی شد';
      expect(headings(extract(page(title, '', '<h2>کدام iPhone 17 را بخریم؟</h2>')))).toEqual(['کدام iPhone 17 را بخریم؟']);
    });

    it('en français et en anglais, la règle de Readability ne change pas', () => {
      const title = 'Le nouveau téléphone reçoit une grande batterie et un écran lumineux';
      expect(headings(extract(page(title, `<h1>${title}</h1>`)))).toEqual([]);
      expect(headings(extract(page(title, '', '<h2>Une batterie qui tient deux jours</h2>')))).toEqual(['Une batterie qui tient deux jours']);
      expect(headings(extract(page(title, '', '<h2>iPhone 17</h2>')))).toEqual(['iPhone 17']);
    });
  });

  // ── Un appel de note dont l'id porte un mot que Readability écarte ───
  // Wikipédia, « United States » : `<sup id="cite_ref-socialmobility_564-0">`.
  // Readability l'ôte (« social »), la garde ne reconnaissait plus le
  // paragraphe, fait d'une seule longue phrase, et le remettait en double.
  describe(`${prefix}un appel de note dont l’id dit « social » reste, et son paragraphe ne se double pas (Wikipédia)`, () => {
    const ref = (name: string, n: number) => `<sup id="cite_ref-${name}_${n}-0" class="reference"><a href="#cite_note-${name}-${n}">[${n}]</a></sup>`;
    const notes = (...names: Array<[string, number]>) => `<ol class="references">${names.map(([name, n]) => `<li id="cite_note-${name}-${n}">${sentence(n, 'Source')}</li>`).join('')}</ol>`;
    const long = 'Le pays compte parmi les plus riches de la planète par habitant';
    const rest = 'et ses habitants changent moins souvent de niveau de vie que ceux des autres pays développés';

    for (const word of ['socialmobility', 'comment', 'sidebar', 'related', 'footer', 'sponsor']) {
      it(`« ${word} » dans l’id : l’appel reste, le paragraphe s’affiche une fois`, () => {
        const html = extract(post(`${paragraphs(1, 3)}<p>${long}.${ref(word, 564)} ${rest}.${ref('ocde', 565)}</p>${paragraphs(4, 3)}${notes([word, 564], ['ocde', 565])}`));
        const text = textOf(html);
        expect(occurrences(text, long)).toBe(1);
        expect(text).toContain('[564]');
        expect(all(html, 'a').find((a) => norm(a.textContent) === '[564]')?.getAttribute('href')?.endsWith(`#cite_note-${word}-564`)).toBe(true);
        expect(all(html, 'sup').every((sup) => !sup.getAttribute('class'))).toBe(true);
      });
    }

    // Formes qui pourraient casser : un exposant qui n'est pas un appel de note.
    it('un exposant sans appel de note, un bouton de partage en exposant, ne sont pas retenus par cette règle', () => {
      const html = extract(post(`${paragraphs(1, 3)}<p>${sentence(20, 'Exposant')} <sup id="social-share"><a href="https://social.example/share">Partager</a></sup> 10<sup>3</sup> mètres.</p>${paragraphs(4, 3)}`));
      expect(textOf(html)).not.toContain('Partager');
      expect(textOf(html)).toContain('103 mètres');
    });

    it('un appel de note masqué, ou dans un bloc de commentaires, ne revient pas', () => {
      const html = extract(post(`${paragraphs(1, 6)}<div class="comments"><p>${sentence(30, 'Lecteur')}${ref('social', 7)}</p></div>`));
      expect(textOf(html)).not.toContain('Lecteur');
      const hidden = extract(post(`${paragraphs(1, 3)}<p>${sentence(20, 'Phrase')}<sup id="cite_ref-social_8-0" style="display:none"><a href="#cite_note-8">[8]</a></sup></p>${paragraphs(4, 3)}`));
      expect(textOf(hidden)).not.toContain('[8]');
    });
  });

  // ── La planche des notes, montrée entière (Les Numériques, 1.12.0) ───
  // Une seule image porte toutes les étoiles ; la page n'en montre qu'une
  // tranche, par sa feuille de style. L'article la montrait entière.
  describe(`${prefix}planche de notes — l’image devient la note que la page écrit`, () => {
    const sheet = 'https://cdn.example.com/build/img/png/rating_ed_v2@x1.png';
    const image = (src: string, alt?: string, extra = '') => `<img src="${src}"${alt === undefined ? '' : ` alt="${alt}"`}${extra}>`;
    const inBody = (inner: string) => extract(post(`${paragraphs(1, 4)}${inner}${paragraphs(5, 4)}`));
    const sources = (html: string) => all(html, 'img').map((img) => img.getAttribute('src'));

    /** Le cadre des Numériques : seule dans une boîte qui dit la même note en classe, seule elle aussi. */
    const frame = (src: string, grade: string, alt = `Note de la rédaction: ${grade} sur 5`, extra = ` srcset="${src.replace('@x1', '@x2')} 2x"`) =>
      `<div class="ln__a-nt"><div class="ln__a-nt__inner is--${grade.replace(',', '-')} is--ed">${image(src, alt, extra)}</div></div>`;

    it('sous un critère : la note seule ; sans rien avant elle : son texte entier ; aucune planche', () => {
      const html = inBody(`<div><span>Écran</span>${frame(sheet, '4,5')}</div><div><span>Son</span>${frame(sheet, '3')}</div><h2>Verdict</h2><div class="ln__m-rtg">${frame(sheet, '5')}</div>`);
      expect(sources(html)).toEqual([]);
      expect(textOf(html)).toMatch(/Écran ?4,5 sur 5/);
      expect(textOf(html)).toMatch(/Son ?3 sur 5/);
      expect(textOf(html)).toMatch(/Verdict ?Note de la rédaction: 5 sur 5/);
      expect(occurrences(textOf(html), 'Note de la rédaction')).toBe(1);
    });

    it('« Note de la rédaction » écrit juste avant ne se répète pas', () => {
      const html = inBody(`<div><div>Note de la rédaction</div>${frame(sheet, '3,5')}</div>`);
      expect(textOf(html)).toMatch(/Note de la rédaction ?3,5 sur 5/);
      expect(occurrences(textOf(html), 'Note de la rédaction')).toBe(1);
      // Le même libellé, une boîte plus haut (test du Duux Bora 12L).
      const higher = textOf(inBody(`<div><span>Note de la rédaction</span><div class="ln__m-rtg">${frame(sheet, '3,5')}</div></div>`));
      expect(higher).toMatch(/Note de la rédaction ?3,5 sur 5/);
      expect(occurrences(higher, 'Note de la rédaction')).toBe(1);
      // Après un paragraphe, rien ne dit ce qu'est « 3,5 sur 5 » : le texte entier.
      expect(textOf(inBody(`<div>${paragraph(20)}${frame(sheet, '3,5')}</div>`))).toContain('Note de la rédaction: 3,5 sur 5');
    });

    it('le nombre seul au-dessus du chapeau (« 5 » de `ed__a-hg`) sort', () => {
      const counter = '<div class="ed__a-hg"><span class="ln__body-sm">5</span></div>';
      const lede = `<header class="ed__cntnr"><p class="ed__a-h">${sentence(30, 'Chapeau')}</p></header>`;
      const html = extract(doc(`<article class="ed__p-artc"><div class="ed__bdy"><div class="ed__p-artc__hdr__txt">${counter}${lede}</div>${paragraphs(1, 8)}</div></article>`));
      expect(textOf(html)).toContain(sentence(30, 'Chapeau'));
      expect(textOf(html)).not.toMatch(/5 ?Chapeau 30/);
    });

    // Formes qui pourraient casser : une vraie image, haute ou non.
    const kept: Array<[string, string, string[]]> = [
      ['une infographie très haute', image('https://cdn.example.com/infographie.png', 'Dix ans de ventes, en une image', ' width="318" height="1892"'), ['https://cdn.example.com/infographie.png']],
      ['une bande dessinée (xkcd, webtoon)', image('https://imgs.example.com/comics/stars_and_notes.png', 'Stars and notes', ' width="740" height="4200"'), ['https://imgs.example.com/comics/stars_and_notes.png']],
      ['une longue capture de téléphone', image('https://cdn.example.com/capture-notes.png', '', ' width="390" height="5200"'), ['https://cdn.example.com/capture-notes.png']],
      ['un fichier par note', image('https://cdn.example.com/note-4.png', 'Note : 4 sur 5') + image('https://cdn.example.com/note-3.png', 'Note : 3 sur 5'), ['https://cdn.example.com/note-4.png', 'https://cdn.example.com/note-3.png']],
      ['une galerie numérotée, un seul cadre d’attente', image('https://cdn.example.com/cadre.png', 'Photo 3 sur 10') + image('https://cdn.example.com/cadre.png', 'Photo 4 sur 10'), ['https://cdn.example.com/cadre.png', 'https://cdn.example.com/cadre.png']],
      ['une photo reprise sous deux légendes', image('https://cdn.example.com/stars.jpg', 'Le ciel d’été') + image('https://cdn.example.com/stars.jpg', 'Le ciel d’hiver'), ['https://cdn.example.com/stars.jpg', 'https://cdn.example.com/stars.jpg']],
      ['une photo recadrée par la page (Wikipédia)', `<div style="width:220px;height:200px;overflow:hidden;position:relative"><div style="position:absolute;top:-300px">${image('https://cdn.example.com/portrait.jpg', 'Portrait', ' width="220" height="900"')}</div></div>`, ['https://cdn.example.com/portrait.jpg']],
      // Images paresseuses : le fichier commun n'est qu'un cadre d'attente.
      ['un cadre d’attente commun, la vraie image dans un `<noscript>`', [1, 2].map((n) => `<figure>${image('https://cdn.example.com/placeholder.svg', `${n}/10`)}<noscript>${image(`https://cdn.example.com/bd${n}.jpg`, `${n}/10`)}</noscript></figure>`).join(''), ['https://cdn.example.com/bd1.jpg', 'https://cdn.example.com/bd2.jpg']],
      ['un cadre d’attente commun, les vraies images en `srcset`', [1, 2].map((n) => image('https://cdn.example.com/placeholder.svg', `Planche ${n} sur 5`, ` srcset="https://cdn.example.com/bd${n}-400.jpg 400w, https://cdn.example.com/bd${n}-800.jpg 800w"`)).join(''), ['https://cdn.example.com/placeholder.svg']],
      ['un cadre d’attente commun dans une `<picture>`', [1, 2].map((n) => `<picture><source srcset="https://cdn.example.com/bd${n}.webp" type="image/webp">${image('https://cdn.example.com/placeholder.svg', `Planche ${n} sur 5`)}</picture>`).join(''), ['https://cdn.example.com/placeholder.svg']],
      ['un nom de notes, le cadre de la note, mais une autre image en `srcset`', frame('https://cdn.example.com/rating.svg', '3', 'Note : 3 sur 5', ' srcset="https://cdn.example.com/bd1-800.jpg 800w"'), ['https://cdn.example.com/rating.svg']],
      ['un fichier sans nom (empreinte de CDN)', frame('https://cdn.example.com/7f/3a9be1c2', '4', '4 sur 5', '') + frame('https://cdn.example.com/7f/3a9be1c2', '3', '3 sur 5', ''), ['https://cdn.example.com/7f/3a9be1c2']],
      ['une image écrite dans la page (`data:`)', frame('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAYAAACNbyblAAAAHElEQVQI12P4//8/w38GIAXDIBKE0DHxgljNBAAO9TXL0Y4OHwAAAABJRU5ErkJggg==', '4', '4 sur 5', ''), ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAYAAACNbyblAAAAHElEQVQI12P4//8/w38GIAXDIBKE0DHxgljNBAAO9TXL0Y4OHwAAAABJRU5ErkJggg==']],
      ['une galerie « 3 of 5 », même dans un cadre numéroté', frame('https://cdn.example.com/gallery.jpg', '3', '3 of 5', '') + frame('https://cdn.example.com/gallery.jpg', '4', '4 of 5', ''), ['https://cdn.example.com/gallery.jpg']],
      ['une carte du ciel « Map 3 of 5 »', frame('https://cdn.example.com/star-map.png', '3', 'Map 3 of 5', ''), ['https://cdn.example.com/star-map.png']],
      ['une capture de notes de version', frame('https://cdn.example.com/release-notes.png', '2', 'Release notes, 2 of 5', ''), ['https://cdn.example.com/release-notes.png']],
      ['des notes de cours, une partition, un ciel étoilé, seuls dans un cadre au même numéro', [['notes.png', 'Notes 2 of 5'], ['score.png', 'Score, 2 of 5'], ['stars.png', '2 of 5 stars']].map(([file, alt]) => frame(`https://cdn.example.com/${file}`, '2', alt, '')).join(paragraph(30)), ['https://cdn.example.com/notes.png', 'https://cdn.example.com/score.png', 'https://cdn.example.com/stars.png']],
      ['une note hors d’un cadre qui la dit', `<p>${image('https://cdn.example.com/rating.png', 'Note : 4 sur 5')}</p>`, ['https://cdn.example.com/rating.png']],
      ['des étoiles séparées au même texte', `<p>${image('https://cdn.example.com/star.png', '4 out of 5 stars').repeat(5)}</p>`, ['https://cdn.example.com/star.png']],
      ['des étoiles à cliquer', `<p>${[1, 2, 3, 4, 5].map((n) => `<span class="star"><span class="is-${n}">${image('https://cdn.example.com/star.png', `${n} sur 5`)}</span></span>`).join('')}</p>`, ['https://cdn.example.com/star.png']],
      ['une note que le texte voisin écrit déjà', `<div>${frame(sheet, '4')}<span class="sr-only">Note de la rédaction: 4 sur 5</span></div>`, [sheet]],
    ];
    for (const [label, inner, expected] of kept) {
      it(`${label} reste`, () => {
        const html = inBody(inner);
        for (const src of new Set(expected)) expect(sources(html)).toContain(src);
      });
    }

    it('chaque image paresseuse garde sa vraie adresse, et aucun texte ne la remplace', () => {
      for (const [label, inner] of kept) {
        const html = inBody(inner);
        expect(occurrences(textOf(html), 'sur 5') + occurrences(textOf(html), 'of 5'), label).toBe(label.startsWith('une note que le texte voisin') ? 1 : 0);
        for (const file of inner.match(/bd\d(?:-\d+)?\.(?:jpg|webp)/g) ?? []) expect(html, label).toContain(file);
      }
    });

    it('une note dans le titre ne fait pas répéter le titre', () => {
      const rated = image('https://cdn.example.com/rating.png', 'Note : 4 sur 5');
      for (const inside of [rated, `<span class="note"><span class="is-4">${rated}</span></span>`]) {
        const html = extract(doc(`<article><h1>${TITLE} ${inside}</h1>${paragraphs(1, 8)}</article>`));
        expect(textOf(html)).not.toContain(TITLE);
      }
    });

    it('un nombre dans une phrase, ou seul dans un bloc d’une autre classe, reste', () => {
      const html = inBody(`<p>${sentence(20, 'Verdict')} Il obtient 5 sur 5.</p><div class="stat">42</div>`);
      expect(textOf(html)).toContain('Il obtient 5 sur 5.');
      expect(textOf(html)).toContain('42');
    });
  });

  // ── Le nom d'un produit, écrit en lien dans sa fiche (1.12.0) ────────
  // Zoomit : 38 téléphones, leurs photos et leurs caractéristiques, sans un nom.
  describe(`${prefix}fiche de produit — son nom, écrit en lien, revient à côté d’elle`, () => {
    const phone = (n: number) => `Téléphone Modèle ${n}`;
    const card = (n: number, title = `<a href="/product/modele-${n}/"><span>${phone(n)}</span></a>`) =>
      `<div class="card"><a href="/product/modele-${n}/"><img src="https://cdn.example.com/modele-${n}.png" alt="${phone(n)}" width="200" height="200"></a><div>${title}</div><div><p><span>Écran de ${n} pouces</span> <span>Batterie de ${n}000 mAh</span></p></div></div>`;
    const list = (count: number) => Array.from({ length: count }, (_, i) => `${paragraph(i + 1)}${card(i + 1)}`).join('');
    /** Ce que Readability garde d'une fiche : la photo et les caractéristiques. */
    const bare = (n: number) => `<div><p><img src="https://cdn.example.com/modele-${n}.png" alt="${phone(n)}"></p><div><p>Écran de ${n} pouces Batterie de ${n}000 mAh</p></div></div>`;
    const nameLinks = (html: string, name: string) => all(html, 'a').filter((a) => norm(a.textContent) === name);

    it('le nom revient une fois, juste après la photo de sa fiche', () => {
      const html = guard(`${paragraph(1)}${card(6)}${paragraph(2)}${card(7)}${paragraph(3)}`, `${paragraph(1)}${bare(6)}${paragraph(2)}${bare(7)}${paragraph(3)}`);
      for (const n of [6, 7]) {
        expect(nameLinks(html, phone(n))).toHaveLength(1);
        expect(nameLinks(html, phone(n))[0].getAttribute('href')).toBe(`https://example.com/product/modele-${n}/`);
        const text = textOf(html);
        expect(text.indexOf(`Écran de ${n} pouces`) - text.indexOf(phone(n))).toBeLessThan(phone(n).length + 5);
        expect(text.indexOf(phone(n))).toBeLessThan(text.indexOf(`Écran de ${n} pouces`));
      }
    });

    it('sous l’intertitre de la fiche quand la photo n’est pas dans l’article (Frandroid)', () => {
      const inner = `${paragraph(1)}<div class="card"><h2>Le vélo pliant iconique</h2><div><img src="https://cdn.example.com/velo.png" alt="Brompton Electric G Line"></div><h3><a href="/produits/velos/12-brompton">Brompton Electric G Line</a></h3><p>${sentence(20, 'Vélo')}</p></div>${paragraph(2)}`;
      const html = guard(inner, `${paragraph(1)}<h2>Le vélo pliant iconique</h2><p>${sentence(20, 'Vélo')}</p>${paragraph(2)}`);
      expect(headings(html)).toEqual(['Le vélo pliant iconique', 'Brompton Electric G Line']);
      expect(textOf(html)).toMatch(/iconique ?Brompton Electric G Line ?Vélo 20/);
    });

    // « Le moins cher » se lit aussi dans une phrase : la première fiche du guide
    // des dumbphones de Frandroid n'avait plus que son prix.
    const priced = (n: number, title: string, price = `${n}9,90 €`) => `<article class="card"><a href="/produits/tel/${n}" aria-hidden="true"></a><div><h2>${title}</h2></div><div><a href="/produits/tel/${n}"><img alt="${phone(n)}"></a></div><a href="/produits/tel/${n}"><h3>${phone(n)}</h3></a><div><span>Meilleur prix</span><p><data value="${n}"><span>${price}</span></data></p></div><a href="https://boutique.example/${n}" rel="sponsored">Voir l’offre</a></article>`;
    const withSrc = (html: string) => html.replace(/<img alt="Téléphone Modèle (\d+)"/g, '<img src="https://cdn.example.com/modele-$1.png" alt="Téléphone Modèle $1"');
    const summary = (cards: string, said: string) => withSrc(guard(`${paragraph(1)}<h2>Les modèles que nous recommandons</h2><div>${withSrc(cards)}</div><p>${sentence(20, 'Verdict')} ${said}</p>${paragraphs(2, 3)}`,
      `${paragraph(1)}<h2>Les modèles que nous recommandons</h2><p>${sentence(20, 'Verdict')} ${said}</p>${paragraphs(2, 3)}`));

    it('un prix remis revient avec l’intertitre de sa fiche et le nom du produit, même si une phrase dit cet intertitre', () => {
      const html = summary(priced(6, 'Le moins cher') + priced(7, 'Le téléphone iconique'), 'C’est bien le modèle le moins cher de cette sélection.');
      expect(headings(html)).toEqual(['Les modèles que nous recommandons', 'Le moins cher', phone(6), 'Le téléphone iconique', phone(7)]);
      const text = textOf(html);
      expect(text.indexOf(phone(6))).toBeLessThan(text.indexOf('69,90 €'));
      expect(text.indexOf('69,90 €')).toBeLessThan(text.indexOf('Le téléphone iconique'));
      expect(text).not.toContain('Voir l’offre');
    });

    it('sans prix, ou loin de son intertitre, un mot remis ne ramène pas un intertitre que le texte dit', () => {
      const said = 'C’est bien le modèle le moins cher de cette sélection.';
      expect(headings(summary('<article class="card"><div><h2>Le moins cher</h2></div><div><span>Trois minutes</span></div></article>', said))).not.toContain('Le moins cher');
      const far = `<div><h2>Le moins cher</h2><div><a href="/tech/autre">Un autre article du site, avec un titre assez long pour être une carte</a>${paragraphs(2, 3)}</div><div><span>Meilleur prix</span><p>69,90 €</p></div></div>`;
      expect(headings(summary(far, said))).not.toContain('Le moins cher');
    });

    // Formes qui pourraient casser.
    it('le nom que l’article montre déjà n’est pas répété', () => {
      const shown = `<div><p><img src="https://cdn.example.com/modele-6.png" alt="${phone(6)}"></p><p><a href="/product/modele-6/">${phone(6)}</a></p><p>Écran de 6 pouces</p></div>`;
      expect(nameLinks(guard(`${paragraph(1)}${card(6)}${paragraph(2)}`, `${paragraph(1)}${shown}${paragraph(2)}`), phone(6))).toHaveLength(1);
    });

    it('un appel à l’action, répété d’une fiche à l’autre, ne revient pas', () => {
      const offer = (n: number) => card(n, `<a href="/product/modele-${n}/">Découvrir l’offre</a>`).replace(`alt="${phone(n)}"`, 'alt="Découvrir l’offre"');
      const result2 = (n: number) => bare(n).replace(`alt="${phone(n)}"`, 'alt="Découvrir l’offre"');
      const html = guard(`${paragraph(1)}${offer(6)}${paragraph(2)}${offer(7)}${paragraph(3)}`, `${paragraph(1)}${result2(6)}${paragraph(2)}${result2(7)}${paragraph(3)}`);
      expect(textOf(html)).not.toContain('Découvrir l’offre');
    });

    it('une carte « à lire aussi » (photo et titre d’un article) ne revient pas', () => {
      const related = '<div class="card"><a href="/tech/un-autre-article"><img src="https://cdn.example.com/autre.jpg" alt="Un autre article du site"></a><h3><a href="/tech/un-autre-article">Un autre article du site</a></h3></div>';
      const photo = '<p><img src="https://cdn.example.com/autre.jpg" alt="Un autre article du site"></p>';
      expect(textOf(guard(`${paragraph(1)}${related}${paragraph(2)}`, `${paragraph(1)}${photo}${paragraph(2)}`))).not.toContain('Un autre article du site');
      // Une rubrique dont l'adresse parle de produits n'est pas une page de produit.
      expect(textOf(guard(`${paragraph(1)}${related.replaceAll('/tech/', '/produits-android/')}${paragraph(2)}`, `${paragraph(1)}${photo}${paragraph(2)}`))).not.toContain('Un autre article du site');
    });

    it('une grille de produits que l’article ne montre pas ne revient pas', () => {
      const html = guard(`${paragraphs(1, 3)}<h2>Nos bons plans</h2><div class="grid">${card(6)}${card(7)}${card(8)}</div>${paragraphs(4, 2)}`, `${paragraphs(1, 3)}<h2>Nos bons plans</h2>${paragraphs(4, 2)}`);
      for (const n of [6, 7, 8]) expect(textOf(html)).not.toContain(phone(n));
    });

    it('un intertitre loin de la fiche, ou une photo légendée du texte, ne reçoit pas le nom', () => {
      const far = guard(`<h2>Peut-on encore l’acheter ?</h2>${paragraphs(1, 2)}${card(6)}${paragraph(3)}`, `<h2>Peut-on encore l’acheter ?</h2>${paragraphs(1, 2)}${paragraph(3)}`);
      expect(textOf(far)).not.toContain(phone(6));
      const figure = `<figure><img src="https://cdn.example.com/modele-6.png" alt="${phone(6)}"><figcaption>Le téléphone photographié sur notre banc de mesure, au laboratoire.</figcaption></figure>`;
      expect(nameLinks(guard(`${paragraph(1)}${figure}${paragraph(2)}${card(6)}`, `${paragraph(1)}${figure}${paragraph(2)}`), phone(6))).toHaveLength(0);
    });

    it('une couleur ou la marque, en lien avant le nom, n’est pas prise pour lui', () => {
      const link = (name: string) => `<div><a href="/product/modele-6/">${name}</a></div>`;
      for (const [first, alt] of [['Noir', `${phone(6)} noir`], ['Téléphone', phone(6)]]) {
        const swatch = card(6, `${link(first)}${link(phone(6))}`).replace(`alt="${phone(6)}"`, `alt="${alt}"`);
        const html = guard(`${paragraph(1)}${swatch}${paragraph(2)}`, `${paragraph(1)}${bare(6).replace(`alt="${phone(6)}"`, `alt="${alt}"`)}${paragraph(2)}`);
        expect(nameLinks(html, phone(6)), first).toHaveLength(1);
        expect(nameLinks(html, first), first).toHaveLength(0);
      }
      // Le vrai nom est dans un paragraphe, que l'article lit lui-même : la couleur ne prend pas sa place.
      const inline = card(6, `${link('Noir')}<p><a href="/product/modele-6/">${phone(6)}</a></p>`).replace(`alt="${phone(6)}"`, `alt="${phone(6)} noir"`);
      expect(nameLinks(guard(`${paragraph(1)}${inline}${paragraph(2)}`, `${paragraph(1)}${bare(6).replace(`alt="${phone(6)}"`, `alt="${phone(6)} noir"`)}${paragraph(2)}`), 'Noir')).toHaveLength(0);
    });

    it('une couleur seule avec la photo, le nom en intertitre à côté : rien ne s’ajoute', () => {
      const shot = (n: number) => `<a href="/product/modele-${n}/"><img src="https://cdn.example.com/modele-${n}.png" alt="${phone(n)} noir"></a>`;
      for (const title of [`<h3><a href="/product/modele-6/">${phone(6)}</a></h3>`, `<h3>${phone(6)}</h3>`]) {
        const box = `<div class="card"><div>${shot(6)}<div><a href="/product/modele-6/?c=noir">Noir</a></div></div>${title}<p>Découvrez aussi :</p>${card(7)}${card(8)}</div>`;
        const html = guard(`${paragraph(1)}${box}${paragraph(2)}`, `${paragraph(1)}${bare(6).replace(`alt="${phone(6)}"`, `alt="${phone(6)} noir"`)}${paragraph(2)}`);
        expect(nameLinks(html, 'Noir'), title).toHaveLength(0);
      }
      // L'intertitre de la fiche d'un autre produit ne retient pas le nom de celle-ci.
      const pro = `${phone(6)} Pro`;
      const other = `<div class="card"><h3><a href="/product/modele-6/">${phone(6)}</a></h3></div>`;
      const own = card(9, `<a href="/product/modele-9/">${pro}</a>`).replace(`alt="${phone(9)}"`, `alt="${pro}"`);
      const html = guard(`${paragraph(1)}<div>${other}${own}</div>${paragraph(2)}`, `${paragraph(1)}${bare(9).replace(`alt="${phone(9)}"`, `alt="${pro}"`)}${paragraph(2)}`);
      expect(nameLinks(html, pro)).toHaveLength(1);
    });

    it('les noms gardent l’ordre de la page, quelle que soit leur longueur', () => {
      const html = guard(`${paragraph(1)}${card(6)}${paragraph(2)}${card(7000)}${paragraph(3)}`, `${paragraph(1)}${bare(6)}${paragraph(2)}${bare(7000)}${paragraph(3)}`);
      const text = textOf(html);
      expect(text.indexOf(phone(6))).toBeGreaterThan(-1);
      expect(text.indexOf(phone(6))).toBeLessThan(text.indexOf(phone(7000)));
    });

    it('rien ne se glisse entre deux cellules, deux puces ou deux définitions', () => {
      const photo = `<img src="https://cdn.example.com/modele-6.png" alt="${phone(6)}">`;
      for (const holder of [`<table><tbody><tr><td>${photo}</td><td>6 pouces</td></tr></tbody></table>`, `<ul><li>${photo}</li><li>Écran de 6 pouces</li></ul>`, `<dl><dt>${photo}</dt><dd>Écran de 6 pouces</dd></dl>`]) {
        const html = guard(`${paragraph(1)}${card(6)}${paragraph(2)}`, `${paragraph(1)}${holder}${paragraph(2)}`);
        expect(all(html, 'tr > p, ul > p, dl > p, table > p')).toHaveLength(0);
        expect(nameLinks(html, phone(6)), holder.slice(0, 6)).toHaveLength(0);
      }
    });

    it('une fiche masquée par la page ne donne pas son nom', () => {
      const hidden = card(6).replace('class="card"', 'class="card" style="display:none"');
      expect(textOf(guard(`${paragraph(1)}${hidden}${paragraph(2)}`, `${paragraph(1)}${bare(6)}${paragraph(2)}`))).not.toContain(phone(6));
    });

    it('un nom écrit dans une phrase ne donne lieu à aucun ajout', () => {
      const line = `<p>${sentence(20, 'Phrase')} Le <a href="/product/modele-6/">${phone(6)}</a> suit.</p>`;
      const photo = `<p><img src="https://cdn.example.com/modele-6.png" alt="${phone(6)}"></p>`;
      expect(nameLinks(guard(`${photo}${line}${paragraph(2)}`, `${photo}${line}${paragraph(2)}`), phone(6))).toHaveLength(1);
    });

    it('le travail reste proportionnel au nombre de fiches, et de nœuds vides entre photo et nom', () => {
      const work = (html: string) => domWork(() => { extractArticle(URL_, html); });
      expect(work(post(list(160)))).toBeLessThan(work(post(list(80))) * 3);
      const holes = (count: number) => post(`${paragraphs(1, 4)}<div>${Array.from({ length: count }, (_, i) => `<a href="/product/x/">Nom ${i}</a><i></i>`).join('')}<img src="https://cdn.example.com/x.png" alt="Nom 0"></div>`);
      expect(work(holes(800))).toBeLessThan(work(holes(400)) * 3);
      // Mille liens vers un produit, quatre photos au texte très long : chaque lien relisait chaque texte.
      const wordy = (count: number) => post(`${paragraphs(1, 4)}<div>${Array.from({ length: count }, (_, i) => `<b><a href="/product/a/">Nom ${i}</a></b>`).join('')}${Array.from({ length: 4 }, () => `<img src="https://cdn.example.com/a.png" alt="${Array.from({ length: count }, (_, i) => `Nom ${i}`).join(' ')}">`).join('')}</div>`);
      expect(work(wordy(800))).toBeLessThan(work(wordy(400)) * 3);
      // Mille fiches d'un même produit dont la photo n'a pas d'adresse : chacune relisait toutes les autres.
      const bareCards = (src: string) => post(`${paragraphs(1, 4)}<div>${`<div><div><a href="/product/a/">Nom</a><img${src} alt="Nom"></div></div>`.repeat(800)}</div>`);
      expect(work(bareCards(''))).toBeLessThan(work(bareCards(' src="https://cdn.example.com/a.png"')) * 1.2);
      const read = (html: string) => attributeCharsRead(parse('<p>x</p>'), () => { extractArticle(URL_, html); });
      expect(read(wordy(800))).toBeLessThan(read(wordy(400)) * 3);
    }, 60000);
  });

  // ── L'appel à s'abonner de Numerama ──────────────────────────────────
  // Ses versions courtes sortaient déjà, sur leur classe `optid-no-ads` ; la
  // longue (500 caractères et plus), non. Readability l'écarte sur son nom
  // (« promo »), sauf dans un récapitulatif fait de listes, où il refait ses
  // passes sans lire les noms : l'appel fermait l'article (campagne 1.12.0-r5).
  describe(`${prefix}l’appel « S’abonner à Numerama+ » sort de l’article, rien d’autre`, () => {
    const lines = ['Tout le monde n’a pas les moyens de payer pour l’information. C’est pourquoi ce journal reste ouvert à tous.', sentence(1, 'Raison'), sentence(2, 'Raison'), 'Si vous croyez en un web gratuit et à une information de qualité accessible au plus grand nombre, rejoignez-nous.', 'Mais si vous le pouvez, voici trois bonnes raisons de soutenir notre travail, celui d’une rédaction indépendante.'];
    const call = (attrs = 'class="premium-promo-alert premium-promo-alert--counter optid-no-ads" data-nosnippet', inner = '') =>
      `<div ${attrs}><div class="premium-promo-alert__inner"><header>Une bonne raison</header><p>${lines[0]}</p><p>${lines[4]}</p><ul><li>${lines[1]}</li><li>${lines[2]}</li></ul><p>${lines[3]}</p>${inner}</div><a href="https://example.com/plus/">S’abonner au journal</a></div>`;
    const short = (inner: string) => doc(`<article><h1>${TITLE}</h1><div class="article-content post-content">${inner}</div></article>`);

    // La page où l'appel restait : le chapeau l'emporte, trop court ; Readability refait ses passes, la dernière sans lire les noms.
    it('au pied d’un récapitulatif fait de listes : tout le récapitulatif, sans l’appel', () => {
      const lead = 'Trois actualités à retenir cette semaine, une fronde d’utilisateurs et de concurrents contre une décision, un dépôt de notes que les experts peinent à trier, et des agents qui ont délaissé leur mission pour composer des poèmes, bâtir un monde et tout raconter dans un chapeau assez long.';
      const group = (n: number) => `<div><div><h2>Sujet ${n} de la semaine</h2><ul>${[1, 2, 3].map((k) => `<li>${sentence(n * 10 + k, 'Entrée')}</li>`).join('')}</ul></div></div>`;
      const calls = `${call().replace('alert--counter', 'alert--soft')}${call()}`;
      const text = textOf(extract(doc(`<article><div class="article-content post-content"><div class="article-excerpt has-text-weight-bold"><div>${lead}</div></div>${group(1)}${group(2)}${calls}</div></article>`)));
      for (const line of [...lines, 'S’abonner au journal', 'Une bonne raison']) expect(text, line).not.toContain(line);
      expect(text).toContain(lead);
      for (const n of [1, 2]) for (const k of [1, 2, 3]) expect(text).toContain(sentence(n * 10 + k, 'Entrée'));
    });

    it('au pied ou au milieu d’un article court comme d’un long, avec tout le texte autour', () => {
      for (const count of [2, 8]) {
        const text = textOf(extract(short(`<p>${sentence(40, 'Début')}</p><p>${sentence(41, 'Début')}</p>${paragraphs(1, count)}${call()}<p>${sentence(50, 'Suite')}</p>`)));
        for (const line of [...lines, 'S’abonner au journal', 'Une bonne raison']) expect(text, `${count} : ${line}`).not.toContain(line);
        for (let i = 1; i <= count; i++) expect(text).toContain(sentence(i, 'Paragraphe'));
        for (const kept of [sentence(40, 'Début'), sentence(41, 'Début'), sentence(50, 'Suite')]) expect(text).toContain(kept);
      }
    });

    it('le même texte sous un autre nom, ou que la page ne soustrait pas aux moteurs, reste', () => {
      for (const attrs of ['class="encadre" data-nosnippet', 'data-nosnippet', 'class="premium-promo-alert"', 'class="my-premium-promo-alert-guide" data-nosnippet']) {
        const text = textOf(extract(short(`${paragraph(1)}${call(attrs)}`)));
        for (const line of lines) expect(text, attrs).toContain(line);
      }
    });

    it('un paragraphe de l’article que la page soustrait aux moteurs reste', () => {
      const text = textOf(extract(short(`${paragraph(1)}<div data-nosnippet>${paragraph(2)}</div><p data-nosnippet>${sentence(3, 'Seul')}</p>${paragraphs(4, 3)}`)));
      for (const kept of [sentence(2, 'Paragraphe'), sentence(3, 'Seul')]) expect(text).toContain(kept);
    });

    it('un tel bloc qui porte une image, une citation ou l’essentiel de la page reste', () => {
      const carried = textOf(extract(short(`${paragraph(1)}${call(undefined, `<blockquote>${sentence(9, 'Citation')}</blockquote>`)}`)));
      expect(carried).toContain(sentence(9, 'Citation'));
      const whole = textOf(extract(short(call(undefined, paragraphs(20, 8, 'Corps')))));
      expect(whole).toContain(sentence(20, 'Corps'));
    });
  });

  // ── Les pages de Hacker News ─────────────────────────────────────────
  // `table.fatitem` porte la question, `table.comment-tree` le fil. Le fil
  // fait plus de la moitié de la page : il restait, et chacun de ses
  // `div.comment` sortait. L'article n'était plus qu'une suite d'auteurs, et
  // une question courte n'y était même pas (campagne 1.12.0-r5).
  describe(`${prefix}une page de Hacker News donne le texte de la question, pas des auteurs sans texte`, () => {
    const comment = (n: number, extra = '') => `<tr class="athing comtr" id="9${n}"><td><table border="0"><tr><td class="ind" indent="0"><img src="s.gif" height="1" width="0"></td><td class="default"><div><span class="comhead"><a href="user?id=auteur${n}">auteur${n}</a> <span class="age"><a href="item?id=9${n}">${n} hours ago</a></span> <span class="navs">| <a class="togg clicky" href="javascript:void(0)">[–]</a></span></span></div><br><div class="comment"><div class="commtext c00">${sentence(n, 'Réponse')}<p>${sentence(n + 200, 'Réponse')}${extra}</div><div class="reply"><p><a href="reply?id=9${n}">reply</a></div></div></td></tr></table></td></tr>`;
    const thread = (count: number) => `<table border="0" class="comment-tree">${Array.from({ length: count }, (_, i) => comment(i + 1)).join('')}</table>`;
    const form = '<tr><td colspan="2"></td><td><form action="comment" method="post"><textarea name="text"></textarea><input type="submit" value="add comment"></form></td></tr>';
    const ask = (text: string) => `<table class="fatitem" border="0"><tr class="athing submission" id="1"><td class="title"><span class="titleline"><a href="item?id=1">${TITLE}</a></span></td></tr><tr><td colspan="2"></td><td class="subtext"><span class="score">29 points</span> by <a href="user?id=demandeur">demandeur</a></td></tr>${text && `<tr><td colspan="2"></td><td><div class="toptext">${text}</div></td></tr>`}${form}</table>`;
    const reply = (text: string) => `<table class="fatitem" border="0"><tr class="athing" id="2"><td class="default"><div><span class="comhead"><a href="user?id=repondeur">repondeur</a> <a href="item?id=1">parent</a></span></div><br><div class="comment"><div class="commtext c00">${text}</div><div class="reply"></div></div></td></tr>${form}</table>`;
    const poll = (choices: string[]) => ask(' ').replace(form, `<tr><td colspan="2"></td><td><table border="0">${choices.map((choice, i) => `<tr class="athing" id="3${i}"><td></td><td class="comment"><div style="margin-top:1px"><font color="#000000">${choice}</font></div></td></tr><tr><td colspan="2"></td><td class="default"><span class="comhead"><span class="score">${i + 7} points</span></span></td></tr>`).join('')}</table></td></tr>${form}`);
    const hn = (item: string, tree: string) => `<!doctype html><html lang="en"><head><title>${TITLE} | Hacker News</title></head><body><center><table id="hnmain" border="0"><tr><td><table border="0"><tr><td><span class="pagetop"><b class="hnname"><a href="news">Hacker News</a></b><a href="newest">new</a> | <a href="ask">ask</a></span></td></tr></table></td></tr><tr id="bigbox"><td>${item}<br>${tree}</td></tr><tr><td><center><span class="yclinks"><a href="newsfaq.html">FAQ</a></span></center></td></tr></table></center></body></html>`;

    it('la question entière, courte ou longue, sans un auteur du fil quand aucune réponse ne fait la moitié de la page', () => {
      const long = `${sentence(1, 'Question')}<p>${sentence(2, 'Question')}<p>${sentence(3, 'Question')} ${sentence(4, 'Question')}<p>${sentence(5, 'Question')}`;
      for (const [text, count] of [['Où publier un roman pour avoir des avis ?', 0], [sentence(1, 'Question'), 1], [long, 5]] as const) {
        for (const replies of [3, 40]) {
          const got = textOf(extract(hn(ask(text), thread(replies))));
          const name = `${count} phrases, ${replies} réponses`;
          if (!count) expect(got, name).toContain('Où publier un roman pour avoir des avis ?');
          for (let i = 1; i <= count; i++) expect(got, name).toContain(sentence(i, 'Question'));
          expect(got, name).not.toMatch(/auteur\d/);
          expect(got, name).not.toContain('hours ago');
          expect(got, name).not.toMatch(/FAQ|Hacker News/);
        }
      }
    });

    it('la page d’une seule réponse garde son texte, court ou long', () => {
      for (const text of ['Une bonne liste pour commencer.', `${sentence(1, 'Avis')}<p>${sentence(2, 'Avis')}`, Array.from({ length: 8 }, (_, i) => sentence(i + 1, 'Avis')).join('<p>')]) {
        for (const replies of [0, 3]) {
          const got = textOf(extract(hn(reply(text), replies ? thread(replies) : '')));
          for (const part of text.split('<p>')) expect(got, `${replies} réponses`).toContain(part);
          expect(got).not.toMatch(/auteur\d/);
        }
      }
    });

    it('la réponse n’est pas une seconde fois dans l’article', () => {
      const got = textOf(extract(hn(reply(sentence(1, 'Avis')), thread(2))));
      expect(occurrences(got, sentence(1, 'Avis'))).toBe(1);
    });

    // « Show HN » : l'auteur présente son projet dans la première réponse (items 51072976 et 51074709).
    it('une réponse qui fait la moitié de la page reste entière, après la question, avec le nom de son auteur', () => {
      const parts = Array.from({ length: 7 }, (_, i) => sentence(i + 1, 'Présentation'));
      const long = comment(77).replace(/<div class="commtext c00">[\s\S]*?<\/div>/, `<div class="commtext c00">${parts.join('<p>')}</div>`);
      const link = (text: string) => ask(text || ' ').replace('href="item?id=1"', 'href="https://example.org/projet"');
      for (const [name, item, before] of [
        ['question courte', link('Un théâtre de marionnettes numérique.'), 'Un théâtre de marionnettes numérique.'],
        ['question d’une phrase', ask(sentence(1, 'Question')), sentence(1, 'Question')],
        ['simple lien', link(''), TITLE],
        ['réponse ouverte seule', reply('Une bonne liste pour commencer.'), 'Une bonne liste pour commencer.'],
        ['sondage', poll(['Un premier choix', 'Un second choix']), 'Un second choix'],
      ]) {
        for (const tree of [`<table border="0" class="comment-tree">${long}</table>`, `<table border="0" class="comment-tree">${comment(1)}${long}${comment(2)}</table>`]) {
          const html = extract(hn(item, tree));
          const got = textOf(html);
          for (const part of parts) expect(occurrences(got, part), `${name} : ${part}`).toBe(1);
          expect(got, name).toContain('auteur77');
          expect(got.indexOf(before), name).toBeGreaterThan(-1);
          expect(got.indexOf(before), name).toBeLessThan(got.indexOf('auteur77'));
          expect(got.indexOf('auteur77'), name).toBeLessThan(got.indexOf(parts[0]));
          expect(got, name).not.toMatch(/auteur[12]\b|Réponse/);
          if (name === 'simple lien') expect(all(html, 'a[href="https://example.org/projet"]')).toHaveLength(1);
        }
      }
    });

    it('un sondage garde le texte de ses choix, courts ou longs', () => {
      const choices = ['Oui', 'Non, jamais', sentence(1, 'Choix'), sentence(2, 'Choix')];
      for (const tree of ['', thread(3), thread(40)]) {
        const got = textOf(extract(hn(poll(choices), tree)));
        for (const choice of choices) expect(occurrences(got, choice), choice).toBe(1);
        expect(got).not.toMatch(/auteur\d/);
      }
    });

    it('le travail suit la longueur du fil', () => {
      const work = (count: number) => { const html = hn(ask(sentence(1, 'Question')), thread(count)); return domWork(() => { extractArticle(URL_, html); }); };
      expect(work(400)).toBeLessThan(work(200) * 3);
    }, 60000);

    it('une page sans question ni réponse garde le titre et son lien', () => {
      const link = ask('').replace('href="item?id=1"', 'href="https://example.org/etude"');
      const html = extract(hn(link, thread(3)));
      expect(all(html, 'a[href="https://example.org/etude"]').map((a) => norm(a.textContent))).toEqual([TITLE]);
      expect(textOf(html)).not.toMatch(/auteur\d/);
    });

    it('sans la table de la question, un bloc de même nom reste l’article', () => {
      const got = textOf(extract(doc(`<article><h1>${TITLE}</h1><table class="comment-tree"><tr><td>${paragraphs(1, 5)}</td></tr></table></article>`)));
      for (let i = 1; i <= 5; i++) expect(got).toContain(sentence(i, 'Paragraphe'));
    });

    it('le fil posé avant la question, ou dans elle, reste : ce n’est pas cette page', () => {
      const inside = `<table class="fatitem"><tr><td><table class="comment-tree"><tr><td>${paragraphs(1, 5)}</td></tr></table></td></tr></table>`;
      expect(textOf(extract(doc(`<article><h1>${TITLE}</h1>${inside}</article>`)))).toContain(sentence(1, 'Paragraphe'));
    });
  });

  // ── « {} » en tête de la page (conflagrate.software) ─────────────────
  // Une accolade écrite juste avant le titre, l'emplacement d'une animation.
  // Dans l'article, « {} » est du texte : du code, le sujet d'une phrase.
  describe(`${prefix}des accolades vides juste avant le titre de la page sortent, rien d’autre`, () => {
    const page = (before: string, after = '') => `<!doctype html><html><head><title>${TITLE}</title></head><body>${before}<h1>${TITLE}</h1>${after}${paragraphs(1, 6)}</body></html>`;
    const said = (html: string) => textOf(extract(html));

    it('seules dans leur `div`, premier texte de la page', () => {
      for (const braces of ['<div id="ignite"><span>{}</span></div>', '<div>{}</div>', '<div>\n { } \n</div>', '<div></div><script>var a = 1;</script><div>{}</div>']) {
        const text = said(page(braces));
        expect(text, braces).not.toMatch(/[{}]/);
        for (let i = 1; i <= 6; i++) expect(text).toContain(sentence(i, 'Paragraphe'));
      }
    });

    it('dans l’article, en tête comprise, elles restent', () => {
      const line = '<p>C’est un objet vide, et la suite de l’article explique pourquoi il compte.</p>';
      const inner = ['<p>{}</p>', '<div>{}</div>', '<div class="cm-line"><span>{}</span></div>', '<p><b>{}</b></p>', '<p>{{}}</p>', '<figure><div>{}</div><figcaption>Un objet vide</figcaption></figure>', '<pre>{}</pre>', '<p><code>{}</code></p>'];
      for (const one of inner) {
        expect(said(page('', one + line)), one).toMatch(/\{\{?\}/);
        expect(said(post(`${one}${line}${paragraphs(1, 6)}`)), one).toMatch(/\{\{?\}/);
        expect(said(`<!doctype html><html><head><title>${TITLE}</title></head><body><main>${one}${line}${paragraphs(1, 6)}</main></body></html>`), one).toMatch(/\{\{?\}/);
      }
    });

    it('avant un intertitre `h1` du corps, après du texte, ou loin du titre, elles restent', () => {
      for (const before of [`${paragraph(20)}<div>{}</div>`, `<div>{}</div><p>C’est un objet vide, et la suite de l’article explique pourquoi il compte.</p>`, `<div>{}</div>${paragraph(20)}`]) expect(said(page(before)), before).toContain('{}');
    });

    it('un autre signe avant le titre reste', () => {
      for (const sign of ['***', '★★★★☆', '42', '?', '🚀', '{x}']) expect(said(page(`<div>${sign}</div>`)), sign).toContain(sign);
    });
  });

  // ── La dernière phrase des articles de GitHub (campagne 1.12.1) ──────
  // Un `div.ghd-cta` ferme l'article : une phrase et un lien, que le flux
  // donne aussi. Readability le retirait, trop de son texte étant en lien.
  describe(`${prefix}l’appel qui ferme un article de GitHub reste, et lui seul`, () => {
    const call = '<p><strong>Ready to try it?</strong> <a href="https://docs.example/app">Download the example desktop app</a> and build sort-docs, then change one rule.</p>';
    const said = 'Ready to try it? Download the example desktop app and build sort-docs, then change one rule.';

    it('la phrase se lit une fois, à la fin, avec son lien', () => {
      const html = extract(post(`${paragraphs(1, 6)}<div class="ghd-cta" data-container="cta"> ${call} </div>`));
      const text = textOf(html);
      expect(occurrences(text, said)).toBe(1);
      expect(text.indexOf(said)).toBeGreaterThan(text.indexOf(sentence(6, 'Paragraphe')));
      expect(all(html, 'a[href="https://docs.example/app"]')).toHaveLength(1);
    });

    it('un appel tout en lien reste aussi, et un appel au milieu garde sa place', () => {
      expect(textOf(extract(post(`${paragraphs(1, 6)}<div class="ghd-cta"><p><a href="https://gh.example/try">Try the example model in the example app.</a></p></div>`)))).toContain('Try the example model in the example app.');
      const text = textOf(extract(post(`${paragraphs(1, 3)}<div class="ghd-cta">${call}</div>${paragraphs(4, 3)}`)));
      expect(text.indexOf(said)).toBeGreaterThan(text.indexOf(sentence(3, 'Paragraphe')));
      expect(text.indexOf(said)).toBeLessThan(text.indexOf(sentence(4, 'Paragraphe')));
    });

    it('un encart d’un autre nom, un formulaire et le pied de page ne reviennent pas', () => {
      const promo = '<p><a href="https://shop.example/x">Get the example newsletter plan now</a> today only.</p>';
      expect(textOf(extract(post(`${paragraphs(1, 6)}<div class="promo-cta">${promo}</div>`)))).not.toContain('newsletter plan');
      expect(textOf(extract(post(`${paragraphs(1, 6)}<div class="ghd-cta"><form><input name="mail"><button>Subscribe to the example</button></form></div>`)))).not.toContain('Subscribe');
      const footer = doc(`<article><h1>${TITLE}</h1><div class="post-content">${paragraphs(1, 6)}</div></article>`).replace('<p>Pied</p>', `<div class="ghd-cta">${call}</div>`);
      expect(textOf(extract(footer))).not.toContain('Ready to try it?');
    });
  });

  // ── Le corps versé dans une carte en lien (blog de Docker) ───────────
  // Readability n'y garde que les cartes « articles liés », dont l'extrait
  // reprend l'article : le corps remis se plaçait DANS le lien de la carte.
  describe(`${prefix}garde de non-perte — un bloc remis n’entre pas dans un lien où la page ne le met pas`, () => {
    const linked = (html: string) => all(html, 'a').map((a) => norm(a.textContent)).join(' | ');

    it('l’article remis avant une carte reste hors de son lien', () => {
      const lede = sentence(1, 'Chapeau');
      const card = `<div class="card"><a href="https://example.com/autre"><h3>Un autre article du blog</h3><p>${lede}</p></a></div>`;
      const html = guard(`<p>${lede}</p>${paragraphs(2, 4)}${card}`, card);
      expect(linked(html)).not.toContain(sentence(2, 'Paragraphe'));
      for (let i = 2; i <= 5; i++) expect(occurrences(textOf(html), sentence(i, 'Paragraphe'))).toBe(1);
      expect(all(html, 'a[href="https://example.com/autre"] h3')).toHaveLength(1);
    });

    it('le premier paragraphe, que la carte de l’article cite aussi, revient en tête avec son intertitre', () => {
      const lede = sentence(1, 'Chapeau');
      const card = `<div class="card"><a href="https://example.com/page"><h3>La carte de cet article même</h3><p>${lede} ${sentence(9, 'Suite')}</p></a></div>`;
      const html = guard(`<p>${lede}</p><h2>La carte</h2>${paragraphs(2, 4)}${card}`, card);
      const outside = bodyOf(html);
      outside.querySelectorAll('a').forEach((a) => a.remove());
      const text = norm(outside.textContent);
      expect(text.indexOf(lede)).toBe(0);
      expect(headings(outside.innerHTML)).toEqual(['La carte']);
      expect(occurrences(textOf(html), lede)).toBe(2);
    });

    it('un résultat qui porte du texte hors d’une carte garde la règle commune : pas de doublon', () => {
      const card = `<div class="card"><a href="https://example.com/autre"><h3>Un autre article du blog</h3><p>${sentence(2, 'Paragraphe')} ${sentence(102, 'Paragraphe')}</p></a></div>`;
      const html = guard(`${paragraph(1)}${paragraph(2)}${paragraph(3)}${card}`, `${paragraph(1)}${paragraph(3)}${card}`);
      expect(occurrences(textOf(html), sentence(2, 'Paragraphe'))).toBe(1);
    });

    it('la suite d’un intertitre tout en lien, la légende d’une photo en lien et le bloc d’avant vont à côté du lien', () => {
      const title = '<a href="https://example.com/source"><h2>Un intertitre entier en lien, assez long pour compter</h2></a>';
      const html = guard(`${paragraph(1)}${title}${paragraph(2)}${paragraph(3)}`, `${paragraph(1)}${title}${paragraph(3)}`);
      expect(linked(html)).not.toContain(sentence(2, 'Paragraphe'));
      expect(textOf(html).indexOf(sentence(2, 'Paragraphe'))).toBeGreaterThan(textOf(html).indexOf('Un intertitre entier'));
      const photo = '<a href="https://example.com/grande.jpg"><img src="https://example.com/petite.jpg"></a>';
      const both = guard(`${paragraph(1)}${paragraph(2)}<div>${photo}</div>${paragraph(3)}${paragraph(4)}`, `${paragraph(1)}<div>${photo}</div>${paragraph(4)}`);
      expect(linked(both)).toBe('');
      const text = textOf(both);
      for (let i = 1; i < 4; i++) expect(text.indexOf(sentence(i, 'Paragraphe'))).toBeLessThan(text.indexOf(sentence(i + 1, 'Paragraphe')));
    });

    it('un bloc que la page met dans le lien y reste', () => {
      const inner = (all_: boolean) => `<a href="https://example.com/dossier">${paragraph(2)}${all_ ? paragraph(3) : ''}${paragraph(4)}</a>`;
      // Un bloc fait de liens ne revient que si la page le certifie.
      const page = post(`${paragraph(1)}${inner(true)}${paragraph(5)}`).replace('</title>', `</title><meta name="description" content="${sentence(3, 'Paragraphe')}">`);
      const html = guardForTests({ page, result: result(`${paragraph(1)}${inner(false)}${paragraph(5)}`), title: TITLE, base: URL_ }).content;
      expect(linked(html)).toContain(sentence(3, 'Paragraphe'));
    });

    it('un bloc d’une réponse repliée reste dans sa réponse', () => {
      const faq = (all_: boolean) => `<details><summary>Une question assez longue pour compter ici ?</summary><a href="https://example.com/r">${paragraph(2)}</a>${all_ ? paragraph(3) : ''}</details>`;
      const html = guard(`${paragraph(1)}${faq(true)}${paragraph(5)}`, `${paragraph(1)}${faq(false)}${paragraph(5)}`);
      expect(textOf(all(html, 'details').map((d) => d.innerHTML).join(''))).toContain(sentence(3, 'Paragraphe'));
      expect(linked(html)).not.toContain(sentence(3, 'Paragraphe'));
    });
  });
}
