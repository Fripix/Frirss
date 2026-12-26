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

export function defineRecoveredTextCases(api: FidelityApi): void {
  const { prefix, extractArticle, guardForTests, parse } = api;
  const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
  const bodyOf = (html: string) => parse(`<!doctype html><html><body>${html}</body></html>`).body;
  const textOf = (html: string) => norm(bodyOf(html).textContent);
  const all = (html: string, selector: string) => Array.from(bodyOf(html).querySelectorAll(selector)) as Element[];
  const headings = (html: string) => all(html, 'h1, h2, h3, h4, h5, h6').map((h) => norm(h.textContent));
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

    it('des étoiles et leur note : la note réservée ne revient pas à côté d’un dessin sans lettre ni chiffre', () => {
      expect(remitted('<p>Notre avis sur ce produit <span aria-hidden="true">★★★★☆</span><span class="sr-only">4 sur 5</span></p>')).toBe('Notre avis sur ce produit');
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
}
