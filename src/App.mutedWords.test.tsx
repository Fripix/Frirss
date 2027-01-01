// @vitest-environment jsdom
/* Mots masqués et réglages partagés entre appareils : la vraie App, le vrai
   `feedStore`, la vraie synchronisation ; seuls FreshRSS et le serveur de
   réglages sont simulés. « L'autre appareil » écrit directement dans `H.prefs`. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

const H = vi.hoisted(() => ({
  prefs: {} as Record<string, unknown>, cutSave: false, cutRead: false, slow: 0, reads: 0, lists: 0, counts: 0,
  arts: {} as Record<string, { n: number; title: string; text?: string; read: boolean }[]>,
  marked: [] as string[], server: () => '1' as string,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('./api/backend', async (original) => ({
  ...(await original<object>()),
  getAuthStatus: () => new Promise(() => {}), getServers: () => new Promise(() => {}),
  getPreferences: async () => { if (H.cutRead) throw new Error('coupé'); H.reads++; await new Promise((r) => setTimeout(r, H.slow)); return structuredClone(H.prefs); },
  savePreferences: async (p: object) => { if (H.cutSave) throw new Error('coupé'); Object.assign(H.prefs, structuredClone(p)); },
}));
vi.mock('./api/feeds', async (original) => {
  const hex = (n: number) => `tag:google.com,2005:reader/item/${n.toString(16).padStart(16, '0')}`;
  const list = () => H.arts[H.server()] ?? [];
  const desc = () => [...list()].sort((a, b) => b.n - a.n);
  const item = (a: { n: number; title: string; text?: string; read: boolean }) => ({
    id: hex(a.n), title: a.title, published: 1_798_000_000, origin: { streamId: 'feed/1', title: 'Un' }, summary: { content: a.text ?? '' },
    categories: a.read ? ['user/-/state/com.google/read'] : [],
  });
  return {
    ...(await original<object>()),
    getSubscriptionList: async () => [{ id: 'feed/1', title: 'Un', categories: [] }],
    getTagList: async () => [], getStreamItemCount: async () => 0,
    getUnreadCounts: async () => { H.counts++; return [{ id: 'feed/1', count: list().filter((a) => !a.read).length }]; },
    getStreamContents: async () => { H.lists++; return { items: desc().map(item), continuation: null }; },
    getStarredItems: async () => ({ items: [], continuation: null }),
    newestItemId: async () => (desc()[0] ? String(desc()[0].n) : null),
    itemIdsNewerThanEntry: async (_s: string, stop: string) => desc().filter((a) => !a.read && a.n > Number(stop)).map((a) => String(a.n)),
    getItemsByIds: async (ids: string[]) => list().filter((a) => ids.includes(String(a.n))).map(item),
    markAsRead: async (ids: string[]) => {
      for (const a of list()) if (ids.includes(hex(a.n))) { a.read = true; H.marked.push(`${H.server()}:${a.title}`); }
    },
  };
});
vi.mock('./lib/extractCache', async (original) => ({ ...(await original<object>()), hydrateExtractCache: async () => {} }));
vi.mock('./components/ArticleList/ArticleList', () => ({ default: () => null }));
vi.mock('./components/Sidebar/Sidebar', () => ({ default: () => null }));

const b64 = (v: string) => btoa(v).replace(/=+$/, '');
let vis: 'visible' | 'hidden' = 'visible';
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function show(v: typeof vis) { vis = v; document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); await wait(0); }
/** Ouvre FriRSS « à neuf » : modules relus, stockage du navigateur gardé. */
async function launch(server = '1') {
  vi.resetModules();
  localStorage.setItem('frirss_backendToken', `${b64('{"alg":"HS256"}')}.${b64('{"userId":1}')}.s`);
  localStorage.setItem('frirss_activeServerId', server);
  const { default: App } = await import('./App');
  const { useAuthStore } = await import('./stores/authStore');
  const { useUiStore } = await import('./stores/uiStore');
  H.server = () => String(useAuthStore.getState().activeServerId);
  useUiStore.setState({ layoutMode: 'desktop', topbarVisible: false } as never);
  render(<App />);
  await wait(10_000);
  return { useAuthStore, useUiStore };
}
/** L'application est tuée : ses minuteries meurent avec elle. */
function kill() { cleanup(); vi.clearAllTimers(); }
const arrive = (server: string, n: number, title: string, text?: string) => { (H.arts[server] ??= []).push({ n, title, text, read: false }); };

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vis = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => vis);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  Object.assign(H, { cutSave: false, cutRead: false, slow: 0, reads: 0, lists: 0, counts: 0, marked: [] });
  H.arts = { 1: [{ n: 100, title: 'Vieux', read: false }], 2: [{ n: 100, title: 'Vieux', read: false }] };
  H.prefs = { mutedWords: ['foot'], mutedWhere: 'title', mutedUpTo: { 1: '100', 2: '100' } };
});
afterEach(() => { kill(); vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('un onglet resté à l’arrière-plan', () => {
  it('mot retiré sur un autre appareil : il ne l’applique plus', async () => {
    await launch(); await show('hidden');
    H.prefs.mutedWords = []; H.prefs.mutedUpTo = {};
    await wait(3_600_000);
    arrive('1', 200, 'Foot ce soir'); await wait(61_000);
    expect(H.marked).toEqual([]);
  });

  it('mot ajouté sur un autre appareil : l’article arrivé ensuite finit lu', async () => {
    await launch(); await show('hidden');
    H.prefs.mutedWords = ['horoscope', 'foot']; H.prefs.mutedUpTo = { 1: '100' };
    await wait(3_600_000);
    arrive('1', 200, 'Horoscope du jour'); await wait(61_000);
    kill(); localStorage.clear(); vis = 'visible';
    await launch(); await wait(180_000);
    expect(H.marked).toEqual(['1:Horoscope du jour']);
  });

  it('mots inchangés : il continue de masquer, pour les autres applications', async () => {
    await launch(); await show('hidden');
    arrive('1', 200, 'Foot ce soir'); await wait(61_000);
    expect(H.marked).toEqual(['1:Foot ce soir']);
  });

  it('rien n’arrive : aucune lecture des réglages ; une arrivée : une seule', async () => {
    await launch(); await show('hidden');
    H.reads = 0;
    await wait(600_000);
    expect(H.reads).toBe(0);
    arrive('1', 200, 'Météo'); await wait(180_000);
    expect(H.reads).toBe(1);
  });

  it('deux serveurs : le repère de l’autre ne recule pas', async () => {
    await launch(); await show('hidden');
    arrive('2', 500, 'Golf : vu hier, gardé non lu');
    // Le téléphone, sur le serveur 2, a tout examiné jusqu'à 900, puis ajoute « golf ».
    arrive('2', 900, 'Autre');
    H.prefs.mutedWords = ['golf', 'foot']; H.prefs.mutedUpTo = { 2: '900' };
    await wait(3_600_000);
    arrive('1', 200, 'Météo'); await wait(61_000);
    kill(); localStorage.clear(); vis = 'visible';
    await launch('2'); await wait(120_000);
    expect(H.marked).toEqual([]);
    expect(H.prefs.mutedUpTo).toEqual({ 1: '200', 2: '900' });
  });
});

it('réglages illisibles : rien n’est marqué ; lisibles de nouveau, l’examen reprend', async () => {
  await launch(); H.cutRead = true;
  arrive('1', 200, 'Foot ce soir'); await wait(180_000);
  expect(H.marked).toEqual([]);
  H.cutRead = false; await wait(61_000);
  expect(H.marked).toEqual(['1:Foot ce soir']);
});

it('ouverture avec les mots de la veille : ceux du serveur décident', async () => {
  await launch(); kill();
  H.prefs.mutedWords = []; H.prefs.mutedUpTo = {};
  arrive('1', 200, 'Foot ce soir');
  await launch(); await wait(120_000);
  expect(H.marked).toEqual([]);
});

describe('un repère resté à envoyer', () => {
  /** Entre-temps, sur l'ordinateur : tout examiné jusqu'à 900, « Golf » vu et laissé non lu, puis « golf » ajouté. */
  const elsewhere = () => {
    arrive('1', 500, 'Golf : vu hier, gardé non lu'); arrive('1', 900, 'Autre');
    H.prefs.mutedWords = ['golf', 'foot']; H.prefs.mutedUpTo = { 1: '900' };
  };

  it('application tuée avant l’envoi : il ne fait pas reculer celui du serveur', async () => {
    await launch(); arrive('1', 200, 'Météo'); H.cutSave = true; await wait(61_000);
    kill(); H.cutSave = false; elsewhere();
    await launch(); await wait(120_000);
    expect(H.marked).toEqual([]);
    expect(H.prefs.mutedUpTo).toEqual({ 1: '900' });
  });

  it('application endormie, pas tuée : pareil à son réveil', async () => {
    await launch(); arrive('1', 200, 'Météo'); H.cutSave = true; await wait(61_000);
    // Le téléphone fige la page : l'heure passe, aucune minuterie ne tourne.
    vis = 'hidden'; vi.setSystemTime(Date.now() + 8 * 3_600_000);
    H.cutSave = false; elsewhere();
    await show('visible'); await wait(120_000);
    expect(H.marked).toEqual([]);
    expect(H.prefs.mutedUpTo).toEqual({ 1: '900' });
  });
});

it.each([
  ['un mot ajouté', 'Golf', '', (ui: { setMutedWords: (w: string[]) => void }) => ui.setMutedWords(['golf', 'foot'])],
  ['« Dans le titre » étendu à « Partout »', 'Sport', 'le foot', (ui: { setMutedWhere: (w: 'all') => void }) => ui.setMutedWhere('all')],
])('%s ne touche pas les articles déjà reçus sur l’autre serveur', async (_n, title, text, change) => {
  const { useUiStore, useAuthStore } = await launch();
  arrive('2', 500, title, text);
  act(() => change(useUiStore.getState() as never));
  await act(async () => { useAuthStore.getState().setFreshrssAuth('2', 'http://x'); });
  await wait(61_000);
  expect(H.marked).toEqual([]);
});

describe('une liste lue avant les réglages du jour', () => {
  /** FriRSS se rouvre (à froid) ou se réveille ; ses réglages n'arrivent qu'après la liste. */
  async function reopen(cold: boolean, filter: 'all' | 'unread', elsewhere: () => void) {
    await launch();
    const store = async () => (await import('./stores/feedStore')).useFeedStore;
    const first = await store();
    act(() => first.getState().setFilter(filter)); await wait(1000);
    if (cold) kill();
    H.slow = 5_000; vis = 'hidden'; vi.setSystemTime(Date.now() + 8 * 3_600_000);
    elsewhere();
    if (cold) { vis = 'visible'; await launch(); } else await show('visible');
    await wait(60_000);
    const s = (await store()).getState();
    return { rows: s.articles.map((a) => `${a.title} ${a.read ? 'lu' : 'non lu'}`), count: s.unreadCounts['feed/1'], store: await store() };
  }
  /** Sur le téléphone : masqué, puis remis en non lu. */
  const putBack = () => { arrive('1', 500, 'Foot remis en non lu'); arrive('1', 600, 'Météo'); H.prefs.mutedUpTo = { 1: '600', 2: '100' }; };

  it.each([['à l’ouverture', true], ['au réveil', false]])('%s : un article remis en non lu ailleurs est dans la liste, pas seulement dans le compteur', async (_n, cold) => {
    const r = await reopen(cold, 'unread', putBack);
    expect(r).toMatchObject({ rows: ['Météo non lu', 'Foot remis en non lu non lu', 'Vieux non lu'], count: 3 });
    expect(H.marked).toEqual([]);
  });

  it('un mot retiré ailleurs : son article ne s’affiche pas lu', async () => {
    const r = await reopen(false, 'all', () => { arrive('1', 500, 'Foot ce soir'); H.prefs.mutedWords = []; H.prefs.mutedUpTo = {}; });
    expect(r.rows).toEqual(['Foot ce soir non lu', 'Vieux non lu']);
  });

  it('une seule relecture, puis plus rien', async () => {
    await reopen(false, 'unread', putBack);
    H.lists = 0;
    await wait(600_000);
    expect(H.lists).toBe(0);
  });

  it('l’examen d’ici a marqué ce qu’il cachait : aucune relecture', async () => {
    await launch();
    const { useFeedStore } = await import('./stores/feedStore');
    act(() => useFeedStore.getState().setFilter('unread')); await wait(1000);
    arrive('1', 500, 'Foot ce soir');
    await act(async () => { await useFeedStore.getState().loadArticles(); });
    H.lists = 0;
    await wait(300_000);
    expect(H.marked).toEqual(['1:Foot ce soir']);
    expect(H.lists).toBe(0);
  });
});

describe('des mots reçus d’un autre appareil', () => {
  /** L'ordinateur a masqué « foot » et examiné jusqu'à 100 ; puis un article arrive, FriRSS fermé partout. */
  const words = { mutedWords: ['foot'], mutedWhere: 'title', mutedUpTo: { 1: '100', 2: '100' } };
  const none = { mutedWords: [], mutedWhere: 'title', mutedUpTo: {} };

  it.each([['appareil neuf', false], ['réglages d’avant le mot', true]])('%s : l’article masqué est lu dès l’ouverture, pas une minute après', async (_n, known) => {
    if (known) { H.prefs = { ...none }; await launch(); kill(); }
    H.prefs = { ...words }; H.slow = 1_000;
    arrive('1', 50, 'Foot, reçu avant le mot'); arrive('1', 200, 'Foot ce soir');
    await launch();
    expect(H.marked).toEqual(['1:Foot ce soir']);
    const { useFeedStore } = await import('./stores/feedStore');
    expect(useFeedStore.getState().unreadCounts['feed/1']).toBe(2);
    H.counts = 0; await wait(180_000);
    expect(H.counts).toBe(3); // le relevé de chaque minute, rien d'autre
  });

  it('remis en non lu sur l’ordinateur : il le reste', async () => {
    H.prefs = { ...words, mutedUpTo: { 1: '200' } }; H.slow = 1_000;
    arrive('1', 200, 'Foot remis en non lu');
    await launch(); await wait(120_000);
    expect(H.marked).toEqual([]);
  });

  it('application restée ouverte : le mot agit dès qu’elle le reçoit', async () => {
    H.prefs = { ...none };
    await launch(); await show('hidden');
    H.prefs = { ...words }; arrive('1', 200, 'Foot ce soir');
    vi.setSystemTime(Date.now() + 8 * 3_600_000);
    await show('visible'); await wait(5_000);
    expect(H.marked).toEqual(['1:Foot ce soir']);
  });

  it('mots déjà connus, ou aucun mot : pas un relevé de plus à l’ouverture', async () => {
    const opened = async () => { H.counts = 0; await launch(); kill(); return H.counts; };
    H.prefs = { ...none }; await opened();
    const bare = await opened();
    H.prefs = { ...words }; await opened();
    expect(await opened()).toBe(bare);
  });

  it('mot ajouté ici : un seul relevé, et rien de ce qui est déjà là n’est marqué', async () => {
    H.prefs = { ...none }; arrive('1', 200, 'Foot ce soir');
    const { useUiStore } = await launch();
    const { useFeedStore } = await import('./stores/feedStore');
    H.counts = 0;
    // Ce que fait le champ des Préférences.
    act(() => { useUiStore.getState().setMutedWords(['foot']); void useFeedStore.getState().syncCounts(); });
    await wait(5_000);
    expect(H.counts).toBe(1);
    expect(H.marked).toEqual([]);
  });
});

it('sauvegarde restaurée, appareil resté fermé : son vieux repère ne fait rien marquer', async () => {
  await launch(); kill();
  arrive('1', 500, 'Foot remis en non lu'); arrive('1', 900, 'Météo');
  H.prefs.mutedUpTo = {}; // ce que laisse la restauration
  await launch(); await wait(120_000);
  expect(H.marked).toEqual([]);
  expect(H.prefs.mutedUpTo).toEqual({ 1: '900' });
});

describe('des réglages très lents', () => {
  /** Combien de temps la liste et les compteurs se font attendre. */
  async function timed(run: (F: typeof import('./stores/feedStore')['useFeedStore']) => unknown, title: string) {
    const { useFeedStore: F } = await import('./stores/feedStore');
    const from = Date.now(); let list = 0; let count = 0;
    const before = F.getState().unreadCounts['feed/1'];
    act(() => { void run(F); });
    for (let i = 0; i < 100 && !(list && count); i++) {
      await wait(50);
      if (!list && F.getState().articles.some((a) => a.title === title)) list = Date.now() - from;
      if (!count && F.getState().unreadCounts['feed/1'] !== before) count = Date.now() - from;
    }
    return { list, count };
  }

  it('ne retiennent la liste et les compteurs qu’une seconde ; l’examen finit derrière, une fois lus', async () => {
    await launch();
    H.slow = 30_000; arrive('1', 200, 'Foot ce soir'); arrive('1', 300, 'Météo');
    const { list, count } = await timed((F) => F.getState().silentRefresh(), 'Météo');
    expect(list).toBeGreaterThan(0); expect(list).toBeLessThan(1_500);
    expect(count).toBeGreaterThan(0); expect(count).toBeLessThan(1_500);
    await wait(20_000);
    expect(H.marked).toEqual([]);
    await wait(60_000);
    expect(H.marked).toEqual(['1:Foot ce soir']);
    const { useFeedStore } = await import('./stores/feedStore');
    expect(useFeedStore.getState().unreadCounts['feed/1']).toBe(2);
  });

  it('un peu lents : attendus, les compteurs ne bougent qu’une fois', async () => {
    await launch();
    H.slow = 600; arrive('1', 200, 'Foot ce soir'); arrive('1', 300, 'Météo'); H.counts = 0;
    const { count } = await timed((F) => F.getState().syncCounts(), 'Météo');
    expect(count).toBeGreaterThan(500);
    expect(H.marked).toEqual(['1:Foot ce soir']);
    expect(H.counts).toBe(1);
  });
});

describe('deux onglets, réglages impossibles à enregistrer', () => {
  /** Un second onglet, décalé d'une demi-minute ; le premier reste ouvert. */
  const two = async () => { const first = await launch(); await wait(30_000); await launch(); await wait(5_000); H.cutSave = true; return first; };

  it('l’article marqué par l’un, remis en non lu, n’est pas repris par l’autre', async () => {
    await two(); arrive('1', 200, 'Foot ce soir');
    for (let i = 0; i < 700 && !H.marked.length; i++) await wait(100);
    await wait(3_000); H.arts['1'].find((a) => a.n === 200)!.read = false;
    await wait(180_000);
    expect(H.marked).toEqual(['1:Foot ce soir']);
  });

  it('un mot retiré dans l’un n’est plus appliqué par l’autre', async () => {
    const first = await two();
    act(() => first.useUiStore.getState().setMutedWords([]));
    arrive('1', 200, 'Foot ce soir'); await wait(180_000);
    expect(H.marked).toEqual([]);
  });
});
