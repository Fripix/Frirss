// @vitest-environment jsdom
//
// Le menu d'une étiquette de la barre latérale : mêmes gestes que celui d'un
// flux, mêmes actions que Préférences › Étiquettes.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act, within } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, o?: { name?: string; label?: string; value?: string }) =>
      k === 'app.labelValue' ? `${o?.label} : ${o?.value}` : o?.name ? `${k}:${o.name}` : k,
    i18n: { language: 'fr' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}), listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  clearOfflineViews: vi.fn(async () => {}), queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
}));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
const env = vi.hoisted(() => {
  Object.assign(globalThis, { __APP_DEV_VERSION__: '', __APP_VERSION__: '0.0.0' });
  return { run: vi.fn(), breakpoint: 'desktop' };
});
vi.mock('../../lib/toolbarCommands', async (orig) => ({ ...await orig<typeof import('../../lib/toolbarCommands')>(), runToolbarCommand: env.run }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => env.breakpoint }));

import Sidebar from './Sidebar';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { useThemeStore } from '../../stores/themeStore';
import { useAuthStore } from '../../stores/authStore';
import { randomViewKey } from '../../lib/randomDraw';

const L = (n: string) => `user/-/label/${n}`;
const tags = (...names: string[]) => names.map((n) => ({ id: L(n), type: 'tag' }));
const show = (view: { id: string }) => useFeedStore.setState({ selectedFeed: view, revalidating: false } as never);
const selectView = vi.fn(show);
// Comme le vrai : la liste relue porte le nouveau nom, ou n'a plus l'étiquette.
const renameLabel = vi.fn(async (old: string, name: string) => {
  useFeedStore.setState((s) => ({ labels: s.labels.map((l) => (l.id === old ? { ...l, id: L(name) } : l)) }));
  return true;
});
const deleteLabel = vi.fn(async (id: string) => {
  useFeedStore.setState((s) => ({ labels: s.labels.filter((l) => l.id !== id) }));
  return true;
});

const MARK = 'preferences.shortcuts.markAllRead';
const RENAME = 'preferences.labels.rename';
const COLOR = 'preferences.labels.chooseColor';
const DELETE = 'preferences.labels.delete';
const row = (name: string) => screen.getByText(name).closest('button')!;
const openMenu = (name: string) => fireEvent.contextMenu(row(name), { clientX: 30, clientY: 30 });
const toasts = () => useUiStore.getState().toasts.map((x) => x.message);
const settle = (ms = 5) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear();
  env.breakpoint = 'desktop';
  useAuthStore.setState({ activeServerId: '1' } as never);
  useThemeStore.setState({ labelColors: {} });
  useUiStore.setState({
    toasts: [], randomViews: {}, labelsCollapsed: false, collapsedLabelGroups: {}, labelOrder: [], labelSortAlpha: true,
    savedSearches: [], sidebarVisible: true, sidebarIsPreference: false, showLabelUnread: true, showLabelCounts: false,
  } as never);
  useFeedStore.setState({
    subscriptions: [], categoryIds: [L('News')], folderIds: [], selectedFeed: null, filter: 'all', searchQuery: '', revalidating: false,
    labels: tags('Lire', 'Tech', 'Tech/Tuto', 'Vide/Seul', 'Zoo'), labelUnreadServer: true,
    unreadCounts: { [L('Lire')]: 3, [L('Tech')]: 2 }, selectView, renameLabel, deleteLabel,
  } as never);
});
afterEach(cleanup);

describe('Menu d’une étiquette — ouverture', () => {
  it('clic droit : les quatre entrées ; le menu du navigateur est retenu', () => {
    render(<Sidebar />);
    expect(openMenu('Lire')).toBe(false);
    for (const entry of [MARK, RENAME, COLOR, DELETE]) expect(screen.getByText(entry)).toBeTruthy();
  });

  it('touche Menu (sans coordonnées) : le menu se pose sous la ligne, et rend le focus à la fermeture', () => {
    render(<Sidebar />);
    const button = row('Lire');
    button.getBoundingClientRect = () => ({ left: 12, bottom: 90, top: 60, right: 200, width: 188, height: 30 }) as DOMRect;
    button.focus();
    fireEvent.contextMenu(button, { clientX: 0, clientY: 0 });
    const menu = screen.getByText(RENAME).closest<HTMLElement>('[data-floating-surface]')!;
    expect([menu.style.left, menu.style.top]).toEqual(['12px', '90px']);
    expect(menu.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByText(RENAME)).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('étiquette d’un groupe et étiquette parente : oui ; groupe sans étiquette à lui : pas de menu', () => {
    render(<Sidebar />);
    openMenu('Tuto');
    expect(screen.getByText(DELETE)).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    openMenu('Tech');
    expect(screen.getByText(DELETE)).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(openMenu('Vide')).toBe(true);
    expect(screen.queryByText(DELETE)).toBeNull();
  });

  it.each(['Lire', 'Tech'])('appui long sur « %s » : le menu, sans ouvrir l’étiquette ni replier le groupe', (name) => {
    vi.useFakeTimers();
    try {
      render(<Sidebar />);
      const button = row(name);
      fireEvent.touchStart(button, { touches: [{ clientX: 10, clientY: 10 }] });
      act(() => { vi.advanceTimersByTime(500); });
      fireEvent.touchEnd(button, { touches: [] });
      fireEvent.click(button, { detail: 1 });
      act(() => { vi.advanceTimersByTime(600); });
      expect(screen.getByText(RENAME)).toBeTruthy();
      expect(selectView).not.toHaveBeenCalled();
      expect(screen.getByText('Tuto')).toBeTruthy();
      expect(useUiStore.getState().sidebarVisible).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  // Le clic d'une étiquette parente attend 250 ms un éventuel double-clic.
  it('étiquette parente : une ouverture en attente est oubliée quand le menu s’ouvre', async () => {
    render(<Sidebar />);
    fireEvent.click(row('Tech'), { detail: 1 });
    openMenu('Tech');
    await settle(300);
    expect(selectView).not.toHaveBeenCalled();
  });

  it('un article glissé se pose toujours sur la ligne', () => {
    const toggleArticleLabel = vi.fn();
    useFeedStore.setState({ toggleArticleLabel } as never);
    render(<Sidebar />);
    const data = { types: ['application/frirss-article'], getData: () => JSON.stringify({ id: 'a1', labels: [] }), dropEffect: '' };
    fireEvent.dragOver(row('Lire'), { dataTransfer: data });
    fireEvent.drop(row('Lire'), { dataTransfer: data });
    expect(toggleArticleLabel).toHaveBeenCalledExactlyOnceWith({ id: 'a1', labels: [] }, L('Lire'));
  });
});

describe('Menu d’une étiquette — tout marquer comme lu', () => {
  it('ouvre l’étiquette, puis lance « Tout lu » de la liste', async () => {
    render(<Sidebar />);
    openMenu('Lire');
    fireEvent.click(screen.getByText(MARK));
    expect(selectView).toHaveBeenCalledExactlyOnceWith({ id: L('Lire'), title: 'Lire' });
    await settle();
    expect(env.run).toHaveBeenCalledExactlyOnceWith('markAllRead');
    expect(screen.queryByText(MARK)).toBeNull();
  });

  it('absent sans non-lu et en ordre aléatoire ; offert quand le serveur ne compte pas les étiquettes', () => {
    useUiStore.setState({ randomViews: { [randomViewKey('1', L('Tech'))]: true } } as never);
    render(<Sidebar />);
    for (const name of ['Zoo', 'Tech']) {
      openMenu(name);
      expect(screen.queryByText(MARK)).toBeNull();
      fireEvent.keyDown(document.body, { key: 'Escape' });
    }
    act(() => { useFeedStore.setState({ labelUnreadServer: false } as never); });
    openMenu('Zoo');
    expect(screen.getByText(MARK)).toBeTruthy();
  });
});

describe('Menu d’une étiquette — renommer', () => {
  const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: RENAME });
  const submit = async (value: string) => {
    fireEvent.change(field(), { target: { value } });
    await act(async () => { fireEvent.submit(field().closest('form')!); });
  };

  it('étiquette d’un groupe : le champ montre la feuille, le groupe reste ; couleur et ordre suivent, le focus aussi', async () => {
    useThemeStore.setState({ labelColors: { [L('Tech/Tuto')]: { color: '#ef4444', inherit: true } } });
    useUiStore.setState({ labelOrder: [L('Zoo'), L('Tech/Tuto')] });
    render(<Sidebar />);
    openMenu('Tuto');
    fireEvent.click(screen.getByText(RENAME));
    expect(field().value).toBe('Tuto');
    await submit('Guide');
    await settle();
    expect(renameLabel).toHaveBeenCalledExactlyOnceWith(L('Tech/Tuto'), 'Tech/Guide');
    expect(useThemeStore.getState().labelColors).toEqual({ [L('Tech/Guide')]: { color: '#ef4444', inherit: true } });
    expect(useUiStore.getState().labelOrder).toEqual([L('Zoo'), L('Tech/Guide')]);
    expect(screen.queryByRole('textbox', { name: RENAME })).toBeNull();
    expect(document.activeElement).toBe(row('Guide'));
  });

  it('nom déjà pris (étiquette ou catégorie) : rien ne part, le motif s’affiche, le champ reste', async () => {
    render(<Sidebar />);
    openMenu('Lire');
    fireEvent.click(screen.getByText(RENAME));
    await submit('zoo');
    expect(screen.getByText('preferences.labels.nameIsLabel:zoo')).toBeTruthy();
    await submit('News');
    expect(screen.getByText('preferences.labels.nameIsCategory:News')).toBeTruthy();
    expect(renameLabel).not.toHaveBeenCalled();
    expect(field()).toBeTruthy();
  });

  it('refusé par FreshRSS : le dit, et l’étiquette garde sa couleur', async () => {
    renameLabel.mockResolvedValueOnce(false);
    useThemeStore.setState({ labelColors: { [L('Lire')]: { color: '#ef4444' } } });
    render(<Sidebar />);
    openMenu('Lire');
    fireEvent.click(screen.getByText(RENAME));
    await submit('Autre');
    expect(toasts()).toEqual(['preferences.labels.renameFailed']);
    expect(Object.keys(useThemeStore.getState().labelColors)).toEqual([L('Lire')]);
  });
});

describe('Menu d’une étiquette — couleur', () => {
  it('une nuance s’applique et ferme le menu ; la couleur choisie se retire', () => {
    render(<Sidebar />);
    openMenu('Lire');
    fireEvent.click(screen.getByText(COLOR));
    expect(screen.queryByText('preferences.labels.removeColor')).toBeNull();
    const red = screen.getByRole('button', { name: 'preferences.labelSwatches.red' });
    expect(document.activeElement).toBe(red); // le clavier entre dans la grille
    fireEvent.click(red);
    expect(useThemeStore.getState().getLabelColor(L('Lire'))).toBe('#ef4444');
    expect(screen.queryByRole('button', { name: 'preferences.labelSwatches.red' })).toBeNull();
    openMenu('Lire');
    fireEvent.click(screen.getByText(COLOR));
    fireEvent.click(screen.getByText('preferences.labels.removeColor'));
    expect(useThemeStore.getState().getLabelColor(L('Lire'))).toBeNull();
  });

  it('étiquette parente colorée : « Appliquer aux sous-étiquettes », comme dans les Préférences', () => {
    useThemeStore.setState({ labelColors: { [L('Tech')]: { color: '#ef4444', inherit: true } } });
    render(<Sidebar />);
    openMenu('Tech');
    fireEvent.click(screen.getByText(COLOR));
    fireEvent.click(screen.getByRole('checkbox', { name: 'preferences.labels.applyToSub' }));
    expect(useThemeStore.getState().getLabelColor(L('Tech/Tuto'))).toBeNull();
  });
});

describe('Menu d’une étiquette — supprimer', () => {
  const confirm = async () => {
    await settle(CONFIRM_GRACE_MS + 20);
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: DELETE })); });
    await settle();
  };

  it('demande d’abord, puis retire l’étiquette et sa couleur ; le focus va à la voisine', async () => {
    useThemeStore.setState({ labelColors: { [L('Lire')]: { color: '#ef4444' } } });
    render(<Sidebar />);
    row('Lire').focus();
    openMenu('Lire');
    fireEvent.click(screen.getByText(DELETE));
    expect(screen.getByText('preferences.labels.confirmDelete:Lire')).toBeTruthy();
    expect(screen.getByText('preferences.labels.confirmDeleteMessage')).toBeTruthy();
    expect(deleteLabel).not.toHaveBeenCalled();
    await confirm();
    expect(deleteLabel).toHaveBeenCalledExactlyOnceWith(L('Lire'));
    expect(useThemeStore.getState().labelColors).toEqual({});
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(row('Zoo'));
  });

  it('échec : le dit ; annuler : rien', async () => {
    deleteLabel.mockResolvedValueOnce(false);
    render(<Sidebar />);
    openMenu('Lire');
    fireEvent.click(screen.getByText(DELETE));
    await confirm();
    expect(toasts()).toEqual(['preferences.labels.deleteFailed']);
    deleteLabel.mockClear();
    openMenu('Lire');
    fireEvent.click(screen.getByText(DELETE));
    fireEvent.click(screen.getByText('dialog.cancel'));
    expect(deleteLabel).not.toHaveBeenCalled();
    expect(screen.queryByText(RENAME)).toBeNull();
  });
});

describe('Menu d’une étiquette — défauts de la relecture', () => {
  it('le motif d’un refus agrandit le menu : il reste dans la fenêtre', () => {
    // Le menu mesure 100 px, et 140 avec le motif du refus.
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.querySelector('input[aria-invalid="true"]') ? 140 : 100;
      return { left: 0, top: 0, right: 200, bottom: height, width: 200, height } as DOMRect;
    });
    try {
      render(<Sidebar />);
      fireEvent.contextMenu(row('Lire'), { clientX: 30, clientY: window.innerHeight - 10 });
      fireEvent.click(screen.getByText(RENAME));
      const menu = screen.getByRole('textbox', { name: RENAME }).closest<HTMLElement>('[data-floating-surface]')!;
      const bottom = (height: number) => parseFloat(menu.style.top) + height;
      expect(bottom(100)).toBeLessThanOrEqual(window.innerHeight);
      fireEvent.change(screen.getByRole('textbox', { name: RENAME }), { target: { value: 'News' } });
      expect(bottom(140)).toBeLessThanOrEqual(window.innerHeight);
    } finally { spy.mockRestore(); }
  });

  it('la réponse tardive d’un renommage ne ferme pas le menu ouvert depuis', async () => {
    let answer = (_ok: boolean) => {};
    renameLabel.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    render(<Sidebar />);
    openMenu('Lire');
    fireEvent.click(screen.getByText(RENAME));
    const field = () => screen.queryByRole('textbox', { name: RENAME }) as HTMLInputElement | null;
    fireEvent.change(field()!, { target: { value: 'Lecture' } });
    fireEvent.submit(field()!.closest('form')!);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    openMenu('Zoo');
    fireEvent.click(screen.getByText(RENAME));
    fireEvent.change(field()!, { target: { value: 'Zoologie' } });
    await act(async () => { answer(true); });
    expect(field()?.value).toBe('Zoologie');
  });
});
