// @vitest-environment jsdom
//
// « Tout marquer comme lu » dans le menu d'un flux et d'une catégorie : la vue
// s'ouvre, puis pose sa propre question.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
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
const command = vi.hoisted(() => {
  Object.assign(globalThis, { __APP_DEV_VERSION__: '', __APP_VERSION__: '0.0.0' });
  return { run: vi.fn() };
});
vi.mock('../../lib/toolbarCommands', async (orig) => ({ ...await orig<typeof import('../../lib/toolbarCommands')>(), runToolbarCommand: command.run }));

import Sidebar from './Sidebar';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { useAuthStore } from '../../stores/authStore';
import { randomViewKey } from '../../lib/randomDraw';

const A = { id: 'user/-/label/A', label: 'Cat A' };
const subs = [{ id: 'feed/1', title: 'Un', categories: [A] }, { id: 'feed/2', title: 'Deux', categories: [A] }, { id: 'feed/9', title: 'Seul', categories: [] }];
// Comme le vrai : la liste gardée s'affiche, et sa relecture part aussitôt.
const show = (view: { id: string }) => useFeedStore.setState({ selectedFeed: view, revalidating: true } as never);
const selectView = vi.fn(show); const selectCategory = vi.fn(show);
const listRead = () => act(async () => { useFeedStore.setState({ revalidating: false }); await new Promise((r) => setTimeout(r, 5)); });
const ITEM = 'preferences.shortcuts.markAllRead';
const menuOf = (name: string) => { fireEvent.contextMenu(screen.getByRole('button', { name: new RegExp(`^${name}`) })); return screen.queryByText(ITEM); };
const later = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear();
  useAuthStore.setState({ activeServerId: '1' } as never);
  useUiStore.setState({ collapsedCategories: {}, randomViews: {} } as never);
  useFeedStore.setState({ subscriptions: subs, unreadCounts: { 'feed/1': 3, 'feed/9': 1 }, labels: [], selectedFeed: null, searchQuery: '', revalidating: false, selectView, selectCategory } as never);
});
afterEach(cleanup);

describe('« Tout marquer comme lu » depuis la barre latérale', () => {
  it('flux : l’ouvre, puis lance « Tout lu » de la liste', async () => {
    render(<Sidebar />);
    fireEvent.click(menuOf('Un')!);
    expect(selectView).toHaveBeenCalledWith(subs[0]);
    await later();
    // La liste gardée s'arrête aux anciens : les arrivées resteraient non lues.
    expect(command.run).not.toHaveBeenCalled();
    await listRead();
    expect(command.run).toHaveBeenCalledExactlyOnceWith('markAllRead');
    expect(screen.queryByText(ITEM)).toBeNull();
  });

  it('catégorie : pareil, par le clic droit sur son nom', async () => {
    render(<Sidebar />);
    fireEvent.click(menuOf('Cat A')!);
    expect(selectCategory).toHaveBeenCalledWith({ id: A.id, label: A.label });
    await listRead();
    expect(command.run).toHaveBeenCalledExactlyOnceWith('markAllRead');
  });

  it('une autre vue ouverte, ou une recherche, avant la fin de la relecture : rien n’est marqué', async () => {
    for (const away of [{ selectedFeed: subs[1] }, { searchQuery: 'x' }]) {
      useFeedStore.setState({ searchQuery: '' } as never);
      render(<Sidebar />);
      fireEvent.click(menuOf('Un')!);
      act(() => { useFeedStore.setState(away as never); });
      await listRead();
      cleanup();
    }
    expect(command.run).not.toHaveBeenCalled();
  });

  // En Focus sur tablette, la liste n'est pas montée : personne ne répondait.
  it('quitte le Focus, où la liste n’existe pas', () => {
    useUiStore.setState({ readingFocus: true } as never);
    render(<Sidebar />);
    fireEvent.click(menuOf('Un')!);
    expect(useUiStore.getState().readingFocus).toBe(false);
  });

  it('le « ⋯ » d’une catégorie laisse le focus à son nom, visible après le survol', () => {
    render(<Sidebar />);
    const more = screen.getByRole('button', { name: 'sidebar.editCategory', hidden: true });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(document.activeElement?.textContent).toBe('Cat A');
  });

  it('rien à marquer, ou vue en ordre aléatoire (qui ne se marque pas) : pas d’entrée', () => {
    useUiStore.setState({ randomViews: { [randomViewKey('1', 'feed/1')]: true, [randomViewKey('1', A.id)]: true } } as never);
    render(<Sidebar />);
    expect(menuOf('Deux')).toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(menuOf('Un')).toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(menuOf('Cat A')).toBeNull();
  });

  // Le groupe « Sans catégorie » n'existe pas chez FreshRSS.
  it('« Sans catégorie » n’a pas de menu', () => {
    render(<Sidebar />);
    expect(menuOf('sidebar.uncategorized')).toBeNull();
  });
});
