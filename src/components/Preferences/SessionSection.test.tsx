// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { count?: number }) => (o?.count === undefined ? k : `${k}:${o.count}`) }),
}));
vi.mock('../../api/backend', () => ({ logoutOtherDevices: vi.fn() }));

import SessionSection from './SessionSection';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';
import { logoutOtherDevices } from '../../api/backend';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';

const pushToast = vi.fn();
const as = (user: Record<string, unknown>) => useAuthStore.setState({ backendUser: { id: 1, username: 'alice', ...user } as never });
const others = () => screen.getByRole('button', { name: 'preferences.account.logoutOthers' });
async function confirm() {
  fireEvent.click(others());
  const dialog = screen.getByRole('alertdialog');
  await act(async () => { vi.advanceTimersByTime(CONFIRM_GRACE_MS + 10); });
  const button = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === 'preferences.account.logoutOthers')!;
  await act(async () => { fireEvent.click(button); });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(logoutOtherDevices).mockReset();
  pushToast.mockReset();
  useUiStore.setState({ pushToast } as never);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Préférences › Compte — la session', () => {
  it('dit qui est connecté, son rôle et par quel moyen', () => {
    as({ role: 'admin', auth_provider: 'local', display_name: 'Alice' });
    const { container } = render(<SessionSection />);
    expect(container.textContent).toContain('alice');
    expect(container.textContent).toContain('preferences.account.roleAdmin');
    expect(container.textContent).toContain('preferences.account.viaPassword');
  });

  it('un compte SSO, sans droits d’administrateur', () => {
    as({ role: 'user', auth_provider: 'oidc' });
    const { container } = render(<SessionSection />);
    expect(container.textContent).toContain('preferences.account.roleUser');
    expect(container.textContent).toContain('preferences.account.viaSso');
  });

  it('« Déconnexion » déconnecte cet appareil', () => {
    const logout = vi.fn();
    useAuthStore.setState({ logout } as never);
    as({ role: 'user' });
    render(<SessionSection />);
    fireEvent.click(screen.getByRole('button', { name: 'sidebar.disconnect' }));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('ferme les autres appareils après confirmation seulement, et dit combien', async () => {
    vi.mocked(logoutOtherDevices).mockResolvedValue(2);
    as({ role: 'user' });
    render(<SessionSection />);
    fireEvent.click(others());
    expect(logoutOtherDevices).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    await confirm();
    expect(logoutOtherDevices).toHaveBeenCalledTimes(1);
    expect(pushToast).toHaveBeenCalledWith('preferences.account.logoutOthersDone:2');
  });

  it('aucun autre appareil, puis un refus : chacun est dit', async () => {
    as({ role: 'user' });
    render(<SessionSection />);
    vi.mocked(logoutOtherDevices).mockResolvedValueOnce(0);
    await confirm();
    expect(pushToast).toHaveBeenLastCalledWith('preferences.account.logoutOthersNone');
    vi.mocked(logoutOtherDevices).mockRejectedValueOnce(new Error('503'));
    await confirm();
    expect(pushToast).toHaveBeenLastCalledWith('preferences.account.logoutOthersFailed', { tone: 'error' });
  });
});
