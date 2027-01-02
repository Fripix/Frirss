// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/feeds', async () => {
  const actual = await vi.importActual<typeof import('../api/feeds')>('../api/feeds');
  return {
    ...actual,
    markAllAsRead: vi.fn().mockResolvedValue(undefined),
    markAsUnread: vi.fn().mockResolvedValue(undefined),
    getUnreadItemIds: vi.fn().mockResolvedValue({ ids: [], complete: true }),
    getUnreadCounts: vi.fn().mockResolvedValue([]),
    getStreamContents: vi.fn().mockResolvedValue({ items: [], continuation: null }),
    fetchStreamPage: vi.fn().mockResolvedValue({ items: [], continuation: null }),
    // Aucune requête réelle (jsdom l'envoyait, connexion refusée) : le total des
    // favoris et de « À lire plus tard » garde sa valeur, comme après un échec.
    getStreamItemCount: vi.fn(),
  };
});

vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { markAllAsRead as apiMarkAllAsRead, markAsUnread, getUnreadItemIds } from '../api/feeds';
import { useFeedStore } from './feedStore';
import { useUiStore } from './uiStore';
import { useAuthStore } from './authStore';

const ids = (n: number, prefix = 'id') => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

beforeEach(() => {
  vi.clearAllMocks();
  useUiStore.setState({ toasts: [] });
  useFeedStore.setState({ selectedFeed: null, articles: [], unreadCounts: {} });
});

/**
 * « Tout marquer comme lu » ne se défaisait pas : `mark-all-as-read` ne rend
 * pas ce qu'il a touché, donc rien ne permettait de revenir en arrière — c'est
 * la moitié de l'issue #17, où un clic accidentel a vidé une liste entière.
 *
 * Le relevé des non-lus AVANT l'appel donne exactement les articles à rendre :
 * ceux qui étaient déjà lus ne doivent surtout pas redevenir non lus.
 */
describe('markAllAsRead — retour en arrière', () => {
  it('relève les non-lus avant de marquer, et propose de défaire', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ['a', 'b', 'c'], complete: true });

    await useFeedStore.getState().markAllAsRead();

    expect(apiMarkAllAsRead).toHaveBeenCalled();
    const toast = useUiStore.getState().toasts.at(-1);
    expect(toast?.action).toBeTruthy();
  });

  it('rend non lus exactement les articles relevés', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ['a', 'b', 'c'], complete: true });

    await useFeedStore.getState().markAllAsRead();
    await useUiStore.getState().toasts.at(-1)!.action!.run();

    expect(markAsUnread).toHaveBeenCalledWith(['a', 'b', 'c']);
  });

  /**
   * 100 et non 500 : mesuré sur l'instance de dev, un lot de 500 a expiré au
   * bout de 30 s et bloqué FreshRSS pendant ce temps (journaux du conteneur,
   * 2026-09-30). La même taille que le marquage de plage, qui, lui, n'a jamais
   * posé de problème.
   */
  it('découpe la remise en non lus par lots de 100', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ids(250), complete: true });

    await useFeedStore.getState().markAllAsRead();
    await useUiStore.getState().toasts.at(-1)!.action!.run();

    const lots = (markAsUnread as ReturnType<typeof vi.fn>).mock.calls.map((c) => (c[0] as string[]).length);
    expect(lots).toEqual([100, 100, 50]);
  });

  /**
   * Le relevé pagine (`stream/items/ids` rend une continuation) : plusieurs
   * milliers d'articles non lus, c'est ordinaire dès qu'on suit beaucoup de
   * flux, et s'arrêter à la première page privait justement ces comptes-là du
   * retour en arrière.
   */
  it('propose de défaire bien au-delà d’une page', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ids(4300), complete: true });

    await useFeedStore.getState().markAllAsRead();
    await useUiStore.getState().toasts.at(-1)!.action!.run();

    const rendus = (markAsUnread as ReturnType<typeof vi.fn>).mock.calls
      .reduce((n, c) => n + (c[0] as string[]).length, 0);
    expect(rendus).toBe(4300);
  });

  it('ne promet rien quand le relevé n’a pas pu aller au bout', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ids(25000), complete: false });

    await useFeedStore.getState().markAllAsRead();

    expect(apiMarkAllAsRead).toHaveBeenCalled();
    expect(useUiStore.getState().toasts.at(-1)?.action).toBeFalsy();
  });

  /**
   * Le relevé est lancé À L'OUVERTURE de la boîte de confirmation : la
   * pagination coûte une requête par millier d'articles, et ce temps doit se
   * dépenser pendant que la question est lue, pas après la validation.
   */
  it('réutilise le relevé préparé pendant la question, sans le refaire', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ['a', 'b'], complete: true });

    useFeedStore.getState().prepareMarkAllUndo();
    await useFeedStore.getState().markAllAsRead();

    expect(getUnreadItemIds).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().toasts.at(-1)?.action).toBeTruthy();
  });

  /**
   * Le relevé préparé appartient à la vue qui a posé la question. Annuler la
   * boîte, changer de flux, puis marquer ailleurs ne doit pas rendre non lus
   * les articles de la vue précédente — le pire des retours en arrière, celui
   * qui touche autre chose que ce qu'on vient de faire.
   */
  it('ignore un relevé préparé pour une autre vue', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ['ancien'], complete: true });
    useFeedStore.setState({ selectedFeed: { id: 'feed/1', title: 'A' } as never });
    useFeedStore.getState().prepareMarkAllUndo();

    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ['nouveau'], complete: true });
    useFeedStore.setState({ selectedFeed: { id: 'feed/2', title: 'B' } as never });
    await useFeedStore.getState().markAllAsRead();
    await useUiStore.getState().toasts.at(-1)!.action!.run();

    expect(markAsUnread).toHaveBeenCalledWith(['nouveau']);
  });

  // Annuler la boîte abandonne le relevé : gardé, il servait au « Tout lu »
  // suivant du même flux (confirmation désactivée entre-temps), dont le
  // retour en arrière rendait non lus des articles lus à la main depuis.
  it('annuler la question abandonne le relevé préparé', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ['ancien'], complete: true });
    useFeedStore.getState().prepareMarkAllUndo();
    useFeedStore.getState().cancelMarkAllUndo();
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ['actuel'], complete: true });
    await useFeedStore.getState().markAllAsRead();
    await useUiStore.getState().toasts.at(-1)!.action!.run();
    expect(markAsUnread).toHaveBeenCalledWith(['actuel']);
  });

  // Le serveur change pendant la restauration : les lots suivants iraient au
  // nouveau, où les mêmes numéros désignent d'autres articles.
  it('arrête la restauration si le serveur change en route', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ids(250), complete: true });
    useAuthStore.setState({ activeServerId: '1', backendToken: 't' });
    await useFeedStore.getState().markAllAsRead();
    (markAsUnread as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => { useAuthStore.setState({ activeServerId: '2' }); });
    await useUiStore.getState().toasts.at(-1)!.action!.run();
    expect(markAsUnread).toHaveBeenCalledTimes(1);
    useAuthStore.setState({ activeServerId: '1' });
  });

  // Deux serveurs : « Annuler » cliqué une fois passé sur l'autre ne faisait rien, sans un mot.
  it('cliqué depuis un autre serveur : rien n’y part, c’est dit, et rendu au retour', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ids(3), complete: true });
    useAuthStore.setState({ activeServerId: '1', backendToken: 't', servers: [{ id: 1, name: 'Alpha', url: 'https://a.test' }, { id: 2, name: 'Beta', url: 'https://b.test' }] as never });
    await useFeedStore.getState().markAllAsRead();
    const shown = useUiStore.getState().toasts.length;
    const undo = useUiStore.getState().toasts.at(-1)!.action!;
    useAuthStore.setState({ activeServerId: '2' });
    await undo.run();
    // Le bandeau cliqué le dit lui-même, et ne propose plus d'annuler.
    expect(useUiStore.getState().toasts).toHaveLength(shown);
    expect(useUiStore.getState().toasts.at(-1)).toMatchObject({ message: 'toast.undoLater', action: undefined });
    await useFeedStore.getState().replayQueue();
    expect(markAsUnread).not.toHaveBeenCalled();
    useAuthStore.setState({ activeServerId: '1' });
    await useFeedStore.getState().replayQueue();
    expect(markAsUnread).toHaveBeenCalledExactlyOnceWith(ids(3));
  });

  it('cliqué une fois déconnecté, ou sous un autre compte : rien', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ids(3), complete: true });
    const token = (id: number) => `x.${btoa(JSON.stringify({ userId: id }))}.y`;
    useAuthStore.setState({ activeServerId: '1', backendToken: token(7), servers: [{ id: 1, name: 'Alpha', url: 'https://a.test' }] as never });
    await useFeedStore.getState().markAllAsRead();
    const undo = useUiStore.getState().toasts.at(-1)!.action!;
    for (const left of [{ activeServerId: null, backendToken: '' }, { activeServerId: '2', backendToken: token(8) }]) {
      useAuthStore.setState(left as never);
      await undo.run();
      await new Promise((r) => setTimeout(r));
    }
    expect(useUiStore.getState().toasts).toEqual([]);
    expect(Object.keys(localStorage).filter((k) => k.startsWith('frirss-undo:'))).toEqual([]);
    useAuthStore.setState({ activeServerId: '1', backendToken: 't' });
  });

  // Un lot muet échoue au bout de 75 s : la reprise revoit elle aussi à qui
  // elle parle, et le bandeau ne compte que ce qui a été rendu.
  it.each([
    ['serveur changé', { activeServerId: '2' }],
    ['session fermée', { backendToken: '' }],
  ])('la reprise d’un lot en échec ne part pas ailleurs (%s)', async (_name, left) => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ids(150), complete: true });
    useAuthStore.setState({ activeServerId: '1', backendToken: 't' });
    await useFeedStore.getState().markAllAsRead();
    const said = vi.spyOn(useUiStore.getState(), 'updateToast');
    (markAsUnread as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async () => { useAuthStore.setState(left); throw new Error('timeout'); });
    await useUiStore.getState().toasts.at(-1)!.action!.run();
    expect(markAsUnread).toHaveBeenCalledTimes(2);
    expect(said).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ message: 'toast.undoPartial', tone: 'error', progress: undefined }));
    expect(useFeedStore.getState().bulkWork).toBeNull();
    said.mockRestore();
    useAuthStore.setState({ activeServerId: '1', backendToken: 't' });
  });

  it('revenu sur le même serveur avant l’échec : la reprise part, tout est rendu', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ids(3), complete: true });
    useAuthStore.setState({ activeServerId: '1', backendToken: 't' });
    await useFeedStore.getState().markAllAsRead();
    (markAsUnread as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      useAuthStore.setState({ activeServerId: '2' });
      useAuthStore.setState({ activeServerId: '1' });
      throw new Error('timeout');
    });
    await useUiStore.getState().toasts.at(-1)!.action!.run();
    expect(markAsUnread).toHaveBeenCalledTimes(2);
    expect(useUiStore.getState().toasts.at(-1)!.message).toBe('toast.undoDone');
  });

  /**
   * Ce qui s'est passé sur l'instance de dev le 2026-09-30, relevé dans les
   * journaux du conteneur : un lot de 500 écritures a mis FreshRSS à genoux
   * (`POST /api/proxy 504` après 30 s, une lecture expirée dans la foulée).
   * La boucle s'arrêtait au premier échec, sans rien dire ni rien rafraîchir :
   * 500 articles rendus sur 1 998, et une interface figée sur l'ancien état.
   *
   * Un lot qui échoue ne doit donc ni tout interrompre, ni passer sous silence.
   */
  describe('quand un lot échoue', () => {
    const idsDe = (n: number) => ids(n);

    it('réessaie le lot une fois avant de le tenir pour perdu', async () => {
      (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: idsDe(150), complete: true });
      let appels = 0;
      (markAsUnread as ReturnType<typeof vi.fn>).mockImplementation(() => {
        appels++;
        return appels === 1 ? Promise.reject(new Error('504')) : Promise.resolve(undefined);
      });

      await useFeedStore.getState().markAllAsRead();
      await useUiStore.getState().toasts.at(-1)!.action!.run();

      // 150 identifiants = 2 lots ; le premier échoue puis passe à la reprise.
      expect(appels).toBe(3);
    });

    it('poursuit les lots suivants et annonce ce qui a été rendu', async () => {
      (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: idsDe(250), complete: true });
      let appels = 0;
      (markAsUnread as ReturnType<typeof vi.fn>).mockImplementation(() => {
        appels++;
        // Le premier lot échoue deux fois (essai + reprise), les autres passent.
        return appels <= 2 ? Promise.reject(Object.assign(new Error('504'), { response: { status: 504 } })) : Promise.resolve(undefined);
      });

      await useFeedStore.getState().markAllAsRead();
      await useUiStore.getState().toasts.at(-1)!.action!.run();

      // Les deux lots restants ont été tentés malgré l'échec du premier.
      expect(appels).toBe(4);
      const dernier = useUiStore.getState().toasts.at(-1)!;
      expect(dernier.message).toContain('toast.undoWaiting');
      expect(dernier.tone).toBe('error');
    });

    it('rafraîchit la vue même après un échec partiel', async () => {
      (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: idsDe(150), complete: true });
      (markAsUnread as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('504'));
      const syncCounts = vi.spyOn(useFeedStore.getState(), 'syncCounts').mockResolvedValue(undefined);

      await useFeedStore.getState().markAllAsRead();
      await useUiStore.getState().toasts.at(-1)!.action!.run();

      expect(syncCounts).toHaveBeenCalled();
      syncCounts.mockRestore();
    });
  });

  /**
   * Le bandeau lui-même porte l'avancement. La barre de 3 px en haut de la
   * fenêtre ne suffisait pas : « c'est vraiment peu visible que c'est en
   * cours » (2026-09-30), alors que le regard est resté sur le bandeau qu'on
   * vient de cliquer.
   */
  it('transforme le bandeau en avancement, puis en résultat', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockResolvedValue({ ids: ids(250), complete: true });
    let libere: () => void = () => {};
    let appels = 0;
    (markAsUnread as ReturnType<typeof vi.fn>).mockImplementation(() => {
      appels++;
      return appels === 2 ? new Promise<void>((r) => { libere = r; }) : Promise.resolve(undefined);
    });

    await useFeedStore.getState().markAllAsRead();
    const id = useUiStore.getState().toasts.at(-1)!.id;
    const fini = useUiStore.getState().toasts.at(-1)!.action!.run() as Promise<void>;

    // Le second lot est retenu : le bandeau doit dire où en est le travail.
    // L'attente passe par la file des tâches — `restoreUnread` charge i18n par
    // un import dynamique avant d'écrire quoi que ce soit.
    for (let i = 0; i < 20 && !useUiStore.getState().toasts.find((t) => t.id === id)?.progress; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    const pendant = useUiStore.getState().toasts.find((t) => t.id === id)!;
    expect(pendant.progress).toEqual({ done: 100, total: 250 });
    expect(pendant.message).toContain('toast.undoing');
    expect(pendant.action).toBeUndefined();

    libere();
    await fini;

    const apres = useUiStore.getState().toasts.find((t) => t.id === id)!;
    expect(apres.progress).toBeUndefined();
    expect(apres.message).toContain('toast.undoDone');
  });

  /** Le relevé est un confort : son échec ne doit pas retenir l'action, bornée par la liste. */
  it('marque quand même si le relevé échoue, sans proposer de défaire', async () => {
    (getUnreadItemIds as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('réseau'));
    useFeedStore.setState({ listBound: '1700000000000000' });

    await useFeedStore.getState().markAllAsRead();
    useFeedStore.setState({ listBound: null });

    expect(apiMarkAllAsRead).toHaveBeenCalledWith(expect.any(String), '1700000000000000');
    expect(useUiStore.getState().toasts.at(-1)?.action).toBeFalsy();
  });
});
