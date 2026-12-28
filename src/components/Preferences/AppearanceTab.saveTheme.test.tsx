// @vitest-environment jsdom
//
// Le bouton « Enregistrer » du thème : il dit sous quel nom il a gardé une
// variante, demande avant de remplacer un AUTRE thème, et n'accepte pas un nom
// vide.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, act, within } from '@testing-library/react';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';
import AppearanceTab from './AppearanceTab';
import { SHIPPED_THEMES, useThemeStore } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { name?: string }) => (o?.name ? `${k}:${o.name}` : k) }),
}));

const [shipped] = SHIPPED_THEMES;
const mine = { ...shipped, name: 'Mon thème', colors: { ...shipped.colors, accent: '#111111' } };
const store = () => useThemeStore.getState();
const accentOf = (name: string) => store().savedThemes.find((t) => t.name === name)?.colors.accent;
const toasts = () => useUiStore.getState().toasts.map((x) => x.message);
const field = () => screen.getByLabelText('preferences.themes.themeName') as HTMLInputElement;
const save = () => screen.getByRole('button', { name: 'preferences.themes.save' }) as HTMLButtonElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const armed = () => act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });

beforeEach(() => {
  localStorage.clear();
  useUiStore.setState({ toasts: [] });
  useThemeStore.setState({ savedThemes: [...SHIPPED_THEMES, mine], followSystem: false });
  store().loadSavedTheme(shipped.name);
  render(<AppearanceTab onHighlight={() => {}} />);
});
afterEach(cleanup);

describe('Préférences › Apparence › Thème — enregistrer', () => {
  it('sous le nom d’un thème livré : dit le nom de la variante, et le champ le montre', () => {
    act(() => store().setColor('accent', '#222222'));
    fireEvent.click(save());
    expect(accentOf(`${shipped.name} 2`)).toBe('#222222');
    expect(toasts()).toEqual([`preferences.themes.savedAs:${shipped.name} 2`]);
    expect(field().value).toBe(`${shipped.name} 2`);
    expect(screen.queryByRole('dialog')).toBeNull();
    // La réenregistrer ne dit et ne demande plus rien.
    act(() => store().setColor('accent', '#333333'));
    fireEvent.click(save());
    expect(accentOf(`${shipped.name} 2`)).toBe('#333333');
    expect(toasts()).toHaveLength(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sous un nom neuf, ou le sien : sans question', () => {
    type('Neuf');
    fireEvent.click(save());
    act(() => store().setColor('accent', '#444444'));
    fireEvent.click(save());
    expect(accentOf('Neuf')).toBe('#444444');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toasts()).toEqual([]);
  });

  it('sous le nom d’un autre thème : demande, Annuler garde l’autre, Remplacer le remplace', async () => {
    act(() => store().setColor('accent', '#555555'));
    type('Mon thème');
    fireEvent.click(save());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'dialog.cancel' }));
    expect(accentOf('Mon thème')).toBe('#111111');
    expect(store().theme.colors.accent).toBe('#555555');

    fireEvent.click(save());
    await armed();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'preferences.themes.replace' }));
    expect(accentOf('Mon thème')).toBe('#555555');
    expect(screen.queryByRole('dialog')).toBeNull();
    // Il est devenu le thème en cours.
    act(() => store().setColor('accent', '#666666'));
    fireEvent.click(save());
    expect(accentOf('Mon thème')).toBe('#666666');
  });

  it('un import qui porte le nom d’un de mes thèmes demande aussi', () => {
    act(() => { store().importTheme(':root { --frirss-theme-name: "Mon thème"; --accent: #777777; }'); });
    fireEvent.click(save());
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(accentOf('Mon thème')).toBe('#111111');
  });

  it('un nom vide, ou fait d’espaces, ne s’enregistre pas', () => {
    const before = store().savedThemes;
    for (const value of ['', '   ']) {
      type(value);
      expect(save().disabled).toBe(true);
      fireEvent.click(save());
    }
    expect(store().savedThemes).toBe(before);
  });
});
