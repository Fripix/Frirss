import { describe, it, expect } from 'vitest';
import {
  arrivalSec,
  comparePublished,
  decodePublishedCursor,
  encodePublishedCursor,
  isPublishedCursor,
  releasePage,
  sortKeySec,
  type Dated,
} from './publishedOrder';

const id = (sec: number, n = 0) =>
  `tag:google.com,2005:reader/item/${(BigInt(sec) * 1000000n + BigInt(n)).toString(16).padStart(16, '0')}`;

describe('arrivalSec', () => {
  it('lit les secondes d’arrivée, ou null', () => {
    expect(arrivalSec(id(1000, 999999))).toBe(1000);
    expect(arrivalSec('pas-un-horodatage')).toBeNull();
  });
});

describe('sortKeySec', () => {
  it('clé : la publication, bornée par la réception', () => {
    expect(sortKeySec({ id: id(1000), published: 900 })).toBe(900);
    expect(sortKeySec({ id: id(1000), published: 5000 })).toBe(1000); // daté après son arrivée
    expect(sortKeySec({ id: id(1000), published: 0 })).toBe(1000); // date absente
    expect(sortKeySec({ id: id(1000) })).toBe(1000);
    expect(sortKeySec({ id: 'pas-un-horodatage', published: 900 })).toBe(900);
    expect(sortKeySec({ id: 'pas-un-horodatage' })).toBe(0);
  });
});

describe('comparePublished', () => {
  it('clé décroissante, puis réception décroissante, puis id', () => {
    const a = { id: id(1000, 1), published: 900 };
    const b = { id: id(950), published: 900 };
    const c = { id: id(800), published: 700 };
    expect([c, b, a].sort(comparePublished)).toEqual([a, b, c]);
    const x = { id: 'b' };
    const y = { id: 'a' };
    expect([y, x].sort(comparePublished)).toEqual([x, y]); // id décroissant, comme la réception
  });
});

describe('releasePage', () => {
  it('retient ce dont la place n’est pas sûre', () => {
    // page en ordre de réception : arrivés à 1000, 990, 980 ; le premier est daté d’hier
    const page = [
      { id: id(1000), published: 100 },
      { id: id(990), published: 985 },
      { id: id(980), published: 975 },
    ];
    const r = releasePage([], page, true);
    expect(r.out.map((a) => a.published)).toEqual([985]); // clé ≥ 980, le seuil
    expect(r.held.map((a) => a.published)).toEqual([975, 100]); // le dernier de la page reste toujours
  });

  it('sans suite, tout sort, trié', () => {
    const r = releasePage([{ id: id(1000), published: 100 }], [{ id: id(900), published: 890 }], false);
    expect(r.out.map((a) => a.published)).toEqual([890, 100]);
    expect(r.held).toEqual([]);
  });

  it('sans arrivée lisible, rien ne sort', () => {
    const r = releasePage([], [{ id: 'x', published: 5 }], true);
    expect(r.out).toEqual([]);
    expect(r.held).toHaveLength(1);
  });

  it('propriété : les pages bout à bout sont le tri complet', () => {
    // PRNG à graine fixe (mulberry32) : pas de dépendance, jeux reproductibles.
    const prng = (seed: number) => () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const sizes = [1, 7, 50, 200];
    const DAY = 86400;
    for (let run = 0; run < 500; run++) {
      const rnd = prng(run + 1);
      const count = Math.floor(rnd() * 401);
      const base = 1_700_000_000;
      const all: Dated[] = [];
      for (let i = 0; i < count; i++) {
        // arrivées distinctes (n = i), quelques-unes dans la même seconde
        const arrival = base + Math.floor(i / 2);
        const n = i % 2;
        const r = rnd();
        let published: number | undefined;
        if (r < 0.03) published = undefined;
        else if (r < 0.08) published = arrival + 1 + Math.floor(rnd() * DAY);
        else published = arrival - Math.floor(rnd() * 30 * DAY);
        all.push({ id: id(arrival, n), published });
      }
      // ordre de réception décroissant, comme FreshRSS le sert
      const reception = [...all].sort((a, b) => (a.id < b.id ? 1 : -1));
      const size = sizes[run % sizes.length];
      let held: Dated[] = [];
      const out: Dated[] = [];
      for (let i = 0; i < reception.length; i += size) {
        const page = reception.slice(i, i + size);
        const r = releasePage(held, page, i + size < reception.length);
        out.push(...r.out);
        held = r.held;
      }
      expect(held).toEqual([]);
      expect(out).toEqual([...all].sort(comparePublished));
    }
  // 500 jeux : 2 s en local, plus de 5 s sur une machine de CI chargée (échec du 2026-12-14). Le délai par défaut ne suffit pas.
  }, 30_000);
});

describe('suite opaque', () => {
  it('aller-retour et rejet', () => {
    const s = encodePublishedCursor({ c: 'abc', held: ['1', '2'] });
    expect(isPublishedCursor(s)).toBe(true);
    expect(decodePublishedCursor(s)).toEqual({ c: 'abc', held: ['1', '2'] });
    expect(decodePublishedCursor('abc')).toBeNull();
    expect(decodePublishedCursor('pub1:%7Bcass%C3%A9')).toBeNull();
    expect(decodePublishedCursor(null)).toBeNull();
    expect(isPublishedCursor(null)).toBe(false);
    expect(decodePublishedCursor('pub1:' + encodeURIComponent('{"c":1,"held":[]}'))).toBeNull();
  });
});

// Le tri par date de publication avec des dates hors limites mêlées aux
// autres : la clé retombe sur l'arrivée, l'ordre reste total et la liste ne
// porte que des dates que `Date` sait formater.
describe('tri par publication — dates hors limites', () => {
  it('une date au-delà de l’an 275 760, en microsecondes ou illisible vaut l’arrivée', () => {
    expect(sortKeySec({ id: id(1000), published: 8_640_009_504_000 })).toBe(1000);
    expect(sortKeySec({ id: id(1000), published: 1_766_570_000_000_000 })).toBe(1000);
    expect(sortKeySec({ id: id(1000), published: Number.NaN })).toBe(1000);
    expect(sortKeySec({ id: id(1000), published: -62_135_596_800 })).toBe(1000); // an 1 : avant 1970, comme une date absente
  });

  it('une page mêlée sort entière, triée, sans perdre ni doubler un article', () => {
    const page: Dated[] = [
      { id: id(1005), published: 8_640_009_504_000 },
      { id: id(1004), published: 900 },
      { id: id(1003), published: Number.NaN },
      { id: id(1002), published: 1_766_570_000_000_000 },
      { id: id(1001), published: 950 },
    ];
    const { out, held } = releasePage([], page, false);
    expect(held).toEqual([]);
    expect(out.map((a) => arrivalSec(a.id))).toEqual([1005, 1003, 1002, 1001, 1004]);
    for (const a of out) expect(Number.isFinite(new Date(sortKeySec(a) * 1000).getTime())).toBe(true);
  });
});
