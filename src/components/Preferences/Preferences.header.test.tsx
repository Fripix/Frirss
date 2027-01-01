// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, within } from '@testing-library/react';

const bp = vi.hoisted(() => {
  if (typeof window !== 'undefined' && !window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (q: string) => ({
        matches: false, media: q, onchange: null,
        addListener: () => {}, removeListener: () => {},
        addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
      }),
    });
  }
  return { value: 'desktop' as 'mobile' | 'tablet' | 'desktop' };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr', changeLanguage: () => {} } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => bp.value }));
// Les sections ne sont pas sous test : seul l'en-tête compte ici.
vi.mock('./FeedsTab', () => ({ default: () => null }));
vi.mock('./AdminTab', () => ({ default: () => null }));
vi.mock('./OfflineTab', () => ({ default: () => null }));
vi.mock('./LabelsTab', () => ({ default: () => null }));
vi.mock('./ReadingTab', () => ({ default: () => null }));
vi.mock('./AppearanceTab', () => ({ default: () => null }));
vi.mock('./LayoutTab', () => ({ default: () => null }));
vi.mock('./AiTab', () => ({ default: () => null }));

import Preferences from './Preferences';
import { useThemeStore, SHIPPED_THEMES } from '../../stores/themeStore';

afterEach(cleanup);

const themeShortcut = () => document.querySelector('.prefs-panel-head select');

function renderAt(breakpoint: 'mobile' | 'tablet' | 'desktop') {
  bp.value = breakpoint;
  useThemeStore.setState({ savedThemes: SHIPPED_THEMES });
  return render(<Preferences />);
}

describe('Préférences — en-tête', () => {
  it('keeps the theme shortcut in the header on tablet and desktop', () => {
    for (const breakpoint of ['desktop', 'tablet'] as const) {
      renderAt(breakpoint);
      expect(themeShortcut()).not.toBeNull();
      cleanup();
    }
  });

  // Une liste « FriRSS Default » sans rien devant : son nom n'existait qu'au lecteur d'écran.
  it('la liste des thèmes porte un nom visible, qui est aussi le sien', () => {
    renderAt('desktop');
    const head = document.querySelector<HTMLElement>('.prefs-panel-head')!;
    expect(within(head).getByText('preferences.appearance.theme').tagName).toBe('LABEL');
    expect(within(head).getByRole('combobox', { name: 'preferences.appearance.theme' })).toBe(themeShortcut());
  });

  it('drops the theme shortcut on a phone: the title and the close button keep the row', () => {
    // Les thèmes restent tous accessibles dans la section Apparence.
    renderAt('mobile');
    expect(themeShortcut()).toBeNull();
    expect(screen.getByLabelText('app.close')).toBeTruthy();
  });

  // En rouge à côté de la croix, « Réinitialiser » attirait l'œil à chaque
  // ouverture et se touchait en voulant fermer : il est en bas de « Compte ».
  it('ne porte plus « Réinitialiser », dans aucun format', () => {
    for (const breakpoint of ['mobile', 'tablet', 'desktop'] as const) {
      renderAt(breakpoint);
      const head = document.querySelector('.prefs-panel-head')!;
      expect([...head.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['app.close']);
      cleanup();
    }
  });
});

// Texte du navigateur à 200 %, téléphone de 390 px : ce qui suit le titre
// s'écrivait dessus (49 px de recouvrement en français, 94 en ukrainien).
describe('Préférences — en-tête, texte agrandi', () => {
  it('phone: the close button may go under the title ; elsewhere the theme select shrinks instead', () => {
    renderAt('mobile');
    expect(document.querySelector('.prefs-panel-head')!.classList.contains('flex-wrap')).toBe(true);
    cleanup();
    renderAt('desktop');
    expect(document.querySelector('.prefs-panel-head')!.classList.contains('flex-wrap')).toBe(false);
  });
});
