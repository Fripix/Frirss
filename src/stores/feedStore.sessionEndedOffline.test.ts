// @vitest-environment jsdom
//
// Une session fermée par le serveur (révoquée, expirée, déconnexion ailleurs) :
// le geste qui reçoit le 401 est un refus, et son retour arrière rangeait la
// liste affichée — 50 articles, contenu compris — sous la portée d'après la
// déconnexion, `@|:all`. Aucune déconnexion ne la retirait ensuite
// (`ownedByAccount` ne prenait que `7@…`) : elle restait sur le disque jusqu'à
// la purge des 30 jours. Ici la vraie `offlineStore`, sur une base en mémoire.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Row = { key: string; [k: string]: unknown };
const db = vi.hoisted(() => ({
  lists: new Map<string, Row>(),
  subs: new Map<string, Row>(),
  actions: new Map<string, Row>(),
}));

// Une base IndexedDB réduite à ce que `offlineStore` lui demande.
vi.mock('../lib/idbConnection', () => {
  const later = (fn: () => void) => setTimeout(fn, 0);
  type Req = { result?: unknown; onsuccess?: () => void; onerror?: () => void };
  const req = (run: () => unknown): Req => {
    const r: Req = {};
    later(() => { r.result = run(); r.onsuccess?.(); });
    return r;
  };
  return {
    cachedConnection: () => ({ get: async () => ({}), reset: () => {} }),
    transactionOn: () => {
      const t: { oncomplete?: () => void; onerror?: () => void; onabort?: () => void; objectStore?: unknown } = {};
      later(() => later(() => later(() => t.oncomplete?.())));
      t.objectStore = (name: keyof typeof db) => {
        const m = db[name];
        return {
          transaction: t,
          get: (k: string) => req(() => m.get(k)),
          put: (v: Row) => req(() => { m.set(v.key ?? String((v as { id?: unknown }).id), v); }),
          delete: (k: string) => req(() => { m.delete(k); }),
          clear: () => req(() => { m.clear(); }),
          getAll: () => req(() => [...m.values()]),
          openCursor: () => {
            const keys = [...m.keys()];
            const r: Req = {};
            const step = () => later(() => {
              const k = keys.shift();
              r.result = k === undefined ? null : {
                primaryKey: k, value: m.get(k),
                delete: () => m.delete(k), update: (v: Row) => m.set(k, v), continue: step,
              };
              r.onsuccess?.();
            });
            step();
            return r;
          },
          index: () => { throw new Error('index absent du faux'); },
        };
      };
      return t;
    },
  };
});
vi.mock('../api/feeds', () => ({
  getSubscriptionList: vi.fn(async () => []), getUnreadCounts: vi.fn(async () => []), getStreamContents: vi.fn(),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}), markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), getUnreadItemIds: vi.fn(async () => ({ ids: [], complete: true })),
  fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(), setArticleLabel: vi.fn(async () => {}),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(async () => []),
}));
vi.mock('../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../lib/extractCache', () => ({
  peekExtract: vi.fn(() => undefined), getExtract: vi.fn(async () => undefined), putExtract: vi.fn(async () => {}),
  pinExtract: vi.fn(async () => {}), unpinExtractsExcept: vi.fn(async () => {}),
  getOutdatedExtract: vi.fn(async () => undefined),
}));
vi.mock('../utils/extractContent', () => ({ extractFullContent: vi.fn(async () => { throw new Error('no'); }) }));

const flush = () => new Promise((r) => setTimeout(r, 0));
const settled = async () => { for (let i = 0; i < 12; i++) await flush(); };
const hex = (n: number) => `tag:google.com,2005:reader/item/${n.toString(16).padStart(16, '0')}`;
const item = (n: number) => ({
  id: hex(n), title: `T${n}`, published: Math.floor(Date.now() / 1000) - n, origin: { streamId: 'feed/1', title: 'F' },
  categories: [], alternate: [{ href: `https://example.com/${n}` }], summary: { content: `<p>texte ${n}</p>` },
});
const refused = (status: number) => Object.assign(new Error('refused'), { response: { status } });
const netErr = () => Object.assign(new Error('Network Error'), { response: undefined });
/** Un jeton au format du serveur (`userId` dans la charge utile), sans signature vérifiée ici. */
const jwtFor = (userId: number) => `x.${btoa(JSON.stringify({ userId })).replace(/=+$/, '')}.y`;
const keys = (m: Map<string, Row>) => [...m.keys()].sort();
const orphans = () => [...keys(db.lists), ...keys(db.subs)].filter((k) => k.startsWith('@'));

async function home(auth: Record<string, unknown> = { backendToken: 'jwt', backendUser: { id: 7 } }) {
  vi.resetModules();
  const api = await import('../api/feeds');
  const { useFeedStore } = await import('./feedStore');
  const { useAuthStore } = await import('./authStore');
  useAuthStore.setState({ activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true, ...auth } as never);
  vi.mocked(api.getStreamContents).mockResolvedValue({ items: [item(3), item(2), item(1)], continuation: null } as never);
  useFeedStore.getState().selectView(null, 'all');
  await settled();
  return { api, useFeedStore, useAuthStore };
}
type Env = Awaited<ReturnType<typeof home>>;
/** Le 401 de notre session : l'intercepteur déconnecte, puis rejette (`api/client.ts`). */
const sessionClosedBy = (env: Env) => () => {
  env.useAuthStore.getState().logout('session_ended');
  return Promise.reject(refused(401));
};

beforeEach(() => {
  for (const m of Object.values(db)) m.clear();
  localStorage.clear();
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('session fermée par le serveur pendant un geste', () => {
  it('ouvrir un article : rien n’est rangé sans compte, la liste du compte part', async () => {
    const env = await home();
    expect(keys(db.lists)).toContain('7@1|:all');
    vi.mocked(env.api.markAsRead).mockImplementationOnce(sessionClosedBy(env) as never);
    await env.useFeedStore.getState().toggleRead(env.useFeedStore.getState().articles[0]);
    await settled();
    expect(env.useAuthStore.getState().backendToken).toBeNull();
    expect(orphans()).toEqual([]);
    expect(keys(db.lists).filter((k) => k.startsWith('7@'))).toEqual([]);
  });

  it('poser une étoile : pareil', async () => {
    const env = await home();
    vi.mocked(env.api.markAsStarred).mockImplementationOnce(sessionClosedBy(env) as never);
    await env.useFeedStore.getState().toggleStar(env.useFeedStore.getState().articles[0]);
    await settled();
    expect(orphans()).toEqual([]);
  });
});

describe('ce qui continue d’être rangé', () => {
  it('un refus ordinaire (400) en session range le retour arrière sous le compte', async () => {
    const env = await home();
    const a = env.useFeedStore.getState().articles[0];
    vi.mocked(env.api.markAsRead).mockRejectedValueOnce(refused(400));
    await env.useFeedStore.getState().toggleRead(a);
    await settled();
    const stored = db.lists.get('7@1|:all') as unknown as { articles: Array<{ id: string; read: boolean }> };
    expect(stored.articles.find((x) => x.id === a.id)?.read).toBe(false);
    expect(orphans()).toEqual([]);
  });

  it('une panne réseau en session garde l’état optimiste et la file', async () => {
    const env = await home();
    const a = env.useFeedStore.getState().articles[0];
    vi.mocked(env.api.markAsRead).mockRejectedValueOnce(netErr());
    await env.useFeedStore.getState().toggleRead(a);
    await settled();
    const stored = db.lists.get('7@1|:all') as unknown as { articles: Array<{ id: string; read: boolean }> };
    expect(stored.articles.find((x) => x.id === a.id)?.read).toBe(true);
    expect(db.actions.size).toBeGreaterThan(0);
  });

  it('retour SSO : jeton sans `backendUser`, le compte vient du jeton', async () => {
    await home({ backendToken: jwtFor(7), backendUser: null });
    expect(keys(db.lists)).toContain('7@1|:all');
    expect(orphans()).toEqual([]);
  });
});

describe('offlineStore : une clé sans compte', () => {
  it('n’est jamais écrite, liste ou barre latérale', async () => {
    const { listPut, subsPut } = await import('../lib/offlineStore');
    await listPut('@|:all', [], null);
    await listPut('@1|feed/1:all', [], null);
    await subsPut('@|subscriptions', []);
    await subsPut('@1|subscriptions', []);
    await settled();
    expect(orphans()).toEqual([]);
  });

  it('celle d’un compte l’est, identifiant à plusieurs chiffres compris', async () => {
    const { listPut, subsPut } = await import('../lib/offlineStore');
    await listPut('7@1|:all', [], null);
    await listPut('17@1|feed/1:prepared', [], null);
    await subsPut('7@|subscriptions', []);
    await settled();
    expect(keys(db.lists)).toEqual(['17@1|feed/1:prepared', '7@1|:all']);
    expect(keys(db.subs)).toEqual(['7@|subscriptions']);
  });

  it('celles rangées par une version précédente partent à la déconnexion suivante, pas celles des autres comptes', async () => {
    const { clearOfflineViews } = await import('../lib/offlineStore');
    for (const key of ['@|:all', '@1|feed/1:all', '7@1|:all', '9@1|:all', '17@1|:all', 'feed/1:all']) db.lists.set(key, { key });
    db.subs.set('@|subscriptions', { key: '@|subscriptions' });
    db.subs.set('9@1|subscriptions', { key: '9@1|subscriptions' });
    await clearOfflineViews('7@');
    await settled();
    expect(keys(db.lists)).toEqual(['17@1|:all', '9@1|:all']);
    expect(keys(db.subs)).toEqual(['9@1|subscriptions']);
  });
});
