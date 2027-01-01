// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, act, within } from '@testing-library/react';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';
import AppearanceTab from './AppearanceTab';
import { SHIPPED_THEMES, useThemeStore } from '../../stores/themeStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { n?: number }) => (o?.n !== undefined ? `${k}:${o.n}` : k) }),
}));

afterEach(cleanup);

describe('Préférences › Apparence › Thème — aide des préréglages', () => {
  // L'aide écrivait « 36 couleurs » en dur dans les dix langues, restée
  // fausse quand le panneau IA en a ajouté deux. Le nombre vient du thème.
  it('annonce le nombre réel de couleurs d’un thème', () => {
    render(<AppearanceTab onHighlight={() => {}} />);
    const n = Object.keys(SHIPPED_THEMES[0].colors).length;
    expect(n).toBe(38);
    expect(screen.getByText(`preferences.themes.presetsHint:${n}`)).toBeTruthy();
  });
});

// Supprimer un thème enregistré se faisait d'un seul clic sur « Suppr. ».
describe('Préférences › Apparence › Thème — supprimer un thème enregistré', () => {
  it('demande confirmation, et un double-clic ne valide pas', async () => {
    const deleteSavedTheme = vi.fn();
    const mine = { ...SHIPPED_THEMES[0], name: 'Mon thème' };
    useThemeStore.setState({ savedThemes: [...SHIPPED_THEMES, mine], deleteSavedTheme });
    render(<AppearanceTab onHighlight={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'preferences.themes.deleteShort' }));
    const dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'preferences.themes.delete' }));
    expect(deleteSavedTheme).not.toHaveBeenCalled();
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    fireEvent.click(within(dialog).getByRole('button', { name: 'preferences.themes.delete' }));
    expect(deleteSavedTheme).toHaveBeenCalledWith('Mon thème');
  });
});

// Les six thèmes livrés sont toujours en tête de `savedThemes` : chacun se
// montrait deux fois, en vignette puis dans « Thèmes enregistrés ».
describe('Préférences › Apparence › Thème — chaque thème une seule fois', () => {
  const DEFAULT = 'FriRSS Default';
  const mine = { ...SHIPPED_THEMES[0], name: 'Mon thème' };
  const load = (name: string, savedThemes = [...SHIPPED_THEMES]) => useThemeStore.setState({ savedThemes, theme: { ...SHIPPED_THEMES[0], name }, followSystem: false });
  const preset = (name: string) => screen.getByRole('button', { name });

  it('sans thème à soi, pas de liste : les vignettes suffisent, celle en cours est marquée', () => {
    load(DEFAULT);
    render(<AppearanceTab onHighlight={() => {}} />);
    expect(screen.queryByText('preferences.themes.savedThemes')).toBeNull();
    expect(screen.queryByText(DEFAULT)).toBeNull();
    expect(preset('Default').getAttribute('aria-pressed')).toBe('true');
    expect(preset('Night').getAttribute('aria-pressed')).toBe('false');
  });

  it('un thème à soi est listé, seul, avec son état ; les listes du système les gardent tous', () => {
    load('Mon thème', [...SHIPPED_THEMES, mine]);
    useThemeStore.setState({ followSystem: true });
    render(<AppearanceTab onHighlight={() => {}} />);
    const list = screen.getByText('preferences.themes.savedThemes').parentElement!;
    expect(within(list).getByText('Mon thème')).toBeTruthy();
    expect(within(list).getByText('preferences.themes.active')).toBeTruthy();
    expect(within(list).queryByText(/^FriRSS /)).toBeNull();
    expect(screen.getAllByRole('button', { pressed: false }).length).toBeGreaterThanOrEqual(SHIPPED_THEMES.length);
    const light = screen.getByRole('combobox', { name: 'preferences.themes.lightTheme' });
    expect(within(light).getAllByRole('option')).toHaveLength(SHIPPED_THEMES.length + 1);
  });

  it('une variante d’un thème livré (« FriRSS Night 2 ») reste listée', () => {
    load(DEFAULT, [...SHIPPED_THEMES, { ...mine, name: 'FriRSS Night 2' }]);
    render(<AppearanceTab onHighlight={() => {}} />);
    expect(screen.getByText('FriRSS Night 2')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'preferences.themes.load' })).toBeTruthy();
  });
});
