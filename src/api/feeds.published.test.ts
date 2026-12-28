import { describe, it, expect, vi, beforeEach } from 'vitest';

// Le client axios est remplacé par un petit FreshRSS simulé : il sert chaque
// flux par pages, en réception décroissante, avec la vraie sémantique de la
// suite (la page suivante commence après le dernier id rendu), et répond à
// `stream/items/contents` par identifiants.
vi.mock('./client', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

import client from './client';
import { getStreamContents } from './feeds';
import type { GReaderItem, GReaderStream } from '../types';
import { entryIdUsec } from '../lib/entryId';
import {
  comparePublished, sortKeySec, decodePublishedCursor, PUBLISHED_HELD_MAX,
} from '../lib/publishedOrder';
import { ALL_LABELS_STREAM, provideAllLabelsSources } from '../lib/allLabelsStream';

const get = vi.mocked(client.get);
const post = vi.mocked(client.post);

const READ = 'user/-/state/com.google/read';
const FEED = 'feed/1';
const NOW = 1_800_000_000;
const DAY = 86_400;

const hexId = (usec: bigint) => `tag:google.com,2005:reader/item/${usec.toString(16).padStart(16, '0')}`;
/** Un article reçu à `arrival` (secondes), le `k`-ième pour garder les ids uniques. */
const art = (arrival: number, published: number | undefined, k: number): GReaderItem => ({
  id: hexId(BigInt(arrival) * 1_000_000n + BigInt(k)),
  published,
  categories: [],
});
const usec = (it: GReaderItem) => BigInt(entryIdUsec(it.id)!);
const isRead = (it: GReaderItem) => (it.categories ?? []).some((c) => c.endsWith('/state/com.google/read'));
const ids = (items: readonly GReaderItem[]) => items.map((i) => i.id);
const fullSort = (items: readonly GReaderItem[]) => ids([...items].sort(comparePublished));

/** Les flux servis, rangés comme FreshRSS : identifiant décroissant. */
let streams: Record<string, GReaderItem[]> = {};
const setStreams = (s: Record<string, GReaderItem[]>) => {
  streams = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, [...v].sort((a, b) => (usec(b) > usec(a) ? 1 : -1))]));
};
const markRead = (id: string) => {
  for (const list of Object.values(streams)) for (const it of list) if (it.id === id) it.categories = [READ];
};
const copy = (it: GReaderItem): GReaderItem => ({ ...it, categories: [...(it.categories ?? [])] });

/** Les tailles demandées à `stream/contents`, dans l'ordre. */
const sentSizes = () => get.mock.calls.map(([, config]) => (config as { params: { n: number } }).params.n);

beforeEach(() => {
  vi.clearAllMocks();
  streams = {};
  get.mockImplementation((async (url: string, config: { params: Record<string, string | number> }) => {
    const stream = decodeURIComponent(url.split('/stream/contents/')[1] ?? '');
    const list = streams[stream];
    if (!list) throw new Error(`flux inattendu : ${stream}`);
    const { n, c, xt } = config.params;
    let rows = list.filter((it) => !(xt === READ && isRead(it)));
    if (c) rows = rows.filter((it) => usec(it) < BigInt(c));
    const page = rows.slice(0, Number(n));
    const continuation = rows.length > page.length ? entryIdUsec(page[page.length - 1].id) : null;
    return { status: 200, data: { items: page.map(copy), continuation } };
  }) as never);
  post.mockImplementation((async (_url: string, body: URLSearchParams) => {
    const wanted = new Set(body.getAll('i'));
    const seen = new Set<string>();
    const items: GReaderItem[] = [];
    for (const list of Object.values(streams)) {
      for (const it of list) {
        if (wanted.has(entryIdUsec(it.id)!) && !seen.has(it.id)) { seen.add(it.id); items.push(copy(it)); }
      }
    }
    items.sort((a, b) => (usec(b) > usec(a) ? 1 : -1));
    return { status: 200, data: { items } };
  }) as never);
});

/** Toutes les pages d'une vue triée, jusqu'à la fin du flux. */
async function readAll(stream: string, count: number, excludeTag: string | null = null): Promise<GReaderStream[]> {
  const pages: GReaderStream[] = [];
  let continuation: string | null = null;
  for (let guard = 0; guard < 200; guard++) {
    const page = await getStreamContents(stream, count, continuation, excludeTag, { order: 'published' });
    pages.push(page!);
    continuation = page!.continuation;
    if (!continuation) return pages;
  }
  throw new Error('la lecture ne finit pas');
}

/** Générateur déterministe : mêmes « retards » à chaque lancement. */
function lcg(seed: number) {
  let s = seed;
  return () => (s = (s * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
}

/** 430 articles reçus toutes les dix minutes, avec des retards de toutes tailles. */
function mixedStream(): GReaderItem[] {
  const rnd = lcg(42);
  return Array.from({ length: 430 }, (_, i) => {
    const arrival = NOW - i * 600;
    const r = rnd();
    let published: number | undefined;
    if (r < 0.6) published = arrival - Math.floor(rnd() * 300);
    else if (r < 0.85) published = arrival - Math.floor(rnd() * 2 * DAY);
    else if (r < 0.95) published = arrival - Math.floor(rnd() * 30 * DAY);
    else if (r < 0.98) published = arrival + 3600; // daté après son arrivée
    else published = undefined; // sans date
    return art(arrival, published, i);
  });
}

describe('getStreamContents — tri par date de publication', () => {
  it('enchaîne les pages jusqu’au bout : c’est le tri complet, sans doublon ni manque', async () => {
    const items = mixedStream();
    setStreams({ [FEED]: items });
    const pages = await readAll(FEED, 50);
    const got = pages.flatMap((p) => p.items);
    expect(ids(got)).toEqual(fullSort(items));
    expect(new Set(ids(got)).size).toBe(items.length);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.every((p) => !p.receptionOrder)).toBe(true);
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const it of got) expect(it.published).toBe(sortKeySec(byId.get(it.id)!));
  });

  it('jamais de page vide avec une suite', async () => {
    setStreams({ [FEED]: mixedStream() });
    const pages = await readAll(FEED, 50);
    for (const p of pages) if (p.continuation) expect(p.items.length).toBeGreaterThan(0);
    expect(pages.slice(0, -1).every((p) => p.continuation?.startsWith('pub1:'))).toBe(true);
  });

  it('import massif : 300 articles anciens arrivés ensemble en tête', async () => {
    const imported = Array.from({ length: 300 }, (_, i) => art(NOW - i, NOW - 400 * DAY - i * DAY, i));
    const normal = Array.from({ length: 1500 }, (_, i) => art(NOW - 3600 - i * 600, NOW - 3600 - i * 600 - 60, 1000 + i));
    setStreams({ [FEED]: [...imported, ...normal] });
    const first = await getStreamContents(FEED, 50, null, null, { order: 'published' });
    expect(sentSizes()).toEqual([50, 200, 1000]);
    expect(first!.items.length).toBeGreaterThan(0);
    expect(first!.continuation).toMatch(/^pub1:/);
    expect(first!.receptionOrder).toBeUndefined();
    // Les articles importés attendent leur place, loin derrière.
    const held = decodePublishedCursor(first!.continuation)!.held;
    expect(held).toEqual(expect.arrayContaining(imported.map((i) => entryIdUsec(i.id))));
    // Et la suite reste le tri complet.
    const all = await readAll(FEED, 50);
    expect(ids(all.flatMap((p) => p.items))).toEqual(fullSort([...imported, ...normal]));
  });

  it('réserve au-delà de 2 000 : renonce, receptionOrder, suite sans préfixe', async () => {
    const imported = Array.from({ length: 2100 }, (_, i) => art(NOW - i, NOW - 400 * DAY - i, i));
    const normal = Array.from({ length: 300 }, (_, i) => art(NOW - 3600 - i * 600, NOW - 3600 - i * 600, 5000 + i));
    const all = [...imported, ...normal];
    setStreams({ [FEED]: all });
    const first = await getStreamContents(FEED, 50, null, null, { order: 'published' });
    expect(first!.receptionOrder).toBe(true);
    expect(first!.items.length).toBeGreaterThan(PUBLISHED_HELD_MAX);
    // Tout ce qui est en main, en ordre de réception.
    const got = first!.items.map(usec);
    expect(got).toEqual([...got].sort((a, b) => (b > a ? 1 : -1)));
    expect(first!.continuation).not.toBeNull();
    expect(first!.continuation).not.toMatch(/^pub1:/);
    expect(first!.continuation).toBe(entryIdUsec(first!.items[first!.items.length - 1].id));
    // La suite continue en ordre de réception, sans perte ni doublon.
    const seen = [...first!.items];
    let c = first!.continuation;
    while (c) {
      const p = await getStreamContents(FEED, 50, c, null, { order: 'published' });
      expect(p!.receptionOrder).toBe(true);
      seen.push(...p!.items);
      c = p!.continuation;
    }
    expect(new Set(ids(seen)).size).toBe(all.length);
    expect(seen.length).toBe(all.length);
  });

  it('suite sans préfixe : lecture ordinaire marquée receptionOrder', async () => {
    const items = mixedStream();
    setStreams({ [FEED]: items });
    // Une page lue en ordre de réception, puis le réglage passe au tri par publication.
    const before = await getStreamContents(FEED, 50, null, null, { order: 'newest' });
    get.mockClear();
    const after = await getStreamContents(FEED, 50, before!.continuation, null, { order: 'published' });
    expect(get).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
    expect((get.mock.calls[0][1] as { params: Record<string, unknown> }).params).toMatchObject({ c: before!.continuation, n: 50 });
    expect(ids(after!.items)).toEqual(ids(items.slice(50, 100)));
    expect(after!.receptionOrder).toBe(true);
    expect(after!.continuation).not.toMatch(/^pub1:/);
  });

  it('reprise : les retenus sont relus par identifiants', async () => {
    setStreams({ [FEED]: mixedStream() });
    const first = await getStreamContents(FEED, 50, null, null, { order: 'published' });
    const cursor = decodePublishedCursor(first!.continuation)!;
    expect(cursor.held.length).toBeGreaterThan(0);
    expect(cursor.held.every((h) => /^[0-9]+$/.test(h))).toBe(true);
    get.mockClear();
    post.mockClear();
    await getStreamContents(FEED, 50, first!.continuation, null, { order: 'published' });
    expect(post).toHaveBeenCalledTimes(1);
    const [url, body] = post.mock.calls[0] as [string, URLSearchParams];
    expect(url).toContain('/stream/items/contents');
    expect(body.getAll('i')).toEqual(cursor.held);
    expect((get.mock.calls[0][1] as { params: Record<string, unknown> }).params.c).toBe(cursor.c);
  });

  it('non-lus : un retenu lu entre-temps ne sort pas', async () => {
    const items = mixedStream();
    setStreams({ [FEED]: items });
    const first = await getStreamContents(FEED, 50, null, READ, { order: 'published' });
    const heldHex = items.find((i) => entryIdUsec(i.id) === decodePublishedCursor(first!.continuation)!.held[0])!.id;
    markRead(heldHex);
    const shown = [...first!.items];
    let c = first!.continuation;
    while (c) {
      const p = await getStreamContents(FEED, 50, c, READ, { order: 'published' });
      shown.push(...p!.items);
      c = p!.continuation;
    }
    expect(ids(shown)).not.toContain(heldHex);
    expect(ids(shown)).toEqual(fullSort(items).filter((id) => id !== heldHex));
  });

  it('retenu lu entre-temps, vue « tous » : il sort avec l’état lu', async () => {
    const items = mixedStream();
    setStreams({ [FEED]: items });
    const first = await getStreamContents(FEED, 50, null, null, { order: 'published' });
    const heldHex = items.find((i) => entryIdUsec(i.id) === decodePublishedCursor(first!.continuation)!.held[0])!.id;
    markRead(heldHex);
    const shown = [...first!.items];
    let c = first!.continuation;
    while (c) {
      const p = await getStreamContents(FEED, 50, c, null, { order: 'published' });
      shown.push(...p!.items);
      c = p!.continuation;
    }
    const out = shown.find((i) => i.id === heldHex)!;
    expect(out).toBeDefined();
    expect(isRead(out)).toBe(true);
    expect(ids(shown)).toEqual(fullSort(items));
  });

  it('cache seul : première page triée, null avec une suite, null si rien ne sort', async () => {
    const items = mixedStream();
    setStreams({ [FEED]: items });
    const first = await getStreamContents(FEED, 50, null, null, { cacheOnly: true, order: 'published' });
    // Une seule lecture, celle d'aujourd'hui, en cache seul.
    expect(get).toHaveBeenCalledTimes(1);
    const [, config] = get.mock.calls[0] as [string, { params: Record<string, unknown>; headers?: Record<string, string> }];
    expect(config.headers).toEqual({ 'X-Cache-Only': '1' });
    expect(config.params.n).toBe(50);
    expect(first!.items.length).toBeGreaterThan(0);
    expect(ids(first!.items)).toEqual(fullSort(items).slice(0, first!.items.length));

    get.mockClear();
    expect(await getStreamContents(FEED, 50, first!.continuation, null, { cacheOnly: true, order: 'published' })).toBeNull();
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();

    // Une page de tête entièrement retenue : rien ne sort, on attend la vraie lecture.
    setStreams({ [FEED]: Array.from({ length: 120 }, (_, i) => art(NOW - i, NOW - 400 * DAY - i * DAY, i)) });
    expect(await getStreamContents(FEED, 50, null, null, { cacheOnly: true, order: 'published' })).toBeNull();
    expect(get).toHaveBeenCalledTimes(1);

    // Un cache vide (204) reste un manque.
    get.mockResolvedValueOnce({ status: 204, data: '' } as never);
    expect(await getStreamContents(FEED, 50, null, null, { cacheOnly: true, order: 'published' })).toBeNull();
  });

  it('published ramené à la clé pour un article daté après son arrivée', async () => {
    const future = art(NOW - 100, NOW + 7200, 1);
    const plain = art(NOW - 200, NOW - 300, 2);
    setStreams({ [FEED]: [future, plain] });
    const page = await getStreamContents(FEED, 50, null, null, { order: 'published' });
    expect(ids(page!.items)).toEqual([future.id, plain.id]);
    expect(page!.items[0].published).toBe(NOW - 100);
    expect(page!.items[1].published).toBe(NOW - 300);
    expect(page!.continuation).toBeNull();
  });

  it('« Toutes les étiquettes » : même résultat que le tri complet de la réunion', async () => {
    const pool = mixedStream().slice(0, 160);
    const a = pool.filter((_, i) => i % 3 !== 0);
    const b = pool.filter((_, i) => i % 2 === 0); // en partie commun avec A
    provideAllLabelsSources(() => ['user/-/label/A', 'user/-/label/B']);
    setStreams({ 'user/-/label/A': a, 'user/-/label/B': b });
    const union = [...new Map([...a, ...b].map((i) => [i.id, i])).values()];
    const pages = await readAll(ALL_LABELS_STREAM, 20);
    expect(ids(pages.flatMap((p) => p.items))).toEqual(fullSort(union));
    for (const p of pages) if (p.continuation) expect(p.items.length).toBeGreaterThan(0);
    expect(get.mock.calls.every(([u]) => !String(u).includes('org.frirss'))).toBe(true);
  });

  it('une suite `pub1:` n’est jamais passée à la lecture ordinaire : elle vaut « pas de suite »', async () => {
    setStreams({ [FEED]: mixedStream() });
    const first = await getStreamContents(FEED, 50, null, null, { order: 'published' });
    expect(first!.continuation).toMatch(/^pub1:/);
    for (const order of ['newest', 'oldest'] as const) {
      get.mockClear();
      await getStreamContents(FEED, 50, first!.continuation, null, { order });
      expect(get).toHaveBeenCalledTimes(1);
      expect((get.mock.calls[0][1] as { params: Record<string, unknown> }).params).not.toHaveProperty('c');
    }
    // Même illisible : le préfixe suffit.
    get.mockClear();
    await getStreamContents(FEED, 50, 'pub1:%%%', null, { order: 'newest' });
    expect((get.mock.calls[0][1] as { params: Record<string, unknown> }).params).not.toHaveProperty('c');
  });

  it('une suite qui n’avance pas (page vide, même suite) : fin bloquée, ce qui est en main est rendu', async () => {
    // Trois articles anciens arrivés ensemble : tous retenus. Puis FreshRSS
    // rend une page vide avec la même suite, indéfiniment.
    const held = [0, 1, 2].map((k) => art(NOW - k, NOW - 400 * DAY, k));
    get.mockImplementation((async (_url: string, config: { params: Record<string, unknown> }) => {
      if (get.mock.calls.length > 10) throw new Error('la lecture tourne en rond');
      return config.params.c
        ? { status: 200, data: { items: [], continuation: 'X' } }
        : { status: 200, data: { items: held.map(copy), continuation: 'X' } };
    }) as never);
    const page = await getStreamContents(FEED, 50, null, null, { order: 'published' });
    expect(get).toHaveBeenCalledTimes(2);
    expect(page!.items).toEqual([]);
    // Rien de perdu : les retenus voyagent dans la suite, pour un essai plus tard.
    expect(decodePublishedCursor(page!.continuation)).toEqual({ c: 'X', held: held.map((i) => entryIdUsec(i.id)) });
  });

  it('un identifiant illisible au milieu d’une lecture triée : renonce sans rien perdre', async () => {
    // Première lecture : 30 articles anciens, tous retenus ; la suivante porte un id illisible.
    const first = Array.from({ length: 30 }, (_, i) => art(NOW - i * 600, NOW - 10 * DAY - i, i));
    const second = [art(NOW - 40_000, NOW - 40_100, 100), { id: 'illisible', published: NOW - 50_000, categories: [] }];
    get.mockImplementation((async (_url: string, config: { params: Record<string, unknown> }) =>
      (config.params.c
        ? { status: 200, data: { items: second.map(copy), continuation: 'Y' } }
        : { status: 200, data: { items: first.map(copy), continuation: 'X' } })) as never);
    const page = await getStreamContents(FEED, 50, null, null, { order: 'published' });
    expect(page!.receptionOrder).toBe(true);
    expect(new Set(ids(page!.items))).toEqual(new Set(ids([...first, ...second])));
    expect(page!.items).toHaveLength(first.length + second.length);
    expect(page!.continuation).toBe('Y');
  });

  it('reprise : les retenus et la page se lisent en parallèle', async () => {
    setStreams({ [FEED]: mixedStream() });
    const first = await getStreamContents(FEED, 50, null, null, { order: 'published' });
    expect(decodePublishedCursor(first!.continuation)!.held.length).toBeGreaterThan(0);
    const realGet = get.getMockImplementation()!;
    const realPost = post.getMockImplementation()!;
    let heldRead = false;
    let heldReadBeforePage: boolean | null = null;
    post.mockImplementation((async (...args: Parameters<typeof realPost>) => {
      await new Promise((r) => setTimeout(r, 20));
      heldRead = true;
      return realPost(...args);
    }) as never);
    get.mockImplementation((async (...args: Parameters<typeof realGet>) => {
      if (heldReadBeforePage === null) heldReadBeforePage = heldRead;
      return realGet(...args);
    }) as never);
    const next = await getStreamContents(FEED, 50, first!.continuation, null, { order: 'published' });
    expect(heldReadBeforePage).toBe(false);
    expect(next!.items.length).toBeGreaterThan(0);
  });

  it('reprise : une erreur sur les retenus ou sur la page est levée, rien de partiel', async () => {
    setStreams({ [FEED]: mixedStream() });
    const first = await getStreamContents(FEED, 50, null, null, { order: 'published' });
    post.mockRejectedValueOnce(new Error('retenus'));
    await expect(getStreamContents(FEED, 50, first!.continuation, null, { order: 'published' })).rejects.toThrow('retenus');
    get.mockRejectedValueOnce(new Error('page'));
    await expect(getStreamContents(FEED, 50, first!.continuation, null, { order: 'published' })).rejects.toThrow('page');
  });

  it('`singleRead` : une seule lecture de la taille demandée, jamais agrandie', async () => {
    const imported = Array.from({ length: 300 }, (_, i) => art(NOW - i, NOW - 400 * DAY - i * DAY, i));
    const normal = Array.from({ length: 300 }, (_, i) => art(NOW - 3600 - i * 600, NOW - 3600 - i * 600 - 60, 1000 + i));
    setStreams({ [FEED]: [...imported, ...normal] });
    // Rien ne sort de la première lecture : rien à garder d'avance.
    expect(await getStreamContents(FEED, 50, null, null, { order: 'published', singleRead: true })).toBeNull();
    expect(sentSizes()).toEqual([50]);

    // Ce qui sort est rendu, avec sa suite triée.
    setStreams({ [FEED]: mixedStream() });
    get.mockClear();
    const page = await getStreamContents(FEED, 50, null, null, { order: 'published', singleRead: true });
    expect(sentSizes()).toEqual([50]);
    expect(page!.items.length).toBeGreaterThan(0);
    expect(page!.continuation).toMatch(/^pub1:/);

    // Sans effet sur la lecture ordinaire.
    get.mockClear();
    const plain = await getStreamContents(FEED, 50, null, null, { order: 'newest', singleRead: true });
    expect(sentSizes()).toEqual([50]);
    expect(plain!.items).toHaveLength(50);
  });

  it('order newest ou oldest : aucun appel de plus, réponse intacte, et la première page dit son plus récent article', async () => {
    const items = mixedStream();
    setStreams({ [FEED]: items });
    const newest = await getStreamContents(FEED, 50, null, null, { order: 'newest' });
    expect(get).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
    expect(newest).toStrictEqual({ items: items.slice(0, 50).map(copy), continuation: entryIdUsec(items[49].id), newest: entryIdUsec(items[0].id) });

    get.mockClear();
    get.mockResolvedValueOnce({ status: 200, data: { items: [{ id: 'x', published: 5 }], continuation: 'C2' } } as never);
    const oldest = await getStreamContents(FEED, 50, null, null, { order: 'oldest' });
    expect(get).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
    // Dans ce sens, une page qui a une suite ne sait pas ce qu'il y a de plus récent.
    expect(oldest).toStrictEqual({ items: [{ id: 'x', published: 5 }], continuation: 'C2' });
  });
});
