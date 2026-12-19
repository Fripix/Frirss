// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';

/*
 * Mode « SSO seul » : le formulaire local est masqué, et le message d'échec
 * (retour SSO refusé, session fermée par le serveur) logeait dans ce bloc :
 * l'écran restait muet.
 */
const hoisted = vi.hoisted(() => ({ oidc: { enabled: true, ssoOnly: true, buttonLabel: 'Authentik' } as Record<string, unknown> }));
vi.mock('../../api/backend', () => ({
  getAuthStatus: vi.fn(async () => ({ hasUsers: true, registrationEnabled: false })),
  getOidcConfig: vi.fn(async () => hoisted.oidc),
  loginUser: vi.fn(), registerUser: vi.fn(), addServer: vi.fn(), updateServer: vi.fn(),
  getServers: vi.fn(async () => []), startOidcLogin: vi.fn(),
}));
vi.mock('./MatrixRain', () => ({ default: () => null }));

import i18n from '../../i18n';
import Login from './Login';
import { useAuthStore } from '../../stores/authStore';

afterEach(() => {
  cleanup();
  useAuthStore.setState({ sessionEnded: false });
});

const localFormGone = async (container: HTMLElement) => {
  await waitFor(() => expect(screen.getByText(/Authentik/)).toBeTruthy());
  expect(container.querySelector('#username')).toBeNull();
};

describe('écran de connexion en mode SSO seul', () => {
  it('dit que la session a été fermée, sans formulaire local', async () => {
    useAuthStore.setState({ backendToken: null, sessionEnded: true });
    const { container } = render(<Login />);
    await localFormGone(container);
    expect(screen.getByText(i18n.t('login.sessionEnded'))).toBeTruthy();
  });

  it('dit pourquoi le retour SSO a échoué', async () => {
    useAuthStore.setState({ backendToken: null, sessionEnded: false });
    const { container } = render(<Login oidcError="unavailable" />);
    await localFormGone(container);
    expect(container.querySelectorAll('.login-error').length).toBe(1);
  });

  it('sans échec, aucun message', async () => {
    useAuthStore.setState({ backendToken: null, sessionEnded: false });
    const { container } = render(<Login />);
    await localFormGone(container);
    expect(container.querySelectorAll('.login-error').length).toBe(0);
  });

  it('link_required : le formulaire local revient, le message reste affiché une seule fois', async () => {
    useAuthStore.setState({ backendToken: null, sessionEnded: false });
    const { container } = render(<Login oidcError="link_required" />);
    await waitFor(() => expect(container.querySelector('#username')).toBeTruthy());
    expect(container.querySelectorAll('.login-error').length).toBe(1);
  });

  it('mode normal (SSO non exclusif) : un seul message, dans le formulaire', async () => {
    hoisted.oidc = { enabled: true, ssoOnly: false, buttonLabel: 'Authentik' };
    try {
      useAuthStore.setState({ backendToken: null, sessionEnded: true });
      const { container } = render(<Login />);
      await waitFor(() => expect(container.querySelector('#username')).toBeTruthy());
      expect(container.querySelectorAll('.login-error').length).toBe(1);
    } finally {
      hoisted.oidc = { enabled: true, ssoOnly: true, buttonLabel: 'Authentik' };
    }
  });
});
