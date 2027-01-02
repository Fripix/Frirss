// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError } from 'axios';

/*
 * Réseau muet : la demande part, rien ne répond, le navigateur se croit en ligne.
 * Un geste n'entrait en file qu'à l'échec de sa demande, 75 s plus tard : app
 * fermée, rechargée ou tuée avant, il était perdu, affiché comme fait.
 *
 * Chaque `open()` est une page neuve sur le même appareil (base et `localStorage`
 * communs) ; `kill()` la tue, avec ses écouteurs, ses verrous et ses demandes.
 */
const idb = vi.hoisted(() => ({ queue: [] as Record<string, unknown>[], hold: null as Promise<void> | null }));
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}), listsWithoutSource: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}), clearOfflineViews: vi.fn(async () => {}),
  queueGet: vi.fn(async () => structuredClone(idb.queue).sort((a, b) => (String(a.key) < String(b.key) ? -1 : 1))),
  queuePut: vi.fn(async (q: Record<string, unknown>[]) => { const copy = structuredClone(q); await idb.hold; idb.queue = copy; }),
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

const PREFIX = 'frirss-flying:';
const LATER = 'user/-/label/À lire plus tard';
const IA = 'user/-/label/IA';
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };
const SESSION = { backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true };
const article = (n: number, over: Record<string, unknown> = {}) => ({ id: `a${n}`, title: `a${n}`, read: false, starred: false, labels: [], tags: [], sourceId: 'feed/1', ...over }) as never;
const slots = () => Object.keys(localStorage).filter((k) => k.startsWith(PREFIX));
const queued = (n: number, over: Record<string, unknown> = {}) => ({ key: `7@1|a${n}|read`, articleId: `a${n}`, type: 'read', value: true, at: 1, attempts: 0, scope: '7@1', sourceId: 'feed/1', ...over });
type Answer = () => Promise<void>;
const mute: Answer = () => new Promise(() => {});
const ok: Answer = async () => {};
const down: Answer = () => Promise.reject(new AxiosError('Network Error', 'ERR_NETWORK'));

/** Verrous du navigateur, rendus à la mort de la page qui les tient. */
let acting = 0;
const held = new Map<string, number>();
let waiting: { name: string; page: number; run: () => void }[] = [];
function grant(name: string) {
  const i = held.has(name) ? -1 : waiting.findIndex((w) => w.name === name);
  if (i >= 0) waiting.splice(i, 1)[0].run();
}
const fakeLocks = {
  request(name: string, a: unknown, b?: unknown) {
    const page = acting;
    const options = (b ? a : {}) as { ifAvailable?: boolean };
    const callback = (b ?? a) as (lock: unknown) => Promise<unknown>;
    if (held.has(name) && options.ifAvailable) return Promise.resolve(callback(null));
    return new Promise((resolve, reject) => {
      const run = () => {
        held.set(name, page);
        Promise.resolve(callback({ name })).then(resolve, reject).finally(() => { if (held.get(name) === page) held.delete(name); grant(name); });
      };
      waiting.push({ name, page, run });
      grant(name);
    });
  },
};
const setLocks = (locks: unknown) => Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
let visibility = 'visible';

let pages = 0;
const closers: (() => void)[] = [];
async function open(answer: Answer, { session = SESSION as Record<string, unknown>, signIn = true } = {}) {
  const page = ++pages;
  acting = page;
  visibility = 'visible';
  const listeners: [EventTarget, string, EventListener][] = [];
  for (const target of [window, document] as EventTarget[]) {
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: EventListener) => { listeners.push([target, type, fn]); }) as never);
  }
  vi.resetModules();
  const api = await import('../api/feeds');
  const net = { answer };
  const sent: string[] = [];
  const on = (name: string) => (id: unknown) => { sent.push(`${name}:${String(id)}`); return net.answer(); };
  vi.mocked(api.markAsRead).mockImplementation(on('lu') as never);
  vi.mocked(api.markAsUnread).mockImplementation(on('non lu') as never);
  vi.mocked(api.markAsStarred).mockImplementation(on('étoile') as never);
  vi.mocked(api.removeStarred).mockImplementation(on('sans étoile') as never);
  vi.mocked(api.setArticleLabel).mockImplementation(((id: string, label: string, add: boolean) => { sent.push(`${add ? '+' : '-'}${label.split('/').pop()}:${id}`); return net.answer(); }) as never);
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  vi.mocked(window.addEventListener).mockRestore();
  vi.mocked(document.addEventListener).mockRestore();
  if (signIn) useAuthStore.setState(session as never);
  await flush();
  const only = (type: string, target: EventTarget) => { acting = page; for (const [t, k, fn] of listeners) if (t === target && k === type) fn.call(t, new Event(type)); };
  const view = (state: string) => { visibility = state; only('visibilitychange', document); };
  const kill = () => {
    listeners.length = 0;
    waiting = waiting.filter((w) => w.page !== page);
    for (const [name, p] of [...held]) if (p === page) { held.delete(name); grant(name); }
    visibility = 'visible';
  };
  closers.push(kill);
  return {
    sent, net, store: useFeedStore.getState, set: useFeedStore.setState, auth: useAuthStore,
    hide: () => view('hidden'), show: () => view('visible'), pagehide: () => only('pagehide', window), kill,
    /** Le système tue l'app cachée, ou l'utilisateur la ferme. */
    close: () => { view('hidden'); only('pagehide', window); kill(); },
  };
}

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  setLocks(fakeLocks);
  localStorage.clear();
  idb.queue = [];
  idb.hold = null;
  held.clear();
  waiting = [];
});
afterEach(() => {
  for (const close of closers.splice(0)) close();
  setLocks(undefined);
  vi.restoreAllMocks();
});

describe('geste sans réponse, page fermée avant', () => {
  it.each([
    ['article ouvert', 'lu:a1', (s: never) => (s as { selectArticle: (a: never) => void }).selectArticle(article(1))],
    ['✓ lu', 'lu:a1', (s: never) => void (s as { toggleRead: (a: never) => void }).toggleRead(article(1))],
    ['remis en non lu', 'non lu:a1', (s: never) => void (s as { toggleRead: (a: never) => void }).toggleRead(article(1, { read: true }))],
    ['étoile', 'étoile:a1', (s: never) => void (s as { toggleStar: (a: never) => void }).toggleStar(article(1))],
    ['étoile retirée', 'sans étoile:a1', (s: never) => void (s as { toggleStar: (a: never) => void }).toggleStar(article(1, { starred: true }))],
    ['à lire plus tard', `+${LATER.split('/').pop()}:a1`, (s: never) => void (s as { toggleReadLater: (a: never) => void }).toggleReadLater(article(1))],
    ['étiquette', '+IA:a1', (s: never) => void (s as { toggleArticleLabel: (a: never, l: string) => void }).toggleArticleLabel(article(1), IA)],
  ])('%s : envoyé une seule fois à la réouverture', async (_name, expected, act) => {
    const a = await open(mute);
    act(a.store() as never);
    await flush();
    expect(a.sent).toEqual([expected]);
    a.close();
    const b = await open(ok);
    expect(b.sent).toEqual([expected]);
    expect(b.store().pendingActions).toBe(0);
    expect(slots()).toEqual([]);
    b.close();
    expect((await open(ok)).sent).toEqual([]);
  });

  it('rechargée, sans passage en arrière-plan annoncé', async () => {
    const a = await open(mute);
    void a.store().toggleStar(article(1));
    a.pagehide();
    a.kill();
    expect((await open(ok)).sent).toEqual(['étoile:a1']);
  });

  it('rechargée (`pagehide` puis « cachée ») : aucun verrou n’est pris, la page suivante n’attend rien', async () => {
    const a = await open(mute);
    void a.store().toggleStar(article(1));
    a.pagehide();
    a.hide();
    expect(held.size + waiting.length).toBe(0);
  });

  it('à l’écran, rien ne s’écrit, quel que soit le nombre de gestes ; cachée sans geste en route, non plus', async () => {
    const write = vi.spyOn(Storage.prototype, 'setItem');
    const mine = () => write.mock.calls.filter(([k]) => k.startsWith(PREFIX)).length;
    const a = await open(ok);
    for (let n = 1; n <= 50; n++) await a.store().toggleStar(article(n));
    a.net.answer = mute;
    for (let n = 51; n <= 60; n++) void a.store().toggleStar(article(n));
    await flush();
    expect(mine()).toBe(0);
    a.hide();
    expect(mine()).toBe(1); // dix gestes, une écriture
    a.kill();
    localStorage.clear();
    const b = await open(ok);
    write.mockClear();
    await b.store().toggleStar(article(1));
    b.close();
    expect(mine()).toBe(0);
  });

  it('lu puis non lu sur le même article : seul le dernier part', async () => {
    const a = await open(mute);
    void a.store().toggleRead(article(1));
    void a.store().toggleRead(article(1, { read: true }));
    void a.store().toggleStar(article(1));
    await flush();
    a.close();
    expect((await open(ok)).sent.sort()).toEqual(['non lu:a1', 'étoile:a1'].sort());
  });

  it('une étiquette qui existait garde sa marque, pour dire si l’envoi la recrée', async () => {
    const a = await open(mute);
    a.set({ labels: [{ id: IA }] as never });
    void a.store().toggleArticleLabel(article(1), IA);
    a.close();
    await open(mute);
    expect(idb.queue).toMatchObject([{ labelId: IA, listed: true }]);
  });

  it('réseau toujours muet à la réouverture, refermée encore : le geste tient', async () => {
    const a = await open(mute);
    void a.store().toggleStar(article(1));
    a.close();
    const b = await open(mute);
    expect(b.store().pendingActions).toBe(1);
    b.close();
    expect((await open(ok)).sent).toEqual(['étoile:a1']);
  });

  it('fermée pendant l’écriture de la file : le geste qui venait d’échouer est gardé', async () => {
    const a = await open(down);
    let done = () => {};
    idb.hold = new Promise((r) => { done = r; });
    void a.store().toggleStar(article(1));
    await flush();
    a.close();
    vi.mocked((await import('../lib/offlineStore')).queuePut).mockClear();
    idb.queue = []; // la transaction n'a pas abouti
    idb.hold = null;
    expect((await open(ok)).sent).toEqual(['étoile:a1']);
    done();
  });
});

describe('la réponse arrive après coup', () => {
  it('pendant que la page est cachée : rien n’est renvoyé, les autres gestes restent gardés', async () => {
    const a = await open(mute);
    const answers: (() => void)[] = [];
    a.net.answer = () => new Promise((r) => { answers.push(r); });
    void a.store().toggleStar(article(1));
    void a.store().toggleStar(article(2));
    a.hide();
    answers[0]();
    await flush();
    a.kill();
    expect((await open(ok)).sent).toEqual(['étoile:a2']);
  });

  it('refusé par FreshRSS pendant ce temps : pas renvoyé', async () => {
    const a = await open(mute);
    let refuse = () => {};
    a.net.answer = () => new Promise((_, no) => { refuse = () => no(Object.assign(new Error('403'), { response: { status: 403 } })); });
    void a.store().toggleStar(article(1));
    a.hide();
    refuse();
    await flush();
    expect(slots()).toEqual([]);
    a.kill();
    expect((await open(ok)).sent).toEqual([]);
  });

  it('de retour à l’écran : l’emplacement disparaît, un seul envoi', async () => {
    const a = await open(mute);
    void a.store().toggleStar(article(1));
    a.hide();
    expect(slots()).toHaveLength(1);
    a.show();
    await flush();
    expect(slots()).toEqual([]);
    expect(a.sent).toEqual(['étoile:a1']);
  });

  it('le premier geste échoue page cachée, le contraire est encore en route : c’est lui qui part', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    const a = await open(mute);
    let fail = () => {};
    a.net.answer = () => new Promise((_, no) => { fail = () => { a.net.answer = mute; no(new AxiosError('Network Error', 'ERR_NETWORK')); }; });
    void a.store().toggleRead(article(1));
    void a.store().toggleRead(article(1, { read: true }));
    a.hide();
    vi.spyOn(Date, 'now').mockReturnValue(5000);
    fail();
    await flush();
    expect(idb.queue).toMatchObject([{ value: true, at: 5000 }]);
    a.kill();
    expect((await open(ok)).sent).toEqual(['non lu:a1']);
  });
});

describe('avec la file déjà là', () => {
  it('une file de la 1.12.0 : gardée, et le geste plus récent l’emporte sur le même article', async () => {
    idb.queue = [queued(1), queued(2)];
    const a = await open(mute);
    void a.store().toggleRead(article(1, { read: true }));
    a.close();
    expect((await open(ok)).sent.sort()).toEqual(['lu:a2', 'non lu:a1']);
  });

  it('une action mise en file plus tard par un autre onglet n’est pas écrasée', async () => {
    const a = await open(mute);
    void a.store().toggleRead(article(1));
    a.close();
    idb.queue = [queued(1, { value: false, at: Date.now() + 1000 })];
    expect((await open(ok)).sent).toEqual(['non lu:a1']);
  });

  it('un autre serveur à la réouverture : rien ne part, puis tout part à son retour', async () => {
    const a = await open(mute);
    void a.store().toggleStar(article(1));
    a.close();
    const b = await open(ok, { session: { ...SESSION, activeServerId: '2' } });
    expect(b.sent).toEqual([]);
    expect(b.store().pendingActions).toBe(0);
    b.auth.setState(SESSION as never);
    await flush();
    expect(b.sent).toEqual(['étoile:a1']);
  });

  it('un autre compte n’envoie ni ne compte rien ; comme la file, le geste attend le sien', async () => {
    const a = await open(mute);
    void a.store().toggleStar(article(1));
    a.auth.setState({ backendToken: null, backendUser: null, activeServerId: null, isAuthenticated: false } as never);
    a.close();
    const b = await open(ok, { session: { ...SESSION, backendUser: { id: 8 } } });
    expect(b.sent).toEqual([]);
    expect(b.store().pendingActions).toBe(0);
    b.close();
    expect((await open(ok)).sent).toEqual(['étoile:a1']);
  });

  it('écran de connexion : gardé sans rien envoyer', async () => {
    const a = await open(mute);
    void a.store().toggleStar(article(1));
    a.close();
    const b = await open(ok, { signIn: false });
    await b.store().replayQueue();
    expect(b.sent).toEqual([]);
    b.close();
    expect((await open(ok)).sent).toEqual(['étoile:a1']);
  });
});

describe('deux onglets', () => {
  it('le premier, caché, envoie encore : le second ne le double pas ; fermé, il prend la suite', async () => {
    const a = await open(mute);
    void a.store().toggleStar(article(1));
    a.hide();
    const b = await open(ok);
    expect(b.sent).toEqual([]);
    a.kill();
    await flush();
    expect(b.sent).toEqual(['étoile:a1']);
    expect(slots()).toEqual([]);
  });

  it('le premier a fini par recevoir sa réponse : le second n’envoie jamais rien', async () => {
    const a = await open(mute);
    let answer = () => {};
    a.net.answer = () => new Promise((r) => { answer = r; });
    void a.store().toggleStar(article(1));
    a.hide();
    const b = await open(ok);
    answer();
    await flush();
    a.kill();
    await flush();
    expect(b.sent).toEqual([]);
  });

  it('repris en cours de route, il n’écrase pas un geste plus récent confirmé ici', async () => {
    const a = await open(mute);
    void a.store().toggleStar(article(1));
    a.hide();
    const b = await open(ok);
    await b.store().toggleStar(article(1, { starred: true }));
    a.kill();
    await flush();
    expect(b.sent).toEqual(['sans étoile:a1']);
    expect(idb.queue).toEqual([]);
  });

  it.each([['absents (http)', undefined], ['refusés', { request: () => Promise.reject(new Error('SecurityError')) }]])('verrous %s : repris aussitôt, jamais perdu', async (_name, locks) => {
    setLocks(locks);
    const a = await open(mute);
    void a.store().toggleStar(article(1));
    a.close();
    expect((await open(ok)).sent).toEqual(['étoile:a1']);
  });
});

describe('stockage', () => {
  it('plein ou refusé : rien ne casse, et la demande en route suit son cours', async () => {
    const a = await open(mute);
    let answer = () => {};
    a.net.answer = () => new Promise((r) => { answer = r; });
    void a.store().toggleStar(article(1));
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('', 'QuotaExceededError'); });
    expect(() => a.hide()).not.toThrow();
    full.mockRestore();
    answer();
    await flush();
    expect(slots()).toEqual([]);
    expect(a.store().pendingActions).toBe(0);
  });

  it('un emplacement illisible est jeté, sans retenir les autres ni la file', async () => {
    idb.queue = [queued(1)];
    localStorage.setItem(`${PREFIX}x`, '{pas du json');
    localStorage.setItem(`${PREFIX}y`, JSON.stringify([null, { key: 'k' }, queued(2), queued(3, { type: 'autre' })]));
    expect((await open(ok)).sent.sort()).toEqual(['lu:a1', 'lu:a2']);
    expect(slots()).toEqual([]);
  });
});
