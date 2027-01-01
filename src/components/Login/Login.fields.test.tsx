// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent, act } from '@testing-library/react';
import fs from 'node:fs';

const backend = vi.hoisted(() => ({
  getAuthStatus: vi.fn(async () => ({ hasUsers: true, registrationEnabled: true })),
  getOidcConfig: vi.fn(async () => ({ enabled: false })),
  loginUser: vi.fn(async () => ({ token: 'jwt', user: { id: 1, username: 'me', role: 'user' } })),
  registerUser: vi.fn(), addServer: vi.fn(), updateServer: vi.fn(),
  getServers: vi.fn(async () => []), startOidcLogin: vi.fn(),
}));
vi.mock('../../api/backend', () => backend);
vi.mock('./MatrixRain', () => ({ default: () => null }));

import i18n from '../../i18n';
import Login from './Login';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  useAuthStore.setState({ backendToken: null, backendUser: null, sessionEnded: false });
  useUiStore.setState({ toasts: [] });
});

const field = async (c: HTMLElement, id: string) => waitFor(() => {
  const el = c.querySelector<HTMLInputElement>(`#${id}`);
  if (!el) throw new Error(`champ ${id} absent`);
  return el;
});

/* Campagne 1.11.2, m10 : à l'inscription, les mots de passe étaient annoncés
 * comme existants (`current-password`) : le trousseau ne proposait pas d'en
 * créer un fort, et proposait au contraire d'en remplir un ancien. */
describe('écran de connexion — ce que le trousseau comprend des champs', () => {
  it('connexion : le mot de passe existant', async () => {
    const { container } = render(<Login />);
    expect((await field(container, 'password')).getAttribute('autocomplete')).toBe('current-password');
  });

  it('inscription : un nouveau mot de passe, et sa confirmation aussi', async () => {
    backend.getAuthStatus.mockResolvedValueOnce({ hasUsers: false, registrationEnabled: false });
    const { container } = render(<Login />);
    await field(container, 'confirmPassword');
    expect((await field(container, 'password')).getAttribute('autocomplete')).toBe('new-password');
    expect((await field(container, 'confirmPassword')).getAttribute('autocomplete')).toBe('new-password');
  });

  it('l’identifiant reste un identifiant, à l’inscription comme à la connexion', async () => {
    backend.getAuthStatus.mockResolvedValueOnce({ hasUsers: false, registrationEnabled: false });
    const { container } = render(<Login />);
    await field(container, 'confirmPassword');
    expect((await field(container, 'username')).getAttribute('autocomplete')).toBe('username');
  });
});

/* Campagne 1.11.2, m2 : stockage du navigateur plein à la connexion. On
 * entrait, puis on était déconnecté au rechargement, sans un mot. */
describe('écran de connexion — le navigateur n’a plus de place', () => {
  async function logIn(container: HTMLElement) {
    fireEvent.change(await field(container, 'username'), { target: { value: 'me' } });
    fireEvent.change(await field(container, 'password'), { target: { value: 'secret123' } });
    await act(async () => { fireEvent.submit(container.querySelector('form')!); });
  }

  it('la connexion se fait quand même, et un message dit qu’elle ne tiendra pas', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    const { container } = render(<Login />);
    await logIn(container);
    await waitFor(() => expect(useAuthStore.getState().backendToken).toBe('jwt'));
    expect(i18n.exists('login.notRemembered')).toBe(true);
    expect(useUiStore.getState().toasts.map((t) => t.message)).toContain(i18n.t('login.notRemembered'));
    // Visible tout de suite, sur l'écran d'ajout de serveur qui suit : les
    // dispositions de l'application, qui montent les messages, ne sont pas
    // encore là.
    await waitFor(() => expect(document.body.textContent).toContain(i18n.t('login.notRemembered')));
  });

  it('avec de la place : aucun message', async () => {
    const { container } = render(<Login />);
    await logIn(container);
    await waitFor(() => expect(useAuthStore.getState().backendToken).toBe('jwt'));
    expect(useUiStore.getState().toasts).toEqual([]);
    expect(localStorage.getItem('frirss_backendToken')).toBe('jwt');
  });
});

/* Aucun e-mail de réinitialisation n'existe : sans aide, un mot de passe oublié
 * n'avait aucune issue visible. Repliée, et identique pour tout le monde : elle
 * ne dit rien d'un compte. */
describe('écran de connexion — mot de passe oublié', () => {
  const help = (c: HTMLElement) => c.querySelector('details');

  it('repliée sous le bouton, elle mène à l’administrateur et au guide public', async () => {
    const { container } = render(<Login />);
    await field(container, 'password');
    await waitFor(() => expect(help(container)).toBeTruthy());
    expect(help(container)!.open).toBe(false);
    expect(help(container)!.querySelector('summary')!.textContent).toBe(i18n.t('login.forgotPassword'));
    expect(help(container)!.textContent).toContain(i18n.t('login.forgotHelp'));
    const link = help(container)!.querySelector('a')!;
    const [, anchor] = link.href.split('/blob/main/docs/INSTALL.md#');
    const titles = [...fs.readFileSync('docs/INSTALL.md', 'utf8').matchAll(/^#+ (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s/g, '-'));
    expect(titles).toContain(anchor);
  });

  it('pas à l’inscription, ni sans formulaire local (SSO seul)', async () => {
    backend.getAuthStatus.mockResolvedValueOnce({ hasUsers: false, registrationEnabled: false });
    const first = render(<Login />);
    await field(first.container, 'confirmPassword');
    expect(help(first.container)).toBeNull();
    cleanup();
    backend.getOidcConfig.mockResolvedValueOnce({ enabled: true, ssoOnly: true, buttonLabel: 'Authentik' } as never);
    const { container } = render(<Login />);
    await waitFor(() => expect(container.querySelector('#password')).toBeNull());
    expect(container.textContent).toContain('Authentik');
    expect(help(container)).toBeNull();
  });
});

describe('écran de connexion — l’échec est annoncé', () => {
  it('mauvais mot de passe : le message est une alerte pour les lecteurs d’écran', async () => {
    backend.loginUser.mockRejectedValueOnce(Object.assign(new Error('401'), { response: { status: 401, data: { error: 'Invalid credentials' } } }));
    const { container, findByRole } = render(<Login />);
    fireEvent.change(await field(container, 'username'), { target: { value: 'me' } });
    fireEvent.change(await field(container, 'password'), { target: { value: 'faux' } });
    await act(async () => { fireEvent.submit(container.querySelector('form')!); });
    expect((await findByRole('alert')).className).toContain('login-error');
  });
});
