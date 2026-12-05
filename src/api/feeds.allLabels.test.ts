import { describe, it, expect, vi, beforeEach } from 'vitest';

// Le client axios est remplacé : ces tests portent sur ce que la vue « Toutes
// les étiquettes » (discussion #7) demande à FreshRSS, étiquette par étiquette.
vi.mock('./client', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

import client from './client';
import { getStreamContents, markAllAsRead, getUnreadItemIds } from './feeds';
import { ALL_LABELS_STREAM, provideAllLabelsSources } from '../lib/allLabelsStream';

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
});
