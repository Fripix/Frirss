// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  FAVICON_MAX_CHARS, faviconIsOversized, faviconPixels, getFavicon, resetFaviconSession, setFavicon, shrinkFavicon,
} from './faviconCache';

/*
 * Issue #37 : les icônes de flux remplissaient le stockage du navigateur.
 * Elles y étaient gardées telles que le site les sert (jusqu'à 288 Ko pour
 * une image affichée en 16 px) : 381 icônes, 5,2 millions de caractères,
 * le quota. Toute autre écriture échouait ensuite.
 *
 * Règle : une icône se garde à la taille où elle s'affiche, et jamais
 * au-delà de `FAVICON_MAX_CHARS`.
 */

const URL_ = 'https://rss.example/f.php?h=abc';
const BIG = 'data:image/png;base64,' + 'A'.repeat(FAVICON_MAX_CHARS + 1);
const SMALL = 'data:image/png;base64,PETIT';

beforeEach(() => {
  localStorage.clear();
  resetFaviconSession({ dropMemory: true });
});

describe('une icône trop grosse ne se garde pas', () => {
  it('elle sert pour la session, sans entrer dans le stockage', () => {
    setFavicon(URL_, BIG);
    expect(getFavicon(URL_)).toBe(BIG);
    expect(localStorage.getItem('frirss_favicon:' + URL_)).toBeNull();
  });

  it('celle déjà gardée, trop grosse, quitte le stockage', () => {
    localStorage.setItem('frirss_favicon:' + URL_, BIG); // gardée avant le correctif
    setFavicon(URL_, BIG);
    expect(localStorage.getItem('frirss_favicon:' + URL_)).toBeNull();
  });

  it('une icône à la bonne taille se garde comme avant', () => {
    setFavicon(URL_, SMALL);
    expect(localStorage.getItem('frirss_favicon:' + URL_)).toBe(SMALL);
  });

  it('`faviconIsOversized` reconnaît celles gardées avant le correctif', () => {
    expect(faviconIsOversized(BIG)).toBe(true);
    expect(faviconIsOversized(SMALL)).toBe(false);
  });
});

describe('faviconPixels — la taille gardée suit l’écran', () => {
  afterEach(() => vi.unstubAllGlobals());
  const at = (dpr: number) => { vi.stubGlobal('devicePixelRatio', dpr); return faviconPixels(); };

  it('32 px sur un écran ordinaire ou Retina (16 px affichés × 2)', () => {
    expect(at(1)).toBe(32);
    expect(at(2)).toBe(32);
  });
  it('48 px sur un téléphone à triple densité, jamais plus', () => {
    expect(at(3)).toBe(48);
    expect(at(4)).toBe(48);
  });
});

describe('shrinkFavicon', () => {
  let drawn: Array<{ w: number; h: number }>;
  const OUT = 'data:image/png;base64,REDUIT';

  /** Un navigateur qui sait décoder et dessiner : jsdom ne sait ni l'un ni l'autre. */
  function fakeBrowser(natural: { w: number; h: number } | 'unreadable') {
    drawn = [];
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(natural === 'unreadable' ? 0 : natural.w);
    vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(natural === 'unreadable' ? 0 : natural.h);
    (HTMLImageElement.prototype as unknown as { decode: () => Promise<void> }).decode =
      () => (natural === 'unreadable' ? Promise.reject(new Error('undecodable')) : Promise.resolve());
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      return { drawImage: () => { drawn.push({ w: this.width, h: this.height }); } } as unknown as CanvasRenderingContext2D;
    } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(OUT);
  }
  afterEach(() => {
    vi.restoreAllMocks();
    delete (HTMLImageElement.prototype as unknown as { decode?: unknown }).decode;
  });

  it('une grande image est redessinée à la taille gardée', async () => {
    fakeBrowser({ w: 512, h: 512 });
    expect(await shrinkFavicon(BIG, 32)).toBe(OUT);
    expect(drawn.at(-1)).toEqual({ w: 32, h: 32 });
  });

  it('elle descend par moitiés, pour rester nette', async () => {
    fakeBrowser({ w: 512, h: 512 });
    await shrinkFavicon(BIG, 32);
    expect(drawn).toEqual([{ w: 256, h: 256 }, { w: 128, h: 128 }, { w: 64, h: 64 }, { w: 32, h: 32 }]);
  });

  it('les proportions sont gardées', async () => {
    fakeBrowser({ w: 400, h: 200 });
    await shrinkFavicon(BIG, 32);
    expect(drawn.at(-1)).toEqual({ w: 32, h: 16 });
  });

  it('une image déjà petite et légère reste telle quelle', async () => {
    fakeBrowser({ w: 16, h: 16 });
    expect(await shrinkFavicon(SMALL, 32)).toBe(SMALL);
    expect(drawn).toEqual([]);
  });

  it('une image petite mais lourde est réécrite à sa taille, jamais agrandie', async () => {
    fakeBrowser({ w: 16, h: 16 }); // un .ico qui embarque plusieurs tailles
    expect(await shrinkFavicon(BIG, 32)).toBe(OUT);
    expect(drawn).toEqual([{ w: 16, h: 16 }]);
  });

  it('une image que le navigateur ne décode pas reste telle quelle', async () => {
    fakeBrowser('unreadable');
    expect(await shrinkFavicon(BIG, 32)).toBe(BIG);
  });

  it('sans décodage possible (jsdom, vieux navigateur), elle reste telle quelle', async () => {
    expect(await shrinkFavicon(BIG, 32)).toBe(BIG);
  });

  it('si la réécriture pèse plus lourd, l’originale reste', async () => {
    fakeBrowser({ w: 64, h: 64 });
    const light = 'data:image/svg+xml;base64,AA';
    expect(await shrinkFavicon(light, 32)).toBe(light);
  });
});
