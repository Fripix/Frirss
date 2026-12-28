// @vitest-environment jsdom
//
// Après la connexion, la liste des serveurs est lue une fois. En échec, l'écran
// proposait d'ajouter un serveur, comme à un compte neuf ; retaper le sien
// répondait « Échec de la connexion au serveur FreshRSS ».
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react';

const backend = vi.hoisted(() => ({
  getAuthStatus: vi.fn(async () => ({ hasUsers: true, registrationEnabled: false })),
  getOidcConfig: vi.fn(async () => ({ enabled: false })),
  loginUser: vi.fn(), registerUser: vi.fn(), addServer: vi.fn(), updateServer: vi.fn(),
  getServers: vi.fn(), startOidcLogin: vi.fn(),
}));
vi.mock('../../api/backend', () => backend);
vi.mock('../../api/auth', () => ({ login: vi.fn(async () => 'jeton') }));
vi.mock('./MatrixRain', () => ({ default: () => null }));

import i18n from '../../i18n';
import Login from './Login';
import { useAuthStore } from '../../stores/authStore';

const setFreshrssAuth = vi.fn();
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const urlField = () => screen.queryByLabelText(i18n.t('login.serverUrl'));
const retry = () => screen.getByRole('button', { name: i18n.t('readingPane.retry') });

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 1, username: 'alice', role: 'user' }, setFreshrssAuth } as never);
});
afterEach(() => {
  cleanup();
  useAuthStore.setState({ backendToken: null, backendUser: null });
});

describe('écran « ajouter un serveur » après la connexion', () => {
  it('liste illisible : le dit et propose de réessayer, sans demander un serveur', async () => {
    backend.getServers.mockRejectedValue(new Error('réseau'));
    render(<Login />);
    await settle();
    expect(screen.getByRole('alert').textContent).toBe(i18n.t('login.errorUnavailable'));
    expect(urlField()).toBeNull();
    // Se déconnecter reste possible.
    expect(screen.getByRole('button', { name: i18n.t('sidebar.disconnect') })).toBeTruthy();

    fireEvent.click(retry());
    await settle();
    expect(backend.getServers).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert')).toBeTruthy();

    backend.getServers.mockResolvedValue([{ id: 7, name: 'Mien', url: 'https://un.example.com', is_default: true, has_token: true }]);
    fireEvent.click(retry());
    await settle();
    expect(setFreshrssAuth).toHaveBeenCalledWith(7, 'https://un.example.com');
  });

  it('réessayer sur un compte neuf mène au formulaire', async () => {
    backend.getServers.mockRejectedValueOnce(new Error('réseau')).mockResolvedValue([]);
    render(<Login />);
    await settle();
    fireEvent.click(retry());
    await settle();
    expect(urlField()).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('première connexion : le formulaire tout de suite, sans alerte', async () => {
    backend.getServers.mockResolvedValue([]);
    render(<Login />);
    await settle();
    expect(urlField()).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  async function add(error: unknown) {
    backend.getServers.mockResolvedValue([]);
    backend.addServer.mockRejectedValue(error);
    render(<Login />);
    await settle();
    fireEvent.change(urlField()!, { target: { value: 'https://un.example.com' } });
    await act(async () => { fireEvent.submit(urlField()!.closest('form')!); });
    await settle();
    return screen.getByRole('alert').textContent;
  }

  it('serveur déjà enregistré : le dit', async () => {
    expect(await add({ response: { status: 409 } })).toBe(i18n.t('servers.errorDuplicate'));
  });

  it('autre échec : le message d’avant', async () => {
    expect(await add({ response: { status: 500 } })).toBe(i18n.t('login.errorServer'));
  });
});
