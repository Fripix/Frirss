import { describe, it, expect, vi, beforeEach } from 'vitest';

// Le client axios est remplacé : ces tests portent sur ce que la vue « Toutes
// les étiquettes » (discussion #7) demande à FreshRSS, étiquette par étiquette.
vi.mock('./client', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

import client from './client';
import { getStreamContents, markAllAsRead, getUnreadItemIds } from './feeds';
import { ALL_LABELS_STREAM, provideActiveServer, provideAllLabelsSources } from '../lib/allLabelsStream';

const get = vi.mocked(client.get);
const post = vi.mocked(client.post);

const hex = (n: number) => `tag:google.com,2005:reader/item/${n.toString(16).padStart(16, '0')}`;

/** Ce que FreshRSS rend pour chaque étiquette, page par page (clé : `c`). */
const streams: Record<string, Record<string, { items: number[]; continuation: string | null }>> = {
  'user/-/label/A': { '': { items: [90, 70], continuation: '70' }, '70': { items: [65, 40], continuation: null } },
  'user/-/label/B': { '': { items: [80, 60], continuation: null }, '80': { items: [60], continuation: null } },
};

beforeEach(() => {
  vi.clearAllMocks();
  provideAllLabelsSources(() => ['user/-/label/A', 'user/-/label/B']);
  get.mockImplementation((async (url: string, config?: { params?: Record<string, string | number> }) => {
    const label = decodeURIComponent(url.split('/stream/contents/')[1] ?? '');
    const page = streams[label]?.[String(config?.params?.c ?? '')];
    if (!page) throw new Error(`page inattendue : ${label} c=${config?.params?.c}`);
    return { status: 200, data: { items: page.items.map((n) => ({ id: hex(n) })), continuation: page.continuation } };
  }) as never);
  post.mockResolvedValue(undefined as never);
});

describe('api/feeds — vue « Toutes les étiquettes »', () => {
  it('lit chaque étiquette et rend une seule liste fusionnée, page après page', async () => {
    const first = await getStreamContents(ALL_LABELS_STREAM, 10);
    expect(first!.items.map((i) => i.id)).toEqual([hex(90), hex(80), hex(70)]);
    expect(first!.continuation).toMatch(/^frirss-labels:/);
    // Jamais l'identifiant virtuel vers FreshRSS.
    expect(get.mock.calls.every(([u]) => !String(u).includes('org.frirss'))).toBe(true);

    const second = await getStreamContents(ALL_LABELS_STREAM, 10, first!.continuation);
    expect(second!.items.map((i) => i.id)).toEqual([hex(65), hex(60), hex(40)]);
    expect(second!.continuation).toBeNull();
  });

  it('passe le filtre Non lus et l’ordre à chaque étiquette', async () => {
    await getStreamContents(ALL_LABELS_STREAM, 10, null, 'user/-/state/com.google/read', { order: 'newest' });
    for (const [, config] of get.mock.calls) {
      expect((config as { params: Record<string, unknown> }).params.xt).toBe('user/-/state/com.google/read');
    }
  });

  it('« Tout marquer comme lu » passe une étiquette que FreshRSS ne connaît plus, et s’arrête sur une autre erreur', async () => {
    post.mockImplementation((async (_u: string, body: URLSearchParams) => {
      if (body.get('s') === 'user/-/label/A') throw Object.assign(new Error('HTTP 400'), { response: { status: 400 } });
    }) as never);
    await markAllAsRead(ALL_LABELS_STREAM, '123');
    expect(post.mock.calls.map(([, b]) => (b as URLSearchParams).get('s'))).toEqual(['user/-/label/A', 'user/-/label/B']);
    post.mockReset().mockRejectedValue(Object.assign(new Error('Network Error'), {}));
    await expect(markAllAsRead(ALL_LABELS_STREAM, '123')).rejects.toThrow('Network Error');
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('« Tout marquer comme lu » marque chaque étiquette', async () => {
    await markAllAsRead(ALL_LABELS_STREAM, '123');
    const marked = post.mock.calls.map(([, body]) => (body as URLSearchParams).get('s'));
    expect(marked).toEqual(['user/-/label/A', 'user/-/label/B']);
  });

  // Les noms d'étiquettes se recouvrent d'un FreshRSS à l'autre : la suite
  // partait vers le serveur devenu actif, et y marquait 240 articles lus.
  it('« Tout marquer comme lu » s’arrête au changement de serveur', async () => {
    let server = '1';
    provideActiveServer(() => server);
    try {
      post.mockImplementation((async () => { server = '2'; }) as never);
      await markAllAsRead(ALL_LABELS_STREAM, '123');
      expect(post.mock.calls.map(([, b]) => (b as URLSearchParams).get('s'))).toEqual(['user/-/label/A']);
    } finally { provideActiveServer(() => ''); }
  });

  it('« Tout marquer comme lu » n’envoie rien si le serveur change pendant qu’il demande les étiquettes', async () => {
    let server = '1';
    provideActiveServer(() => server);
    provideAllLabelsSources(() => []);
    get.mockImplementation((async () => { server = '2'; return { status: 200, data: { tags: [{ id: 'user/-/label/A', type: 'tag' }] } }; }) as never);
    try {
      await markAllAsRead(ALL_LABELS_STREAM, '123');
      expect(post).not.toHaveBeenCalled();
    } finally { provideActiveServer(() => ''); }
  });

  it('les non-lus à rendre au retour en arrière réunissent toutes les étiquettes, sans doublon', async () => {
    get.mockImplementation((async (_url: string, config?: { params?: Record<string, string | number> }) => {
      const s = config?.params?.s;
      const refs = s === 'user/-/label/A' ? ['300', '100'] : ['200', '100'];
      return { status: 200, data: { itemRefs: refs.map((id) => ({ id })), continuation: null } };
    }) as never);
    const r = await getUnreadItemIds(ALL_LABELS_STREAM);
    expect(r).toEqual({ ids: ['300', '200', '100'], complete: true });
  });
});

/**
 * Un FreshRSS fidèle sur ce qui compte ici (greader.php, streamContents) :
 * filtre `xt` (lu), `id <= c` (ou `>=` avec r=o), `n + 1` lus puis le
 * PREMIER jeté sans vérification, suite = dernier rendu si la page est pleine.
 */
function freshrss(labels: Record<string, number[]>, read: Set<number>) {
  get.mockImplementation((async (url: string, config?: { params?: Record<string, string | number> }) => {
    const label = decodeURIComponent(url.split('/stream/contents/')[1] ?? '');
    const p = config?.params ?? {};
    const n = Number(p.n);
    const oldest = p.r === 'o';
    const c = p.c ? Number(p.c) : null;
    let list = [...(labels[label] ?? [])].sort((a, b) => (oldest ? a - b : b - a));
    if (p.xt) list = list.filter((id) => !read.has(id));
    if (c !== null) list = list.filter((id) => (oldest ? id >= c : id <= c)).slice(0, n + 1).slice(1);
    else list = list.slice(0, n);
    const continuation = list.length >= n ? String(list[list.length - 1]) : null;
    return { status: 200, data: { items: list.map((id) => ({ id: hex(id) })), continuation } };
  }) as never);
}
const num = (items: { id: string }[]) => items.map((i) => Number(BigInt(`0x${i.id.split('/').pop()}`)));

describe('api/feeds — « Toutes les étiquettes » face à un FreshRSS réel', () => {
  const XT = 'user/-/state/com.google/read';

  it('Non lus : un article lu entre deux pages ne fait sauter aucun non-lu', async () => {
    provideAllLabelsSources(() => ['user/-/label/A', 'user/-/label/B']);
    const read = new Set<number>();
    freshrss({ 'user/-/label/A': [90, 70, 65, 40], 'user/-/label/B': [80, 60, 50] }, read);
    const first = await getStreamContents(ALL_LABELS_STREAM, 2, null, XT);
    expect(num(first!.items)).toEqual([90, 80]);
    // Lu à l'écran avant la page suivante : 80 sort du flux de B (xt).
    read.add(90); read.add(80);
    const seen = [...num(first!.items)];
    let cont = first!.continuation;
    while (cont) {
      const page = await getStreamContents(ALL_LABELS_STREAM, 2, cont, XT);
      seen.push(...num(page!.items));
      cont = page!.continuation;
    }
    expect(seen).toEqual([90, 80, 70, 65, 60, 50, 40]);
  });

  it('dans les deux ordres, chaque article une fois et dans l’ordre, page après page', async () => {
    provideAllLabelsSources(() => ['user/-/label/A', 'user/-/label/B', 'user/-/label/C']);
    const labels = {
      'user/-/label/A': [100, 95, 70, 60, 30, 20],
      'user/-/label/B': [99, 95, 71, 61, 31],
      'user/-/label/C': [10, 9, 8, 7, 6, 5, 4],
    };
    const all = [...new Set(Object.values(labels).flat())].sort((a, b) => b - a);
    for (const order of ['newest', 'oldest'] as const) {
      for (const size of [1, 2, 3, 5]) {
        freshrss(labels, new Set());
        const seen: number[] = [];
        let cont: string | null = null;
        let guard = 0;
        do {
          const page = await getStreamContents(ALL_LABELS_STREAM, size, cont, null, { order });
          seen.push(...num(page!.items));
          cont = page!.continuation;
        } while (cont && ++guard < 100);
        expect(seen).toEqual(order === 'newest' ? all : [...all].reverse());
      }
    }
  });

  /*
   * FreshRSS lit de nouveaux articles entre deux « Afficher plus ». La page
   * suivante les sautait bien, sauf quand il y en avait plus d'une page : elle
   * les glissait alors sous la liste affichée, dans le désordre, et les
   * articles d'en dessous ne venaient plus.
   */
  const A = 'user/-/label/A'; const B = 'user/-/label/B'; const C = 'user/-/label/C';
  async function follow(labels: Record<string, number[]>, size: number, arrive: (turn: number) => void, order: 'newest' | 'oldest' = 'newest') {
    const start = new Set(Object.values(labels).flat());
    provideAllLabelsSources(() => Object.keys(labels));
    freshrss(labels, new Set());
    const seen: number[] = []; let cont: string | null = null; let turn = 0;
    do {
      const page = await getStreamContents(ALL_LABELS_STREAM, size, cont, null, { order });
      seen.push(...num(page!.items)); cont = page!.continuation;
      if (cont) arrive(turn);
    } while (cont && ++turn < 300);
    return { seen, start: [...start].sort((a, b) => (order === 'newest' ? b - a : a - b)) };
  }
  const span = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);

  it('trois pages d’arrivées : la suite reprend sous la dernière ligne, sans rien sauter', async () => {
    const labels = { [A]: span(100, 12), [B]: span(200, 3) };
    const r = await follow(labels, 4, (t) => { if (t === 0) labels[A].push(...span(1000, 12)); });
    expect(r.seen).toEqual(r.start);
  });

  it('arrivées dans une étiquette dont rien n’était encore affiché : pas glissées dessous', async () => {
    const labels = { [A]: span(200, 8), [B]: span(100, 4) };
    const r = await follow(labels, 4, (t) => { if (t === 0) labels[B].push(...span(1000, 3)); });
    expect(r.seen).toEqual(r.start);
  });

  it('arrivées à chaque page, dans deux étiquettes à la fois', async () => {
    const labels = { [A]: span(100, 15), [B]: span(107, 15), [C]: span(50, 5) }; let next = 1000;
    const r = await follow(labels, 5, () => { const n = span(next, 7); next += 7; labels[A].push(...n); labels[B].push(...n.slice(2)); });
    expect(r.seen).toEqual(r.start);
  });

  it('cinquante pages d’arrivées d’un coup : rien ne manque, aucune arrivée dessous', async () => {
    const labels = { [A]: span(100, 12), [B]: span(109, 6) };
    const r = await follow(labels, 4, (t) => { if (t === 0) labels[A].push(...span(1000, 200)); });
    // Un article de deux étiquettes peut revenir : la liste écarte les siens.
    expect([...new Set(r.seen)].sort((a, b) => b - a)).toEqual(r.start);
  });

  it('du plus ancien au plus récent : les arrivées viennent à la fin, une fois', async () => {
    const labels = { [A]: span(100, 9), [B]: span(105, 9) };
    const r = await follow(labels, 4, (t) => { if (t === 0) labels[A].push(...span(1000, 9)); }, 'oldest');
    expect(r.seen).toEqual([...r.start, ...span(1000, 9)]);
  });

  it('au hasard : chaque article du départ une fois, dans l’ordre', async () => {
    for (let seed = 1; seed <= 400; seed++) {
      let x = seed * 7919; const rnd = (n: number) => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return Math.floor((x / 2 ** 32) * n); };
      const size = 2 + rnd(6); let next = 1000;
      const labels: Record<string, number[]> = {};
      for (const l of [A, B, C].slice(0, 1 + rnd(3))) labels[l] = span(1, 60).filter(() => rnd(3) === 0);
      const r = await follow(labels, size, () => { if (rnd(2)) return; const n = span(next, rnd(size * 3)); next += n.length; for (const l of Object.keys(labels)) labels[l].push(...n.filter(() => rnd(2))); });
      expect(r.seen, `suite ${seed}`).toEqual(r.start);
    }
  });
});
