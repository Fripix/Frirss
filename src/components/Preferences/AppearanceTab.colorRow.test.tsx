// @vitest-environment jsdom
//
// « Séparateur (barre latérale) » se lisait « S… » à 320 px : la valeur
// `rgba(255, 255, 255, 0.06)` ne cédait jamais de place, le nom si.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import AppearanceTab from './AppearanceTab';
import { useThemeStore } from '../../stores/themeStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { label?: string; value?: string }) => (o?.value ? `${o.label} : ${o.value}` : k) }),
}));

const VALUE = 'rgba(255, 255, 255, 0.06)';
const NAME = 'preferences.colorKeys.sidebar-divider';

beforeEach(() => {
  useThemeStore.getState().loadSavedTheme('FriRSS Default');
  render(<AppearanceTab onHighlight={() => {}} />);
});
afterEach(cleanup);

describe('Préférences › Apparence › une ligne de couleur', () => {
  it('le nom passe à la ligne au lieu d’être coupé', () => {
    const label = screen.getByText(NAME);
    expect(label.classList.contains('truncate')).toBe(false);
    expect(label.classList.contains('break-words')).toBe(true);
  });

  it('la valeur se borne sur téléphone, et se lit en entier ailleurs que dans la ligne', () => {
    fireEvent.click(screen.getByRole('button', { name: /customColors/ }));
    const value = screen.getByRole('button', { name: `${NAME} : ${VALUE}` });
    expect(value.classList.contains('prefs-color-value')).toBe(true);
    expect(value.classList.contains('truncate')).toBe(true);
    expect(value.title).toBe(VALUE);
    const css = fs.readFileSync(path.join(process.cwd(), 'src/styles/index.css'), 'utf8');
    expect(css).toContain('[data-layout="mobile"] .prefs-color-value { max-width: 120px; }');
    fireEvent.click(value);
    expect(screen.getAllByLabelText(NAME).some((el) => (el as HTMLInputElement).value === VALUE)).toBe(true);
  });
});
