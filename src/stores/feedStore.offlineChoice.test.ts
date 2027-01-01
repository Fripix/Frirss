// @vitest-environment jsdom
//
// Choisir ce que le hors ligne garde : les catégories écartées et la durée.
// Chaque bloc est un cas qui pourrait perdre quelque chose ou le télécharger
// deux fois : durée réduite puis allongée, choix changé en cours de route,
// autre serveur, favoris d'une catégorie écartée, préparation qui échoue.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ExtractRecord } from '../lib/extractStore';
import type { Article } from '../types';

const DAY = 24 * 60 * 60 * 1000;
const kept = vi.hoisted(() => ({
  lists: new Map<string, { articles: Article[]; continuation: string | null; cachedAt: number }>(),
  queue: [] as unknown[],
  extracts: new Map<string, unknown>(),
  images: new Set<string>(),
}));

vi.mock('../lib/offlineStore', () => ({
  listGet: vi.fn(async (k: string) => kept.lists.get(k)),
  listPut: vi.fn(async (k: string, articles: Article[], continuation: string | null, cachedAt?: number) => {
    kept.lists.set(k, { articles, continuation, cachedAt: cachedAt ?? Date.now() });
  }),
  listsPatch: vi.fn(async () => {}), listEvictOlderThan: vi.fn(async () => {}), listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}), clearOfflineViews: vi.fn(async () => {}),
  queueGet: vi.fn(async () => [...kept.queue]), queuePut: vi.fn(async (q: unknown[]) => { kept.queue = [...q]; }),
  countsGet: vi.fn(async () => undefined), countsPut: vi.fn(async () => {}), labelsGet: vi.fn(async () => undefined), labelsPut: vi.fn(async () => {}),
}));
vi.mock('../lib/extractStore', async (original) => ({
  ...(await original<object>()),
  dbGet: vi.fn(async (id: string) => kept.extracts.get(id)),
  dbPut: vi.fn(async (r: ExtractRecord) => { kept.extracts.set(r.id, r); }),
  dbRecent: vi.fn(async () => []), dbEvictOlderThan: vi.fn(async () => {}), dbUnpinExcept: vi.fn(async () => {}),
  dbDeleteUnpinned: vi.fn(async (ids: string[]) => ids.filter((id) => {
    const rec = kept.extracts.get(id) as ExtractRecord | undefined;
    return !rec?.pinned && (kept.extracts.delete(id), true);
  })),
}));
vi.mock('../lib/imageCache', () => ({
  cacheImages: vi.fn(async (urls: string[], deps: { noFetch?: boolean }) => {
    const held = deps.noFetch ? urls.filter((u) => kept.images.has(u)) : urls;
    held.forEach((u) => kept.images.add(u));
    return { stored: held.length, failed: 0, kept: held, sizes: Object.fromEntries(held.map((u) => [u, 1])) };
  }),
  pruneImages: vi.fn(async (keep: Set<string>) => { for (const u of kept.images) if (!keep.has(u)) kept.images.delete(u); return 0; }),
}));
vi.mock('../lib/storageEstimate', () => ({ getStorageEstimate: vi.fn(async () => null) }));
vi.mock('../api/feeds', async (original) => ({
  ...(await original<object>()), getStreamContents: vi.fn(), markAsRead: vi.fn(async () => {}), renameTag: vi.fn(async () => {}), deleteTag: vi.fn(async () => {}),
  getStarredItems: vi.fn(async () => null), getSubscriptionList: vi.fn(async () => []), getUnreadCounts: vi.fn(async () => []), getTagList: vi.fn(async () => []),
}));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));
const extract = vi.hoisted(() => vi.fn());
vi.mock('../utils/extractContent', () => ({ extractFullContent: (url: string) => extract(url) }));

import { getStarredItems, getStreamContents, getSubscriptionList, markAsRead } from '../api/feeds';
import { PREPARED_MAX, READ_LATER_LABEL } from '../lib/viewLists';
import { useAuthStore } from './authStore';
import { useFeedStore } from './feedStore';
import { useUiStore } from './uiStore';

const TECH = 'user/-/label/Tech';
const NEWS = 'user/-/label/News';
const sub = (id: string, category: string) => ({ id, title: id, categories: [{ id: category, label: category.slice(13) }] });
const SUBS = [sub('feed/1', TECH), sub('feed/2', NEWS)];
const hex = (n: number) => `tag:google.com,2005:reader/item/${n.toString(16).padStart(16, '0')}`;
/** L'article `n`, publié il y a `age` jours. */
const item = (n: number, age: number, feed = 'feed/1', ...categories: string[]) => ({
  id: hex(n), title: `T${n}`, published: Math.floor((Date.now() - age * DAY) / 1000), origin: { streamId: feed, title: feed },
  categories, alternate: [{ href: `https://example.com/${n}` }], content: { content: `<img src="https://img.example/${n}.jpg">` },
});
let streams: Record<string, ReturnType<typeof item>[]> = {};
const serve = () => vi.mocked(getStreamContents).mockImplementation((async (id: string, n: number, cont: string | null) => {
  const all = streams[id] ?? [];
  const start = Number(cont ?? 0);
  return { items: all.slice(start, start + n), continuation: start + n < all.length ? String(start + n) : null };
}) as never);

const prepare = () => useFeedStore.getState().prepareOffline({ userInitiated: true });
const report = () => useFeedStore.getState().offlinePrep!;
const listed = (feed: string, scope = '7@1') => kept.lists.get(`${scope}|${feed}:prepared`)?.articles.map((a) => a.id);
const image = (n: number) => kept.images.has(`https://img.example/${n}.jpg`);
/** Les flux lus, sans la relecture de « À lire plus tard » du départ. */
const feedsAsked = () => vi.mocked(getStreamContents).mock.calls.map((c) => c[0]).filter((id) => id.startsWith('feed/'));
const extracted = () => extract.mock.calls.map(([url]) => Number(String(url).split('/').pop()));
const ui = () => useUiStore.getState();
const online = (on: boolean) => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => on });

beforeEach(async () => {
  online(true);
  localStorage.clear();
  vi.clearAllMocks();
  kept.lists.clear(); kept.extracts.clear(); kept.images.clear(); kept.queue = [];
  const { dropExtracts } = await import('../lib/extractCache');
  await dropExtracts(Array.from({ length: 1000 }, (_, i) => hex(i))); // la mémoire du test précédent
  extract.mockReset();
  extract.mockImplementation(async (url: string) => ({ title: '', content: `<p>${url}</p>`, excerpt: '', byline: '', siteName: '', length: 1 }));
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never);
  vi.mocked(getStarredItems).mockResolvedValue(null as never);
  useUiStore.setState({ articleOrder: 'newest', offlineDays: 30, offlineExcluded: {}, offlineImagePreset: 'standard', autoExtractDefault: true, feedSettings: {} } as never);
  useFeedStore.setState({ offlinePrep: null, subscriptions: SUBS as never, selectedArticle: null });
  streams = { 'feed/1': [item(1, 1), item(2, 10), item(3, 20), item(4, 60)], 'feed/2': [item(11, 1, 'feed/2'), item(12, 10, 'feed/2')] };
  serve();
});

describe('les catégories écartées', () => {
  it('ne se téléchargent pas, et ce qu’elles avaient laissé s’en va', async () => {
    await prepare();
    expect(listed('feed/2')).toHaveLength(2);
    ui().setOfflineCategory('1', NEWS, false);
    vi.mocked(getStreamContents).mockClear();
    await prepare();
    expect(feedsAsked()).toEqual(['feed/1']);
    expect(listed('feed/2')).toEqual([]);
    expect(kept.extracts.has(hex(11))).toBe(false);
    expect([image(11), image(1)]).toEqual([false, true]);
    expect(report()).toMatchObject({ done: 3, total: 3 });
    expect(report().failed).toBeFalsy();
  });

  it('reprises, elles reviennent entières : articles complets compris', async () => {
    await prepare();
    ui().setOfflineCategory('1', NEWS, false);
    await prepare();
    ui().setOfflineCategory('1', NEWS, true);
    extract.mockClear();
    await prepare();
    expect(listed('feed/2')).toHaveLength(2);
    expect(extracted().sort()).toEqual([11, 12]);
    expect(image(11)).toBe(true);
  });

  it('valent pour leur serveur : la même catégorie d’un autre se télécharge', async () => {
    ui().setOfflineCategory('1', NEWS, false);
    useAuthStore.setState({ activeServerId: '2' } as never);
    useFeedStore.setState({ subscriptions: SUBS as never, offlinePrep: null });
    await prepare();
    expect(listed('feed/2', '7@2')).toHaveLength(2);
  });

  it('les favoris et « À lire plus tard » d’une catégorie écartée gardent article complet et images, passage après passage', async () => {
    streams['feed/2'] = [item(11, 1, 'feed/2', 'user/-/state/com.google/starred'), item(12, 1, 'feed/2', READ_LATER_LABEL), item(13, 1, 'feed/2')];
    streams[READ_LATER_LABEL] = [streams['feed/2'][1]];
    await prepare();
    const [starred, later] = kept.lists.get('7@1|feed/2:prepared')!.articles;
    // Mis en favori sur un autre appareil : la liste préparée ne le sait pas.
    kept.lists.get('7@1|feed/2:prepared')!.articles[0] = { ...starred, starred: false };
    kept.lists.set('7@1|:starred', { articles: [starred], continuation: null, cachedAt: Date.now() });
    kept.lists.set('7@1|:readlater', { articles: [later], continuation: null, cachedAt: Date.now() });
    ui().setOfflineCategory('1', NEWS, false);
    await prepare();
    await prepare();
    expect([11, 12, 13].map((n) => kept.extracts.has(hex(n)))).toEqual([true, true, false]);
    expect([11, 12, 13].map(image)).toEqual([true, true, false]);
  });

  // Mettre en favori ne change que les lignes déjà rangées : la liste des favoris,
  // elle, date du démarrage.
  const starSincePrepared = (n: number) => {
    const list = kept.lists.get('7@1|feed/2:prepared')!;
    list.articles = list.articles.map((a) => (a.id === hex(n) ? { ...a, starred: true } : a));
  };

  it('un favori posé depuis le démarrage garde ses images, et sa place parmi les favoris hors ligne', async () => {
    await prepare();
    starSincePrepared(12);
    vi.mocked(getStarredItems).mockResolvedValue({ items: [item(12, 10, 'feed/2', 'user/-/state/com.google/starred')], continuation: null } as never);
    ui().setOfflineCategory('1', NEWS, false);
    await prepare();
    await prepare();
    expect([kept.extracts.has(hex(12)), image(12), image(11)]).toEqual([true, true, false]);
    expect(kept.lists.get('7@1|:starred')?.articles.map((a) => a.id)).toEqual([hex(12)]);
  });

  it('liste des favoris illisible : ce favori garde quand même ses images', async () => {
    await prepare();
    starSincePrepared(12);
    vi.mocked(getStarredItems).mockRejectedValue(new Error('504'));
    ui().setOfflineCategory('1', NEWS, false);
    await prepare();
    expect([kept.extracts.has(hex(12)), image(12), image(11)]).toEqual([true, true, false]);
  });

  it('un favori rangé sous un autre ordre de lecture garde ses images', async () => {
    streams['feed/1'] = [item(4, 20), item(1, 1)];
    await prepare();
    kept.lists.set('7@1|:starred', { articles: kept.lists.get('7@1|feed/1:prepared')!.articles.filter((a) => a.id === hex(4)).map((a) => ({ ...a, starred: true })), continuation: null, cachedAt: Date.now() });
    vi.mocked(getStarredItems).mockRejectedValue(new Error('504'));
    useUiStore.setState({ articleOrder: 'oldest', offlineDays: 7 } as never);
    await prepare();
    expect(image(4)).toBe(true);
  });

  it('toutes écartées : rien à lire, ce n’est pas un échec', async () => {
    ui().setOfflineCategory('1', NEWS, false);
    ui().setOfflineCategory('1', TECH, false);
    await prepare();
    expect(feedsAsked()).toEqual([]);
    expect(report()).toMatchObject({ running: false, done: 0, total: 0 });
    expect(report().failed || report().stopped).toBeFalsy();
  });

  it('renommée dans FriRSS, elle reste écartée ; supprimée, son nom ne l’est plus', async () => {
    const SCI = 'user/-/label/Sciences';
    const served = (category: string) => vi.mocked(getSubscriptionList).mockResolvedValue([sub('feed/1', TECH), sub('feed/2', category)] as never);
    useFeedStore.setState({ categoryIds: [TECH, NEWS], labels: [], folderIds: [] });
    ui().setOfflineCategory('1', NEWS, false);
    served(SCI);
    expect(await useFeedStore.getState().renameCategory(NEWS, 'Sciences')).toBe(true);
    expect(ui().offlineExcluded).toEqual({ 1: [SCI] });
    served(TECH);
    expect(await useFeedStore.getState().deleteCategory(SCI)).toBe(true);
    expect(ui().offlineExcluded).toEqual({});
  });
});

describe('la durée', () => {
  it('30 jours sans rien changer', async () => {
    await prepare();
    expect(listed('feed/1')).toEqual([1, 2, 3].map(hex));
  });

  it('réduite : les listes, articles complets et images des plus vieux s’en vont au passage suivant', async () => {
    await prepare();
    ui().setOfflineDays(7);
    await prepare();
    expect(listed('feed/1')).toEqual([hex(1)]);
    expect([1, 2, 3].map((n) => kept.extracts.has(hex(n)))).toEqual([true, false, false]);
    expect([1, 2, 3].map(image)).toEqual([true, false, false]);
  });

  it('de 90 à 30 jours aussi', async () => {
    ui().setOfflineDays(90);
    await prepare();
    expect(kept.extracts.has(hex(4))).toBe(true);
    ui().setOfflineDays(30);
    await prepare();
    expect([3, 4].map((n) => kept.extracts.has(hex(n)))).toEqual([true, false]);
  });

  it('réduite : un favori, un « À lire plus tard », une action en attente et l’article ouvert gardent leur article complet', async () => {
    streams['feed/1'] = [item(1, 10, 'feed/1', 'user/-/state/com.google/starred'), item(2, 10, 'feed/1', READ_LATER_LABEL), item(3, 10), item(4, 10), item(5, 10)];
    await prepare();
    const row = (n: number) => kept.lists.get('7@1|feed/1:prepared')!.articles.find((a) => a.id === hex(n))!;
    vi.mocked(markAsRead).mockRejectedValueOnce(new Error('Network Error'));
    online(false);
    await useFeedStore.getState().toggleRead(row(3));
    online(true);
    expect(kept.queue).toHaveLength(1);
    useFeedStore.setState({ selectedArticle: row(4) });
    ui().setOfflineDays(7);
    await prepare();
    expect([1, 2, 3, 4, 5].map((n) => kept.extracts.has(hex(n)))).toEqual([true, true, true, true, false]);
    expect(kept.queue, 'l’action attend toujours').toHaveLength(1);
  });

  it('allongée : les plus vieux qui manquaient arrivent, les autres ne sont pas redemandés', async () => {
    ui().setOfflineDays(7);
    await prepare();
    ui().setOfflineDays(90);
    extract.mockClear();
    await prepare();
    expect(listed('feed/1')).toEqual([1, 2, 3, 4].map(hex));
    expect(extracted().filter((n) => n < 10).sort()).toEqual([2, 3, 4]);
  });

  it('90 jours d’un flux bavard : pas plus d’articles qu’à 30', async () => {
    streams['feed/1'] = Array.from({ length: 700 }, (_, i) => item(900 - i, 1));
    ui().setOfflineDays(90);
    await prepare();
    expect(listed('feed/1')).toHaveLength(PREPARED_MAX);
  });

  it('un flux illisible garde sa copie et ses articles complets', async () => {
    await prepare();
    ui().setOfflineDays(7);
    vi.mocked(getStreamContents).mockImplementation((async (id: string) => {
      if (id === 'feed/1') throw new Error('503');
      return { items: streams[id], continuation: null };
    }) as never);
    await prepare();
    expect(listed('feed/1')).toHaveLength(3);
    expect(kept.extracts.has(hex(3))).toBe(true);
    expect(image(3)).toBe(true);
    expect(report()).toMatchObject({ feedsFailed: 1 });
    expect(report().failed).toBeFalsy();
  });
});

describe('changer d’avis en cours de préparation', () => {
  it('un article lu pendant que l’ancienne liste se relit l’est dans la nouvelle', async () => {
    await prepare();
    const { listGet } = await import('../lib/offlineStore');
    vi.mocked(listGet).mockImplementation(async (k: string) => {
      const list = kept.lists.get(k);
      if (k === '7@1|feed/1:prepared') {
        vi.mocked(listGet).mockImplementation(async (key: string) => kept.lists.get(key) as never);
        await useFeedStore.getState().toggleRead(list!.articles[0]);
      }
      return list as never;
    });
    await prepare();
    expect(kept.lists.get('7@1|feed/1:prepared')!.articles[0].read).toBe(true);
  });

  it('la préparation garde le choix de son départ, la suivante prend le nouveau, rien en double', async () => {
    let calls = 0;
    extract.mockImplementation(async (url: string) => {
      if (++calls === 1) { ui().setOfflineCategory('1', NEWS, false); ui().setOfflineDays(7); void prepare(); }
      return { title: '', content: url, excerpt: '', byline: '', siteName: '', length: 1 };
    });
    await prepare();
    expect(listed('feed/1')).toHaveLength(3);
    expect(listed('feed/2')).toHaveLength(2);
    expect(new Set(extracted()).size).toBe(extracted().length);
    await prepare();
    expect(listed('feed/1')).toEqual([hex(1)]);
    expect(listed('feed/2')).toEqual([]);
  });

  it('serveur changé pendant la lecture des listes : rien n’est retiré chez l’autre', async () => {
    const other = { articles: [{ id: 'x' } as Article], continuation: null, cachedAt: 1 };
    kept.lists.set('7@2|feed/1:prepared', other);
    kept.lists.set('7@2|feed/2:prepared', other);
    ui().setOfflineCategory('1', NEWS, false);
    const answer = vi.mocked(getStreamContents).getMockImplementation()!;
    vi.mocked(getStreamContents).mockImplementation((async (...args: Parameters<typeof getStreamContents>) => {
      useAuthStore.getState().setFreshrssAuth('2', 'https://b.example');
      return answer(...args);
    }) as never);
    await prepare();
    expect([kept.lists.get('7@2|feed/1:prepared'), kept.lists.get('7@2|feed/2:prepared')]).toEqual([other, other]);
    expect(listed('feed/1')).toBeUndefined();
    expect(report()).toMatchObject({ running: false, stopped: true });
  });
});

describe('l’avancement', () => {
  const watch = () => {
    const seen: NonNullable<ReturnType<typeof report>>[] = [];
    const stop = useFeedStore.subscribe((s, before) => { if (s.offlinePrep && s.offlinePrep !== before.offlinePrep) seen.push(s.offlinePrep); });
    return { seen, stop };
  };

  it('dès le clic, puis flux par flux', async () => {
    const { seen, stop } = watch();
    const run = prepare();
    expect(report()).toMatchObject({ running: true, phase: 'lists', done: 0, total: 2 });
    await run;
    stop();
    expect(seen.filter((p) => p.phase === 'lists').map((p) => p.done)).toEqual([0, 1, 2]);
  });

  // Publié tous les cinq articles seulement : sur un serveur lent, le compteur
  // restait à zéro plusieurs minutes.
  it('article par article quand ils sont lents', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      extract.mockImplementation(async (url: string) => {
        vi.setSystemTime(Date.now() + 3_000);
        return { title: '', content: url, excerpt: '', byline: '', siteName: '', length: 1 };
      });
      const { seen, stop } = watch();
      await prepare();
      stop();
      expect([...new Set(seen.filter((p) => p.phase === 'articles').map((p) => p.done))]).toEqual([0, 1, 2, 3, 4, 5]);
    } finally { vi.useRealTimers(); }
  });

  it('réseau coupé pendant la lecture des listes : arrêtée, pas « prête », et pas un essai par flux', async () => {
    vi.mocked(getStreamContents).mockImplementation(async () => { online(false); throw new Error('Network Error'); });
    await prepare();
    expect(getStreamContents).toHaveBeenCalledTimes(1);
    expect(report()).toMatchObject({ running: false, stopped: true, done: 0, total: 0 });
  });

  it('aucun flux lisible : un échec, pas « Hors ligne prêt (0) »', async () => {
    vi.mocked(getStreamContents).mockRejectedValue(new Error('503'));
    await prepare();
    expect(report()).toMatchObject({ running: false, failed: 'feeds' });
  });

  it('flux pas encore chargés : un échec aussi', async () => {
    useFeedStore.setState({ subscriptions: [] });
    await prepare();
    expect(report()).toMatchObject({ running: false, failed: 'feeds' });
  });

  it('une erreur imprévue pendant les listes ne laisse pas un compte de flux pour un compte d’articles', async () => {
    const { getStorageEstimate } = await import('../lib/storageEstimate');
    vi.mocked(getStorageEstimate).mockRejectedValueOnce(new Error('imprévu'));
    await prepare().catch(() => {});
    expect(report()).toMatchObject({ running: false, failed: 'error', done: 0, total: 0 });
  });
});
