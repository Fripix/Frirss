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
