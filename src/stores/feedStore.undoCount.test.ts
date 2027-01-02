// @vitest-environment jsdom
/* « Tout lu » puis « Annuler » : le compteur du flux doit revenir avec ses articles,
   même si le flux, rouvert vide entre-temps, était tenu à zéro (`zeroUnreadFloor`). */
import { it, expect, vi, beforeEach } from 'vitest';

const H = vi.hoisted(() => ({ read: new Map<string, Set<number>>(), late: {} as Record<string, number>, lot: null as null | (() => Promise<void>) }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../api/feeds', async () => {
  const B = 1_700_000_000_000_000n;
  const FEEDS: Record<string, number[]> = { 'feed/1': [3, 2, 1], 'feed/2': [13, 12] };
  const hex = (n: number) => `tag:google.com,2005:reader/item/${(B + BigInt(n)).toString(16).padStart(16, '0')}`;
  const num = (id: string) => Number((id.includes('/') ? BigInt(`0x${id.split('/').pop()}`) : BigInt(id)) - B);
  const feedOf = (n: number) => (n > 10 ? 'feed/2' : 'feed/1');
  const all = (stream: string) => FEEDS[stream] ?? Object.values(FEEDS).flat().sort((a, b) => b - a);
  const isRead = (n: number) => H.read.get(feedOf(n))!.has(n);
  const item = (n: number) => ({ id: hex(n), title: `a${n}`, published: 1_700_000_000, origin: { streamId: feedOf(n), title: 'F' }, summary: { content: '' }, categories: isRead(n) ? ['user/-/state/com.google/read'] : [] });
  const unread = (stream: string) => all(stream).filter((n) => !isRead(n));
  return {
    ...(await vi.importActual<object>('../api/feeds')),
    getSubscriptionList: async () => Object.keys(FEEDS).map((id) => ({ id, title: id, categories: [] })),
    getTagList: async () => [], getStreamItemCount: async () => 0,
    getUnreadCounts: async () => Object.keys(FEEDS).map((id) => ({ id, count: unread(id).length + (H.late[id] ?? 0) })),
    getStreamContents: async (s: string, _n: number, _c: unknown, xt: unknown) => ({ items: (xt ? unread(s) : all(s)).map(item), continuation: null }),
    fetchStreamPage: async (s: string) => ({ items: all(s).map(item), continuation: null }),
    getUnreadItemIds: async (s: string) => ({ ids: unread(s).map((n) => String(B + BigInt(n))), complete: true }),
    newestItemId: async (s: string) => String(B + BigInt(all(s)[0])),
    markAllAsRead: async (s: string) => { for (const n of all(s)) H.read.get(feedOf(n))!.add(n); },
    markAsRead: async (i: string[]) => { for (const x of [i].flat()) H.read.get(feedOf(num(x)))!.add(num(x)); },
    markAsUnread: async (i: string[]) => { for (const x of [i].flat()) H.read.get(feedOf(num(x)))!.delete(num(x)); await H.lot?.(); },
  };
});

import { useFeedStore, __resetNewArticlesStateForTests } from './feedStore';
import { useUiStore } from './uiStore';
import { useAuthStore } from './authStore';
import { pendingUndo } from '../lib/pendingUndo';
import { entryIdUsec } from '../lib/entryId';

const s = () => useFeedStore.getState();
const nap = () => new Promise((r) => setTimeout(r, 30));
const open = async (id: string | null) => { s().selectView(id ? ({ id, title: id, categories: [] } as never) : null, 'unread'); await nap(); };
const undo = async () => { await useUiStore.getState().toasts.at(-1)!.action!.run(); await nap(); };
let server = 0;

beforeEach(async () => {
  H.read = new Map([['feed/1', new Set()], ['feed/2', new Set()]]);
  H.late = {};
  H.lot = null;
  localStorage.clear();
  pendingUndo.clear();
  __resetNewArticlesStateForTests();
  useAuthStore.setState({ backendToken: 'j', backendUser: { id: 1 } as never, activeServerId: String(++server), isAuthenticated: true });
  useUiStore.setState({ toasts: [], confirmMarkAllRead: false });
  useFeedStore.setState({ unreadCounts: {}, articles: [], searchQuery: '', randomView: false, newInView: 0 });
  await s().loadSubscriptions();
});

it.each([
  ['un flux', 'feed/1', { 'feed/1': 3, 'feed/2': 2 }],
  ['l’accueil, un de ses flux rouvert', null, { 'feed/1': 3, 'feed/2': 2 }],
])('%s rouvert vide avant « Annuler » : son compteur revient, sans annoncer d’arrivées', async (_n, view, counts) => {
  await open(view);
  await s().markAllAsRead(); await nap();
  await open('feed/2');
  await open('feed/1');
  expect(s().articles).toHaveLength(0);
  await undo();
  expect(s().articles).toHaveLength(3);
  expect(s().unreadCounts).toMatchObject(counts);
  expect(s().newInView).toBe(0);
});

it('« Annuler » sur un flux : un autre, lu en entier, garde son zéro malgré un compteur de FreshRSS en retard', async () => {
  await open('feed/2');
  await s().markAllAsRead(); await nap();
  await open('feed/1'); await open('feed/2');
  H.late = { 'feed/2': 1 };
  await open('feed/1');
  await s().markAllAsRead(); await nap();
  await undo();
  expect(s().unreadCounts).toMatchObject({ 'feed/1': 3, 'feed/2': 0 });
});

/* Le relevé de chaque minute tombe entre deux lots : FreshRSS en a déjà rendu une
   partie, que l'app ne sait pas encore. */
it.each(['all', 'unread'] as const)('relevé tombé pendant « Annuler » (%s) : aucun bandeau « nouveaux articles »', async (filter) => {
  s().selectView(null, filter); await nap();
  await s().markAllAsRead(); await nap();
  // Une annulation longue : le zéro tenu 30 s après « Tout lu » est passé.
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  let pendant = -1;
  H.lot = async () => {
    H.lot = null;
    H.late = { 'feed/1': -2 }; // FreshRSS n'en est qu'à son premier lot
    await s().syncCounts();
    H.late = {};
    await s().syncCounts();
    pendant = s().newInView; // vérifié dehors : ici, l'échec passerait pour un refus du serveur
  };
  await undo();
  clock.mockRestore();
  expect(pendant).toBe(0);
  expect(s().newInView).toBe(0);
  expect(s().unreadCounts).toMatchObject({ 'feed/1': 3, 'feed/2': 2 });
  // Une vraie arrivée, ensuite, s'annonce toujours.
  H.late = { 'feed/1': 1 };
  await s().syncCounts();
  expect(s().newInView).toBe(1);
});

it.each([['all', 0], ['unread', 5]] as const)('reprise après un rechargement, sous « %s » : %i annoncé, ceux qui n’ont pas de ligne', async (filter, annonces) => {
  s().selectView(null, filter); await nap();
  const ids = s().articles.map((a) => entryIdUsec(a.id)!);
  await s().markAllAsRead(); await nap();
  pendingUndo.add(`1@${server}`, '', ids);
  H.lot = async () => { H.lot = null; await s().syncCounts(); };
  await s().replayQueue(); await nap();
  expect(H.lot).toBeNull();
  expect(s().newInView).toBe(annonces);
  await s().syncCounts();
  expect(s().newInView).toBe(annonces);
});

it('« Annuler » resté en route sur un autre serveur : les arrivées de celui-ci s’annoncent', async () => {
  await open(null);
  await s().markAllAsRead(); await nap();
  H.lot = () => new Promise(() => {});
  void useUiStore.getState().toasts.at(-1)!.action!.run(); await nap();
  useAuthStore.setState({ activeServerId: String(++server) });
  await s().loadSubscriptions(); await nap();
  H.late = { 'feed/1': 2 };
  await s().syncCounts();
  expect(s().newInView).toBe(2);
});
