// @vitest-environment jsdom
//
// « Suivre le thème du système » allumé, charger un thème change le choix du
// mode en cours : l'écran le montre (liste déroulante) et le dit (message).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, within } from '@testing-library/react';
import AppearanceTab from './AppearanceTab';
import Preferences from './Preferences';
import { SHIPPED_THEMES, useThemeStore } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (k: string, o?: { name?: string }) => (o?.name ? `${k}:${o.name}` : k), i18n: { language: 'fr' } }),
}));

let dark = false;
const DEFAULT = 'FriRSS Default';
const NIGHT = 'FriRSS Night';
const PAPER = 'FriRSS Paper';
const store = () => useThemeStore.getState();
const toasts = () => useUiStore.getState().toasts.map((x) => x.message);
const choice = (mode: 'light' | 'dark') => (screen.getByLabelText(`preferences.themes.${mode}Theme`) as HTMLSelectElement).value;
const preset = (name: string) => fireEvent.click(screen.getByRole('button', { name, pressed: false }));

beforeEach(() => {
  dark = false;
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() { return query.includes('dark') && dark; }, media: query, addEventListener() {}, removeEventListener() {},
  }));
  localStorage.clear();
  useThemeStore.setState({ savedThemes: [...SHIPPED_THEMES], followSystem: false, lightThemeName: DEFAULT, darkThemeName: NIGHT });
  store().loadSavedTheme(DEFAULT);
  useUiStore.setState({ toasts: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('charger un thème avec « suivre le système »', () => {
  it('une vignette : le choix clair la montre, un message le dit, une seule fois', () => {
    store().setFollowSystem(true);
    render(<AppearanceTab onHighlight={() => {}} />);
    preset('Paper');
    expect([choice('light'), choice('dark')]).toEqual([PAPER, NIGHT]);
    expect(toasts()).toEqual([`preferences.themes.nowLight:${PAPER}`]);
    expect(screen.getByRole('switch', { name: 'preferences.themes.followSystem' }).getAttribute('aria-checked')).toBe('true');
  });

  it('la nuit, un thème clair : c’est le choix sombre qui change, et le message le dit', () => {
    dark = true;
    store().setFollowSystem(true);
    render(<AppearanceTab onHighlight={() => {}} />);
    preset('Paper');
    expect([choice('light'), choice('dark')]).toEqual([DEFAULT, PAPER]);
    expect(toasts()).toEqual([`preferences.themes.nowDark:${PAPER}`]);
  });

  it('le même thème livré visé jour et nuit, retouché et enregistré le jour : le message parle du jour', () => {
    store().setFollowSystem(true);
    store().setSchemeTheme('dark', PAPER);
    store().setSchemeTheme('light', PAPER);
    store().setColor('accent', '#123456');
    render(<AppearanceTab onHighlight={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'preferences.themes.save' }));
    expect([store().lightThemeName, store().darkThemeName]).toEqual([`${PAPER} 2`, `${PAPER} 2`]);
    expect(toasts()).toContain(`preferences.themes.nowLight:${PAPER} 2`);
    expect(toasts().join()).not.toContain('nowDark');
  });

  it('réglage éteint : aucun message', () => {
    render(<AppearanceTab onHighlight={() => {}} />);
    preset('Paper');
    expect(store().theme.name).toBe(PAPER);
    expect(toasts()).toEqual([]);
  });

  it('le sélecteur de l’en-tête suit la même règle', () => {
    store().setFollowSystem(true);
    render(<Preferences />);
    const select = within(screen.getByRole('dialog')).getByLabelText('preferences.appearance.theme');
    fireEvent.change(select, { target: { value: PAPER } });
    expect(store().lightThemeName).toBe(PAPER);
    expect(toasts()).toEqual([`preferences.themes.nowLight:${PAPER}`]);
  });
});
