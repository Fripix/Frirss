/**
 * L'article complet rend ce que la page montre (campagne 1.11.5-r3) : cas
 * écrits une fois pour la route serveur (`server/extract.ts`) et le repli du
 * navigateur (`src/utils/extractContent.ts`), qui en porte une copie. Pages
 * écrites à la main d'après les structures relevées sur les pages réelles
 * (blog de Google, alertes du CERT-FR, blog de Node.js, colinhacks.com,
 * servo.org, Frandroid, Cloudflare, Tailscale, Zoomit), texte inventé ; les
 * formes « qui pourraient casser » sont celles nommées avant chaque
 * correctif (`docs/TESTING.md`).
 */
import { describe, it, expect } from 'vitest';

interface Extracted { title: string; content: string }
export interface FidelityApi {
  /** Préfixe des titres (« repli local — » pour le navigateur). */
  prefix: string;
  extractArticle: (url: string, html: string) => Extracted | null;
  guardForTests: (input: { page: string; result: string; title?: string; base?: string }) => { content: string };
  resolveLazyImages: (root: Element) => void;
  /** Un document lu par l'analyseur de ce côté (linkedom, DOMParser). */
  parse: (html: string) => Document;
}

const URL_ = 'https://example.com/page';
const sentence = (n: number, topic: string) =>
  `${topic} ${n} : une phrase inventée assez longue pour que l’extraction la suive et la compte comme du texte d’article.`;
const paragraph = (n: number, topic = 'Paragraphe') => `<p>${sentence(n, topic)} ${sentence(n + 100, topic)}</p>`;
const paragraphs = (from: number, count: number, topic?: string) => Array.from({ length: count }, (_, i) => paragraph(from + i, topic)).join('');
const doc = (main: string, head = '<title>Le titre de l’article</title>') =>
  `<!doctype html><html><head>${head}</head><body><header><nav><a href="/">Accueil</a></nav></header><main>${main}</main><footer><p>Pied</p></footer></body></html>`;
const result = (inner: string) => `<div id="readability-page-1" class="page">${inner}</div>`;

/** Une adresse protégée par Cloudflare : la clé, puis chaque octet XOR la clé, en hexadécimal. */
export function cloudflareEncoded(address: string, key = 0x5a): string {
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return hex(key) + Array.from(new TextEncoder().encode(address)).map((b) => hex(b ^ key)).join('');
}

export function defineFidelityCases(api: FidelityApi): void {
  const { prefix, extractArticle, guardForTests, resolveLazyImages, parse } = api;
  const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
  const textOf = (html: string) => norm(parse(`<!doctype html><html><body>${html}</body></html>`).body.textContent);
  const all = (html: string, selector: string) => Array.from(parse(`<!doctype html><html><body>${html}</body></html>`).querySelectorAll(selector)) as Element[];
  const occurrences = (text: string, needle: string) => text.split(needle).length - 1;
  const resolved = (html: string) => {
    const d = parse(`<!doctype html><html><body>${html}</body></html>`);
    resolveLazyImages(d.documentElement as unknown as Element);
    return d.body;
  };

  // ── MAJ-1 : les vidéos YouTube du blog de Google ────────────────────
  // `<uni-youtube-player-article video-id="…">` : un élément vide, que le
  // script du site remplit. Ni `<iframe>`, ni lien : la vidéo disparaissait
  // (13 vidéos d'un billet de Gemini, campagne 1.11.5-r3).
  describe(`${prefix}vidéo d’un lecteur YouTube personnalisé \`video-id\` (blog de Google)`, () => {
    const player = (id: string, inner = '', tag = 'uni-youtube-player-article') =>
      `<${tag} index="2" page-title="Le titre de l’article" thumbnail-alt="Une démonstration inventée" module-name="Youtube Video" video-id="${id}" video-type="video" image="Vignette">${inner}</${tag}>`;
    const page = (inner: string) => doc(`<article><h1>Le titre de l’article</h1><section><uni-article-paragraph>${paragraphs(1, 3)}</uni-article-paragraph></section>${inner}<section><uni-article-paragraph>${paragraphs(4, 3)}</uni-article-paragraph></section></article>`);
    const frames = (html: string) => all(extractArticle(URL_, html)!.content, 'iframe').map((f) => f.getAttribute('src'));

    it('la vidéo d’un `<uni-youtube-player-article video-id>` devient son `<iframe>` YouTube, à sa place (blog de Google)', () => {
      const out = extractArticle(URL_, page(player('7xRooahzm-8')))!.content;
      expect(all(out, 'iframe').map((f) => f.getAttribute('src'))).toEqual(['https://www.youtube.com/embed/7xRooahzm-8']);
      expect(out.indexOf('7xRooahzm-8')).toBeGreaterThan(out.indexOf(sentence(3, 'Paragraphe')));
      expect(out.indexOf('7xRooahzm-8')).toBeLessThan(out.indexOf(sentence(4, 'Paragraphe')));
      expect(textOf(out)).toContain(sentence(6, 'Paragraphe'));
    });

    it('les vidéos d’un carrousel d’onglets reviennent toutes, dans l’ordre (Gemini)', () => {
      const slide = (n: number, id: string) => `<uni-tab-group-slide class="uni-tab-group__slide" data-index="${n}" tab-title="Démo ${n}" accordion-header="Démo ${n}"><div slot="content">${player(id)}</div><div slot="caption"><p>${sentence(50 + n, 'Légende')}</p></div></uni-tab-group-slide>`;
      const tabs = `<section class="uni-page--fullbleed uni-tab-group-wrapper"><uni-tab-group class="uni-tab-group">${slide(0, 'i9DWEDar2ok')}${slide(1, 'D_KMlyXzBtQ')}</uni-tab-group></section>`;
      expect(frames(page(tabs))).toEqual(['https://www.youtube.com/embed/i9DWEDar2ok', 'https://www.youtube.com/embed/D_KMlyXzBtQ']);
    });

    it('un lecteur déjà construit (son `<iframe>` dedans) ne fait pas une seconde vidéo', () => {
      expect(frames(page(player('7xRooahzm-8', '<iframe src="https://www.youtube-nocookie.com/embed/7xRooahzm-8"></iframe>'))))
        .toEqual(['https://www.youtube-nocookie.com/embed/7xRooahzm-8']);
    });

    it('un identifiant absent ou malformé ne fabrique rien', () => {
      const body = resolved(`${player('')}${player('abc')}${player('7xRooahzm-8&x=1')}${player('"><img src=x onerror=alert(1)>')}`);
      expect(body.querySelectorAll('iframe')).toHaveLength(0);
    });

    it('un autre lecteur au même attribut (Brightcove, Vimeo, un lecteur sans « youtube ») n’est pas pris pour YouTube', () => {
      const body = resolved(`${player('6312345678901', '', 'brightcove-player')}${player('123456789', '', 'vimeo-embed')}${player('7xRooahzm-8', '', 'uni-video-player')}<video-js data-video-id="7xRooahzm-8"></video-js>`);
      expect(body.querySelectorAll('iframe')).toHaveLength(0);
    });

    it('deux lecteurs imbriqués qui se passent le même identifiant ne font qu’une vidéo', () => {
      const body = resolved(`<x-youtube-wrapper video-id="7xRooahzm-8">${player('7xRooahzm-8')}</x-youtube-wrapper>`);
      expect(body.querySelectorAll('iframe')).toHaveLength(1);
    });
  });
}
