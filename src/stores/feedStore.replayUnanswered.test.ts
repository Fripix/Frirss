// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AxiosError } from 'axios';

/*
 * Un portail d'accès qui renvoie vers un AUTRE hôte (issue #47) bloque chaque
 * appel sans réponse, comme une panne réseau. Chaque rejeu comptait un essai
 * contre l'action, et après trois ouvertures elle était jetée : rien n'avait
 * atteint FreshRSS. Une demande restée sans réponse ne dit rien de l'action.
 *
 * Le stockage imité rend la file triée par clé, comme IndexedDB : l'ordre de
 * passage doit survivre à une relance.
 */
const idb = vi.hoisted(() => ({ queue: [] as Record<string, unknown>[] }));
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}), listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}), clearOfflineViews: vi.fn(async () => {}),
  queueGet: vi.fn(async () => structuredClone(idb.queue).sort((a, b) => (String(a.key) < String(b.key) ? -1 : 1))),
  queuePut: vi.fn(async (q: Record<string, unknown>[]) => { idb.queue = structuredClone(q); }),
}));
vi.mock('../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(), getStreamContents: vi.fn(),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  markAsRead: vi.fn(), markAsUnread: vi.fn(), markAsStarred: vi.fn(), removeStarred: vi.fn(),
  markAllAsRead: vi.fn(), getUnreadItemIds: vi.fn(), fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(),
  editFeed: vi.fn(), unsubscribeFeed: vi.fn(), getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(),
  setArticleLabel: vi.fn(), renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

const blocked = () => new AxiosError('Network Error', 'ERR_NETWORK');
const status = (s: number) => Object.assign(new Error(String(s)), { response: { status: s } });
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
const id = (n: number) => `a${String(n).padStart(3, '0')}`;
const act = (n: number, over: Record<string, unknown> = {}) => ({ key: `7@1|${id(n)}|read`, articleId: id(n), type: 'read', value: true, at: 1, attempts: 0, scope: '7@1', sourceId: 'feed/1', ...over });
const SESSION = { backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true } as never;
const article = (n: number) => ({ id: id(n), title: id(n), read: false, starred: false, labels: [], tags: [], sourceId: 'feed/1' }) as never;
const kept = () => idb.queue.map((a) => a.articleId as string).sort();

/** L'app rouverte : modules neufs, la file relue du stockage, son rejeu de départ. */
async function open(answer: (articleId: string) => Promise<void> = async () => {}) {
  vi.resetModules();
  const api = await import('../api/feeds');
  const sent: string[] = [];
  vi.mocked(api.markAsRead).mockImplementation((a) => { sent.push(String(a)); return answer(String(a)); });
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  const { useUiStore } = await import('./uiStore');
  useAuthStore.setState(SESSION); // la portée arrive : le rejeu part
  await flush();
  return { api, sent, useFeedStore, useAuthStore, useUiStore };
}

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  localStorage.clear();
  vi.clearAllMocks();
  idb.queue = [];
});

describe('rejeu : une demande restée sans réponse ne compte pas contre l’action', () => {
  it.each([
    ['portail vers un autre hôte, réseau coupé', () => blocked()],
    ['serveur muet : délai dépassé', () => new AxiosError('timeout of 75000ms exceeded', 'ECONNABORTED')],
    ['délai dépassé, autre code d’axios', () => new AxiosError('timeout', 'ETIMEDOUT')],
  ])('%s : dix ouvertures, rien de jeté, puis tout part', async (_name, err) => {
    idb.queue = [act(1), act(2)];
    for (let i = 0; i < 10; i++) {
      const { useFeedStore, useUiStore } = await open(() => Promise.reject(err()));
      expect(useFeedStore.getState().pendingActions).toBe(2);
      // Rien n'est annoncé comme perdu, et aucun message ne revient à chaque ouverture.
      expect(useFeedStore.getState().failedActions).toBe(0);
      expect(useUiStore.getState().toasts).toEqual([]);
    }
    expect(idb.queue.every((a) => a.attempts === 0)).toBe(true);
    const { sent, useFeedStore } = await open();
    expect(sent.sort()).toEqual([id(1), id(2)]);
    expect(useFeedStore.getState().pendingActions).toBe(0);
    expect(idb.queue).toEqual([]);
  });

  it('500 gestes dans le vide : trois demandes par rejeu, tout reste', async () => {
    idb.queue = Array.from({ length: 500 }, (_, i) => act(i));
    const { sent, useFeedStore } = await open(() => Promise.reject(blocked()));
    expect(sent).toHaveLength(3);
    expect(useFeedStore.getState().pendingActions).toBe(500);
    await useFeedStore.getState().replayQueue();
    expect(sent).toHaveLength(6);
    expect(new Set(sent).size).toBe(6); // jamais les mêmes en tête
    expect(idb.queue).toHaveLength(500);
  });

  it('une action toujours bloquée (extension) ne retient pas les autres, et ne passe plus la première', async () => {
    idb.queue = [act(0), act(1), act(2), act(3)];
    const only = (a: string) => (a === id(0) ? Promise.reject(blocked()) : Promise.resolve());
    let run = await open(only);
    expect(run.sent).toEqual([id(0), id(1), id(2), id(3)]);
    expect(kept()).toEqual([id(0)]);
    // Relancée avec de nouveaux gestes : la file relue est triée par clé, elle
    // remettrait l'action bloquée en tête.
    idb.queue.push(act(1), act(2));
    run = await open(only);
    expect(run.sent).toEqual([id(1), id(2), id(0)]);
    expect(kept()).toEqual([id(0)]);
  });

  it('sept actions toujours bloquées en tête, relances comprises : les bonnes partent quand même', async () => {
    idb.queue = Array.from({ length: 12 }, (_, i) => act(i));
    const bad = new Set([0, 1, 2, 3, 4, 5, 6].map(id));
    for (let i = 0; i < 3; i++) await open((a) => (bad.has(a) ? Promise.reject(blocked()) : Promise.resolve()));
    expect(kept()).toEqual([...bad]); // au plus une ouverture par groupe de trois
    expect(idb.queue.every((a) => a.attempts === 0)).toBe(true);
  });

  it('réseau instable, un appel sur deux : le rejeu va au bout, le reste part ensuite', async () => {
    idb.queue = Array.from({ length: 10 }, (_, i) => act(i));
    let n = 0;
    const { sent, useFeedStore } = await open(() => (n++ % 2 ? Promise.resolve() : Promise.reject(blocked())));
    expect(sent).toHaveLength(10);
    expect(idb.queue).toHaveLength(5);
    for (let i = 0; i < 3; i++) { n = 1; await useFeedStore.getState().replayQueue(); } // le premier passe, le suivant non…
    expect(idb.queue).toEqual([]);
  });

  it('geste fait pendant le rejeu : gardé, et plus récent que ce qui était en attente', async () => {
    idb.queue = [act(1), act(2)];
    let fail!: (e: unknown) => void;
    const { api, useFeedStore } = await open((a) => (a === id(1) ? new Promise((_, no) => { fail = no; }) : Promise.reject(blocked())));
    vi.mocked(api.markAsStarred).mockRejectedValue(blocked());
    await useFeedStore.getState().toggleStar(article(9));
    fail(blocked());
    await flush();
    expect(idb.queue.map((a) => `${a.articleId}:${a.type}:${a.attempts}`).sort()).toEqual([`${id(1)}:read:0`, `${id(2)}:read:0`, `${id(9)}:star:0`]);
  });

  it('déconnexion pendant le rejeu : la file reste entière pour ce compte', async () => {
    idb.queue = [act(1), act(2), act(3)];
    let fail!: (e: unknown) => void;
    const { sent, useFeedStore, useAuthStore } = await open(() => new Promise((_, no) => { fail = no; }));
    useAuthStore.setState({ backendToken: null, backendUser: null, activeServerId: null, isAuthenticated: false } as never);
    fail(blocked());
    await flush();
    expect(sent).toEqual([id(1)]);
    expect(kept()).toEqual([id(1), id(2), id(3)]);
    expect(useFeedStore.getState().failedActions).toBe(0);
  });

  it('gardée : le relevé suivant annonce toujours les vraies arrivées ; abandonnée : il se tait une fois', async () => {
    for (const [err, arrivals] of [[blocked, 5], [() => status(400), 0]] as const) {
      idb.queue = [act(1)];
      const { api, useFeedStore } = await open(() => Promise.reject(err()));
      useFeedStore.setState({ selectedFeed: { id: 'feed/1', title: 'x' } as never, unreadCounts: { 'feed/1': 3 }, newInView: 0, subscriptions: [{ id: 'feed/1', title: 'x' }] as never });
      vi.mocked(api.getUnreadCounts).mockResolvedValue([{ id: 'feed/1', count: 8, newestItemTimestampUsec: '0' }] as never);
      await useFeedStore.getState().syncCounts();
      expect(useFeedStore.getState().newInView).toBe(arrivals);
    }
  });
});

// Ce qui ne change pas : une réponse a été reçue, l'action peut être en cause.
describe('rejeu : une vraie réponse compte toujours', () => {
  it.each([500, 502, 503, 504])('%i : trois essais, puis l’abandon se dit', async (code) => {
    idb.queue = [act(1), act(2), act(3), act(4)];
    let run = await open(() => Promise.reject(status(code)));
    expect(run.sent).toHaveLength(4); // pas d'arrêt : le serveur répond
    expect(idb.queue.every((a) => a.attempts === 1)).toBe(true);
    run = await open(() => Promise.reject(status(code)));
    run = await open(() => Promise.reject(status(code)));
    expect(run.useFeedStore.getState().failedActions).toBe(4);
    expect(idb.queue).toEqual([]);
  });

  it('un refus (400) est abandonné aussitôt, sans arrêter les autres', async () => {
    idb.queue = [act(1), act(2)];
    const { useFeedStore } = await open((a) => (a === id(1) ? Promise.reject(status(400)) : Promise.resolve()));
    expect(idb.queue).toEqual([]);
    expect(useFeedStore.getState().failedActions).toBe(1);
  });

  it('page de FreshRSS en maintenance (200) : une réponse, donc un essai compté', async () => {
    idb.queue = [act(1)];
    await open(() => Promise.reject(new Error('FreshRSS answered with a page')));
    expect(idb.queue[0].attempts).toBe(1);
  });

  it('essais déjà comptés par une version précédente : gardés tels quels', async () => {
    idb.queue = [act(1, { attempts: 2 })];
    await open(() => Promise.reject(blocked()));
    expect(idb.queue[0].attempts).toBe(2);
    await open(() => Promise.reject(status(503)));
    expect(idb.queue).toEqual([]);
  });
});

/*
 * FriRSS arrêté derrière un proxy inverse : c'est lui qui répond 502, 503 ou
 * 504, et trois rejeux jetaient les gestes faits hors ligne. FriRSS marque ses
 * réponses ; une erreur sans marque ne vient pas de lui.
 */
describe('rejeu : une erreur qui ne vient pas de FriRSS ne compte pas contre l’action', () => {
  const known = () => localStorage.setItem('frirss_upstreamMark', '1'); // ce serveur a déjà marqué une réponse
  const outside = (code: number) => Object.assign(new Error(String(code)), { response: { status: code, headers: {}, data: '<html>Bad Gateway</html>' } });
  const marked = (code: number, mark: string) => Object.assign(new Error(String(code)), { response: { status: code, headers: { 'x-frirss-upstream': mark } } });

  it.each([500, 502, 503, 504, 521])('%i du proxy inverse : dix ouvertures, trois demandes à chaque fois, rien de jeté, puis tout part', async (code) => {
    known();
    idb.queue = Array.from({ length: 20 }, (_, i) => act(i));
    for (let i = 0; i < 10; i++) {
      const { sent, useFeedStore } = await open(() => Promise.reject(outside(code)));
      expect(sent).toHaveLength(3);
      expect(useFeedStore.getState().pendingActions).toBe(20);
      expect(useFeedStore.getState().failedActions).toBe(0);
    }
    expect(idb.queue.every((a) => a.attempts === 0)).toBe(true);
    const { sent } = await open();
    expect(new Set(sent).size).toBe(20);
    expect(idb.queue).toEqual([]);
  });

  it.each([['0', 502], ['0', 504], ['1', 500], ['1', 503]])('erreur marquée %s (%i) : trois essais, puis l’abandon se dit', async (mark, code) => {
    known();
    idb.queue = [act(1), act(2), act(3), act(4)];
    let run = await open(() => Promise.reject(marked(code, mark)));
    expect(run.sent).toHaveLength(4);
    run = await open(() => Promise.reject(marked(code, mark)));
    run = await open(() => Promise.reject(marked(code, mark)));
    expect(run.useFeedStore.getState().failedActions).toBe(4);
    expect(idb.queue).toEqual([]);
  });

  it('un refus (403) du proxy inverse reste un refus', async () => {
    known();
    idb.queue = [act(1), act(2)];
    const { useFeedStore } = await open(() => Promise.reject(outside(403)));
    expect(idb.queue).toEqual([]);
    expect(useFeedStore.getState().failedActions).toBe(2);
  });

  it('essais déjà comptés : le proxy inverse n’en ajoute pas, une vraie erreur si', async () => {
    known();
    idb.queue = [act(1, { attempts: 2 })];
    await open(() => Promise.reject(outside(502)));
    expect(idb.queue[0].attempts).toBe(2);
    await open(() => Promise.reject(marked(503, '1')));
    expect(idb.queue).toEqual([]);
  });
});

/*
 * Deux réponses 4xx qui ne sont pas un refus de l'action. Le 429 de FriRSS
 * (600 demandes par minute) : au-delà, toute la fin de la file partait en
 * quelques secondes, chaque action refusée aussitôt et jetée. Et le 404 d'un
 * proxy inverse sans route vers FriRSS, le temps de recréer son conteneur.
 */
describe('rejeu : « trop de demandes » et le 404 d’un proxy inverse ne jettent rien', () => {
  const known = () => localStorage.setItem('frirss_upstreamMark', '1');
  const answer = (code: number, headers: Record<string, string> = {}) => Object.assign(new Error(String(code)), { response: { status: code, headers, data: '' } });
  const many = (n: number) => Array.from({ length: n }, (_, i) => act(i));
  const limited = () => answer(429, { 'x-frirss-upstream': '0', 'retry-after': '40' });
  const noRoute = () => answer(404);

  it('30 gestes passent, puis 429 : trois demandes de plus, la fin est gardée, étoiles comprises, puis tout part', async () => {
    known();
    idb.queue = [...many(38), ...[38, 39].map((n) => act(n, { key: `7@1|${id(n)}|star`, type: 'star' }))];
    let left = 30;
    const { api, sent, useFeedStore } = await open(() => (left-- > 0 ? Promise.resolve() : Promise.reject(limited())));
    expect(sent).toHaveLength(33);
    expect(useFeedStore.getState().pendingActions).toBe(10);
    expect(useFeedStore.getState().failedActions).toBe(0);
    expect(idb.queue.every((a) => a.attempts === 0)).toBe(true);
    // La limite tient encore : le relevé, qui passe par la même, échoue aussi, et rien ne part.
    vi.mocked(api.getUnreadCounts).mockRejectedValue(limited());
    await useFeedStore.getState().syncCounts();
    expect(sent).toHaveLength(33);
    left = 100;
    vi.mocked(api.markAsStarred).mockResolvedValue(undefined as never);
    vi.mocked(api.getUnreadCounts).mockResolvedValue([] as never);
    await useFeedStore.getState().syncCounts();
    await flush();
    expect(idb.queue).toEqual([]);
    expect(new Set(sent).size).toBe(38);
    expect(vi.mocked(api.markAsStarred).mock.calls.map(([a]) => a).sort()).toEqual([id(38), id(39)]);
    expect(useFeedStore.getState().failedActions).toBe(0);
  });

  it.each([
    ['429 de FriRSS', limited],
    ['429 sans marque, d’un proxy inverse', () => answer(429)],
    ['404 d’un proxy inverse sans route', noRoute],
  ])('%s : dix ouvertures, trois demandes à chaque fois, rien de jeté, puis tout part', async (_name, err) => {
    known();
    idb.queue = many(20);
    for (let i = 0; i < 10; i++) {
      const { sent, useFeedStore, useUiStore } = await open(() => Promise.reject(err()));
      expect(sent).toHaveLength(3);
      expect(useFeedStore.getState().pendingActions).toBe(20);
      expect(useFeedStore.getState().failedActions).toBe(0);
      expect(useUiStore.getState().toasts).toEqual([]);
    }
    expect(idb.queue.every((a) => a.attempts === 0)).toBe(true);
    const { sent } = await open();
    expect(new Set(sent).size).toBe(20);
    expect(idb.queue).toEqual([]);
  });

  it('429 d’un serveur qui n’a jamais marqué ses réponses : gardé aussi', async () => {
    idb.queue = many(5);
    const { sent } = await open(() => Promise.reject(answer(429)));
    expect(sent).toHaveLength(3);
    expect(idb.queue).toHaveLength(5);
  });

  it('les compteurs répondent, les écritures jamais : trois envois par relevé, pas un de plus', async () => {
    known();
    for (const err of [limited, noRoute]) {
      idb.queue = many(10);
      const { api, sent, useFeedStore } = await open(() => Promise.reject(err()));
      vi.mocked(api.getUnreadCounts).mockClear();
      vi.mocked(api.getUnreadCounts).mockResolvedValue([] as never);
      for (let i = 1; i <= 4; i++) {
        await useFeedStore.getState().syncCounts();
        await flush();
        expect(sent).toHaveLength(3 + 3 * i);
        expect(api.getUnreadCounts).toHaveBeenCalledTimes(i);
      }
      expect(idb.queue).toHaveLength(10);
    }
  });

  it.each([
    ['404 de FriRSS', () => answer(404, { 'x-frirss-upstream': '0' })],
    ['403 du proxy inverse', () => answer(403)],
    ['400 de FreshRSS', () => answer(400, { 'x-frirss-upstream': '1' })],
  ])('%s : un vrai refus, abandonné aussitôt et annoncé', async (_name, err) => {
    known();
    idb.queue = many(4);
    const { sent, useFeedStore } = await open(() => Promise.reject(err()));
    expect(sent).toHaveLength(4);
    expect(idb.queue).toEqual([]);
    expect(useFeedStore.getState().failedActions).toBe(4);
  });

  // FreshRSS joint par son adresse publique, son conteneur en cours de
  // recréation : le proxy inverse répond à sa place, et FriRSS relaie avec `1`.
  // L'API de FreshRSS, elle, n'envoie jamais de 404.
  it('404 relayé par FriRSS (`1`) : FreshRSS n’a rien dit, la file est gardée puis envoyée', async () => {
    known();
    idb.queue = many(20);
    const { sent, useFeedStore } = await open(() => Promise.reject(answer(404, { 'x-frirss-upstream': '1' })));
    expect(sent).toHaveLength(3);
    expect(idb.queue).toHaveLength(20);
    expect(idb.queue.every((a) => a.attempts === 0)).toBe(true);
    expect(useFeedStore.getState().failedActions).toBe(0);
    const back = await open();
    expect(new Set(back.sent).size).toBe(20);
    expect(idb.queue).toEqual([]);
  });

  it('404 d’un serveur qui n’a jamais marqué ses réponses : un refus, comme avant', async () => {
    idb.queue = many(4);
    const { useFeedStore } = await open(() => Promise.reject(noRoute()));
    expect(idb.queue).toEqual([]);
    expect(useFeedStore.getState().failedActions).toBe(4);
  });

  it('un essai déjà compté (5xx) reste compté, sans qu’un 429 ou un 404 en ajoute', async () => {
    known();
    for (const err of [limited, noRoute]) {
      idb.queue = [act(1, { attempts: 2 })];
      await open(() => Promise.reject(err()));
      expect(idb.queue[0].attempts).toBe(2);
    }
  });

  it('une file pour deux serveurs : celle de l’autre ne part pas et ne bouge pas', async () => {
    known();
    const other = [1, 2].map((n) => act(n, { key: `7@2|${id(n)}|read`, scope: '7@2' }));
    idb.queue = [...many(5), ...other];
    const { sent, useFeedStore } = await open(() => Promise.reject(limited()));
    expect(sent).toHaveLength(3);
    expect(useFeedStore.getState().pendingActions).toBe(5);
    expect(idb.queue.filter((a) => a.scope === '7@2')).toEqual(other);
    await open();
    expect(idb.queue).toEqual(other);
  });

  it('deux onglets limités ensemble : la file rangée reste entière, puis part', async () => {
    known();
    idb.queue = many(8);
    const first = await open(() => Promise.reject(limited()));
    const second = await open(() => Promise.reject(limited()));
    expect(idb.queue).toHaveLength(8);
    for (const tab of [first, second]) {
      vi.mocked(tab.api.markAsRead).mockResolvedValue(undefined as never);
      vi.mocked(tab.api.getUnreadCounts).mockResolvedValue([] as never);
      await tab.useFeedStore.getState().syncCounts();
      await flush();
      expect(tab.useFeedStore.getState().pendingActions).toBe(0);
    }
    expect(idb.queue).toEqual([]);
  });

  it('un geste contraire fait hors ligne après un envoi limité part quand même : le premier état a pu arriver', async () => {
    known();
    idb.queue = [act(1)];
    const { api, useFeedStore } = await open(() => Promise.reject(limited()));
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    vi.mocked(api.markAsUnread).mockRejectedValue(blocked());
    await useFeedStore.getState().toggleRead({ ...(article(1) as object), read: true } as never);
    expect(idb.queue.map((a) => a.value)).toEqual([false]);
  });

  // En ligne, rien ne change : le geste refusé est remis comme avant et le dit.
  it('geste fait en ligne qui reçoit un 429 ou un 404 sans marque : annulé avec son message, pas mis en file', async () => {
    known();
    const { api, useFeedStore, useUiStore } = await open();
    for (const err of [limited, noRoute]) {
      useUiStore.setState({ toasts: [] });
      vi.mocked(api.markAsStarred).mockRejectedValueOnce(err());
      useFeedStore.setState({ articles: [article(3)] });
      await useFeedStore.getState().toggleStar(article(3));
      expect(useFeedStore.getState().articles[0].starred).toBe(false);
      expect(useUiStore.getState().toasts.map((t) => t.message)).toEqual(['toast.changeUndone']);
      expect(idb.queue).toEqual([]);
    }
  });
});

/*
 * Le réseau annoncé revenu un instant trop tôt : le rejeu s'arrêtait sur trois
 * demandes sans réponse, et rien ne le relançait tant que l'app restait
 * ouverte. Le relevé des compteurs (toutes les minutes, au retour sur l'onglet,
 * en tirant la liste) prouve que FreshRSS répond de nouveau : il le reprend.
 */
describe('reprise : le relevé qui aboutit relance ce qui est resté sans réponse', () => {
  const OUT = { backendToken: null, backendUser: null, activeServerId: null, isAuthenticated: false } as never;
  /**
   * Un FreshRSS imité : 30 non-lus, moins ce qu'il a reçu ; `up`, ce qui répond.
   * Un nombre : autant de gestes faits ici, puis le rejeu d'un `online` venu trop
   * tôt. Une file : celle d'une session précédente, l'app rouverte (compteurs du
   * serveur à l'écran).
   */
  async function world(pending: number | Record<string, unknown>[]) {
    idb.queue = typeof pending === 'number' ? [] : pending;
    const server = { read: new Set<string>(), total: 30, up: { counts: true, writes: false } };
    const run = await open((a) => { if (!server.up.writes) return Promise.reject(blocked()); server.read.add(a); return Promise.resolve(); });
    const { api, useFeedStore } = run;
    vi.mocked(api.getUnreadCounts).mockImplementation(async () => {
      if (!server.up.counts) throw blocked();
      return [{ id: 'feed/1', count: server.total - server.read.size, newestItemTimestampUsec: '0' }] as never;
    });
    vi.mocked(api.getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
    useFeedStore.setState({
      selectedFeed: { id: 'feed/1', title: 'x' } as never, subscriptions: [{ id: 'feed/1', title: 'x' }] as never,
      unreadCounts: { 'feed/1': 30 }, newInView: 0,
    });
    if (typeof pending === 'number') {
      for (let i = 0; i < pending; i++) await useFeedStore.getState().toggleRead(article(i));
      await useFeedStore.getState().replayQueue();
      expect(useFeedStore.getState().unreadCounts['feed/1']).toBe(30 - pending);
    }
    const shown: number[] = [];
    useFeedStore.subscribe((s, p) => { if (s.unreadCounts !== p.unreadCounts) shown.push(s.unreadCounts['feed/1']); });
    const poll = async () => { await useFeedStore.getState().syncCounts(); await flush(); };
    const readings = () => vi.mocked(api.getUnreadCounts).mock.calls.length;
    run.sent.length = 0;
    return { ...run, server, shown, poll, readings };
  }
  const many = (n: number) => Array.from({ length: n }, (_, i) => act(i));

  it.each([1, 2, 3, 20])('%i geste(s) : reçus au premier relevé qui aboutit, sans que le compteur remonte', async (n) => {
    const w = await world(n);
    w.server.up.writes = true;
    await w.poll();
    expect(w.server.read.size).toBe(n);
    expect(w.useFeedStore.getState().pendingActions).toBe(0);
    expect(idb.queue).toEqual([]);
    expect(w.shown.every((c) => c === 30 - n)).toBe(true);
    expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(30 - n);
    expect(w.useFeedStore.getState().newInView).toBe(0);
    expect(w.readings()).toBe(2); // le relevé, puis un seul de plus
    await w.poll();
    expect(w.readings()).toBe(3); // plus rien en attente : un relevé ordinaire
    expect(w.sent).toHaveLength(n);
  });

  it('500 gestes : tous partent en une reprise, une fois chacun', async () => {
    const w = await world(many(500));
    w.server.up.writes = true;
    await w.poll();
    expect(w.sent).toHaveLength(500);
    expect(new Set(w.sent).size).toBe(500);
    expect(w.readings()).toBe(2);
    expect(w.useFeedStore.getState().pendingActions).toBe(0);
  });

  it('relevé en échec : rien ne part', async () => {
    const w = await world(many(40));
    w.server.up = { counts: false, writes: true };
    await w.poll();
    expect(w.sent).toEqual([]);
    expect(w.useFeedStore.getState().pendingActions).toBe(40);
  });

  it('les compteurs répondent, les écritures jamais : trois envois par relevé, aucun relevé de plus, rien de jeté', async () => {
    const w = await world(many(40));
    for (let i = 1; i <= 10; i++) {
      await w.poll();
      expect(w.sent).toHaveLength(3 * i);
      expect(w.readings()).toBe(i);
    }
    expect(idb.queue).toHaveLength(40);
    expect(idb.queue.every((a) => a.attempts === 0)).toBe(true);
    expect(w.useFeedStore.getState().failedActions).toBe(0);
  });

  it('une action bloquée pour toujours : un envoi par relevé, et les vraies arrivées sont annoncées', async () => {
    const w = await world(many(1));
    await w.poll();
    w.useFeedStore.setState({ newInView: 0 });
    for (let i = 1; i <= 5; i++) {
      w.server.total += 2;
      await w.poll();
      expect(w.useFeedStore.getState().newInView).toBe(2 * i); // chacune comptée une fois
      expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(30 + 2 * i);
    }
    expect(w.sent).toHaveLength(6);
    expect(w.readings()).toBe(6);
  });

  it('une bloquée, une nouvelle à chaque relevé : un seul relevé de plus, sans boucle', async () => {
    const w = await world(many(2));
    vi.mocked(w.api.markAsRead).mockImplementation((a) => { w.sent.push(String(a)); return String(a) === id(0) ? Promise.reject(blocked()) : Promise.resolve(); });
    await w.poll();
    expect(w.sent).toEqual([id(0), id(1)]);
    expect(w.readings()).toBe(2);
    expect(kept()).toEqual([id(0)]);
  });

  // Une réponse (5xx) compte un essai : trois minutes de reprises jetteraient l'action.
  it('une action qui reçoit un 503 n’est pas reprise à chaque relevé, même si une autre reste sans réponse', async () => {
    const w = await world([act(0), act(1)]);
    vi.mocked(w.api.markAsRead).mockImplementation((a) => { w.sent.push(String(a)); return Promise.reject(String(a) === id(0) ? blocked() : status(503)); });
    for (let i = 0; i < 6; i++) await w.poll();
    expect(w.sent.filter((a) => a === id(1))).toHaveLength(1);
    expect(kept()).toEqual([id(0), id(1)]);
    // Le retour du réseau ou une ouverture la renvoie, comme avant.
    await w.useFeedStore.getState().replayQueue();
    expect(w.sent.filter((a) => a === id(1))).toHaveLength(2);
  });

  it('seulement des 5xx : les relevés ne relancent rien', async () => {
    idb.queue = [act(1)];
    const { api, sent, useFeedStore } = await open(() => Promise.reject(status(503)));
    vi.mocked(api.getUnreadCounts).mockResolvedValue([] as never);
    for (let i = 0; i < 5; i++) { await useFeedStore.getState().syncCounts(); await flush(); }
    expect(sent).toHaveLength(1);
    expect(kept()).toEqual([id(1)]);
  });

  it('déconnexion : le relevé suivant ne relance rien, et la file attend ce compte', async () => {
    const w = await world(many(2));
    w.server.up.writes = true;
    w.useAuthStore.setState(OUT);
    await w.poll();
    expect(w.sent).toEqual([]);
    expect(kept()).toEqual([id(0), id(1)]);
  });

  it.each([
    ['autre serveur', { activeServerId: '2' }],
    ['autre compte', { backendUser: { id: 8 } }],
  ])('%s : les relevés n’y reprennent rien ; au retour, tout part une fois', async (_name, change) => {
    const w = await world(many(2));
    w.server.up.writes = true;
    w.useAuthStore.setState(change as never);
    await flush();
    await w.poll();
    expect(w.sent).toEqual([]);
    expect(w.readings()).toBe(1);
    w.useAuthStore.setState(SESSION);
    await flush();
    await w.poll();
    expect(w.sent.sort()).toEqual([id(0), id(1)]);
  });

  it('serveur changé pendant la reprise : le suivant garde ses propres compteurs, relevés sans attendre', async () => {
    const w = await world(many(2));
    let fail!: (e: unknown) => void;
    vi.mocked(w.api.markAsRead).mockImplementation((a) => { w.sent.push(String(a)); return new Promise((_, no) => { fail = no; }); });
    await w.poll();
    w.useAuthStore.setState({ activeServerId: '2' } as never);
    w.useFeedStore.setState({ unreadCounts: {} });
    vi.mocked(w.api.getUnreadCounts).mockResolvedValue([{ id: 'feed/1', count: 4 }] as never);
    await w.poll();
    expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(4);
    fail(blocked());
    await flush();
    expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(4);
    expect(w.sent).toHaveLength(1);
    expect(kept()).toEqual([id(0), id(1)]);
  });

  it('le retour du réseau et le relevé au même moment : chaque action part une fois', async () => {
    const w = await world(many(5));
    w.server.up.writes = true;
    const { syncCounts, replayQueue } = w.useFeedStore.getState();
    await Promise.all([replayQueue(), syncCounts(), replayQueue(), syncCounts()]);
    await flush();
    expect(w.sent.sort()).toEqual(many(5).map((a) => a.articleId));
  });

  it('deux relevés au même moment (minuterie et retour sur l’onglet) : une reprise, le compteur ne remonte pas', async () => {
    const w = await world(3);
    w.server.up.writes = true;
    await Promise.all([w.poll(), w.poll()]);
    expect(w.sent).toHaveLength(3);
    expect(w.shown.every((c) => c === 27)).toBe(true);
    expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(27);
    expect(w.useFeedStore.getState().newInView).toBe(0);
  });

  it('relevés pendant une reprise longue : ni second envoi, ni remontée du compteur', async () => {
    const w = await world(3);
    const go: (() => void)[] = [];
    vi.mocked(w.api.markAsRead).mockImplementation((a) => { w.sent.push(String(a)); return new Promise((ok) => { go.push(() => { w.server.read.add(String(a)); ok(); }); }); });
    await w.poll();
    await w.poll();
    expect(w.sent).toHaveLength(1);
    for (let i = 0; i < 3; i++) { go[i](); await flush(); }
    expect(w.shown.every((c) => c === 27)).toBe(true);
    expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(27);
    expect(w.useFeedStore.getState().pendingActions).toBe(0);
  });

  it('FreshRSS muet aux écritures, trois minutes d’attente : les arrivées de ces minutes sont annoncées, une fois', async () => {
    const w = await world(many(1));
    await w.poll();
    let fail!: (e: unknown) => void;
    vi.mocked(w.api.markAsRead).mockImplementationOnce(() => new Promise((_, no) => { fail = no; }));
    await w.poll();
    for (let i = 0; i < 3; i++) { w.server.total += 1; await w.poll(); }
    fail(new AxiosError('timeout', 'ECONNABORTED'));
    await flush();
    await w.poll();
    await w.poll();
    expect(w.useFeedStore.getState().newInView).toBe(3);
    expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(33);
  });

  it('geste fait pendant la reprise : son compteur ne revient pas en arrière, et il part au relevé suivant', async () => {
    const w = await world(1);
    let fail!: (e: unknown) => void;
    vi.mocked(w.api.markAsRead).mockImplementationOnce(() => new Promise((_, no) => { fail = no; }));
    await w.poll();
    await w.useFeedStore.getState().toggleRead(article(9)); // sans réponse non plus : en file
    expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(28);
    fail(blocked());
    await flush();
    expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(28);
    expect(kept()).toEqual([id(0), id(9)]);
    w.server.up.writes = true;
    await w.poll();
    expect(kept()).toEqual([]);
    expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(28);
    expect(w.useFeedStore.getState().newInView).toBe(0);
  });

  // Le navigateur se dit en ligne tout du long : aucun `online`, aucun rejeu.
  it('un seul geste direct sans réponse, sans aucun rejeu depuis : le relevé suivant l’envoie', async () => {
    const w = await world([]);
    await w.useFeedStore.getState().toggleRead(article(9));
    expect(kept()).toEqual([id(9)]);
    w.server.up.writes = true;
    await w.poll();
    expect(w.server.read.has(id(9))).toBe(true);
    expect(w.useFeedStore.getState().pendingActions).toBe(0);
  });

  it('FriRSS redémarre derrière son proxy inverse (502) : le geste attend, puis part au premier relevé qui aboutit', async () => {
    localStorage.setItem('frirss_upstreamMark', '1');
    const w = await world(0);
    const gone = Object.assign(new Error('502'), { response: { status: 502, headers: {}, data: '<html>' } });
    vi.mocked(w.api.markAsRead).mockRejectedValue(gone);
    for (let i = 0; i < 4; i++) await w.useFeedStore.getState().toggleRead(article(i));
    await flush();
    expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(26);
    // Les compteurs répondent, les écritures pas encore : trois demandes par relevé, sans relevé de plus.
    vi.mocked(w.api.markAsRead).mockClear();
    await w.poll();
    expect(w.api.markAsRead).toHaveBeenCalledTimes(3);
    expect(w.readings()).toBe(1);
    expect(w.useFeedStore.getState().pendingActions).toBe(4);
    w.shown.length = 0;
    vi.mocked(w.api.markAsRead).mockImplementation(async (a) => { w.server.read.add(String(a)); });
    await w.poll();
    expect(w.server.read.size).toBe(4);
    expect(w.useFeedStore.getState().pendingActions).toBe(0);
    expect(w.useFeedStore.getState().failedActions).toBe(0);
    expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(26);
    expect(w.shown.every((c) => c === 26)).toBe(true);
  });

  it('portail passé dans un autre onglet : la reprise repart d’ici', async () => {
    idb.queue = many(2);
    let page = true;
    const { api, sent, useFeedStore } = await open(async () => { if (page) throw new (await import('../lib/outerAuth')).PortalPageError(); });
    expect(sent).toHaveLength(1); // une page : inutile d'essayer la suivante
    page = false;
    vi.mocked(api.getUnreadCounts).mockResolvedValue([] as never);
    await useFeedStore.getState().syncCounts();
    await flush();
    expect(kept()).toEqual([]);
  });

  it('retour sur l’onglet, tirer la liste : la liste n’attend pas la reprise', async () => {
    const w = await world(many(1));
    let fail!: (e: unknown) => void;
    vi.mocked(w.api.markAsRead).mockImplementationOnce(() => new Promise((_, no) => { fail = no; }));
    await w.useFeedStore.getState().silentRefresh();
    expect(w.api.getStreamContents).toHaveBeenCalled();
    fail(blocked());
    await flush();
    expect(kept()).toEqual([id(0)]);
  });

  it('articles arrivés que la liste relue montre déjà : pas annoncés après la reprise', async () => {
    const w = await world(2);
    w.server.up.writes = true;
    w.server.total += 3;
    await w.useFeedStore.getState().silentRefresh();
    await flush();
    expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(31);
    expect(w.useFeedStore.getState().newInView).toBe(0);
  });

  it('vue tirée au hasard : la reprise a lieu, la liste et la pastille ne bougent pas', async () => {
    const w = await world(many(2));
    w.server.up.writes = true;
    const articles = [article(20)];
    w.useFeedStore.setState({ randomView: true, articles });
    await w.poll();
    expect(kept()).toEqual([]);
    expect(w.useFeedStore.getState().articles).toBe(articles);
    expect(w.useFeedStore.getState().newInView).toBe(0);
  });

  it('actualisation des flux en cours (un relevé toutes les 3 s) : pas de reprise à ce rythme', async () => {
    const w = await world(many(1));
    w.useFeedStore.setState({ refreshPhase: 'running' });
    for (let i = 0; i < 5; i++) await w.poll();
    expect(w.sent).toEqual([]);
    w.useFeedStore.setState({ refreshPhase: 'idle' });
    await w.poll();
    expect(w.sent).toHaveLength(1);
  });

  it('un abandon déjà annoncé le reste : la reprise ne l’efface pas', async () => {
    idb.queue = [act(1), act(2)];
    const { api, useFeedStore } = await open((a) => Promise.reject(a === id(1) ? status(400) : blocked()));
    expect(useFeedStore.getState().failedActions).toBe(1);
    vi.mocked(api.getUnreadCounts).mockResolvedValue([] as never);
    await useFeedStore.getState().syncCounts();
    await flush();
    expect(useFeedStore.getState().failedActions).toBe(1);
  });

  it('compteurs encore inconnus : affichés tout de suite, sans attendre la reprise', async () => {
    const w = await world(many(1));
    w.useFeedStore.setState({ unreadCounts: {} });
    vi.mocked(w.api.markAsRead).mockImplementationOnce(() => new Promise(() => {}));
    await w.poll();
    expect(w.useFeedStore.getState().unreadCounts['feed/1']).toBe(30);
  });
});
