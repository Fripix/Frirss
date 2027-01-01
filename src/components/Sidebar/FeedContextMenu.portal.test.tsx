// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, act, within } from '@testing-library/react';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';
import { useUiStore } from '../../stores/uiStore';
import { useAuthStore } from '../../stores/authStore';
import { FeedContextMenu } from './Sidebar';
import type { Subscription } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
const shown = vi.hoisted(() => ({
  selectedFeed: null as unknown, randomView: false, loadArticles: (() => {}) as () => void, setRandomView: (() => {}) as (on: boolean) => void,
}));
vi.mock('../../stores/feedStore', () => ({
  useFeedStore: Object.assign(
    (sel: (s: unknown) => unknown) => sel({ feedErrors: {}, refreshResult: null, selectedFeed: null }),
    { getState: () => shown },
  ),
  READ_LATER_LABEL: 'user/-/label/Read later',
  getSampleArticleUrl: () => undefined,
}));

const feed = { id: 'feed/1', title: 'The Register' } as Subscription;
const yes = async () => true;

afterEach(cleanup);

describe('FeedContextMenu — un menu flottant hors du tiroir', () => {
  it("est rendu sous <body>, pas dans l'ancêtre qui le rognerait", () => {
    // Sur mobile le tiroir est `fixed`, transformé (glissement) et
    // `overflow: hidden` : un `position: fixed` rendu dedans s'y ancre et s'y
    // rogne. Vu le 14.10 sur iPhone (320 px) : le tiroir fait 272 px, le menu
    // recalé sur la fenêtre allait jusqu'à 312, et les sélecteurs des lignes
    // « Article complet auto » et « Ordre de ce flux » étaient coupés.
    const { container } = render(
      <div data-testid="drawer" style={{ transform: 'translateX(0)', overflow: 'hidden', width: 272 }}>
        <FeedContextMenu feed={feed} x={272} y={40} onRename={yes} onDelete={yes} onClose={() => {}} />
      </div>,
    );
    const menu = screen.getByText('sidebar.feedOrderThisFeed').closest('[style*="position: fixed"]');
    expect(menu).not.toBeNull();
    expect(container.querySelector('[data-testid="drawer"]')!.contains(menu)).toBe(false);
    expect(document.body.contains(menu)).toBe(true);
  });

  it('se ferme à Échap', () => {
    // La garde de `useKeyboardNav` se tait tant que le menu est ouvert : sans
    // son propre Échap, le clavier restait mort jusqu'à un clic.
    const onClose = vi.fn();
    const { unmount } = render(<FeedContextMenu feed={feed} x={10} y={10} onRename={yes} onDelete={yes} onClose={onClose} />);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
  });
});

// Le menu agit sur un numéro de flux, et le serveur suivant a le sien : une
// seconde Entrée renommait « Jardin » en « Marée du soir » sur l'autre serveur.
describe('FeedContextMenu — le serveur change dessous', () => {
  it.each([['le menu', null], ['le renommage', 'sidebar.rename'], ['la question', 'sidebar.unsubscribe']])('%s se ferme sans rien envoyer', (_n, entry) => {
    act(() => { useAuthStore.setState({ activeServerId: '1' }); });
    const onRename = vi.fn(yes);
    const onDelete = vi.fn(yes);
    const onClose = vi.fn();
    render(<FeedContextMenu feed={feed} x={10} y={10} onRename={onRename} onDelete={onDelete} onClose={onClose} />);
    if (entry) fireEvent.click(screen.getByText(entry));
    act(() => { useAuthStore.setState({ activeServerId: 1 }); });
    expect(onClose).not.toHaveBeenCalled();
    act(() => { useAuthStore.setState({ activeServerId: '2' }); });
    expect(onClose).toHaveBeenCalled();
    expect(onRename).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });
});

describe('FeedContextMenu — le serveur change pendant le désabonnement', () => {
  it('la question validée reste jusqu’à la réponse, et ne ferme qu’une fois', async () => {
    let finish = (_ok: boolean) => {};
    const onDelete = vi.fn(() => new Promise<boolean>((r) => { finish = r; }));
    const onClose = vi.fn();
    act(() => { useAuthStore.setState({ activeServerId: '1' }); });
    render(<FeedContextMenu feed={feed} x={10} y={10} onRename={yes} onDelete={onDelete} onClose={onClose} />);
    fireEvent.click(screen.getByText('sidebar.unsubscribe'));
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'sidebar.unsubscribe' })); });
    expect(onDelete).toHaveBeenCalledTimes(1);
    act(() => { useAuthStore.setState({ activeServerId: '2' }); });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { finish(true); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// Le désabonnement se confirmait dans le menu lui-même, « Supprimer » posé à
// l'endroit de l'entrée qui l'ouvrait ; et un échec fermait le menu comme si
// le flux était parti.
describe('FeedContextMenu — se désabonner et renommer', () => {
  const grace = () => act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });

  it('se désabonner passe par la boîte, que ni un double-clic ni un clic dedans ne referment', async () => {
    const onDelete = vi.fn(async () => true);
    const onClose = vi.fn();
    render(<FeedContextMenu feed={feed} x={10} y={10} onRename={yes} onDelete={onDelete} onClose={onClose} />);
    fireEvent.click(screen.getByText('sidebar.unsubscribe'));
    const dialog = screen.getByRole('alertdialog');
    fireEvent.pointerDown(dialog);
    const confirm = within(dialog).getByRole('button', { name: 'sidebar.unsubscribe' });
    fireEvent.click(confirm);
    expect(onDelete).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await grace();
    await act(async () => { fireEvent.click(confirm); });
    expect(onDelete).toHaveBeenCalledWith('feed/1');
    expect(onClose).toHaveBeenCalled();
  });

  it('un désabonnement refusé le dit', async () => {
    useUiStore.setState({ toasts: [] });
    render(<FeedContextMenu feed={feed} x={10} y={10} onRename={yes} onDelete={async () => false} onClose={() => {}} />);
    fireEvent.click(screen.getByText('sidebar.unsubscribe'));
    await grace();
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'sidebar.unsubscribe' })); });
    expect(useUiStore.getState().toasts.map((x) => x.message)).toContain('sidebar.unsubscribeFailed');
  });

  it('un renommage refusé le dit', async () => {
    useUiStore.setState({ toasts: [] });
    render(<FeedContextMenu feed={feed} x={10} y={10} onRename={async () => false} onDelete={yes} onClose={() => {}} />);
    fireEvent.click(screen.getByText('sidebar.rename'));
    const field = screen.getByDisplayValue('The Register');
    fireEvent.change(field, { target: { value: 'El Reg' } });
    await act(async () => { fireEvent.submit(field.closest('form')!); });
    expect(useUiStore.getState().toasts.map((x) => x.message)).toContain('sidebar.renameFailed');
  });
});

// L'Échap du menu, posé en capture avant celui de la boîte, refermait la
// confirmation pendant que la requête tournait : la boîte refuse Échap tant
// qu'elle travaille, mais `stopPropagation` n'arrête pas un autre écouteur du
// même nœud.
describe('FeedContextMenu — Échap pendant le désabonnement', () => {
  it('ne ferme rien tant que la requête n’a pas répondu', async () => {
    const onClose = vi.fn();
    const pending = () => new Promise<boolean>(() => {});
    render(<FeedContextMenu feed={feed} x={10} y={10} onRename={yes} onDelete={pending} onClose={onClose} />);
    fireEvent.click(screen.getByText('sidebar.unsubscribe'));
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'sidebar.unsubscribe' }));
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});

describe('FeedContextMenu — ordre de ce flux', () => {
  it('propose Aléatoire, le retient et le montre choisi', () => {
    useUiStore.setState({ feedSettings: {}, randomViews: {} });
    useAuthStore.setState({ activeServerId: '1' } as never);
    const onClose = vi.fn();
    render(<FeedContextMenu feed={feed} x={0} y={0} onRename={yes} onDelete={yes} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'articleList.random' }));
    expect(useUiStore.getState().randomViews).toEqual({ '1|feed/1': true });
    expect(onClose).toHaveBeenCalled();
    cleanup();
    render(<FeedContextMenu feed={feed} x={0} y={0} onRename={yes} onDelete={yes} onClose={() => {}} />);
    expect(screen.getByRole('button', { name: 'articleList.random' }).getAttribute('aria-pressed')).toBe('true');
  });
});

// Le choix efface l'ordre du flux : la liste doit suivre, sinon elle reste à l'envers
// sous la vue devenue « plus récents d'abord », et se range sous sa clé.
describe('FeedContextMenu — Aléatoire sur le flux ouvert', () => {
  const pick = () => {
    render(<FeedContextMenu feed={feed} x={10} y={10} onRename={yes} onDelete={yes} onClose={() => {}} />);
    fireEvent.click(document.body.querySelector('button[title="articleList.random"]')!);
  };
  afterEach(() => { Object.assign(shown, { selectedFeed: null, randomView: false }); });

  it('recharge la liste quand le tirage ne peut pas se faire (hors ligne, Favoris, recherche)', () => {
    const loadArticles = vi.fn();
    Object.assign(shown, { selectedFeed: feed, loadArticles, setRandomView: () => {} });
    pick();
    expect(loadArticles).toHaveBeenCalledOnce();
  });

  it('ne recharge pas par-dessus un tirage', () => {
    const loadArticles = vi.fn();
    Object.assign(shown, { selectedFeed: feed, loadArticles, setRandomView: (on: boolean) => { shown.randomView = on; } });
    pick();
    expect(loadArticles).not.toHaveBeenCalled();
  });
});

// Téléphone couché : le menu fait 380 px, l'écran 331. « Se désabonner » était
// sous le bord, sans défilement.
describe('FeedContextMenu — écran bas', () => {
  it('ne dépasse pas l’écran et défile', () => {
    render(<FeedContextMenu feed={feed} x={10} y={10} onRename={yes} onDelete={yes} onClose={() => {}} />);
    const menu = screen.getByText('sidebar.feedOrderThisFeed').closest<HTMLElement>('[data-floating-surface]')!;
    expect(menu.style.overflowY).toBe('auto');
    expect(menu.style.maxHeight).toContain('100dvh');
  });
});
