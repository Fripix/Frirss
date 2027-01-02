// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/feeds', async () => {
  const actual = await vi.importActual<typeof import('../api/feeds')>('../api/feeds');
  return {
    ...actual,
    markAllAsRead: vi.fn(), markAsUnread: vi.fn(), markAsRead: vi.fn(),
    getUnreadItemIds: vi.fn(), getUnreadCounts: vi.fn(), getStreamContents: vi.fn(),
    fetchStreamPage: vi.fn(), getStreamItemCount: vi.fn(), itemIdsNewerThanEntry: vi.fn(),
  };
});
vi.mock('../i18n', () => ({ default: { t: (k: string, o?: { count?: number }) => (o?.count === undefined ? k : `${k} ${o.count}`) } }));

import { markAllAsRead, markAsUnread, markAsRead, getUnreadItemIds, getUnreadCounts, getStreamContents, fetchStreamPage, itemIdsNewerThanEntry } from '../api/feeds';
import { useFeedStore } from './feedStore';
import { useUiStore } from './uiStore';
import { useAuthStore } from './authStore';
import { pendingUndo } from '../lib/pendingUndo';
import { entryIdUsec } from '../lib/entryId';

/*
 * Deux « Tout lu » de suite, le second plus large, puis « Annuler » sur le
 * premier avant la fin du second : c'est le dernier geste, ses articles doivent
 * rester non lus. Un FreshRSS imité garde l'état réel, seul juge ici.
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
/** Les articles 0 à 39, un flux sur quatre ; `lus` : ce que FreshRSS tient pour lu. */
const ALL = Array.from({ length: 40 }, (_, n) => ({ n, feed: ['feed/1', 'feed/2', 'feed/3', 'feed/9'][n % 4] }));
const lus = new Set<number>();
const dans = (stream: string) => (n: number) => {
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
  selectedFeed: id ? SUBS.find((s) => s.id === id) ?? { id, title: 'Presse' } : null, filter: 'all', listBound: dec(39), listReceptionOrder: true,
  articles: ALL.filter(({ n }) => dans(id ?? 'accueil')(n)).reverse().map(({ n, feed }) => ({ id: hex(n), title: `t${n}`, sourceId: feed, read: lus.has(n), starred: false, labels: [], tags: [] })),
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
  vi.mocked(getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
  vi.mocked(fetchStreamPage).mockResolvedValue({ items: [], continuation: null } as never);
  useAuthStore.setState({ backendToken: 'jeton', activeServerId: 1, backendUser: { id: 1 } } as never);
  useUiStore.setState({ toasts: [], confirmMarkAllRead: false, markAllJumpNext: false } as never);
  useFeedStore.setState({ subscriptions: SUBS, unreadCounts: {}, searchQuery: '', randomView: false, savedList: null } as never);
});

describe('« Annuler » cliqué pendant un second marquage, plus large', () => {
  const DU_FLUX = ALL.filter(({ feed }) => feed === 'feed/1').map(({ n }) => n);

  it.each([
    ['sa catégorie, pendant l’envoi', CAT, 'envoi'],
    ['sa catégorie, pendant le relevé des non-lus', CAT, 'relevé'],
    ['Tous les flux, pendant l’envoi', null, 'envoi'],
    ['Tous les flux, pendant le relevé des non-lus', null, 'relevé'],
    ['un autre flux, pendant le relevé', 'feed/2', 'relevé'],
  ])('un flux, puis %s : tout ce qui est annoncé est rendu', async (_nom, second, instant) => {
    const premier = await toutLu('feed/1');
    expect(nonLusDe('feed/1')).toEqual([]);
    retenir = instant;
    const large = toutLu(second);
    await retenu(instant);
    const annule = await cliquer(premier);
    retenus.get(instant)!();
    await Promise.all([large, annule.fini]);
    expect(nonLusDe('feed/1')).toEqual(DU_FLUX);
    expect(toasts().find((t) => t.id === premier.id)!.message).toBe(`toast.undoDone ${DU_FLUX.length}`);
    // Le second marquage, lui, a bien pris le reste.
    expect(nonLusDe(second ?? 'accueil').filter((n) => ALL[n].feed !== 'feed/1')).toEqual([]);
  });

  it.each([['en dessous', 'below', 'envoi'], ['au-dessus', 'above', 'plage'], ['au-dessus, lot parti', 'above', 'lot']] as const)('une catégorie, puis « %s »', async (_nom, direction, instant) => {
    const premier = await toutLu(CAT);
    const rendus = ALL.filter(({ n }) => dans(CAT)(n)).map(({ n }) => n);
    ouvrir(CAT);
    lus.delete(37); // arrivé depuis
    retenir = instant;
    const plage = useFeedStore.getState().markReadRelative({ id: hex(20) } as never, direction);
    await retenu(instant);
    const annule = await cliquer(premier);
    retenus.get(instant)!();
    await Promise.all([plage, annule.fini]);
    expect(nonLusDe(CAT)).toEqual(rendus);
  });

  it('l’horloge recule entre les deux clics : pareil', async () => {
    const premier = await toutLu('feed/1');
    retenir = 'envoi';
    const large = toutLu(CAT);
    await retenu('envoi');
    const horloge = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 3_600_000);
    const annule = await cliquer(premier);
    horloge.mockRestore();
    retenus.get('envoi')!();
    await Promise.all([large, annule.fini]);
    expect(nonLusDe('feed/1')).toEqual(DU_FLUX);
  });

  it('le second marquage échoue : l’annulation part quand même', async () => {
    const premier = await toutLu('feed/1');
    vi.mocked(markAllAsRead).mockImplementationOnce((async () => { await attendre('envoi'); throw new Error('Network Error'); }) as never);
    retenir = 'envoi';
    const large = useFeedStore.getState().markAllAsRead();
    await retenu('envoi');
    const annule = await cliquer(premier);
    retenus.get('envoi')!();
    await Promise.all([large, annule.fini]);
    expect(nonLusDe('feed/1')).toEqual(DU_FLUX);
  });

  it('serveur changé pendant l’attente : rien ne part vers l’autre, le reste est gardé', async () => {
    const premier = await toutLu('feed/1');
    retenir = 'relevé';
    const large = toutLu(CAT);
    await retenu('relevé');
    const annule = await cliquer(premier);
    useAuthStore.setState({ activeServerId: 2 } as never);
    retenus.get('relevé')!();
    await Promise.all([large, annule.fini]);
    expect(markAsUnread).not.toHaveBeenCalled();
    expect(pendingUndo.list('1@1').map((r) => r.ids.length)).toEqual([DU_FLUX.length]);
  });

  it('« Annuler » cliqué AVANT le second, encore interrompu : le second l’emporte, comme avant', async () => {
    const premier = await toutLu('feed/1');
    vi.mocked(markAsUnread).mockRejectedValue(new Error('Network Error'));
    await premier.action!.run();
    vi.mocked(markAsUnread).mockClear();
    await toutLu(CAT);
    await useFeedStore.getState().replayQueue();
    expect(markAsUnread).not.toHaveBeenCalled();
    expect(pendingUndo.list('1@1')).toEqual([]);
  });

  it('un flux « visible seulement dans son propre flux » : le « Tout lu » de sa catégorie ne le touche pas, la promesse tient', async () => {
    const premier = await toutLu('feed/9');
    vi.mocked(markAsUnread).mockRejectedValueOnce(new Error('Network Error')).mockRejectedValueOnce(new Error('Network Error'));
    await premier.action!.run();
    expect(toasts().find((t) => t.id === premier.id)!.message).toContain('toast.undoWaiting');
    await toutLu(CAT);
    expect(nonLusDe('feed/9')).toEqual([]);
    await useFeedStore.getState().replayQueue();
    expect(nonLusDe('feed/9')).toEqual(ALL.filter(({ feed }) => feed === 'feed/9').map(({ n }) => n));
  });

  it.each([['le relevé des non-lus', 'relevé'], ['ce que couvre le premier', 'plage']])('un autre serveur, muet, garde le sien en route (%s) : l’annulation d’ici part tout de suite', async (_nom, instant) => {
    if (instant === 'plage') {
      // Une annulation interrompue, puis un « Tout lu » qui demande à FreshRSS ce qu'il en couvre.
      const premier = await toutLu(CAT);
      vi.mocked(markAsUnread).mockRejectedValueOnce(new Error('Network Error')).mockRejectedValueOnce(new Error('Network Error'));
      await premier.action!.run();
    }
    retenir = instant;
    const ailleurs = toutLu(instant === 'plage' ? 'feed/1' : CAT);
    await retenu(instant);
    retenir = null;
    useAuthStore.setState({ activeServerId: 2 } as never);
    lus.clear();
    const ici = await toutLu('feed/1');
    vi.mocked(markAsUnread).mockClear();
    void ici.action!.run();
    await vi.waitFor(() => expect(markAsUnread).toHaveBeenCalledTimes(1));
    retenus.get(instant)!();
    await ailleurs;
  });
});
