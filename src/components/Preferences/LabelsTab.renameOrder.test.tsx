// @vitest-environment jsdom
//
// Une étiquette renommée change d'identifiant : l'ordre personnalisé gardait
// l'ancien, et elle partait en bas de la liste, dans les Préférences comme dans
// la barre latérale.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';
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

const L = (n: string) => `user/-/label/${n}`;
let renameLabel: ReturnType<typeof vi.fn>;
const order = () => useUiStore.getState().labelOrder;
const setup = (names: string[], labelOrder: string[], over = {}) => {
  useUiStore.setState({ toasts: [], labelSortAlpha: false, labelOrder: labelOrder.map(L), ...over });
  useFeedStore.setState({ labels: names.map((n) => ({ id: L(n), type: 'tag' })) as Tag[], subscriptions: [], categoryIds: [], folderIds: [], renameLabel } as never);
  render(<LabelsTab resetLabelColors={() => {}} />);
};
async function rename(from: string, to: string) {
  fireEvent.click(screen.getByRole('button', { name: `preferences.labels.rename : ${from}` }));
  const field = screen.getByDisplayValue(from);
  fireEvent.change(field, { target: { value: to } });
  fireEvent.submit(field.closest('form')!);
  await vi.waitFor(() => expect(renameLabel).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  localStorage.clear();
  renameLabel = vi.fn(async () => true);
  useThemeStore.setState({ labelColors: {} });
});
afterEach(cleanup);

describe('Préférences › Étiquettes — une étiquette renommée garde sa place', () => {
  it('ordre personnalisé : le nouveau nom prend la place de l’ancien', async () => {
    setup(['B', 'C', 'A'], ['B', 'C', 'A']);
    await rename('B', 'Zèbre');
    expect(order()).toEqual([L('Zèbre'), L('C'), L('A')]);
    expect(JSON.parse(localStorage.getItem('frirss_labelOrder')!)).toEqual([L('Zèbre'), L('C'), L('A')]);
  });

  it('étiquette d’un groupe : sa place dans le groupe', async () => {
    setup(['Tech/B', 'Tech/A'], ['Tech/B', 'Tech/A']);
    await rename('B', 'Z');
    expect(order()).toEqual([L('Tech/Z'), L('Tech/A')]);
  });

  it('nom tapé avec des espaces autour : même identifiant que celui de FreshRSS', async () => {
    setup(['B', 'A'], ['B', 'A']);
    await rename('B', '  Neuf  ');
    expect(order()).toEqual([L('Neuf'), L('A')]);
  });

  it('renommage refusé : l’ordre ne bouge pas', async () => {
    renameLabel = vi.fn(async () => false);
    setup(['B', 'A'], ['B', 'A']);
    await rename('B', 'Neuf');
    expect(order()).toEqual([L('B'), L('A')]);
  });

  it('étiquette absente de l’ordre, ou ordre jamais choisi : rien n’est écrit', async () => {
    setup(['A', 'B'], ['A']);
    await rename('B', 'Neuf');
    expect(order()).toEqual([L('A')]);
    cleanup();
    localStorage.clear();
    renameLabel = vi.fn(async () => true);
    setup(['A', 'B'], [], { labelSortAlpha: true });
    await rename('B', 'Neuf');
    expect(order()).toEqual([]);
    expect(localStorage.getItem('frirss_labelOrder')).toBeNull();
  });

  it('le nouveau nom traînait déjà dans l’ordre : une seule entrée, à la place de l’étiquette renommée', async () => {
    setup(['B', 'A'], ['Neuf', 'A', 'B']);
    await rename('B', 'Neuf');
    expect(order()).toEqual([L('A'), L('Neuf')]);
  });

  it('ordre changé par un autre appareil pendant l’envoi : c’est le nouvel ordre qui est corrigé', async () => {
    renameLabel = vi.fn(async () => { useUiStore.setState({ labelOrder: [L('A'), L('C'), L('B')] }); return true; });
    setup(['B', 'C', 'A'], ['B', 'C', 'A']);
    await rename('B', 'Neuf');
    expect(order()).toEqual([L('A'), L('C'), L('Neuf')]);
  });

  it('déplacée vers un groupe par le menu : elle garde son rang', async () => {
    setup(['B', 'Tech', 'A'], ['B', 'Tech', 'A']);
    fireEvent.click(screen.getByRole('button', { name: 'preferences.labels.moveTooltip : B' }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Tech' } });
    await vi.waitFor(() => expect(renameLabel).toHaveBeenCalledWith(L('B'), 'Tech/B'));
    await vi.waitFor(() => expect(order()).toEqual([L('Tech/B'), L('Tech'), L('A')]));
  });
});

// Une catégorie de Favoris ou d'À lire plus tard garde aussi son nom dans les
// préférences : l'ancien restait dans la barre latérale, à côté du nouveau.
describe('Préférences › Étiquettes — une catégorie rangée suit', () => {
  const kept = () => useUiStore.getState().savedCategoryNames;
  it('renommée : un seul nom', async () => {
    setup(['Favoris/Soir'], [], { savedCategoryNames: { Favoris: ['Soir', 'Vide'] } });
    await rename('Soir', 'Nuit');
    expect(kept().Favoris).toEqual(['Nuit', 'Vide']);
  });
  it('renommage refusé : rien ne bouge', async () => {
    renameLabel = vi.fn(async () => false);
    setup(['Favoris/Soir'], [], { savedCategoryNames: { Favoris: ['Soir'] } });
    await rename('Soir', 'Nuit');
    expect(kept().Favoris).toEqual(['Soir']);
  });
});

describe('uiStore — une catégorie rangée change d’étiquette', () => {
  const kept = () => useUiStore.getState().savedCategoryNames;
  it('sortie du groupe, supprimée, ou étrangère aux deux groupes', () => {
    useUiStore.setState({ savedCategoryNames: { Favoris: ['Soir'], 'À lire plus tard': ['Ici'] } });
    useUiStore.getState().followSavedCategory(L('Tech/A'), L('Tech/B'));
    expect(kept()).toEqual({ Favoris: ['Soir'], 'À lire plus tard': ['Ici'] });
    useUiStore.getState().followSavedCategory(L('Favoris/Soir'), L('À lire plus tard/Soir'));
    expect(kept()).toEqual({ Favoris: [], 'À lire plus tard': ['Ici', 'Soir'] });
    useUiStore.getState().followSavedCategory(L('À lire plus tard/Soir'), null);
    expect(kept()['À lire plus tard']).toEqual(['Ici']);
    expect(JSON.parse(localStorage.getItem('frirss_savedCategoryNames')!)['À lire plus tard']).toEqual(['Ici']);
  });
});
