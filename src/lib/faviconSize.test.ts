// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  FAVICON_MAX_CHARS, FAVICON_PX, faviconIsOversized, faviconIsStale, getFavicon, resetFaviconSession, setFavicon, shrinkFavicon,
} from './faviconCache';

/*
 * Issue #37 : les icônes de flux remplissaient le stockage du navigateur.
 * Elles y étaient gardées telles que le site les sert (jusqu'à 288 Ko pour
 * une image affichée en 16 px) : 381 icônes, 5,2 millions de caractères,
 * le quota. Toute autre écriture échouait ensuite.
 *
 * Règle : une icône se garde à une taille bornée (`FAVICON_PX`), et jamais
 * au-delà de `FAVICON_MAX_CHARS`.
 *
 * La borne est le double de ce que le plus dense des écrans affiche. Gardée
 * à la taille exacte de l'affichage (32 px, première version du correctif),
 * l'icône était retaillée une seconde fois par le navigateur — 28 px dans la
 * barre latérale d'un écran Retina — et sortait floue : 11 à 14 % de netteté
 * perdue en médiane, mesuré sur 23 icônes réelles. Au double, plus rien.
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

describe('stockage plein : une icône affichée passe avant une icône abandonnée', () => {
  /** Un stockage qui refuse dès que le total dépasse `limit` caractères. */
  function fakeQuota(limit: number) {
    const real = Storage.prototype.setItem;
    return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      let used = 0;
      for (let i = 0; i < this.length; i++) {
        const k = this.key(i)!;
        if (k !== key) used += k.length + (this.getItem(k)?.length ?? 0);
      }
      if (used + key.length + value.length > limit) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      real.call(this, key, value);
    });
  }
  afterEach(() => vi.restoreAllMocks());
  const OLD = 'https://rss.example/f.php?h=ancienne';
  const ICON = 'data:image/png;base64,' + 'A'.repeat(200);

  // FreshRSS change parfois toutes ses adresses d'icônes d'un coup : pendant
  // un mois, les anciennes et les nouvelles cohabitent. À 1000 flux, cela ne
  // tient plus dans le quota ; les nouvelles n'étaient alors plus gardées.
  it('celles que la session n’a pas demandées cèdent la place', () => {
    localStorage.setItem('frirss_favicon:' + OLD, ICON);
    fakeQuota(400);
    setFavicon(URL_, ICON);
    expect(localStorage.getItem('frirss_favicon:' + URL_)).toBe(ICON);
    expect(localStorage.getItem('frirss_favicon:' + OLD)).toBeNull();
  });

  it('celles que la session affiche restent, quitte à ne pas garder la nouvelle', () => {
    localStorage.setItem('frirss_favicon:' + OLD, ICON);
    getFavicon(OLD); // affichée
    fakeQuota(400);
    setFavicon(URL_, ICON);
    expect(localStorage.getItem('frirss_favicon:' + OLD)).toBe(ICON);
    expect(getFavicon(URL_)).toBe(ICON); // elle sert quand même pour la session
  });

  it('rien d’autre que des icônes n’est retiré', () => {
    localStorage.setItem('frirss_viewMode', 'list');
    localStorage.setItem('frirss_favicon:' + OLD, ICON);
    fakeQuota(400);
    setFavicon(URL_, ICON);
    expect(localStorage.getItem('frirss_viewMode')).toBe('list');
  });
});

describe('changement de la taille gardée', () => {
  const NOW = 1_800_000_000_000;

  it('les dates d’une version qui gardait une autre taille ne comptent pas : tout est redemandé', () => {
    localStorage.setItem('frirss_favicon:' + URL_, SMALL);
    localStorage.setItem('frirss_faviconChecked', JSON.stringify({ [URL_]: NOW })); // 1.11.1, ou une bêta à 32 px
    expect(faviconIsStale(URL_, NOW)).toBe(true);
  });

  it('une icône redemandée depuis est à jour, et la taille est notée', () => {
    setFavicon(URL_, SMALL, NOW);
    resetFaviconSession({ dropMemory: true }); // une autre session
    expect(faviconIsStale(URL_, NOW)).toBe(false);
    expect(localStorage.getItem('frirss_faviconSize')).toBe(String(FAVICON_PX));
  });
});

describe('shrinkFavicon', () => {
  let drawn: Array<{ w: number; h: number }>;
  const OUT = 'data:image/png;base64,REDUIT';

  /** Un navigateur qui sait décoder et dessiner : jsdom ne sait ni l'un ni l'autre. */
  let decode: ReturnType<typeof vi.fn>;

  /**
   * Un navigateur qui sait charger et dessiner : jsdom ne sait ni l'un ni
   * l'autre. `decode()` existe mais ne répond jamais, comme dans une page non
   * affichée : rien ne doit en dépendre.
   */
  function fakeBrowser(natural: { w: number; h: number } | 'unreadable') {
    drawn = [];
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(natural === 'unreadable' ? 0 : natural.w);
    vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(natural === 'unreadable' ? 0 : natural.h);
    vi.spyOn(HTMLImageElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLImageElement) {
      queueMicrotask(() => (natural === 'unreadable' ? this.onerror?.(new Event('error')) : this.onload?.(new Event('load'))));
    });
    decode = vi.fn(() => new Promise<void>(() => {}));
    (HTMLImageElement.prototype as unknown as { decode: () => Promise<void> }).decode = decode as never;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      return { drawImage: () => { drawn.push({ w: this.width, h: this.height }); } } as unknown as CanvasRenderingContext2D;
    } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(OUT);
  }
  afterEach(() => {
    vi.restoreAllMocks();
    delete (HTMLImageElement.prototype as unknown as { decode?: unknown }).decode;
  });

  it('une icône de 96 px ou moins n’est jamais agrandie ni réduite', async () => {
    fakeBrowser({ w: 96, h: 96 });
    await shrinkFavicon(BIG);
    expect(drawn).toEqual([{ w: 96, h: 96 }]);
  });

  // Mesuré sur 68 icônes réelles : 17 `.ico` de 48 px embarquaient leurs
  // autres tailles et pesaient 10 000 à 20 000 caractères ; les mêmes pixels
  // en PNG, 1 500 à 5 000. Sans cette règle, le stockage ne perdait que 28 %.
  it('un .ico qui embarque plusieurs tailles est réécrit en PNG, aux mêmes pixels', async () => {
    fakeBrowser({ w: 48, h: 48 });
    const ico = 'data:image/vnd.microsoft.icon;base64,' + 'A'.repeat(10_000); // sous le plafond
    expect(await shrinkFavicon(ico)).toBe(OUT);
    expect(drawn).toEqual([{ w: 48, h: 48 }]);
  });

  it('un GIF qui tient dans le stockage reste tel quel : il peut être animé', async () => {
    fakeBrowser({ w: 64, h: 64 });
    const gif = 'data:image/gif;base64,' + 'A'.repeat(10_000);
    expect(await shrinkFavicon(gif)).toBe(gif);
    expect(drawn).toEqual([]);
  });

  it('une grande image est ramenée à 96 px', async () => {
    fakeBrowser({ w: 512, h: 512 });
    expect(await shrinkFavicon(BIG)).toBe(OUT);
    expect(drawn).toEqual([{ w: 256, h: 256 }, { w: 128, h: 128 }, { w: 96, h: 96 }]);
  });

  it('un dessin vectoriel léger reste vectoriel, quelle que soit sa taille annoncée', async () => {
    fakeBrowser({ w: 1580, h: 1580 });
    const svg = 'data:image/svg+xml;base64,' + 'A'.repeat(2000);
    expect(await shrinkFavicon(svg)).toBe(svg);
    expect(drawn).toEqual([]);
  });

  it('un dessin vectoriel trop lourd pour être gardé est redessiné', async () => {
    fakeBrowser({ w: 1580, h: 1580 });
    const svg = 'data:image/svg+xml;base64,' + 'A'.repeat(FAVICON_MAX_CHARS + 1);
    expect(await shrinkFavicon(svg)).toBe(OUT);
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
    expect(await shrinkFavicon(SMALL, 32)).toBe(SMALL); // la réécriture ne serait pas plus légère
  });

  it('une image petite mais lourde est réécrite à sa taille, jamais agrandie', async () => {
    fakeBrowser({ w: 16, h: 16 }); // un .ico qui embarque plusieurs tailles
    expect(await shrinkFavicon(BIG, 32)).toBe(OUT);
    expect(drawn).toEqual([{ w: 16, h: 16 }]);
  });

  // Vu en vrai (2026-12-01), deux fois. Dans un onglet ouvert en arrière-plan,
  // `decode()` ne répondait jamais : l'icône restait une pastille-lettre tant
  // que la page n'était pas affichée. Et dans Safari, un `decode()` demandé
  // mais pas encore rendu fait dessiner du vide : 82 icônes transparentes sur
  // 153, gardées telles quelles. L'événement `load` suffit, et arrive toujours.
  it('attend l’image chargée, sans jamais demander `decode()`', async () => {
    fakeBrowser({ w: 512, h: 512 });
    expect(await shrinkFavicon(BIG)).toBe(OUT);
    expect(decode).not.toHaveBeenCalled();
  });

  it('une image que le navigateur ne sait pas lire reste telle quelle', async () => {
    fakeBrowser('unreadable');
    expect(await shrinkFavicon(BIG, 32)).toBe(BIG);
  });

  it('sans décodage possible (jsdom, vieux navigateur), elle reste telle quelle', async () => {
    expect(await shrinkFavicon(BIG, 32)).toBe(BIG);
  });

  it('si la réécriture pèse plus lourd, l’originale reste', async () => {
    fakeBrowser({ w: 64, h: 64 });
    const light = 'data:image/png;base64,AA';
    expect(await shrinkFavicon(light, 32)).toBe(light);
  });
});
