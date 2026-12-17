// @vitest-environment jsdom
// Fichier à part : le premier relevé des non-lus de Favoris / À lire plus tard
// n'existe qu'une fois par module (avant lui, le store n'a qu'un 0 d'attente).
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/feeds', async () => {
  const actual = await vi.importActual<typeof import('../api/feeds')>('../api/feeds');
  return {
    ...actual,
    getStreamItemCount: vi.fn().mockResolvedValue(0),
    markAsRead: vi.fn().mockResolvedValue(undefined),
    setArticleLabel: vi.fn().mockResolvedValue(undefined),
  };
});
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { READ_LATER_LABEL } from '../lib/viewLists';
import type { Article } from '../types';

const STARRED = 'user/-/state/com.google/starred';
const art = (over: Partial<Article>): Article =>
  ({ id: 'tag:google.com,2005:reader/item/0006460d1d494240', read: false, starred: false, labels: [], sourceId: 'feed/1', ...over } as unknown as Article);

// Chaque cas part d'un store neuf : le premier relevé n'existe qu'une fois par
// module (avant lui, le store n'a qu'un 0 d'attente).
describe('premier relevé des non-lus de Favoris / À lire plus tard (store neuf à chaque fois)', () => {
  beforeEach(() => { vi.resetModules(); vi.resetAllMocks(); });

  async function fresh() {
    const feeds = await import('../api/feeds');
    const store = await import('./feedStore');
    const auth = await import('./authStore');
    const ui = await import('./uiStore');
    const api = vi.mocked(feeds);
    api.getStreamItemCount.mockResolvedValue(0);
    api.markAsRead.mockResolvedValue(undefined);
    auth.useAuthStore.setState({ activeServerId: '1', backendToken: 'x' });
    ui.useUiStore.setState({ showSpecialUnread: true, showSpecialTotals: true, toasts: [] });
    store.useFeedStore.setState({ filter: 'all', selectedFeed: null, articles: [], selectedArticle: null, searchQuery: '', unreadCounts: {} });
    return {
      api,
      useFeedStore: store.useFeedStore,
      useAuthStore: auth.useAuthStore,
      useUiStore: ui.useUiStore,
      unreadCalls: () => api.getStreamItemCount.mock.calls.filter((c) => c[2]?.excludeRead).length,
      /** Un relevé tenu en vol : la fonction rendue lui donne ses deux non-lus. */
      holdReading() {
        let release!: (v: { starred: number; readLater: number }) => void;
        const answer = new Promise<{ starred: number; readLater: number }>((r) => { release = r; });
        api.getStreamItemCount.mockImplementation(async (st, _cap, opts) => {
          if (!opts?.excludeRead) return 4;
          const v = await answer;
          return st === STARRED ? v.starred : v.readLater;
        });
        return (v: { starred: number; readLater: number }) => release(v);
      },
      /** Une écriture « lu » tenue en vol : la fonction rendue la confirme. */
      holdMarkRead() {
        let settle: (() => void) | undefined;
        api.markAsRead.mockImplementationOnce(() => new Promise<void>((r) => { settle = r; }));
        return () => settle?.();
      },
    };
  }

  it("ouvrir un article non lu pendant le premier relevé ne laisse pas « À lire plus tard » à 0", async () => {
    // Le lien `/?article=` ouvre (et marque lu) un article hors de la liste
    // pendant que le relevé du démarrage est en vol.
    const f = await fresh();
    const release = f.holdReading();
    const settle = f.holdMarkRead();
    const reading = f.useFeedStore.getState().loadSpecialCounts();
    f.useFeedStore.getState().selectArticle(art({}));
    await vi.waitFor(() => expect(f.api.markAsRead).toHaveBeenCalled());
    settle();
    release({ starred: 0, readLater: 1 });
    await reading;
    await vi.waitFor(
      () => expect(f.useFeedStore.getState().specialUnread).toEqual({ starred: 0, readLater: 1 }),
      { timeout: 3500 },
    );
  });

  it('écriture « lu » lente (8 s) : le relevé est refait quand elle se règle', async () => {
    vi.useFakeTimers();
    try {
      const f = await fresh();
      const settle = f.holdMarkRead();
      f.api.getStreamItemCount.mockImplementation(async (st, _cap, opts) => (!opts?.excludeRead ? 4 : st === STARRED ? 0 : 1));
      const reading = f.useFeedStore.getState().loadSpecialCounts();
      f.useFeedStore.getState().selectArticle(art({}));
      await reading;
      await vi.advanceTimersByTimeAsync(8000);
      settle();
      await vi.advanceTimersByTimeAsync(50);
      expect(f.useFeedStore.getState().specialUnread).toEqual({ starred: 0, readLater: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('serveur changé avant que l’écriture se règle : aucune relance pour l’ancien', async () => {
    const f = await fresh();
    const settle = f.holdMarkRead();
    const reading = f.useFeedStore.getState().loadSpecialCounts();
    f.useFeedStore.getState().selectArticle(art({}));
    await reading;
    const calls = f.unreadCalls();
    f.useAuthStore.setState({ activeServerId: '2' });
    settle();
    await new Promise((r) => setTimeout(r, 1500));
    expect(f.unreadCalls()).toBe(calls);
  });

  it('déconnecté avant que l’écriture se règle : aucune relance sans session', async () => {
    const f = await fresh();
    const settle = f.holdMarkRead();
    const reading = f.useFeedStore.getState().loadSpecialCounts();
    f.useFeedStore.getState().selectArticle(art({}));
    await reading;
    const calls = f.unreadCalls();
    f.useAuthStore.setState({ activeServerId: null, backendToken: null });
    settle();
    await new Promise((r) => setTimeout(r, 1500));
    expect(f.unreadCalls()).toBe(calls);
  });

  it('une fois la valeur connue, un relevé faussé par un geste reste écarté, sans relance', async () => {
    const f = await fresh();
    // Un premier relevé abouti : la valeur est connue.
    f.api.getStreamItemCount.mockImplementation(async (st, _cap, opts) => (!opts?.excludeRead ? 4 : st === STARRED ? 3 : 1));
    await f.useFeedStore.getState().loadSpecialCounts();
    expect(f.useFeedStore.getState().specialUnread).toEqual({ starred: 3, readLater: 1 });
    const release = f.holdReading();
    const reading = f.useFeedStore.getState().loadSpecialCounts();
    // Un favori non lu marqué lu pendant le vol : 3 → 2 en local.
    await f.useFeedStore.getState().toggleRead(art({ id: 'b', starred: true }));
    release({ starred: 9, readLater: 9 });
    await reading;
    const calls = f.unreadCalls();
    await new Promise((r) => setTimeout(r, 1500));
    expect(f.useFeedStore.getState().specialUnread).toEqual({ starred: 2, readLater: 1 });
    expect(f.unreadCalls()).toBe(calls);
  });

  it("l'article ouvert est lui-même à lire plus tard : la valeur finale est celle du serveur après l'écriture", async () => {
    const f = await fresh();
    let marked = false;
    f.api.markAsRead.mockImplementation(async () => { marked = true; });
    f.api.getStreamItemCount.mockImplementation(async (s, _cap, opts) => {
      if (!opts?.excludeRead) return 2;
      return s === STARRED ? 0 : (marked ? 1 : 2);
    });
    const reading = f.useFeedStore.getState().loadSpecialCounts();
    f.useFeedStore.getState().selectArticle(art({ labels: [READ_LATER_LABEL] }));
    await reading;
    await vi.waitFor(
      () => expect(f.useFeedStore.getState().specialUnread).toEqual({ starred: 0, readLater: 1 }),
      { timeout: 3500 },
    );
  });

  it('réglage éteint : aucune relance, aucune requête de non-lus', async () => {
    const f = await fresh();
    f.useUiStore.setState({ showSpecialUnread: false });
    const reading = f.useFeedStore.getState().loadSpecialCounts();
    f.useFeedStore.getState().selectArticle(art({}));
    await reading;
    await new Promise((r) => setTimeout(r, 1500));
    expect(f.api.getStreamItemCount.mock.calls.filter((c) => c[2]?.excludeRead)).toEqual([]);
  });

  it('relevé en échec (hors ligne) : pas de relance en boucle', async () => {
    const f = await fresh();
    f.api.getStreamItemCount.mockRejectedValue(new Error('offline'));
    const reading = f.useFeedStore.getState().loadSpecialCounts();
    f.useFeedStore.getState().selectArticle(art({}));
    await reading;
    await new Promise((r) => setTimeout(r, 1500));
    // Un relevé = deux requêtes de non-lus ; aucune relance après l'échec.
    expect(f.api.getStreamItemCount.mock.calls.filter((c) => c[2]?.excludeRead).length).toBe(2);
    expect(f.useFeedStore.getState().specialUnread).toEqual({ starred: 0, readLater: 0 });
  });

  it('une écriture qui ne se règle jamais : les relances s’arrêtent', async () => {
    vi.useFakeTimers();
    try {
      const f = await fresh();
      f.api.markAsRead.mockImplementation(() => new Promise<void>(() => {}));
      f.api.getStreamItemCount.mockResolvedValue(1);
      const reading = f.useFeedStore.getState().loadSpecialCounts();
      f.useFeedStore.getState().selectArticle(art({}));
      await reading;
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(f.api.getStreamItemCount.mock.calls.filter((c) => c[2]?.excludeRead).length).toBeLessThanOrEqual(12);
    } finally {
      vi.useRealTimers();
    }
  });

  it('serveur changé pendant le premier relevé : sa réponse ne vaut pas pour le nouveau', async () => {
    const f = await fresh();
    let release!: (n: number) => void;
    const pending = new Promise<number>((r) => { release = r; });
    f.api.getStreamItemCount.mockImplementation((_s, _cap, opts) => (opts?.excludeRead ? pending : Promise.resolve(0)));
    const reading = f.useFeedStore.getState().loadSpecialCounts();
    f.useAuthStore.setState({ activeServerId: '2' });
    release(9);
    await reading;
    expect(f.useFeedStore.getState().specialUnread).toEqual({ starred: 0, readLater: 0 });
  });
});
