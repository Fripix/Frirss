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
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import {
  markAsUnread, markAsRead, getUnreadItemIds, getUnreadCounts, getStreamContents, fetchStreamPage, itemIdsNewerThanEntry,
} from '../api/feeds';
import { useFeedStore } from './feedStore';
import { useUiStore } from './uiStore';
import { useAuthStore } from './authStore';
import { pendingUndo } from '../lib/pendingUndo';
import type { Article } from '../types';

/*
 * « Annuler » après un gros « Tout lu » : la liste à rendre ne vivait qu'en
 * mémoire. Réseau coupé, erreur du serveur, page rechargée : ce qui restait
 * demeurait lu, sans bouton pour recommencer (V2-1, U2-2).
 */
const BASE = 1_700_000_000_000_000n;
const dec = (n: number) => String(BASE + BigInt(n));
const hex = (n: number) => `tag:google.com,2005:reader/item/${(BASE + BigInt(n)).toString(16).padStart(16, '0')}`;
const decs = (n: number) => Array.from({ length: n }, (_, i) => dec(i));
const offline = () => new Error('Network Error');
const http = (status: number) => Object.assign(new Error(String(status)), { response: { status } });
const rendus = () => vi.mocked(markAsUnread).mock.calls.flatMap(([ids]) => ids as string[]);
const dernier = () => useUiStore.getState().toasts.at(-1);
const undo = async (n: number) => {
  vi.mocked(getUnreadItemIds).mockResolvedValue({ ids: decs(n), complete: true });
  await useFeedStore.getState().markAllAsRead();
  await dernier()!.action!.run();
};
/** La page est rechargée : la mémoire part, le navigateur garde le reste. */
const recharger = () => { pendingUndo.clear(); useUiStore.setState({ toasts: [] }); };

describe('« Annuler » interrompu', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    pendingUndo.clear();
    vi.mocked(getUnreadCounts).mockResolvedValue([]);
    vi.mocked(getStreamContents).mockResolvedValue({ items: [], continuation: null } as never);
    vi.mocked(fetchStreamPage).mockResolvedValue({ items: [], continuation: null } as never);
    useAuthStore.setState({ backendToken: 'jeton', activeServerId: 1, frirssUser: { id: 1, username: 'u' } } as never);
    useUiStore.setState({ toasts: [] });
    useFeedStore.setState({ selectedFeed: null, filter: 'all', articles: [], unreadCounts: {}, searchQuery: '' } as never);
  });

  it('réseau coupé : le reste part au retour, une seule fois chacun', async () => {
    let appels = 0;
    vi.mocked(markAsUnread).mockImplementation(async () => { if (++appels > 1) throw offline(); });
    await undo(250);
    expect(dernier()!.message).toBe('toast.undoWaiting');
    vi.mocked(markAsUnread).mockReset().mockResolvedValue(undefined as never);
    await useFeedStore.getState().replayQueue();
    expect(rendus()).toEqual(decs(250).slice(100));
    expect(dernier()!.message).toBe('toast.undoDone');
    vi.mocked(markAsUnread).mockClear();
    await useFeedStore.getState().replayQueue();
    expect(markAsUnread).not.toHaveBeenCalled();
  });

  it('page rechargée en route : la suite est rendue à la réouverture', async () => {
    let lache = () => {};
    vi.mocked(markAsUnread).mockResolvedValueOnce(undefined as never)
      .mockImplementationOnce(() => new Promise<never>((_, non) => { lache = () => non(offline()); }));
    const enCours = undo(250);
    await vi.waitFor(() => expect(markAsUnread).toHaveBeenCalledTimes(2));
    expect(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('frirss-undo'))!)!)[0].ids).toHaveLength(150);
    vi.mocked(markAsUnread).mockRejectedValue(offline());
    lache();
    await enCours;
    recharger();
    vi.mocked(markAsUnread).mockReset().mockResolvedValue(undefined as never);
    await useFeedStore.getState().replayQueue();
    expect(rendus()).toEqual(decs(250).slice(100));
  });

  it('erreur 503 : le lot est gardé, les suivants partent', async () => {
    vi.mocked(markAsUnread).mockRejectedValueOnce(http(503)).mockRejectedValueOnce(http(503)).mockResolvedValue(undefined as never);
    await undo(250);
    expect(dernier()!.message).toBe('toast.undoWaiting');
    vi.mocked(markAsUnread).mockClear();
    await useFeedStore.getState().replayQueue();
    expect(rendus()).toEqual(decs(100));
  });

  it('refusé pour de bon : dit, et pas renvoyé sans fin', async () => {
    vi.mocked(markAsUnread).mockRejectedValue(http(400));
    await undo(50);
    expect(dernier()!.message).toBe('toast.undoPartial');
    vi.mocked(markAsUnread).mockClear();
    await useFeedStore.getState().replayQueue();
    expect(markAsUnread).not.toHaveBeenCalled();
  });

  it('un serveur qui échoue toujours finit par être laissé tranquille', async () => {
    vi.mocked(markAsUnread).mockRejectedValue(http(503));
    await undo(50);
    for (let i = 0; i < 8; i++) await useFeedStore.getState().replayQueue();
    vi.mocked(markAsUnread).mockClear();
    await useFeedStore.getState().replayQueue();
    expect(markAsUnread).not.toHaveBeenCalled();
    expect(dernier()!.message).toBe('toast.undoPartial');
  });

  it('un article relu entre-temps n’est pas remis en non lu', async () => {
    vi.mocked(markAsUnread).mockRejectedValue(offline());
    await undo(3);
    const a = { id: hex(1), sourceId: 'feed/1', read: false, starred: false, labels: [] } as unknown as Article;
    useFeedStore.setState({ articles: [a] });
    vi.mocked(markAsRead).mockResolvedValue(undefined as never);
    await useFeedStore.getState().toggleRead(a);
    vi.mocked(markAsUnread).mockReset().mockResolvedValue(undefined as never);
    await useFeedStore.getState().replayQueue();
    expect(rendus()).toEqual([dec(0), dec(2)]);
  });

  it('un nouveau « Tout lu » abandonne le reste', async () => {
    vi.mocked(markAsUnread).mockRejectedValue(offline());
    await undo(3);
    vi.mocked(getUnreadItemIds).mockResolvedValue({ ids: [], complete: true });
    await useFeedStore.getState().markAllAsRead();
    vi.mocked(markAsUnread).mockReset().mockResolvedValue(undefined as never);
    await useFeedStore.getState().replayQueue();
    expect(markAsUnread).not.toHaveBeenCalled();
  });

  it('un autre serveur ne reçoit jamais le reste', async () => {
    vi.mocked(markAsUnread).mockRejectedValue(offline());
    await undo(3);
    vi.mocked(markAsUnread).mockReset().mockResolvedValue(undefined as never);
    useAuthStore.setState({ activeServerId: 2 } as never);
    await useFeedStore.getState().replayQueue();
    await new Promise((r) => setTimeout(r, 20));
    expect(markAsUnread).not.toHaveBeenCalled();
  });

  // L'attente de ce que le second « Tout lu » a couvert est une lecture du réseau :
  // le serveur vérifié AVANT elle n'était plus celui qui recevait le lot après.
  it.each([
    ['un autre serveur', { activeServerId: 2 }],
    ['un autre compte', { backendToken: 'autre', frirssUser: { id: 2, username: 'v' } }],
  ])('%s choisi pendant que la reprise attend un « Tout lu » plus récent : rien ne lui part, tout est rendu au retour', async (_n, ailleurs) => {
    const ici = { backendToken: 'jeton', activeServerId: 1, frirssUser: { id: 1, username: 'u' } };
    vi.mocked(markAsUnread).mockRejectedValue(offline());
    await undo(3);
    vi.mocked(markAsUnread).mockReset().mockResolvedValue(undefined as never);
    let repond = (_ids: string[]) => {};
    vi.mocked(itemIdsNewerThanEntry).mockReturnValue(new Promise((oui) => { repond = oui; }));
    vi.mocked(getUnreadItemIds).mockResolvedValue({ ids: [], complete: true });
    useFeedStore.setState({ selectedFeed: { id: 'feed/1', title: 'Un', categories: [] } } as never);
    await useFeedStore.getState().markAllAsRead();
    await vi.waitFor(() => expect(itemIdsNewerThanEntry).toHaveBeenCalled());
    const reprise = useFeedStore.getState().replayQueue();
    await new Promise((r) => setTimeout(r, 20));
    useAuthStore.setState(ailleurs as never);
    repond([]);
    await reprise;
    await new Promise((r) => setTimeout(r, 20));
    expect(markAsUnread).not.toHaveBeenCalled();
    useAuthStore.setState(ici as never);
    await useFeedStore.getState().replayQueue();
    await vi.waitFor(() => expect(rendus()).toEqual(decs(3)));
  });

  it('un autre onglet a tout rendu : celui-ci n’envoie rien', async () => {
    vi.mocked(markAsUnread).mockRejectedValue(offline());
    await undo(3);
    vi.mocked(markAsUnread).mockReset().mockResolvedValue(undefined as never);
    for (const key of Object.keys(localStorage)) if (key.startsWith('frirss-undo')) localStorage.removeItem(key);
    await useFeedStore.getState().replayQueue();
    expect(markAsUnread).not.toHaveBeenCalled();
  });

  it('les compteurs répondent, pas l’écriture : la reprise s’espace', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.mocked(markAsUnread).mockRejectedValue(Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }));
      await undo(3);
      vi.mocked(markAsUnread).mockClear();
      for (let minute = 0; minute < 60; minute++) {
        vi.setSystemTime(Date.now() + 60_000);
        await useFeedStore.getState().syncCounts();
        await new Promise((r) => setTimeout(r, 8));
      }
      expect(vi.mocked(markAsUnread).mock.calls.length).toBeGreaterThan(2);
      expect(vi.mocked(markAsUnread).mock.calls.length).toBeLessThanOrEqual(14);
    } finally { vi.useRealTimers(); }
  });

  it('un serveur qui refuse tout n’est pas noyé : trois lots de suite, puis stop', async () => {
    vi.mocked(markAsUnread).mockRejectedValue(http(504));
    await undo(2_000);
    expect(vi.mocked(markAsUnread).mock.calls.length).toBe(6);
    expect(dernier()!.message).toBe('toast.undoWaiting');
  });
});
