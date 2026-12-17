import { describe, it, expect, vi, beforeEach } from 'vitest';

// Un petit FreshRSS simulé où l'appartenance à un flux d'état ou d'étiquette
// vient des catégories de l'article, comme sur le vrai serveur : retirer une
// étoile sort l'article de Favoris, mais `stream/items/contents` le rend
// toujours par son identifiant.
vi.mock('./client', () => ({ default: { get: vi.fn(), post: vi.fn() } }));

import client from './client';
import { getStreamContents } from './feeds';
import type { GReaderItem } from '../types';
import { entryIdUsec } from '../lib/entryId';
import { comparePublished, decodePublishedCursor } from '../lib/publishedOrder';
import { READ_LATER_LABEL } from '../lib/viewLists';

const get = vi.mocked(client.get);
const post = vi.mocked(client.post);

const STARRED = 'user/-/state/com.google/starred';
const READ = 'user/-/state/com.google/read';
const NOW = 1_800_000_000;
const DAY = 86_400;

const hexId = (usec: bigint) => `tag:google.com,2005:reader/item/${usec.toString(16).padStart(16, '0')}`;
const usec = (it: GReaderItem) => BigInt(entryIdUsec(it.id)!);
const ids = (items: readonly GReaderItem[]) => items.map((i) => i.id);
const fullSort = (items: readonly GReaderItem[]) => ids([...items].sort(comparePublished));

/** Tous les articles du serveur, par id. */
let db = new Map<string, GReaderItem>();
/** Les flux qui ne se déduisent pas des catégories (un flux, une catégorie de flux). */
let fixed: Record<string, Set<string>> = {};
const inStream = (stream: string, it: GReaderItem) =>
  fixed[stream] ? fixed[stream].has(it.id) : (it.categories ?? []).includes(stream);
const copy = (it: GReaderItem): GReaderItem => ({ ...it, categories: [...(it.categories ?? [])] });
const drop = (id: string, category: string) => {
  const it = db.get(id)!;
  it.categories = (it.categories ?? []).filter((c) => c !== category);
};

/**
 * 200 articles reçus toutes les dix minutes. Les 40 plus récents sont arrivés
 * d'un coup avec un an d'historique (flux ajouté) : ils restent en réserve
 * derrière la première page.
 */
function seed(categories: string[]): GReaderItem[] {
  const items = Array.from({ length: 200 }, (_, i) => {
    const arrival = NOW - i * 600;
    const published = i < 40 ? NOW - 300 * DAY - i * DAY : arrival - 120;
    return { id: hexId(BigInt(arrival) * 1_000_000n + BigInt(i)), published, categories: [...categories] } as GReaderItem;
  });
  db = new Map(items.map((it) => [it.id, it]));
  return items;
}

beforeEach(() => {
  vi.clearAllMocks();
  db = new Map();
  fixed = {};
  get.mockImplementation((async (url: string, config: { params: Record<string, string | number> }) => {
    const stream = decodeURIComponent(url.split('/stream/contents/')[1] ?? '');
    const { n, c, xt } = config.params;
    let rows = [...db.values()]
      .filter((it) => inStream(stream, it))
      .filter((it) => !(xt === READ && (it.categories ?? []).includes(READ)))
      .sort((a, b) => (usec(b) > usec(a) ? 1 : -1));
    if (c) rows = rows.filter((it) => usec(it) < BigInt(c));
    const page = rows.slice(0, Number(n));
    const continuation = rows.length > page.length ? entryIdUsec(page[page.length - 1].id) : null;
    return { status: 200, data: { items: page.map(copy), continuation } };
  }) as never);
  post.mockImplementation((async (_url: string, body: URLSearchParams) => {
    const wanted = new Set(body.getAll('i'));
    const items = [...db.values()].filter((it) => wanted.has(entryIdUsec(it.id)!)).map(copy);
    items.sort((a, b) => (usec(b) > usec(a) ? 1 : -1));
    return { status: 200, data: { items } };
  }) as never);
});

/** La première page, puis (après `between`) toutes les suivantes. */
async function readWith(stream: string, between: (heldHex: string[]) => void, excludeTag: string | null = null) {
  const first = await getStreamContents(stream, 50, null, excludeTag, { order: 'published' });
  const held = decodePublishedCursor(first!.continuation)!.held;
  const heldHex = [...db.values()].filter((it) => held.includes(entryIdUsec(it.id)!)).map((it) => it.id);
  expect(heldHex.length).toBeGreaterThan(0);
  between(heldHex);
  const shown = [...first!.items];
  let c = first!.continuation;
  for (let guard = 0; c && guard < 50; guard++) {
    const p = await getStreamContents(stream, 50, c, excludeTag, { order: 'published' });
    shown.push(...p!.items);
    c = p!.continuation;
  }
  return shown;
}

describe('tri par publication — un retenu sorti de la vue entre deux pages (campagne 1.11.5, anomalie 9)', () => {
  it('Favoris : un article dont l’étoile a été retirée ne revient pas en défilant', async () => {
    const items = seed([STARRED]);
    let gone = '';
    const shown = await readWith(STARRED, (held) => { gone = held[0]; drop(gone, STARRED); });
    expect(ids(shown)).not.toContain(gone);
    expect(ids(shown)).toEqual(fullSort(items).filter((id) => id !== gone));
  });

  it('À lire plus tard : un article retiré de l’étiquette ne revient pas en défilant', async () => {
    const items = seed([READ_LATER_LABEL]);
    let gone = '';
    const shown = await readWith(READ_LATER_LABEL, (held) => { gone = held[0]; drop(gone, READ_LATER_LABEL); });
    expect(ids(shown)).not.toContain(gone);
    expect(ids(shown)).toEqual(fullSort(items).filter((id) => id !== gone));
  });

  it('Favoris : les retenus toujours étoilés sortent tous, dans l’ordre, sans trou ni doublon', async () => {
    const items = seed([STARRED]);
    const shown = await readWith(STARRED, () => {});
    expect(ids(shown)).toEqual(fullSort(items));
  });

  it('Favoris : un retenu lu entre-temps reste un favori, il sort (avec son état lu)', async () => {
    const items = seed([STARRED]);
    let read = '';
    const shown = await readWith(STARRED, (held) => { read = held[0]; db.get(read)!.categories!.push(READ); });
    expect(ids(shown)).toEqual(fullSort(items));
    expect(shown.find((i) => i.id === read)!.categories).toContain(READ);
  });

  it('Favoris rendus sous le compte numérique (`user/1/state/…`) : reconnus comme favoris', async () => {
    const items = seed([STARRED]);
    for (const it of db.values()) it.categories = ['user/1/state/com.google/starred'];
    fixed[STARRED] = new Set(items.map((i) => i.id));
    const shown = await readWith(STARRED, () => {});
    expect(ids(shown)).toEqual(fullSort(items));
  });

  it('un flux ou une catégorie : les retenus sortent tous, même sans catégorie qui les nomme', async () => {
    for (const stream of ['feed/1', 'user/-/label/Tech']) {
      const items = seed([]);
      fixed = { [stream]: new Set(items.map((i) => i.id)) };
      const shown = await readWith(stream, () => {});
      expect(ids(shown)).toEqual(fullSort(items));
    }
  });

  it('Non lus d’un flux : un retenu lu entre-temps reste écarté', async () => {
    const items = seed([]);
    fixed = { 'feed/1': new Set(items.map((i) => i.id)) };
    let read = '';
    const shown = await readWith('feed/1', (held) => { read = held[0]; db.get(read)!.categories = [READ]; }, READ);
    expect(ids(shown)).toEqual(fullSort(items).filter((id) => id !== read));
  });
});
