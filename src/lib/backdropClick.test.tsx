// @vitest-environment jsdom
//
// Du texte sélectionné à la souris et relâché sur le voile : le navigateur donne
// le clic au voile, et la boîte se fermait avec ce qu'on y avait tapé.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import CommandPalette from '../components/CommandPalette';
import ShortcutHelp from '../components/ShortcutHelp';
import Preferences from '../components/Preferences/Preferences';
import { useUiStore } from '../stores/uiStore';
import { useThemeStore } from '../stores/themeStore';

beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); });
afterEach(cleanup);

const boxes = {
  'la palette': { ui: <CommandPalette />, open: () => useUiStore.setState({ commandPaletteOpen: true }), isOpen: () => useUiStore.getState().commandPaletteOpen },
  'l’aide des raccourcis': { ui: <ShortcutHelp />, open: () => useUiStore.setState({ shortcutHelpOpen: true }), isOpen: () => useUiStore.getState().shortcutHelpOpen },
  'les Préférences': { ui: <Preferences />, open: () => useThemeStore.setState({ preferencesOpen: true }), isOpen: () => useThemeStore.getState().preferencesOpen },
};

describe.each(Object.entries(boxes))('le voile derrière %s', (_, { ui, open, isOpen }) => {
  const show = () => {
    act(open);
    render(ui);
    const box = screen.getAllByRole('dialog')[0];
    return { box, veil: box.parentElement! };
  };

  it('un clic parti de la boîte et relâché sur lui ne ferme rien', () => {
    const { box, veil } = show();
    fireEvent.pointerDown(box.querySelector('input, h2')!);
    fireEvent.click(veil, { detail: 1 });
    expect(isOpen()).toBe(true);
  });

  it('un clic entier sur lui ferme, même juste après', () => {
    const { box, veil } = show();
    fireEvent.pointerDown(box);
    fireEvent.pointerDown(veil);
    fireEvent.click(veil, { detail: 1 });
    expect(isOpen()).toBe(false);
  });

  it('un clic sans appui (lecteur d’écran) ferme', () => {
    const { box, veil } = show();
    fireEvent.pointerDown(box);
    fireEvent.click(veil, { detail: 0 });
    expect(isOpen()).toBe(false);
  });
});
