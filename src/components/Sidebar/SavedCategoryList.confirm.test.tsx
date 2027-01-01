// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen, fireEvent, act, within } from '@testing-library/react';
import { SavedCategoryList } from './Sidebar';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';
import { LONG_PRESS_MS } from '../../hooks/useLongPress';
import type { Tag } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

const ID = 'user/-/label/À lire plus tard/Recettes';

// La croix supprimait la catégorie — et l'étiquette sur le serveur — d'un seul clic.
describe('Barre latérale — supprimer une catégorie de Favoris / À lire plus tard', () => {
  let deleteLabel: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    deleteLabel = vi.fn();
    useUiStore.setState({ toasts: [], savedCollapsed: {}, savedCategoryNames: {} } as never);
    useFeedStore.setState({ labels: [{ id: ID, type: 'tag' }] as Tag[], deleteLabel } as never);
  });

  it('demande confirmation, et un double-clic ne valide pas', async () => {
    deleteLabel.mockResolvedValue(true);
    render(<SavedCategoryList prefix="À lire plus tard" />);
    fireEvent.click(screen.getByRole('button', { name: 'saved.deleteCategory' }));
    const dialog = screen.getByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: 'saved.deleteCategory' });
    fireEvent.click(confirm);
    expect(deleteLabel).not.toHaveBeenCalled();
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    await act(async () => { fireEvent.click(confirm); });
    expect(deleteLabel).toHaveBeenCalledWith(ID);
  });

  it('un refus le dit, et la catégorie reste', async () => {
    deleteLabel.mockResolvedValue(false);
    render(<SavedCategoryList prefix="À lire plus tard" />);
    fireEvent.click(screen.getByRole('button', { name: 'saved.deleteCategory' }));
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'saved.deleteCategory' })); });
    expect(useUiStore.getState().toasts.map((x) => x.message)).toContain('preferences.labels.deleteFailed');
    expect(screen.getByText('Recettes')).toBeTruthy();
  });
});

// La croix ne se montre qu'au survol, et la page Étiquettes ne liste pas une
// catégorie vide : au doigt, rien ne la supprimait.
describe('Barre latérale — au doigt, un appui long propose de supprimer', () => {
  it('une catégorie vide disparaît', async () => {
    useUiStore.setState({ toasts: [], savedCollapsed: {}, savedCategoryNames: { Favoris: ['Vide'] } } as never);
    useFeedStore.setState({ labels: [], deleteLabel: vi.fn() } as never);
    render(<SavedCategoryList prefix="Favoris" />);
    const row = screen.getByRole('button', { name: 'Vide' });
    fireEvent.touchStart(row, { touches: [{ clientX: 5, clientY: 5 }] });
    await act(async () => { await new Promise((r) => setTimeout(r, LONG_PRESS_MS + 30)); });
    fireEvent.touchEnd(row);
    const dialog = screen.getByRole('alertdialog');
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'saved.deleteCategory' })); });
    expect(useUiStore.getState().savedCategoryNames.Favoris).toEqual([]);
  });
});
