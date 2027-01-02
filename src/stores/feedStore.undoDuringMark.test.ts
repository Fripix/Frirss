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
vi.mock('../lib/offlineStore', async () => {
  const actual = await vi.importActual<typeof import('../lib/offlineStore')>('../lib/offlineStore');
  return { ...actual, listPut: vi.fn(async () => {}), listsPatch: vi.fn(async () => {}) };
});
vi.mock('../i18n', () => ({ default: { t: (k: string, o?: { count?: number }) => (o?.count === undefined ? k : `${k} ${o.count}`) } }));

import { markAllAsRead, markAsUnread, markAsRead, getUnreadItemIds, getUnreadCounts, getStreamContents, fetchStreamPage, itemIdsNewerThanEntry } from '../api/feeds';
import { useFeedStore } from './feedStore';
import { useUiStore } from './uiStore';
import { useAuthStore } from './authStore';
import { pendingUndo } from '../lib/pendingUndo';
import { entryIdUsec } from '../lib/entryId';
import { listPut, listsPatch } from '../lib/offlineStore';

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
  selectedFeed: id ? SUBS.find((s) => s.id === id) ?? { id, title: 'Presse' } : null, filter: 'all', listBound: dec(39), listReceptionOrder: true,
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
  vi.mocked(listPut).mockResolvedValue(undefined as never);
  vi.mocked(listsPatch).mockResolvedValue(undefined as never);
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

describe('remis en non lu pendant un « Tout lu », puis « Tout lu » de nouveau', () => {
  const article = (n: number) => useFeedStore.getState().articles.find((a) => a.id === hex(n))!;
  /** Le premier a fini son relevé et attend FreshRSS ; l'article 4, déjà lu, a été remis en non lu avant. */
  const premierEnRoute = async () => {
    lus.add(4);
    retenir = 'relevé';
    const premier = toutLu('feed/1');
    await retenu('relevé');
    await useFeedStore.getState().toggleRead(article(4));
    retenir = 'envoi';
    retenus.get('relevé')!();
    await retenu('envoi');
    return { premier };
  };

  it.each([['le même flux', 'feed/1'], ['sa catégorie', CAT], ['Tous les flux', null]])('%s : le dernier geste l’emporte, il est lu', async (_nom, second) => {
    const { premier } = await premierEnRoute();
    const suivant = toutLu(second);
    retenus.get('envoi')!();
    await Promise.all([premier, suivant]);
    expect(nonLusDe('feed/1')).toEqual([]);
  });

  it('un autre flux : il reste non lu', async () => {
    const { premier } = await premierEnRoute();
    const suivant = toutLu('feed/2');
    retenus.get('envoi')!();
    await Promise.all([premier, suivant]);
    expect(nonLusDe('feed/1')).toEqual([4]);
  });

  it('un seul « Tout lu », article remis en non lu pendant l’envoi : non lu à l’écran aussi', async () => {
    retenir = 'envoi';
    const premier = toutLu('feed/1');
    await retenu('envoi');
    const remis = useFeedStore.getState().toggleRead({ ...article(4), read: true });
    retenus.get('envoi')!();
    await Promise.all([premier, remis]);
    expect(nonLusDe('feed/1')).toEqual([4]);
    expect(article(4).read).toBe(false);
  });

  it('remis en non lu encore après le second : il reste non lu', async () => {
    const { premier } = await premierEnRoute();
    const suivant = toutLu('feed/1');
    const remis = useFeedStore.getState().toggleRead({ ...article(4), read: true });
    retenus.get('envoi')!();
    await Promise.all([premier, suivant, remis]);
    expect(nonLusDe('feed/1')).toEqual([4]);
  });
});

it('« Annuler » pendant un second « Tout lu », puis un article marqué lu : il reste lu', async () => {
  const premier = await toutLu('feed/1');
  retenir = 'envoi';
  const large = toutLu(null);
  await retenu('envoi');
  const annule = await cliquer(premier);
  const ligne = useFeedStore.getState().articles.find((a) => a.id === hex(4))!;
  retenir = 'lot';
  const lu = useFeedStore.getState().toggleRead({ ...ligne, read: false });
  retenus.get('envoi')!();
  await retenu('lot');
  retenus.get('lot')!();
  await Promise.all([large, annule.fini, lu]);
  expect(nonLusDe('feed/1')).toEqual(ALL.filter(({ n, feed }) => feed === 'feed/1' && n !== 4).map(({ n }) => n));
});

it('article marqué lu, puis « Annuler » avant la réponse : « Annuler » est le dernier geste, il est rendu', async () => {
  const premier = await toutLu('feed/1');
  ouvrir('feed/1');
  const ligne = () => useFeedStore.getState().articles.find((a) => a.id === hex(4))!;
  await useFeedStore.getState().toggleRead(ligne());
  retenir = 'lot';
  const lu = useFeedStore.getState().toggleRead(ligne());
  await retenu('lot');
  const annule = await cliquer(premier);
  retenus.get('lot')!();
  await Promise.all([lu, annule.fini]);
  expect(nonLusDe('feed/1')).toEqual(ALL.filter(({ feed }) => feed === 'feed/1').map(({ n }) => n));
});

describe('article lu puis remis en non lu pendant l’envoi de « Tout lu »', () => {
  const article = (n: number) => useFeedStore.getState().articles.find((a) => a.id === hex(n))!;
  const pendantEnvoi = async (id: string | null, { days = 0, filter = 'all', n = 4 } = {}) => {
    ouvrir(id);
    const counts = Object.fromEntries(SUBS.map((s) => [s.id, nonLusDe(s.id).length]));
    useFeedStore.setState({ filter, unreadCounts: { ...counts, [CAT]: nonLusDe(CAT).length } } as never);
    vi.mocked(getUnreadCounts).mockRejectedValue(new Error('Network Error'));
    retenir = 'envoi';
    const marque = useFeedStore.getState().markAllAsRead(days as never);
    await retenu('envoi');
    const ligne = article(n);
    // ouvert : il devient lu, et sa ligne reste en place sous Non lus
    const gestes = [useFeedStore.getState().toggleRead(ligne, { implicit: true })];
    gestes.push(useFeedStore.getState().toggleRead({ ...ligne, read: true }));
    retenus.get('envoi')!();
    await Promise.all([marque, ...gestes]);
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  };
  // le deuxième flux de la catégorie : le premier recevait ce qui n'avait pas trouvé sa place
  it.each([['son flux', 'feed/2'], ['sa catégorie', CAT], ['Tous les flux', null]])('%s : le compteur de son flux dit 1', async (_nom, id) => {
    await pendantEnvoi(id, { n: 5 });
    expect(nonLusDe('feed/2')).toEqual([5]);
    const { unreadCounts } = useFeedStore.getState();
    expect([unreadCounts['feed/1'] ?? 0, unreadCounts['feed/2']]).toEqual([id === 'feed/2' ? 10 : 0, 1]);
    if (id) expect(unreadCounts[id]).toBe(1);
  });
  it.each([['tout', 0], ['plus vieux que 7 jours', 7]])('sous Non lus, %s : sa ligne reste, non lue', async (_nom, days) => {
    await pendantEnvoi('feed/1', { days, filter: 'unread' });
    expect(useFeedStore.getState().articles.map((a) => [num(a.id), a.read])).toEqual([[4, false]]);
    // et la liste gardée pour le hors ligne la montre aussi
    const [, gardee] = vi.mocked(listPut).mock.calls.filter(([cle]) => String(cle).includes('feed/1')).at(-1)!;
    expect(gardee.map((a) => num(a.id))).toEqual([4]);
  });
});

const tours = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const ligneDe = (n: number) => useFeedStore.getState().articles.find((a) => a.id === hex(n))!;
const panne = { response: { status: 502, headers: {} } };

describe('« Annuler », puis « Tout lu » avant que la liste soit relue', () => {
  it.each([['des lignes d’autres flux', false], ['une liste vide', true]])('%s à l’écran : tout finit lu, articles rendus compris', async (_nom, vide) => {
    const premier = await toutLu(vide ? null : 'feed/3');
    ouvrir(null);
    useFeedStore.setState((s) => {
      const articles = s.articles.filter((a) => !lus.has(num(a.id)));
      return { filter: 'unread', articles, listBound: vide ? '0' : dec(37) } as never;
    });
    retenir = 'compteurs'; // la liste n'est relue qu'après les compteurs
    vi.mocked(getUnreadCounts).mockImplementation(async () => { await attendre('compteurs'); return []; });
    const annule = await cliquer(premier);
    await retenu('compteurs');
    expect(nonLusDe('feed/3')).not.toEqual([]);
    await useFeedStore.getState().markAllAsRead();
    expect(nonLusDe('accueil')).toEqual([]);
    retenus.get('compteurs')!();
    await annule.fini;
  });

  it('un autre flux ouvert ensuite : l’annulation ne recule pas sa limite, une arrivée y reste non lue', async () => {
    const premier = await toutLu('feed/3'); // jusqu'au 38
    ouvrir('feed/2');
    useFeedStore.setState((s) => ({ articles: s.articles.filter((a) => num(a.id) < 37), listBound: dec(33) })); // le 37 vient d'arriver
    retenir = 'compteurs';
    vi.mocked(getUnreadCounts).mockImplementation(async () => { await attendre('compteurs'); return []; });
    const annule = await cliquer(premier);
    await retenu('compteurs');
    await useFeedStore.getState().markAllAsRead();
    expect(nonLusDe('feed/2')).toEqual([37]);
    retenus.get('compteurs')!();
    await annule.fini;
  });
});

describe('un geste resté en file après une panne, puis un geste plus large', () => {
  const nonLuEnFile = async () => {
    lus.add(4);
    ouvrir('feed/1');
    vi.mocked(markAsUnread).mockRejectedValueOnce(panne);
    await useFeedStore.getState().toggleRead(ligneDe(4));
    expect(useFeedStore.getState().pendingActions).toBe(1);
  };
  it('« non lu » en file, puis « Tout lu » : il ne revient pas', async () => {
    await nonLuEnFile();
    await useFeedStore.getState().markAllAsRead();
    expect(useFeedStore.getState().pendingActions).toBe(0);
    await useFeedStore.getState().replayQueue();
    expect(nonLusDe('feed/1')).toEqual([]);
  });
  it('« non lu » en file, puis « Tout lu en dessous » : il ne revient pas', async () => {
    await nonLuEnFile();
    await useFeedStore.getState().markReadRelative(ligneDe(20), 'below');
    await useFeedStore.getState().replayQueue();
    expect(nonLusDe('feed/1')).toEqual([20, 24, 28, 32, 36]);
  });
  it('« non lu » en file d’un autre flux : « Tout lu » n’y touche pas', async () => {
    await nonLuEnFile();
    await toutLu('feed/2');
    await useFeedStore.getState().replayQueue();
    expect(nonLusDe('feed/1')).toContain(4);
  });
  it('« lu » en file, puis « Annuler » : il ne revient pas, l’écran dit non lu', async () => {
    const toast = await toutLu('feed/1');
    await useFeedStore.getState().toggleRead(ligneDe(4));
    vi.mocked(markAsRead).mockRejectedValueOnce(panne);
    await useFeedStore.getState().toggleRead(ligneDe(4));
    expect(useFeedStore.getState().pendingActions).toBe(1);
    await toast.action!.run();
    expect(useFeedStore.getState().pendingActions).toBe(0);
    await useFeedStore.getState().replayQueue();
    expect(nonLusDe('feed/1')).toContain(4);
  });
  it('« lu » en file, renvoyé avant l’annulation : l’annulation passe quand même', async () => {
    const toast = await toutLu('feed/1');
    await useFeedStore.getState().toggleRead(ligneDe(4));
    vi.mocked(markAsRead).mockRejectedValueOnce(panne);
    await useFeedStore.getState().toggleRead(ligneDe(4));
    await new Promise((r) => setTimeout(r, 3)); // « Annuler » vient après
    vi.mocked(markAsUnread).mockRejectedValue(panne); // l'annulation attend
    await toast.action!.run();
    vi.mocked(markAsUnread).mockImplementation((async (ids: string | string[]) => { for (const id of [ids].flat()) lus.delete(num(id)); }) as never);
    await useFeedStore.getState().replayQueue();
    await tours();
    expect(nonLusDe('feed/1')).toContain(4);
  });
});

it('« Annuler » rend aussi l’article ouvert non lu', async () => {
  const toast = await toutLu('feed/1');
  useFeedStore.setState({ selectedArticle: ligneDe(4) } as never);
  expect(useFeedStore.getState().selectedArticle!.read).toBe(true);
  await toast.action!.run();
  expect(useFeedStore.getState().selectedArticle!.read).toBe(false);
  useFeedStore.setState({ selectedArticle: null } as never);
});

describe('une autre vue ouverte pendant l’envoi de « Tout lu »', () => {
  const pendant = async (marquee: string | null, ouverte: string | null, avant = () => {}) => {
    ouvrir(marquee);
    retenir = 'envoi';
    const marque = useFeedStore.getState().markAllAsRead();
    await retenu('envoi');
    for (const { n } of ALL) lus.delete(n); // relue avant que FreshRSS ait fini
    ouvrir(ouverte);
    avant();
    for (const { n } of ALL) if (dans(marquee ?? 'accueil')(n)) lus.add(n);
    retenus.get('envoi')!();
    await marque;
    await tours();
    return useFeedStore.getState().articles.filter((a) => !a.read).map((a) => num(a.id));
  };
  it('l’accueil marqué, un flux ouvert : ses lignes sont lues', async () => {
    expect(await pendant(null, 'feed/1')).toEqual([]);
  });
  it('un flux marqué, l’accueil ouvert : seules ses lignes', async () => {
    const restent = await pendant('feed/1', null);
    expect(restent.filter((n) => n % 4 === 0)).toEqual([]);
    expect(restent.length).toBeGreaterThan(0);
  });
  it('un article arrivé après le clic, ou remis en non lu depuis, le reste', async () => {
    const restent = await pendant('feed/1', 'feed/1', () => {
      const [a] = useFeedStore.getState().articles;
      useFeedStore.setState((s) => ({ filter: 'unread', articles: [{ ...a, id: hex(44) }, ...s.articles] }) as never);
      void useFeedStore.getState().toggleRead({ ...ligneDe(8), read: true });
    });
    expect(restent).toEqual([44, 8]);
  });
});

it('« Tout lu » d’une étiquette : les listes gardées des flux et de l’accueil suivent', async () => {
  vi.mocked(listsPatch).mockClear();
  await toutLu(VEILLE);
  await tours();
  const [cles, change] = vi.mocked(listsPatch).mock.calls.at(-1)!;
  expect(cles.some((c) => c.endsWith('|feed/1:all'))).toBe(true);
  expect(cles.some((c) => c.endsWith('|:all') || c.endsWith('|home:all') || /\|[^:]*:all$/.test(c))).toBe(true);
  const rangee = (n: number, labels: string[]) => ({ id: hex(n), sourceId: 'feed/1', read: false, labels }) as never;
  expect(change([rangee(8, [VEILLE]), rangee(4, [])]).map((a) => a.read)).toEqual([true, false]);
});
