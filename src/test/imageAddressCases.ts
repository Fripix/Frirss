/**
 * Les adresses des images de l'article complet (REG-343), écrites une fois
 * pour la route serveur (`server/extract.ts`) et le repli du navigateur
 * (`src/utils/extractContent.ts`).
 *
 * IamExpat (Next.js) écrit ses attributs dans la casse de React : `srcSet`,
 * aux adresses relatives. Le navigateur lit `srcSet` comme `srcset` ;
 * l'analyseur du serveur (linkedom) gardait la casse, et tout ce qui lit
 * `srcset` (Readability, la garde de non-perte) le manquait : le `srcset`
 * restait relatif, et le lecteur le résolvait contre l'adresse de FriRSS (la
 * photo d'en-tête cassée). Les autres formes sont celles qu'un `srcset` prend
 * ailleurs, et que le correctif ne devait pas abîmer (`docs/TESTING.md`).
 */
import { describe, it, expect } from 'vitest';

interface Extracted { title: string; content: string }
export interface ImageAddressApi {
  /** Préfixe des titres (« repli local — » pour le navigateur). */
  prefix: string;
  extractArticle: (url: string, html: string) => Extracted | null;
  guardForTests: (input: { page: string; result: string; title?: string; base?: string }) => { content: string };
  /** Un document lu par l'analyseur de ce côté (linkedom, DOMParser). */
  parse: (html: string) => Document;
}

const URL_ = 'https://www.example.ch/news/article';
const ORIGIN = 'https://www.example.ch';
const sentence = (n: number, topic: string) =>
  `${topic} ${n} : une phrase inventée assez longue pour que l’extraction la suive et la compte comme du texte d’article.`;
const paragraph = (n: number, topic = 'Paragraphe') => `<p>${sentence(n, topic)} ${sentence(n + 100, topic)}</p>`;
const paragraphs = (from: number, count: number, topic?: string) => Array.from({ length: count }, (_, i) => paragraph(from + i, topic)).join('');
const doc = (main: string) =>
  `<!doctype html><html><head><title>Le titre de l’article</title></head><body><header><nav><a href="/">Accueil</a></nav></header><main>${main}</main><footer><p>Pied</p></footer></body></html>`;
/** Une page dont l'article porte `media` entre deux groupes de paragraphes. */
const pageWith = (media: string) => doc(`<article><h1>Le titre de l’article</h1>${paragraphs(1, 3)}<figure>${media}<figcaption>La légende de la photo</figcaption></figure>${paragraphs(4, 3)}</article>`);

/** Une adresse d'image Next.js (`/_next/image`), virgules et barres encodées. */
const next = (id: string, w: number) => `/_next/image?url=https%3A%2F%2Fdirectus.example.com%2Fassets%2F${id}&amp;w=${w}&amp;q=75`;
const nextAbs = (id: string, w: number) => `${ORIGIN}/_next/image?url=https%3A%2F%2Fdirectus.example.com%2Fassets%2F${id}&w=${w}&q=75`;

export function defineImageAddressCases(api: ImageAddressApi): void {
  const { prefix, extractArticle, guardForTests, parse } = api;
  const all = (html: string, selector: string) => Array.from(parse(`<!doctype html><html><body>${html}</body></html>`).querySelectorAll(selector)) as Element[];
  /** Les valeurs des attributs `srcset` d'un élément, QUELLE QUE SOIT leur casse. */
  const srcsets = (el: Element) => Array.from(el.attributes).filter((attr) => attr.name.toLowerCase() === 'srcset').map((attr) => attr.value);
  /** Les candidats d'un `srcset` : `[adresse, descripteur]`, lus comme la spécification HTML (les espaces séparent). */
  const candidates = (value: string) => Array.from(value.matchAll(/(\S+?)(?:\s+([\d.]+[xw]))?\s*(?:,(?=\s|$)|$)/g))
    .filter((m) => m[1]).map((m) => [m[1].replace(/,+$/, ''), m[2] ?? ''] as const);
  /** Les candidats du seul `srcset` de l'élément `selector` (n-ième) du contenu. */
  const set = (html: string, selector: string, n = 0) => {
    const el = all(html, selector)[n];
    expect(el, selector).toBeTruthy();
    const values = srcsets(el);
    expect(values, `${selector} : un seul srcset`).toHaveLength(1);
    return candidates(values[0]);
  };

  describe(`${prefix}adresses des images — page réelle (IamExpat, REG-343)`, () => {
    it('le `srcSet` relatif d’une image Next.js devient absolu, comme son `src` (photo d’en-tête d’IamExpat)', () => {
      const img = `<img alt="Famous University in the Centre of Zurich" loading="lazy" width="844" height="508" decoding="async" data-nimg="1" class="object-contain w-full h-full" style="color:transparent;object-fit:cover" srcSet="${next('4b7abeff', 1080)} 1x, ${next('4b7abeff', 1920)} 2x" src="${next('4b7abeff', 1920)}"/>`;
      const out = extractArticle(URL_, pageWith(img))!.content;
      expect(all(out, 'img').map((el) => el.getAttribute('src'))).toContain(nextAbs('4b7abeff', 1920));
      expect(set(out, 'img')).toEqual([[nextAbs('4b7abeff', 1080), '1x'], [nextAbs('4b7abeff', 1920), '2x']]);
    });

    it('remise par la garde de non-perte, l’image d’en-tête garde un `srcSet` absolu', () => {
      const hero = `<figure><img alt="Une rue de Zurich" width="844" height="508" srcSet="${next('7349b93f', 1080)} 1x, ${next('7349b93f', 1920)} 2x" src="${next('7349b93f', 1920)}"/><figcaption>Une rue animée du centre de Zurich</figcaption></figure>`;
      const html = doc(`<article><header><h1>Le titre de l’article</h1><p class="dek">Le chapeau de l’article, assez long pour être suivi par la garde.</p>${hero}</header>${paragraphs(1, 6)}</article>`);
      const out = guardForTests({ page: html, result: `<div class="page">${paragraphs(1, 6)}</div>`, title: 'Le titre de l’article', base: URL_ }).content;
      expect(set(out, 'img')).toEqual([[nextAbs('7349b93f', 1080), '1x'], [nextAbs('7349b93f', 1920), '2x']]);
    });
  });

  describe(`${prefix}adresses des images — formes qui pourraient casser (REG-343)`, () => {
    it('une `<picture>` : la `<source srcSet>` à largeurs (`480w`) devient absolue, descripteurs gardés', () => {
      const media = `<picture><source type="image/avif" srcSet="/img/a-480.avif 480w, /img/a-960.avif 960w" sizes="100vw"/><img alt="Une photo" srcSet="/img/a-480.jpg 480w, /img/a-960.jpg 960w" src="/img/a-960.jpg"/></picture>`;
      const out = extractArticle(URL_, pageWith(media))!.content;
      expect(set(out, 'source')).toEqual([[`${ORIGIN}/img/a-480.avif`, '480w'], [`${ORIGIN}/img/a-960.avif`, '960w']]);
      expect(set(out, 'img')).toEqual([[`${ORIGIN}/img/a-480.jpg`, '480w'], [`${ORIGIN}/img/a-960.jpg`, '960w']]);
    });

    it('une image `data:` dans un `srcset` reste entière ; sa voisine relative devient absolue', () => {
      const data = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      const media = `<img alt="Une photo" srcset="${data} 1x, /img/b@2x.jpg 2x" src="/img/b.jpg">`;
      const out = extractArticle(URL_, pageWith(media))!.content;
      expect(set(out, 'img')).toEqual([[data, '1x'], [`${ORIGIN}/img/b@2x.jpg`, '2x']]);
    });

    it('une adresse qui porte des virgules (Cloudinary) reste une seule adresse, dans le corps comme remise par la garde', () => {
      const media = '<img alt="Une photo" srcset="/upload/w_400,h_300,c_fill/a.jpg 400w, /upload/w_800,h_600,c_fill/a.jpg 800w" src="/upload/w_800,h_600,c_fill/a.jpg">';
      const expected = [[`${ORIGIN}/upload/w_400,h_300,c_fill/a.jpg`, '400w'], [`${ORIGIN}/upload/w_800,h_600,c_fill/a.jpg`, '800w']];
      expect(set(extractArticle(URL_, pageWith(media))!.content, 'img')).toEqual(expected);
      const html = doc(`<article><header><h1>Le titre de l’article</h1><p class="dek">Le chapeau de l’article, assez long pour être suivi par la garde.</p><figure>${media}<figcaption>La légende de la photo d’en-tête</figcaption></figure></header>${paragraphs(1, 6)}</article>`);
      const guarded = guardForTests({ page: html, result: `<div class="page">${paragraphs(1, 6)}</div>`, title: 'Le titre de l’article', base: URL_ }).content;
      expect(set(guarded, 'img')).toEqual(expected);
    });

    it('une adresse sans schéma (`//cdn…`) prend celui de la page ; une adresse absolue ne change pas', () => {
      const media = '<img alt="Une photo" srcSet="//cdn.example.net/a.jpg 1x, https://cdn.example.org/a@2x.jpg 2x" src="//cdn.example.net/a.jpg">';
      const out = extractArticle(URL_, pageWith(media))!.content;
      expect(set(out, 'img')).toEqual([['https://cdn.example.net/a.jpg', '1x'], ['https://cdn.example.org/a@2x.jpg', '2x']]);
    });

    it('une image paresseuse à `data-srcSet` relatif prend ses variantes, absolues', () => {
      const media = '<img alt="Une photo" src="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%3E%3C/svg%3E" data-src="/img/lazy-960.jpg" data-srcSet="/img/lazy-480.jpg 480w, /img/lazy-960.jpg 960w">';
      const out = extractArticle(URL_, pageWith(media))!.content;
      const img = all(out, 'img')[0];
      expect(img.getAttribute('src')).toBe(`${ORIGIN}/img/lazy-960.jpg`);
      expect(set(out, 'img')).toEqual([[`${ORIGIN}/img/lazy-480.jpg`, '480w'], [`${ORIGIN}/img/lazy-960.jpg`, '960w']]);
    });

    it('`srcset` ET `srcSet` sur la même image : la première, comme le navigateur, une seule fois', () => {
      const media = '<img alt="Une photo" srcset="/img/first.jpg 1x" srcSet="/img/second.jpg 1x" src="/img/first.jpg">';
      const out = extractArticle(URL_, pageWith(media))!.content;
      expect(set(out, 'img')).toEqual([[`${ORIGIN}/img/first.jpg`, '1x']]);
    });

    it('d’autres attributs d’adresse écrits en majuscules (`SRC`, `Href`) deviennent absolus aussi', () => {
      const media = '<a Href="/photos/grande.jpg"><img alt="Une photo" SRC="/photos/petite.jpg"></a>';
      const out = extractArticle(URL_, pageWith(media))!.content;
      expect(all(out, 'img').map((el) => el.getAttribute('src'))).toContain(`${ORIGIN}/photos/petite.jpg`);
      expect(out).not.toMatch(/(?:src|href)="\/photos\//i);
    });
  });
}
