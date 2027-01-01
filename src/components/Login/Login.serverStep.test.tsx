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
import { useUiStore } from '../../stores/uiStore';
import { login as freshrssLogin } from '../../api/auth';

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

  // Sans « https:// », le navigateur refusait le formulaire (champ `type=url`).
  it('adresse sans schéma : acceptée, complétée en quittant le champ et à l’envoi', async () => {
    backend.getServers.mockResolvedValue([]);
    backend.addServer.mockResolvedValue({ id: 9 });
    render(<Login />);
    await settle();
    fireEvent.change(urlField()!, { target: { value: ' rss.example.com/ ' } });
    expect((urlField() as HTMLInputElement).checkValidity()).toBe(true);
    await act(async () => { fireEvent.submit(urlField()!.closest('form')!); });
    await settle();
    expect(freshrssLogin).toHaveBeenCalledWith('https://rss.example.com', '', '');
    expect(backend.addServer).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://rss.example.com' }));
    fireEvent.change(urlField()!, { target: { value: ' localhost:8080 ' } });
    fireEvent.blur(urlField()!);
    expect((urlField() as HTMLInputElement).value).toBe('http://localhost:8080');
  });

  it('rappelle d’activer l’accès par API dans FreshRSS', async () => {
    backend.getServers.mockResolvedValue([]);
    render(<Login />);
    await settle();
    expect(document.body.textContent).toContain(i18n.t('login.apiAccessHint'));
  });

  // L'étape restait à « serveur » : la session fermée, le même écran, dont
  // chaque ajout échouait jusqu'au rechargement (W3-3).
  it('« Déconnexion » ramène à l’écran de connexion', async () => {
    backend.getServers.mockResolvedValue([]);
    render(<Login />);
    await settle();
    expect(urlField()).toBeTruthy();
    act(() => useAuthStore.setState({ backendToken: null, backendUser: null }));
    await settle();
    expect(urlField()).toBeNull();
    expect(screen.getByLabelText(i18n.t('login.username'))).toBeTruthy();
  });

  it('un autre compte connecté pendant l’attente ne reçoit pas le serveur du premier', async () => {
    backend.getServers.mockResolvedValue([]);
    let answer = (_: string) => {};
    vi.mocked(freshrssLogin).mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    render(<Login />);
    await settle();
    fireEvent.change(urlField()!, { target: { value: 'https://un.example.com' } });
    fireEvent.submit(urlField()!.closest('form')!);
    await settle();
    expect(freshrssLogin).toHaveBeenCalled();
    act(() => useAuthStore.setState({ backendToken: null, backendUser: null }));
    act(() => useAuthStore.setState({ backendToken: 'jwt2', backendUser: { id: 2, username: 'bob', role: 'user' } } as never));
    await act(async () => { answer('jeton'); await new Promise((r) => setTimeout(r, 0)); });
    expect(backend.addServer).not.toHaveBeenCalled();
    expect(setFreshrssAuth).not.toHaveBeenCalled();
  });

  it('ni pendant l’enregistrement du jeton de relève', async () => {
    backend.getServers.mockResolvedValue([]);
    backend.addServer.mockResolvedValue({ id: 9 });
    let saved = () => {};
    backend.updateServer.mockImplementationOnce(() => new Promise<void>((r) => { saved = r; }));
    render(<Login />);
    await settle();
    fireEvent.change(urlField()!, { target: { value: 'https://un.example.com' } });
    fireEvent.change(document.querySelector(`input[aria-label="${i18n.t('preferences.refresh.tokenLabel')}"]`)!, { target: { value: 'x' } });
    fireEvent.submit(urlField()!.closest('form')!);
    await settle(); await settle();
    expect(backend.updateServer).toHaveBeenCalled();
    act(() => useAuthStore.setState({ backendToken: 'jwt2', backendUser: { id: 2, username: 'bob', role: 'user' } } as never));
    await act(async () => { saved(); await new Promise((r) => setTimeout(r, 0)); });
    expect(setFreshrssAuth).not.toHaveBeenCalled();
  });

  it('jeton de relève non enregistré : le serveur s’ouvre, et un message le dit', async () => {
    useUiStore.setState({ toasts: [] });
    backend.getServers.mockResolvedValue([]);
    backend.addServer.mockReset().mockResolvedValue({ id: 9 });
    backend.updateServer.mockRejectedValueOnce(new Error('502'));
    render(<Login />);
    await settle();
    const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type(i18n.t('login.serverUrl'), 'https://rss.example.com');
    type(i18n.t('login.freshrssUser'), 'alice');
    type(i18n.t('preferences.refresh.tokenLabel'), 'jeton');
    await act(async () => { fireEvent.submit(document.querySelector('form')!); });
    await settle();
    expect(setFreshrssAuth).toHaveBeenCalledWith(9, 'https://rss.example.com');
    expect(useUiStore.getState().toasts.map((x) => x.message)).toEqual([i18n.t('servers.refreshTokenNotSaved')]);
  });
});
