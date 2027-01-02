// @vitest-environment jsdom
//
// « Couleurs » : on ne voyait ni qu'il fallait déplier pour personnaliser, ni
// que « Enregistrer » (rangé plus haut, sous « Thème ») gardait ces couleurs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react';
import AppearanceTab from './AppearanceTab';
import { SHIPPED_THEMES, useThemeStore } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

const T = 'preferences.themes.';
const A = 'preferences.appearance.';
const store = () => useThemeStore.getState();
const fold = () => screen.getByRole('button', { name: /customColors/ });
const title = (key: string) => screen.getByRole('heading', { name: `${A}${key}` });
const after = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const state = () => screen.getByTestId('theme-save-state').textContent;

beforeEach(() => {
  localStorage.clear();
  useUiStore.setState({ toasts: [] });
  useThemeStore.setState({ savedThemes: [...SHIPPED_THEMES], followSystem: false });
  store().loadSavedTheme(SHIPPED_THEMES[0].name);
  render(<AppearanceTab onHighlight={() => {}} />);
});
afterEach(cleanup);

describe('Préférences › Apparence › Couleurs — personnaliser puis enregistrer', () => {
  it('l’enregistrement suit le bouton « Personnaliser », sous « Couleurs », et dit ce qu’il garde', () => {
    const save = screen.getByRole('button', { name: `${T}save` });
    expect(after(title('colors'), fold())).toBe(true);
    expect(after(fold(), save)).toBe(true);
    expect(after(save, title('sizes'))).toBe(true);
    expect(screen.getByText(`${T}saveHint`)).toBeTruthy();
    // Déplié, il reste au-dessus des 38 couleurs.
    fireEvent.click(fold());
    expect(after(save, screen.getAllByLabelText('preferences.colorKeys.accent')[0])).toBe(true);
  });

  it('le bouton dit son geste, et montre les couleurs du thème', () => {
    expect(fold().textContent).toContain(`${A}customize`);
    act(() => store().setColor('accent', '#123456'));
    const dots = Array.from(fold().querySelectorAll<HTMLElement>('.prefs-keep-colors > *'));
    expect(dots.map((d) => d.style.background)).toContain('rgb(18, 52, 86)');
    fireEvent.click(fold());
    expect(fold().textContent).toContain(`${A}hideColors`);
    expect(fold().textContent).not.toContain(`${A}customize`);
  });

  it('dit si les couleurs, ou les tailles, sont enregistrées', () => {
    expect(state()).toBe('');
    act(() => store().setColor('accent', '#123456'));
    expect(state()).toBe(`${T}unsaved`);
    fireEvent.click(screen.getByRole('button', { name: `${T}save` }));
    expect(state()).toBe(`${T}saved`);
    act(() => store().setFontSize('list-title', '19px'));
    expect(state()).toBe(`${T}unsaved`);
    act(() => store().resetFontSizes());
    act(() => store().loadSavedTheme(SHIPPED_THEMES[1].name));
    expect(state()).toBe('');
  });
});
