// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr', changeLanguage: () => {} } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('./AccountSection', () => ({ default: () => null }));
vi.mock('./InstapaperSection', () => ({ default: () => <h3 data-pref-sub="">Instapaper</h3> }));

import AccountTab from './AccountTab';
import { useThemeStore } from '../../stores/themeStore';

afterEach(cleanup);

describe('Compte — réinitialiser le thème', () => {
  it('ferme la page, après Instapaper, sous un titre qui dit ce qui est remis à zéro', () => {
    const { container } = render(<AccountTab />);
    const heads = [...container.querySelectorAll('[data-pref-sub]')].map((h) => h.textContent);
    expect(heads.slice(-2)).toEqual(['Instapaper', 'preferences.resetThemeHeading']);
    const button = screen.getByRole('button', { name: 'preferences.resetTheme' });
    // Le bouton dit « Réinitialiser » ; le titre, lu en description, dit quoi.
    expect(document.getElementById(button.getAttribute('aria-describedby')!)!.textContent).toBe('preferences.resetThemeHeading');
    expect(screen.getByText('preferences.resetThemeTooltip')).toBeTruthy();
  });

  // « Tout réinitialiser » devenait « Confirmer ? » pendant 3 s à la même
  // place : un double-clic validait. Et il promettait de tout remettre à zéro
  // (« couleurs, tailles, raccourcis… ») alors qu'il ne rétablit que le thème.
  it('passe par une confirmation, qu’un double-clic ne valide pas', async () => {
    const resetToDefault = vi.fn();
    useThemeStore.setState({ resetToDefault });
    render(<AccountTab />);
    const button = screen.getByRole('button', { name: 'preferences.resetTheme' });
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'preferences.resetThemeConfirm' }));
    expect(resetToDefault).not.toHaveBeenCalled();
    expect(screen.getByText('preferences.resetThemeTitle')).toBeTruthy();
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    fireEvent.click(screen.getByRole('button', { name: 'preferences.resetThemeConfirm' }));
    expect(resetToDefault).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('preferences.resetThemeTitle')).toBeNull();
  });
});
