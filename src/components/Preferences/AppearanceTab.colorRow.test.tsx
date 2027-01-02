// @vitest-environment jsdom
//
// « Séparateur (barre latérale) » se lisait « S… » à 320 px : la valeur
// `rgba(255, 255, 255, 0.06)` ne cédait jamais de place, le nom si.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { act, render, cleanup, screen, fireEvent } from '@testing-library/react';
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

// La pastille d'un blanc transparent était noire : le champ du navigateur ne
// prend que `#rrggbb`, et tout le reste y devenait noir.
describe('Préférences › Apparence › la pastille d’une couleur', () => {
  const swatch = () => screen.getAllByLabelText<HTMLInputElement>(NAME).find((el) => el.type === 'color')!;
  it.each([
    [VALUE, '#ffffff'],
    ['rgb(18, 52, 86)', '#123456'],
    ['rgb(18 52 86 / 40%)', '#123456'],
    ['#1a2b3c', '#1a2b3c'],
    ['#1a2b3c80', '#1a2b3c'],
    ['#fa0', '#ffaa00'],
    ['inconnu', '#000000'],
  ])('%s se montre en %s, sans changer la valeur', (value, shown) => {
    act(() => useThemeStore.getState().setColor('sidebar-divider', value));
    fireEvent.click(screen.getByRole('button', { name: /customColors/ }));
    expect(swatch().value).toBe(shown);
    expect(useThemeStore.getState().theme.colors['sidebar-divider']).toBe(value);
  });
});

// Sur téléphone, les Préférences couvrent l'interface et la ligne ne réagit pas
// au toucher : « touchez une couleur : sa zone est cerclée » n'y était pas vrai.
describe('Préférences › Apparence › l’aide des couleurs', () => {
  const HINT = 'preferences.appearance.previewHint';
  it('se lit là où une couleur touchée ou survolée se montre', () => {
    fireEvent.click(screen.getByRole('button', { name: /customColors/ }));
    expect(screen.getByText(HINT)).toBeTruthy();
  });
  it('se tait en plein écran', () => {
    cleanup();
    render(<AppearanceTab onHighlight={() => {}} fullScreen />);
    fireEvent.click(screen.getByRole('button', { name: /customColors/ }));
    expect(screen.queryByText(HINT)).toBeNull();
    fireEvent.click(screen.getByText(NAME));
    expect(screen.queryByText(/preview(Real|PreviewOnly|Neither|Hint)$/)).toBeNull();
  });
});

// Entrée fermait le champ sans rendre le focus (Tab repartait du haut de la page),
// et Échap fermait toutes les Préférences.
describe('Préférences › Apparence › un code couleur tapé au clavier', () => {
  const accent = () => useThemeStore.getState().theme.colors.accent;
  const ACCENT = 'preferences.colorKeys.accent';
  const open = () => {
    fireEvent.click(screen.getByRole('button', { name: /customColors/ }));
    fireEvent.click(screen.getByRole('button', { name: `${ACCENT} : ${accent()}` }));
    return screen.getByRole('textbox', { name: ACCENT }) as HTMLInputElement;
  };
  const shown = () => screen.getByRole('button', { name: `${ACCENT} : ${accent()}` });

  it('Entrée garde la couleur, et le focus revient à sa valeur', () => {
    const field = open();
    fireEvent.change(field, { target: { value: '#123456' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(accent()).toBe('#123456');
    expect(document.activeElement).toBe(shown());
  });

  it('Échap rend la couleur d’avant, et n’est pas laissé aux Préférences', () => {
    const before = accent();
    const field = open();
    fireEvent.change(field, { target: { value: '#123456' } });
    expect(fireEvent.keyDown(field, { key: 'Escape' })).toBe(false); // déjà traité
    expect(accent()).toBe(before);
    expect(document.activeElement).toBe(shown());
  });

  it('quitter le champ garde la couleur, sans reprendre le focus', () => {
    const field = open();
    fireEvent.change(field, { target: { value: '#123456' } });
    const elsewhere = screen.getByLabelText('preferences.themes.themeName');
    act(() => elsewhere.focus());
    expect(accent()).toBe('#123456');
    expect(document.activeElement).toBe(elsewhere);
  });

  it.each([
    ['#abc', '#aabbcc'], ['abc', '#aabbcc'], ['cc3366', '#cc3366'], [' #cc3366 ', '#cc3366'], [' CC3366\u00a0', '#CC3366'],
  ])('« %s » est compris, à Entrée comme en quittant le champ', (typed, color) => {
    const before = accent();
    for (const leave of [(f: HTMLInputElement) => fireEvent.keyDown(f, { key: 'Enter' }), (f: HTMLInputElement) => act(() => f.blur())]) {
      act(() => useThemeStore.getState().setColor('accent', before));
      cleanup();
      render(<AppearanceTab onHighlight={() => {}} />);
      const field = open();
      fireEvent.change(field, { target: { value: typed } });
      leave(field);
      expect(accent()).toBe(color);
    }
  });

  it('« #abc » n’est pas appliqué en route vers « #abcdef », ni gardé après Échap', () => {
    const before = accent();
    const field = open();
    fireEvent.change(field, { target: { value: '#abc' } });
    expect(accent()).toBe(before);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(accent()).toBe(before);
  });

  it('un champ ouvert puis quitté ne réécrit pas une couleur à trois chiffres', () => {
    act(() => useThemeStore.getState().setColor('accent', '#fa0'));
    const field = open();
    act(() => field.blur());
    expect(accent()).toBe('#fa0');
  });

  it('remise à zéro au clavier : le focus passe à la valeur, pas perdu avec le bouton', () => {
    act(() => useThemeStore.getState().setColor('accent', '#123456'));
    fireEvent.click(screen.getByRole('button', { name: /customColors/ }));
    const reset = screen.getByRole('button', { name: `preferences.colors.resetTooltip : ${ACCENT}` });
    act(() => reset.focus());
    fireEvent.click(reset);
    expect(accent()).not.toBe('#123456');
    expect(document.activeElement).toBe(shown());
  });

  it('retaper la couleur de départ, à trois chiffres, la remet', () => {
    act(() => useThemeStore.getState().setColor('accent', '#fa0'));
    const field = open();
    fireEvent.change(field, { target: { value: '#123456' } });
    fireEvent.change(field, { target: { value: '#fa0' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(accent()).toBe('#fa0');
  });
});
