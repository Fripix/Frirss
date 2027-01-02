// @vitest-environment jsdom
import { it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/feeds', async () => {
  const actual = await vi.importActual<typeof import('../api/feeds')>('../api/feeds');
  return {
    ...actual,
    markAllAsRead: vi.fn(), markAsUnread: vi.fn(), markAsRead: vi.fn(),
    getUnreadItemIds: vi.fn(), getUnreadCounts: vi.fn(), getStreamContents: vi.fn(),
    fetchStreamPage: vi.fn(), getStreamItemCount: vi.fn(), itemIdsNewerThanEntry: vi.fn(),
  };
});
vi.mock('../lib/offlineStore', async () => {
  const actual = await vi.importActual<typeof import('../lib/offlineStore')>('../lib/offlineStore');
  return { ...actual, listPut: vi.fn(async () => {}), listsPatch: vi.fn(async () => {}), queuePut: vi.fn(async () => true) };
});
vi.mock('../i18n', () => ({ default: { t: (k: string, o?: { count?: number }) => (o?.count === undefined ? k : `${k} ${o.count}`) } }));

import { markAllAsRead, markAsUnread, markAsRead, getUnreadItemIds, getUnreadCounts, getStreamContents, fetchStreamPage, itemIdsNewerThanEntry } from '../api/feeds';
import { useFeedStore } from './feedStore';
import { useUiStore } from './uiStore';
import { useAuthStore } from './authStore';
import { pendingUndo } from '../lib/pendingUndo';
import { entryIdUsec } from '../lib/entryId';
import { listPut, listsPatch, queuePut } from '../lib/offlineStore';

/*
 * « Tout lu » croisé avec autre chose : une vue ouverte, un geste en file, une
 * longue annulation. Un FreshRSS imité garde l'état réel, comme dans
 * `feedStore.undoDuringMark.test.ts`, avec assez d'articles pour plusieurs lots.
 */
const BASE = 1_700_000_000_000_000n;
const dec = (n: number) => String(BASE + BigInt(n));
const hex = (n: number) => `tag:google.com,2005:reader/item/${(BASE + BigInt(n)).toString(16).padStart(16, '0')}`;
const num = (id: string) => Number(BigInt(entryIdUsec(id) ?? id) - BASE);
const CAT = 'user/-/label/Presse';
const SUBS = [
  { id: 'feed/1', title: 'Un', priority: 'main', categories: [{ id: CAT, label: 'Presse' }] },
  { id: 'feed/2', title: 'Deux', priority: 'main', categories: [{ id: CAT, label: 'Presse' }] },
  { id: 'feed/3', title: 'Trois', priority: 'main', categories: [{ id: 'user/-/label/Autre', label: 'Autre' }] },
  { id: 'feed/9', title: 'À part', priority: 'feed', categories: [{ id: CAT, label: 'Presse' }] },
];
/** Les articles 0 à 479, un flux sur quatre ; `lus` : ce que FreshRSS tient pour lu. */
const ALL = Array.from({ length: 480 }, (_, n) => ({ n, feed: ['feed/1', 'feed/2', 'feed/3', 'feed/9'][n % 4] }));
const lus = new Set<number>();
const VEILLE = 'user/-/label/Veille'; // une étiquette : un article sur huit, du flux 1
const dans = (stream: string) => (n: number) => {
  if (stream === VEILLE) return n % 8 === 0;
  const { feed } = ALL[n];
  if (stream.startsWith('feed/')) return feed === stream;
  const sub = SUBS.find((s) => s.id === feed)!;
  return sub.priority !== 'feed' && (stream !== CAT || sub.categories[0].id === CAT);
};
const nonLusDe = (stream: string) => ALL.filter(({ n }) => dans(stream)(n) && !lus.has(n)).map(({ n }) => n);

/** Une réponse retenue par nom d'appel : le test choisit l'instant où elle arrive. */
const retenus = new Map<string, () => void>();
let retenir: string | null = null;
const attendre = (nom: string) => (retenir === nom ? new Promise<void>((r) => { retenir = null; retenus.set(nom, r); }) : Promise.resolve());
const retenu = (nom: string) => vi.waitFor(() => expect(retenus.has(nom)).toBe(true));
const ouvrir = (id: string | null) => useFeedStore.setState({
  selectedFeed: id ? SUBS.find((s) => s.id === id) ?? { id, title: 'Presse' } : null, filter: 'all', listBound: dec(479), listReceptionOrder: true,
  articles: ALL.filter(({ n }) => dans(id ?? 'accueil')(n)).reverse().map(({ n, feed }) => ({ id: hex(n), title: `t${n}`, sourceId: feed, read: lus.has(n), starred: false, labels: n % 8 === 0 ? [VEILLE] : [], tags: [] })),
} as never);
const toasts = () => useUiStore.getState().toasts;
const toutLu = async (id: string | null) => { ouvrir(id); await useFeedStore.getState().markAllAsRead(); return toasts().at(-1)!; };
/** « Annuler », et tout ce qu'il peut envoyer avant que le marquage retenu ne finisse. */
const cliquer = async (toast: ReturnType<typeof toasts>[number]) => {
  const fini = toast.action!.run();
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  return { fini };
};

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  pendingUndo.clear();
  lus.clear();
  retenus.clear();
  retenir = null;
  vi.mocked(getUnreadItemIds).mockImplementation(async (s) => { const ids = nonLusDe(s).map(dec); await attendre('relevé'); return { ids, complete: true }; });
  vi.mocked(markAllAsRead).mockImplementation((async (s: string, ts?: string) => {
    for (const n of nonLusDe(s)) if (!ts || BigInt(dec(n)) <= BigInt(ts)) lus.add(n);
    await attendre('envoi');
  }) as never);
  vi.mocked(markAsRead).mockImplementation((async (ids: string | string[]) => { for (const id of [ids].flat()) lus.add(num(id)); await attendre('lot'); }) as never);
  vi.mocked(markAsUnread).mockImplementation((async (ids: string | string[]) => { for (const id of [ids].flat()) lus.delete(num(id)); }) as never);
  vi.mocked(itemIdsNewerThanEntry).mockImplementation((async (s: string, id: string, unread?: boolean) => {
    const ids = ALL.filter(({ n }) => dans(s)(n) && n > num(id) && (!unread || !lus.has(n))).map(({ n }) => dec(n));
    await attendre('plage');
    return ids;
  }) as never);
  vi.mocked(getUnreadCounts).mockResolvedValue([]);
  vi.mocked(queuePut).mockResolvedValue(true as never);
  vi.mocked(listPut).mockResolvedValue(undefined as never);
  vi.mocked(listsPatch).mockResolvedValue(undefined as never);
  vi.mocked(getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
  vi.mocked(fetchStreamPage).mockResolvedValue({ items: [], continuation: null } as never);
  useAuthStore.setState({ backendToken: 'jeton', activeServerId: 1, backendUser: { id: 1 } } as never);
  useUiStore.setState({ toasts: [], confirmMarkAllRead: false, markAllJumpNext: false } as never);
  useFeedStore.setState({ subscriptions: SUBS, unreadCounts: {}, searchQuery: '', randomView: false, savedList: null } as never);
});


const tours = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const st = () => useFeedStore.getState();
const ligneDe = (n: number) => st().articles.find((a) => a.id === hex(n))!;
const panne = { response: { status: 502, headers: {} } };
const vider = async () => { await st().replayQueue(); await tours(); };
const enFile = async (n: number, vue: string, lu: boolean) => {
  if (!lu) lus.add(n);
  ouvrir(vue);
  vi.mocked(lu ? markAsRead : markAsUnread).mockRejectedValueOnce(panne);
  await st().toggleRead(ligneDe(n));
  expect(st().pendingActions).toBe(1);
};

it('catégorie marquée, un flux « visible seulement dans son flux » ouvert pendant l’envoi : il reste non lu', async () => {
  ouvrir(CAT);
  retenir = 'envoi';
  const m = st().markAllAsRead();
  await retenu('envoi');
  ouvrir('feed/9');
  useFeedStore.setState((s) => ({ articles: s.articles.map((a) => ({ ...a, labels: [CAT] })) }) as never);
  retenus.get('envoi')!(); await m; await tours();
  expect(nonLusDe('feed/9').length).toBe(120);
  expect(st().articles.filter((a) => a.read).length).toBe(0);
});
it('autre flux ouvert sous Non lus pendant que la file se range : sa liste reste', async () => {
  await enFile(4, 'feed/1', false);
  useFeedStore.setState({ filter: 'unread' } as never);
  let go = () => {}; let held = false;
  vi.mocked(queuePut).mockImplementationOnce((() => new Promise((r) => { held = true; go = () => r(true); })) as never);
  const m = st().markAllAsRead();
  await vi.waitFor(() => expect(held).toBe(true));
  ouvrir('feed/2');
  useFeedStore.setState({ filter: 'unread' } as never);
  go(); await m; await tours();
  expect(st().selectedFeed!.id).toBe('feed/2');
  expect(st().articles.length).toBe(120);
});
it('article remis en non lu pendant que la file se range : l’écran le garde non lu', async () => {
  await enFile(4, 'feed/1', false);
  let go = () => {}; let held = false;
  vi.mocked(queuePut).mockImplementationOnce((() => new Promise((r) => { held = true; go = () => r(true); })) as never);
  const m = st().markAllAsRead();
  await vi.waitFor(() => expect(held).toBe(true));
  const g = st().toggleRead({ ...ligneDe(8), read: true });
  go(); await m; await g; await tours();
  expect(nonLusDe('feed/1')).toEqual([8]);
  expect(ligneDe(8).read).toBe(false);
});
it('« lu » resté en file avant « Tout lu », puis « Annuler » : il reste lu', async () => {
  await enFile(4, 'feed/1', true);
  await st().markAllAsRead();
  await toasts().at(-1)!.action!.run();
  await vider();
  expect(nonLusDe('feed/1')).not.toContain(4);
});
it('article rendu, puis rouvert avant la fin d’une longue annulation : il reste lu', async () => {
  const toast = await toutLu('feed/1');
  let n = 0;
  vi.mocked(markAsUnread).mockImplementation((async (ids: string | string[]) => { if (++n === 2) { await attendre('lot2'); } for (const id of [ids].flat()) lus.delete(num(id)); }) as never);
  retenir = 'lot2';
  const fini = toast.action!.run();
  await retenu('lot2');
  const rendu = ALL.find(({ n: k, feed }) => feed === 'feed/1' && !lus.has(k))!.n;
  ouvrir('feed/1'); // relevé entre deux lots
  expect(ligneDe(rendu).read).toBe(false);
  await st().selectArticle(ligneDe(rendu)); await tours();
  expect(lus.has(rendu)).toBe(true);
  expect(st().selectedArticle!.read).toBe(true);
  retenus.get('lot2')!(); await fini; await tours();
  expect(lus.has(rendu)).toBe(true);
  expect(st().selectedArticle!.read).toBe(true);
});
it('étiquette marquée, autre vue ouverte pendant, vieux « non lu » en file : il ne revient pas', async () => {
  await enFile(8, VEILLE, false);
  retenir = 'envoi';
  const m = st().markAllAsRead();
  await retenu('envoi');
  ouvrir('feed/1');
  retenus.get('envoi')!(); await m; await tours();
  const ecran = ligneDe(8).read;
  await vider();
  expect([ecran, lus.has(8)]).toEqual([true, true]);
});
it.each(['tout', 'dessous'])('vieux « non lu » en train de repartir quand le marquage est cliqué (%s) : rien ne revient', async (quoi) => {
  await enFile(4, 'feed/1', false);
  lus.add(8); useFeedStore.setState((s) => ({ articles: s.articles.map((a) => a.id === hex(8) ? { ...a, read: true } : a) }) as never);
  vi.mocked(markAsUnread).mockRejectedValueOnce(panne);
  await st().toggleRead(ligneDe(8));
  expect(st().pendingActions).toBe(2);
  vi.mocked(markAsUnread).mockImplementation((async (ids: string | string[]) => { await attendre('nonlu'); for (const id of [ids].flat()) lus.delete(num(id)); }) as never);
  const imite = vi.mocked(markAllAsRead).getMockImplementation()!;
  vi.mocked(markAllAsRead).mockImplementation((async (...a: [string, string]) => { await imite(...a); await tours(3); }) as never);
  retenir = 'nonlu';
  const r = st().replayQueue();
  await retenu('nonlu');
  const m = quoi === 'tout' ? st().markAllAsRead() : st().markReadRelative(ligneDe(20), 'below');
  await tours();
  retenus.get('nonlu')!(); await r; await m; await vider();
  expect(nonLusDe('feed/1').filter((n) => n < 20)).toEqual([]);
});
it.each([[VEILLE, null], [null, VEILLE], ['feed/1', null]])('%s marqué, %s ouvert, « Annuler » puis « Tout lu » avant relecture : tout finit lu', async (marque, ouverte) => {
  const premier = await toutLu(marque);
  ouvrir(ouverte);
  useFeedStore.setState((s) => ({ articles: s.articles.filter((a) => num(a.id) <= 100), listBound: dec(100) }) as never);
  vi.mocked(getUnreadCounts).mockImplementation(async () => { await attendre('compteurs'); return []; });
  retenir = 'compteurs';
  const annule = await cliquer(premier);
  await retenu('compteurs');
  await st().markAllAsRead();
  const reste = nonLusDe(ouverte ?? 'accueil').filter((n) => dans(marque ?? 'accueil')(n)).length;
  retenus.get('compteurs')!(); await annule.fini;
  expect(reste).toBe(0);
});
it('étiquette marquée, puis un flux sans rapport : « Annuler » ne recule pas sa limite', async () => {
  const premier = await toutLu(VEILLE);
  ouvrir('feed/2');
  useFeedStore.setState((s) => ({ articles: s.articles.filter((a) => num(a.id) <= 100), listBound: dec(100) }) as never);
  vi.mocked(getUnreadCounts).mockImplementation(async () => { await attendre('compteurs'); return []; });
  retenir = 'compteurs';
  const annule = await cliquer(premier);
  await retenu('compteurs');
  await st().markAllAsRead();
  expect(Math.min(...nonLusDe('feed/2'))).toBeGreaterThan(100);
  retenus.get('compteurs')!(); await annule.fini;
});
it('tout ce que « Tout lu » a pris était déjà lu ici : rien à annuler', async () => {
  for (const { n } of ALL) lus.add(n);
  lus.delete(4);
  await enFile(4, 'feed/1', true);
  await st().markAllAsRead();
  expect(toasts().at(-1)!.action).toBeUndefined();
});
