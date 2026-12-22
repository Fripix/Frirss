// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';
import LabelsTab from './LabelsTab';
import { useFeedStore } from '../../stores/feedStore';
import { useThemeStore } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';
import type { Tag } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, o?: { label?: string; value?: string; name?: string }) =>
      k === 'app.labelValue' ? `${o?.label} : ${o?.value}` : o?.name ? `${k}:${o.name}` : k,
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

const L = (n: string) => `user/-/label/${n}`;
const dropFocus = () => (document.activeElement as HTMLElement | null)?.blur();
/** Le renommage du store : la liste relue porte le nouveau nom. */
const renamed = vi.fn(async (oldId: string, newName: string) => {
  dropFocus();
  useFeedStore.setState({ labels: useFeedStore.getState().labels.map((l) => (l.id === oldId ? { ...l, id: L(newName) } : l)) });
  return true;
});

const renameBtn = (name: string) => screen.getByRole('button', { name: `preferences.labels.rename : ${name}` });
const moveBtn = (name: string) => screen.getByRole('button', { name: `preferences.labels.moveTooltip : ${name}` });
const field = () => screen.getByRole('textbox', { name: 'preferences.labels.rename' });

// Campagne r3, B3 : après « Renommer » ou « Déplacer » une étiquette, la ligne
// revient sous un autre identifiant et le focus tombait sur <body>.
describe('Préférences › Étiquettes — le focus après Renommer et Déplacer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUiStore.setState({ toasts: [], labelSortAlpha: true });
    useThemeStore.setState({ labelColors: {} });
    useFeedStore.setState({
      labels: [{ id: L('Veille'), type: 'tag' }, { id: L('Tech/Tuto'), type: 'tag' }, { id: L('Tech/Astuces'), type: 'tag' }] as Tag[],
      subscriptions: [], categoryIds: [], folderIds: [],
      renameLabel: renamed,
    } as never);
  });

  it('Renommer → Valider : le focus va au bouton Renommer de l’étiquette sous son nouveau nom', async () => {
    render(<LabelsTab resetLabelColors={() => {}} />);
    fireEvent.click(renameBtn('Veille'));
    fireEvent.change(field(), { target: { value: 'Veille pro' } });
    await act(async () => { fireEvent.submit(field().closest('form')!); });
    expect(renamed).toHaveBeenCalledWith(L('Veille'), 'Veille pro');
    expect(document.activeElement).toBe(renameBtn('Veille pro'));
  });

  it('une étiquette enfant renommée : le focus suit sa nouvelle ligne dans le groupe', async () => {
    render(<LabelsTab resetLabelColors={() => {}} />);
    fireEvent.click(renameBtn('Tuto'));
    fireEvent.change(field(), { target: { value: 'Guide' } });
    await act(async () => { fireEvent.submit(field().closest('form')!); });
    expect(renamed).toHaveBeenCalledWith(L('Tech/Tuto'), 'Tech/Guide');
    expect(document.activeElement).toBe(renameBtn('Guide'));
  });

  it('Annuler, Échap ou un nom inchangé : le focus revient au bouton Renommer', async () => {
    render(<LabelsTab resetLabelColors={() => {}} />);
    fireEvent.click(renameBtn('Veille'));
    fireEvent.click(screen.getByRole('button', { name: 'preferences.labels.cancel' }));
    expect(document.activeElement).toBe(renameBtn('Veille'));
    fireEvent.click(renameBtn('Veille'));
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(document.activeElement).toBe(renameBtn('Veille'));
    fireEvent.click(renameBtn('Veille'));
    await act(async () => { fireEvent.submit(field().closest('form')!); });
    expect(renamed).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(renameBtn('Veille'));
  });

  it('un renommage refusé le dit, et le focus revient au bouton Renommer de la même ligne', async () => {
    useFeedStore.setState({ renameLabel: vi.fn(async () => { dropFocus(); return false; }) } as never);
    render(<LabelsTab resetLabelColors={() => {}} />);
    fireEvent.click(renameBtn('Veille'));
    fireEvent.change(field(), { target: { value: 'Veille pro' } });
    await act(async () => { fireEvent.submit(field().closest('form')!); });
    expect(useUiStore.getState().toasts.map((x) => x.message)).toContain('preferences.labels.renameFailed');
    expect(document.activeElement).toBe(renameBtn('Veille'));
  });

  it('Déplacer vers… : le focus va au bouton Déplacer de l’étiquette à sa nouvelle place', async () => {
    render(<LabelsTab resetLabelColors={() => {}} />);
    fireEvent.click(moveBtn('Tuto'));
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'preferences.labels.moveTo' }), { target: { value: '' } }); });
    expect(renamed).toHaveBeenCalledWith(L('Tech/Tuto'), 'Tuto');
    expect(document.activeElement).toBe(moveBtn('Tuto'));
    expect(screen.getAllByRole('button', { name: 'preferences.labels.moveTooltip : Tuto' })).toHaveLength(1);
  });

  it('Déplacer refusé (nom pris) ou annulé : le focus revient au bouton Déplacer', async () => {
    useFeedStore.setState({ labels: [...useFeedStore.getState().labels, { id: L('Astuces'), type: 'tag' }] as Tag[] });
    render(<LabelsTab resetLabelColors={() => {}} />);
    const astucesChild = () => screen.getAllByRole('button', { name: 'preferences.labels.moveTooltip : Astuces' })
      .find((b) => b.closest('.pl-3'))!;
    fireEvent.click(astucesChild());
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'preferences.labels.moveTo' }), { target: { value: '' } }); });
    expect(renamed).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(astucesChild());
    fireEvent.click(moveBtn('Veille'));
    fireEvent.click(screen.getByRole('button', { name: 'preferences.labels.cancel' }));
    expect(document.activeElement).toBe(moveBtn('Veille'));
  });

  it('un focus posé ailleurs pendant l’envoi n’est pas volé', async () => {
    const elsewhere = document.createElement('button');
    document.body.appendChild(elsewhere);
    try {
      useFeedStore.setState({ renameLabel: vi.fn(async (oldId: string, name: string) => {
        elsewhere.focus();
        useFeedStore.setState({ labels: useFeedStore.getState().labels.map((l) => (l.id === oldId ? { ...l, id: L(name) } : l)) });
        return true;
      }) } as never);
      render(<LabelsTab resetLabelColors={() => {}} />);
      fireEvent.click(renameBtn('Veille'));
      fireEvent.change(field(), { target: { value: 'Veille pro' } });
      await act(async () => { fireEvent.submit(field().closest('form')!); });
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });
});
