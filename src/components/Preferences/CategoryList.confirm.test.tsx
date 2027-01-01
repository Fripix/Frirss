// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act, within } from '@testing-library/react';
import CategoryList from './CategoryList';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { useAuthStore } from '../../stores/authStore';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';
import type { Subscription } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { name?: string; label?: string; value?: string }) => (k === 'app.labelValue' ? `${o?.label} : ${o?.value}` : o?.name ? `${k}:${o.name}` : k) }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

describe('Préférences › Flux › Catégories — supprimer', () => {
  let deleteCategory: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    deleteCategory = vi.fn();
    useUiStore.setState({ toasts: [] });
    useFeedStore.setState({
      subscriptions: [{ id: 'feed/1', title: 'Un flux', categories: [{ id: 'user/-/label/Tech', label: 'Tech' }] }] as Subscription[],
      deleteCategory,
    } as never);
  });

  // La confirmation s'ouvrait en place sous la ligne : un double-clic sur la
  // corbeille pouvait tomber sur « Supprimer la catégorie ».
  it('passe par la boîte, qui dit ce que deviennent les flux, et ferme après un échec', async () => {
    deleteCategory.mockResolvedValue(false);
    render(<CategoryList />);
    fireEvent.click(screen.getByRole('button', { name: 'preferences.categories.delete : Tech' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('preferences.categories.deleteTitle:Tech')).toBeTruthy();
    expect(within(dialog).getByText('preferences.categories.deleteWarning')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'preferences.categories.confirmDelete' }));
    expect(deleteCategory).not.toHaveBeenCalled();
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'preferences.categories.confirmDelete' })); });
    expect(deleteCategory).toHaveBeenCalledWith('user/-/label/Tech');
    expect(useUiStore.getState().toasts.map((x) => x.message)).toContain('preferences.categories.failed');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
  // Deux serveurs ont souvent une catégorie du même nom : le champ et la question
  // passaient à celle de l'autre.
  it.each([['la question', 'delete', 'alertdialog'], ['le champ de renommage', 'rename', 'textbox']])('%s se ferme quand le serveur change', (_n, action, role) => {
    act(() => { useAuthStore.setState({ activeServerId: '1' }); });
    render(<CategoryList />);
    fireEvent.click(screen.getByRole('button', { name: `preferences.categories.${action} : Tech` }));
    expect(screen.queryByRole(role)).not.toBeNull();
    act(() => { useAuthStore.setState({ activeServerId: '2' }); });
    expect(screen.queryByRole(role)).toBeNull();
    expect(deleteCategory).not.toHaveBeenCalled();
  });

  it('validée puis le serveur change pendant la requête : la question ne renaît pas sur la catégorie de l’autre', async () => {
    let finish = (_ok: boolean) => {};
    deleteCategory.mockReturnValue(new Promise<boolean>((r) => { finish = r; }));
    const tech = useFeedStore.getState().subscriptions;
    act(() => { useAuthStore.setState({ activeServerId: '1' }); });
    render(<CategoryList />);
    fireEvent.click(screen.getByRole('button', { name: 'preferences.categories.delete : Tech' }));
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'preferences.categories.confirmDelete' })); });
    expect(deleteCategory).toHaveBeenCalledTimes(1);
    act(() => { useAuthStore.setState({ activeServerId: '2' }); useFeedStore.setState({ subscriptions: [] }); });
    act(() => { useFeedStore.setState({ subscriptions: [...tech] }); });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await act(async () => { finish(true); });
    expect(deleteCategory).toHaveBeenCalledTimes(1);
  });

  // Les boutons de la ligne étaient masqués pendant la confirmation : le
  // déclencheur n'existait plus quand la boîte rendait le focus (T2O-3).
  it.each([['Annuler', 'cancel'], ['Échap', 'escape']])('%s : le focus revient sur le bouton qui a ouvert la boîte', async (_n, how) => {
    render(<CategoryList />);
    const trigger = screen.getByRole('button', { name: 'preferences.categories.delete : Tech' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.contains(document.activeElement)).toBe(true);
    await act(async () => {
      if (how === 'cancel') fireEvent.click(within(dialog).getByRole('button', { name: 'dialog.cancel' }));
      else fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'preferences.categories.delete : Tech' }));
  });

  it('la ligne garde ses boutons Renommer et Supprimer pendant la boîte, et le renommage les masque encore', () => {
    render(<CategoryList />);
    fireEvent.click(screen.getByRole('button', { name: 'preferences.categories.delete : Tech' }));
    expect(screen.queryByRole('button', { name: 'preferences.categories.rename : Tech' })).not.toBeNull();
    cleanup();
    render(<CategoryList />);
    fireEvent.click(screen.getByRole('button', { name: 'preferences.categories.rename : Tech' }));
    expect(screen.queryByRole('button', { name: 'preferences.categories.delete : Tech' })).toBeNull();
  });
});
