// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  TALL_IMAGE_CLASS,
  TALL_IMAGE_RATIO,
  isTallImage,
  markTallImages,
  classifyLoadedImage,
  watchTallImages,
} from './tallImage';
import { rememberImageSize, forgetMeasuredSizes } from './imageAspect';
import { sanitizeArticleBody } from '../utils/sanitizeHtml';
import { buildArticleBody } from './articleBody';

/** Le HTML seul du corps assaini. */
const bodyHtml = (...args: Parameters<typeof sanitizeArticleBody>): string => sanitizeArticleBody(...args).html;

/*
 * Issue #46 : une image très haute (une infographie de 300 × 5000) se
 * réduisait, sous le plafond `max-height: 80vh`, à une bande de quelques
 * dizaines de pixels de large, illisible. Une image au moins 2,5 fois plus
 * haute que large garde sa largeur (jusqu'à la colonne) et se lit en
 * défilant ; les autres gardent le plafond.
 */

const body = (html: string) => {
  const box = document.createElement('div');
  box.innerHTML = bodyHtml(html, Infinity);
  return box;
};
const tall = (el: Element | null) => !!el?.classList.contains(TALL_IMAGE_CLASS);

/** Une image « chargée » : jsdom ne charge rien, ses dimensions naturelles sont posées à la main. */
function loaded(img: HTMLImageElement, width: number, height: number, complete = true): HTMLImageElement {
  Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: height, configurable: true });
  Object.defineProperty(img, 'complete', { value: complete, configurable: true });
  return img;
}

beforeEach(() => forgetMeasuredSizes());

describe('isTallImage : où passe le seuil', () => {
  it('le seuil est 2,5 hauteurs pour une largeur', () => expect(TALL_IMAGE_RATIO).toBe(2.5));
  it('l’infographie de l’issue (300 × 5000) est haute', () => expect(isTallImage(300, 5000)).toBe(true));
  it('une longue capture d’écran défilée (1170 × 6000) est haute', () => expect(isTallImage(1170, 6000)).toBe(true));
  it('pile au seuil (800 × 2000) : haute', () => expect(isTallImage(800, 2000)).toBe(true));
  it('photo paysage 16:9, 3:2 : plafonnée', () => {
    expect(isTallImage(1600, 900)).toBe(false);
    expect(isTallImage(1500, 1000)).toBe(false);
  });
  it('photo portrait 2:3, 3:4, story 9:16 : plafonnée', () => {
    expect(isTallImage(1000, 1500)).toBe(false);
    expect(isTallImage(1200, 1600)).toBe(false);
    expect(isTallImage(1080, 1920)).toBe(false);
  });
  it('captures de téléphone (iPhone 9:19,5, Android 9:20 et 9:21) : plafonnées', () => {
    expect(isTallImage(1179, 2556)).toBe(false);
    expect(isTallImage(1080, 2400)).toBe(false);
    expect(isTallImage(1080, 2520)).toBe(false);
  });
  it('dimensions nulles ou absurdes : jamais haute', () => {
    expect(isTallImage(0, 5000)).toBe(false);
    expect(isTallImage(300, 0)).toBe(false);
    expect(isTallImage(NaN, 5000)).toBe(false);
    expect(isTallImage(-300, -5000)).toBe(false);
  });
});

describe('avant le chargement : d’après les attributs, puis la mesure du réchauffage', () => {
  it('infographie avec width/height : marquée dès l’assainissement (anomalie #46)', () => {
    expect(tall(body('<img src="https://x.test/info.png" width="300" height="5000">').querySelector('img'))).toBe(true);
  });
  it('attributs en px : marquée aussi', () => {
    expect(tall(body('<img src="https://x.test/info.png" width="300px" height="5000px">').querySelector('img'))).toBe(true);
  });
  it('photo paysage, portrait et capture de téléphone avec attributs : rien', () => {
    const out = body(
      '<img src="https://x.test/a.jpg" width="1600" height="900">'
      + '<img src="https://x.test/b.jpg" width="1000" height="1500">'
      + '<img src="https://x.test/c.png" width="1179" height="2556">',
    );
    expect([...out.querySelectorAll('img')].map(tall)).toEqual([false, false, false]);
  });
  it('attribut en pourcentage : pas pris pour une taille (la place réservée resterait sans plafond)', () => {
    expect(tall(body('<img src="https://x.test/a.jpg" width="100%" height="400">').querySelector('img'))).toBe(false);
    expect(tall(body('<img src="https://x.test/a.jpg" width="20%" height="auto">').querySelector('img'))).toBe(false);
  });
  it('sans attributs ni mesure : rien avant le chargement', () => {
    expect(tall(body('<img src="https://x.test/info.png">').querySelector('img'))).toBe(false);
  });
  it('sans attributs, mesurée par le réchauffage : marquée', () => {
    rememberImageSize('https://x.test/info.png?a=1&b=2', 300, 5000);
    expect(tall(body('<img src="https://x.test/info.png?a=1&amp;b=2">').querySelector('img'))).toBe(true);
  });
  it('la largeur retenue borne la boîte d’avant le chargement (--tall-w), mesure comprise', () => {
    rememberImageSize('https://x.test/m.png', 640, 9000);
    const out = body('<img src="https://x.test/a.png" width="1080" height="6000"><img src="https://x.test/m.png" style="border:0">');
    const [a, m] = Array.from(out.querySelectorAll('img'));
    expect(a.getAttribute('style')).toBe('aspect-ratio:auto 1080/6000;--tall-w:1080px');
    expect(m.getAttribute('style')).toBe('border:0;aspect-ratio:auto 640/9000;--tall-w:640px');
  });
  it('une image ordinaire n’a pas de --tall-w', () => {
    expect(body('<img src="https://x.test/a.jpg" width="1600" height="900">').querySelector('img')?.getAttribute('style'))
      .toBe('aspect-ratio:auto 1600/900');
  });
  it('les attributs passent avant la mesure, comme pour la place réservée', () => {
    rememberImageSize('https://x.test/info.png', 300, 5000);
    expect(tall(body('<img src="https://x.test/info.png" width="1600" height="900">').querySelector('img'))).toBe(false);
  });
  it('image différée (loading="lazy"), dans un lien, dans une figure légendée : marquées', () => {
    const out = body(
      '<p>intro</p><img src="https://x.test/1.png" width="300" height="5000" loading="lazy">'
      + '<a href="https://x.test/big"><img src="https://x.test/2.png" width="600" height="4000"></a>'
      + '<figure><img src="https://x.test/3.png" width="1080" height="6000"><figcaption>Légende</figcaption></figure>',
    );
    expect([...out.querySelectorAll('img')].map(tall)).toEqual([true, true, true]);
    expect(out.querySelector('img')?.getAttribute('loading')).toBe('lazy');
  });
  it('la place réservée (aspect-ratio) et le reste de la balise sont intacts', () => {
    const img = body('<img src="https://x.test/info.png" width="300" height="5000" alt="Infographie">').querySelector('img')!;
    expect(img.getAttribute('style')).toBe('aspect-ratio:auto 300/5000;--tall-w:300px');
    expect(img.getAttribute('alt')).toBe('Infographie');
    expect(img.getAttribute('width')).toBe('300');
  });
  it('une classe déjà là est gardée', () => {
    const img = body('<img class="wp-image-1" src="https://x.test/info.png" width="300" height="5000">').querySelector('img')!;
    expect(img.classList.contains('wp-image-1')).toBe(true);
    expect(tall(img)).toBe(true);
  });
  it('la vignette d’une façade YouTube n’est jamais marquée', () => {
    const box = document.createElement('div');
    box.innerHTML = '<div class="yt-facade"><img class="yt-facade__thumb" src="t.jpg" width="300" height="5000"></div>';
    markTallImages(box);
    expect(tall(box.querySelector('img'))).toBe(false);
    expect(box.querySelector('img')?.getAttribute('style')).toBeNull();
  });
  it('carte de lien : une vignette haute garde la mise en page de la carte', () => {
    const out = body(
      '<figure><a href="https://x.test/a"><div><div>Titre</div><div>Desc</div></div>'
      + '<div><img src="t.png" width="300" height="2000"></div></a></figure>',
    );
    expect(out.querySelector('figure.link-card')).not.toBeNull();
    expect(tall(out.querySelector('img'))).toBe(false);
  });
  it('façade vidéo du corps : sa vignette n’est pas marquée', () => {
    const out = buildArticleBody({
      rssHtml: '<p>t</p><iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe>',
      inlineVideos: true, videoLabels: { play: 'Lire', open: 'Ouvrir' },
    });
    const box = document.createElement('div');
    box.innerHTML = out.html;
    const thumb = box.querySelector('.yt-facade__thumb');
    expect(thumb).not.toBeNull();
    expect(tall(thumb)).toBe(false);
  });
  it('carte de lien : icône et vignette ordinaires non marquées', () => {
    const out = body(
      '<figure><a href="https://x.test/a"><div><div>Titre</div><div>Desc</div><div><img src="i.png" width="64" height="64"><span>Site</span></div></div>'
      + '<div><img src="t.jpg" width="1200" height="630"></div></a></figure>',
    );
    expect(out.querySelector('figure.link-card')).not.toBeNull();
    expect([...out.querySelectorAll('img')].map(tall)).toEqual([false, false]);
  });
  it('traduction : le corps traduit repasse par la même chaîne et garde la marque', () => {
    const out = buildArticleBody({
      rssHtml: '<p>Texte traduit.</p><img src="https://x.test/info.png" width="300" height="5000">',
      inlineVideos: false, videoLabels: { play: 'Lire', open: 'Ouvrir' },
    });
    expect(out.html).toContain(`class="${TALL_IMAGE_CLASS}"`);
  });
  it('le même article donne toujours la même chaîne (contrat de stabilité)', () => {
    const html = '<p>x</p><img src="https://x.test/info.png" width="300" height="5000">';
    expect(bodyHtml(html, 2)).toBe(bodyHtml(html, 2));
  });
});

describe('après le chargement : les dimensions naturelles décident', () => {
  it('sans attributs, chargée haute : marquée', () => {
    const img = loaded(document.createElement('img'), 300, 5000);
    classifyLoadedImage(img);
    expect(tall(img)).toBe(true);
  });
  it('attributs qui se trompaient (annoncée haute, arrivée paysage) : la marque part', () => {
    const img = body('<img src="https://x.test/a.jpg" width="300" height="5000">').querySelector('img')!;
    classifyLoadedImage(loaded(img, 1600, 900));
    expect(tall(img)).toBe(false);
  });
  it('annoncée paysage, arrivée haute : marquée', () => {
    const img = body('<img src="https://x.test/a.jpg" width="1600" height="900">').querySelector('img')!;
    classifyLoadedImage(loaded(img, 300, 5000));
    expect(tall(img)).toBe(true);
  });
  it('photo portrait, capture de téléphone chargées : rien', () => {
    const a = loaded(document.createElement('img'), 1000, 1500);
    const b = loaded(document.createElement('img'), 1179, 2556);
    classifyLoadedImage(a);
    classifyLoadedImage(b);
    expect([tall(a), tall(b)]).toEqual([false, false]);
  });
  it('image cassée ou SVG sans taille (0 × 0) : la décision d’avant reste', () => {
    const img = body('<img src="https://x.test/a.png" width="300" height="5000">').querySelector('img')!;
    classifyLoadedImage(loaded(img, 0, 0));
    expect(tall(img)).toBe(true);
    const plain = loaded(document.createElement('img'), 0, 0);
    classifyLoadedImage(plain);
    expect(tall(plain)).toBe(false);
  });
  it('dans une carte de lien ou une façade vidéo : jamais, même chargée haute', () => {
    const box = document.createElement('div');
    box.innerHTML = '<figure class="link-card"><a href="#"><div><div>T</div><div>D</div></div><div><img src="t.png"></div></a></figure>'
      + '<div class="yt-facade"><img class="yt-facade__thumb" src="y.jpg"></div>';
    for (const img of Array.from(box.querySelectorAll('img'))) classifyLoadedImage(loaded(img, 300, 5000));
    expect([...box.querySelectorAll('img')].map(tall)).toEqual([false, false]);
  });
  it('les autres classes de l’image restent', () => {
    const img = loaded(document.createElement('img'), 300, 5000);
    img.className = 'wp-image-1';
    classifyLoadedImage(img);
    expect(img.className).toBe(`wp-image-1 ${TALL_IMAGE_CLASS}`);
  });
});

describe('watchTallImages : le corps affiché', () => {
  it('classe les images déjà chargées (cache) tout de suite', () => {
    const box = body('<p>x</p><img src="https://x.test/info.png">');
    loaded(box.querySelector('img')!, 300, 5000);
    watchTallImages(box);
    expect(tall(box.querySelector('img'))).toBe(true);
  });
  it('ne touche pas une image pas encore arrivée', () => {
    const box = body('<img src="https://x.test/info.png" width="300" height="5000">');
    loaded(box.querySelector('img')!, 0, 0, false);
    watchTallImages(box);
    expect(tall(box.querySelector('img'))).toBe(true);
  });
  it('classe une image différée quand elle arrive (load, qui ne remonte pas : écouté en capture)', () => {
    const box = body('<p>x</p><p>y</p><img src="https://x.test/info.png" loading="lazy">');
    document.body.appendChild(box);
    const img = loaded(box.querySelector('img')!, 0, 0, false);
    watchTallImages(box);
    expect(tall(img)).toBe(false);
    loaded(img, 300, 5000);
    img.dispatchEvent(new Event('load'));
    expect(tall(img)).toBe(true);
    box.remove();
  });
  it('un load d’autre chose qu’une image ne casse rien', () => {
    const box = document.createElement('div');
    box.innerHTML = '<video></video>';
    watchTallImages(box);
    expect(() => box.querySelector('video')!.dispatchEvent(new Event('load'))).not.toThrow();
  });
  it('détaché, il n’écoute plus', () => {
    const box = body('<img src="https://x.test/info.png">');
    const img = loaded(box.querySelector('img')!, 0, 0, false);
    const stop = watchTallImages(box);
    stop();
    loaded(img, 300, 5000);
    img.dispatchEvent(new Event('load'));
    expect(tall(img)).toBe(false);
  });
});

describe('index.css : l’exception au plafond', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../styles/index.css'), 'utf8');
  const block = (sel: string) => {
    const at = css.indexOf(`${sel} {`);
    expect(at, sel).toBeGreaterThan(-1);
    return css.slice(at, css.indexOf('}', at));
  };
  it('les images ordinaires gardent le plafond de 80vh, largeur automatique', () => {
    const rule = block('.article-content img');
    expect(rule).toMatch(/max-height:\s*80vh/);
    expect(rule).toMatch(/width:\s*auto/);
    expect(rule).toMatch(/max-width:\s*100%/);
    expect(rule).toMatch(/height:\s*auto/);
  });
  it('une image haute perd le plafond ; largeur bornée à la colonne et à la largeur annoncée, jamais agrandie', () => {
    const rule = block(`.article-content img.${TALL_IMAGE_CLASS}`);
    expect(rule).toMatch(/max-height:\s*none/);
    expect(rule).toMatch(/max-width:\s*min\(100%,\s*var\(--tall-w,\s*100%\)\)/);
    expect(rule).not.toMatch(/(?:^|[\s;{])width\s*:/);
    expect(rule).not.toMatch(/(?:^|[\s;{])height\s*:/);
  });
  it('icône et vignette de la carte de lien gardent leur propre hauteur maximale', () => {
    expect(block('.article-content .link-card > a > div:first-child > div:nth-child(n + 2) img')).toMatch(/max-height:\s*20px/);
    expect(block('.article-content .link-card > a > div:first-child ~ div img')).toMatch(/max-height:\s*10rem/);
  });
});
