// @vitest-environment jsdom
//
// Téléphone : les menus de la barre latérale s'ouvrent en feuille du bas,
// par-dessus le tiroir. Ailleurs : le menu flottant.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act, within } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { name?: string }) => (o?.name ? `${k}:${o.name}` : k), i18n: { language: 'fr' } }),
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
  return { breakpoint: 'mobile' };
});
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => env.breakpoint }));

import Sidebar from './Sidebar';
import MobileDrawer from '../MobileDrawer';
import { useAndroidBack, resetBackLayers } from '../../hooks/useAndroidBack';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { useAuthStore } from '../../stores/authStore';

const A = { id: 'user/-/label/A', label: 'Cat A' };
const feed = { id: 'feed/1', title: 'Le Flux', categories: [A] };
const renameFeed = vi.fn(async () => true);
const drawerOpen = () => useUiStore.getState().sidebarVisible;
const sheet = () => screen.queryByRole('dialog');
const row = (name: RegExp) => screen.getByRole('button', { name });
const settle = (ms = 5) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

/** La barre latérale dans son tiroir, avec le retour d'Android, comme dans `App`. */
function Phone() {
  const open = useUiStore((s) => s.sidebarVisible);
  const close = () => useUiStore.getState().setSidebarVisible(false);
  const nothing = () => {};
  useAndroidBack(
    { search: false, article: false, focus: false, drawer: open, prefs: false },
    { search: nothing, article: nothing, focus: nothing, drawer: close, prefs: nothing },
  );
  return <MobileDrawer open={open} onClose={close}><Sidebar /></MobileDrawer>;
}

async function longPress(el: HTMLElement) {
  fireEvent.touchStart(el, { touches: [{ clientX: 10, clientY: 10 }], targetTouches: [{ clientX: 10, clientY: 10 }] });
  await settle(520);
  fireEvent.touchEnd(el, { touches: [] });
}

beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear();
  env.breakpoint = 'mobile';
  useAuthStore.setState({ activeServerId: '1' } as never);
  useUiStore.setState({
    sidebarVisible: true, sidebarIsPreference: false, collapsedCategories: {}, randomViews: {}, labelsCollapsed: false,
    savedSearches: [{ q: 'linux', server: '1' }], feedSettings: {},
  } as never);
  useFeedStore.setState({
    subscriptions: [feed], unreadCounts: { 'feed/1': 3 }, labels: [{ id: 'user/-/label/Lire', type: 'tag' }], labelUnreadServer: false,
    categoryIds: [], folderIds: [], selectedFeed: null, filter: 'all', searchQuery: '', renameFeed,
  } as never);
});
afterEach(() => { cleanup(); resetBackLayers(); vi.restoreAllMocks(); });

describe('Téléphone — les menus de la barre latérale en feuille du bas', () => {
  it.each([
    ['flux', /^Le Flux/, 'sidebar.unsubscribe', 'Le Flux'],
    ['catégorie', /^Cat A/, 'preferences.shortcuts.markAllRead', 'Cat A'],
    ['recherche enregistrée', /linux/, 'articleList.unsaveSearch', 'linux'],
    ['étiquette', /^Lire/, 'preferences.labels.delete', 'Lire'],
  ])('%s : une feuille à son nom, hors du tiroir ; ailleurs, un menu flottant', (_what, name, entry, title) => {
    const { unmount } = render(<Phone />);
    fireEvent.contextMenu(row(name));
    const box = screen.getByRole('dialog', { name: title });
    expect(box.classList.contains('bottom-sheet')).toBe(true);
    expect(box.closest('aside')).toBeNull();
    expect(within(box).getByText(entry).closest('button')!.classList.contains('sheet-row')).toBe(true);
    unmount();
    env.breakpoint = 'tablet';
    render(<Phone />);
    fireEvent.contextMenu(row(name));
    expect(sheet()).toBeNull();
    expect(screen.getByText(entry).closest('[data-floating-surface]')).toBeTruthy();
  });

  it('appui long, puis Échap ou une tape sur le voile : la feuille seule se ferme, le focus revient à la ligne', async () => {
    render(<Phone />);
    await longPress(row(/^Le Flux/));
    expect(sheet()).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await settle();
    expect(sheet()).toBeNull();
    expect(drawerOpen()).toBe(true);
    expect(document.body.style.overflow).toBe('hidden'); // le tiroir tient toujours la page
    expect(document.activeElement).toBe(row(/^Le Flux/));
    await longPress(row(/^Lire/));
    await settle(320);
    fireEvent.click(document.querySelector('.bottom-sheet-root:not([data-leaving]) .bottom-sheet__backdrop')!);
    await settle();
    expect(sheet()).toBeNull();
    expect(drawerOpen()).toBe(true);
    expect(document.activeElement).toBe(row(/^Lire/));
  });

  it('double toucher sur « Renommer » : le second, sur le voile, ne ferme pas le formulaire plus petit', async () => {
    render(<Phone />);
    await longPress(row(/^Le Flux/));
    await settle(320);
    const at = { clientX: 120, clientY: 300, detail: 1 };
    fireEvent.click(screen.getByText('sidebar.rename'), at);
    fireEvent.click(document.querySelector('.bottom-sheet-root:not([data-leaving]) .bottom-sheet__backdrop')!, at);
    expect(screen.getByRole('textbox')).toBeTruthy();
    fireEvent.click(document.querySelector('.bottom-sheet-root:not([data-leaving]) .bottom-sheet__backdrop')!, { clientX: 120, clientY: 60, detail: 1 });
    await settle();
    expect(sheet()).toBeNull();
  });

  it('retour d’Android : la feuille, puis le tiroir', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 17; Pixel) AppleWebKit/537.36 Chrome/145.0 Mobile Safari/537.36');
    const push = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
    vi.spyOn(window.history, 'go').mockImplementation(() => {});
    resetBackLayers();
    render(<Phone />);
    await settle();
    fireEvent.contextMenu(row(/^Le Flux/));
    await settle();
    expect(push).toHaveBeenCalledTimes(2);
    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: { frirssDepth: 1 } })); });
    await settle();
    expect(sheet()).toBeNull();
    expect(drawerOpen()).toBe(true);
    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })); });
    expect(drawerOpen()).toBe(false);
  });

  // Le doigt de l'appui long reste posé dans le tiroir : en glissant, il le
  // refermait sous la feuille.
  it('le doigt qui glisse après l’appui long ne tire pas le tiroir', async () => {
    render(<Phone />);
    const el = row(/^Le Flux/);
    const at = (x: number) => ({ touches: [{ clientX: x, clientY: 10 }] });
    fireEvent.touchStart(el, at(300));
    await settle(520);
    for (const x of [280, 200, 60, 10]) fireEvent.touchMove(el, at(x));
    fireEvent.touchEnd(el, { touches: [] });
    expect(sheet()).toBeTruthy();
    expect(drawerOpen()).toBe(true);
  });

  it('les choix du flux : boutons de 44 px, et toute la ligne de l’interrupteur se touche', () => {
    render(<Phone />);
    fireEvent.contextMenu(row(/^Le Flux/));
    const order = screen.getByRole('group', { name: 'sidebar.feedOrderThisFeed' });
    for (const b of within(order).getAllByRole('button')) expect(b.className).toContain('w-11 h-11');
    fireEvent.click(screen.getByText('sidebar.openSiteDirectly'));
    expect(screen.getByRole('switch', { name: 'sidebar.openSiteDirectly' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(order).getByRole('button', { name: 'preferences.general.articleOrderOldest' }));
    expect(sheet()).toBeNull();
  });

  it('renommer dans la même feuille, champ de 16 px (en dessous, iOS zoome), puis le focus revient à la ligne', async () => {
    render(<Phone />);
    row(/^Le Flux/).focus();
    fireEvent.contextMenu(row(/^Le Flux/));
    const box = sheet();
    fireEvent.click(screen.getByText('sidebar.rename'));
    expect(sheet()).toBe(box);
    const field = screen.getByRole('textbox', { name: 'sidebar.renameFeed' });
    expect(document.activeElement).toBe(field);
    expect(field.className).toContain('text-base');
    fireEvent.change(field, { target: { value: 'Neuf' } });
    await act(async () => { fireEvent.submit(field.closest('form')!); });
    await settle();
    expect(renameFeed).toHaveBeenCalledExactlyOnceWith('feed/1', 'Neuf');
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(row(/^Le Flux/));
  });

  it('se désabonner : la question remplace la feuille ; annulée, le focus revient à la ligne', async () => {
    render(<Phone />);
    row(/^Le Flux/).focus();
    fireEvent.contextMenu(row(/^Le Flux/));
    screen.getByText('sidebar.unsubscribe').closest('button')!.focus();
    fireEvent.click(screen.getByText('sidebar.unsubscribe'));
    expect(document.querySelector('.bottom-sheet-root:not([data-leaving])')).toBeNull();
    expect(screen.getByText('sidebar.unsubscribeTitle:Le Flux')).toBeTruthy();
    fireEvent.click(screen.getByText('dialog.cancel'));
    await settle();
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(row(/^Le Flux/));
  });

  it('couleur d’une étiquette : des nuances de 44 px ; le second toucher d’un double toucher n’en choisit pas une', () => {
    render(<Phone />);
    fireEvent.contextMenu(row(/^Lire/));
    const at = { clientX: 50, clientY: 50 };
    fireEvent.click(screen.getByText('preferences.labels.chooseColor'), { ...at, detail: 1 });
    const red = screen.getByRole('button', { name: 'preferences.labelSwatches.red' });
    expect(red.style.height).toBe('44px');
    fireEvent.click(red, { ...at, detail: 2 });
    expect(sheet()).toBeTruthy();
    fireEvent.click(red, { clientX: 200, clientY: 200, detail: 1 });
    expect(sheet()).toBeNull();
  });
});
