// @vitest-environment jsdom
//
// Administration : ce que l'écran fait d'un enregistrement refusé, lent, ou
// d'une saisie qu'on laisse en plan.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act, within } from '@testing-library/react';
import AdminTab from './AdminTab';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';
import { getAdminUsers, getAdminSettings, updateAdminUser, updateAdminSettings, setAdminUserPassword } from '../../api/backend';
import type { User } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { name?: string }) => (o?.name ? `${k}:${o.name}` : k) }),
}));
vi.mock('../../api/backend', () => ({
  getInstanceStatus: vi.fn(() => new Promise(() => {})), getAdminUsers: vi.fn(), getAdminSettings: vi.fn(), createAdminUser: vi.fn(),
  updateAdminUser: vi.fn(), deleteAdminUser: vi.fn(), setAdminUserPassword: vi.fn(), updateAdminSettings: vi.fn(),
  unlinkAdminUserSso: vi.fn(),
}));
vi.mock('./admin/BackupBlock', () => ({ default: () => null }));

const user = (id: number, name: string, extra: Partial<User> = {}) =>
  ({ id, username: name.toLowerCase(), display_name: name, email: `${name.toLowerCase()}@example.com`, role: 'user', active: true, auth_provider: 'local', ...extra }) as unknown as User;
const me = user(1, 'Root', { role: 'admin' } as Partial<User>);
const bob = user(2, 'Bob');
const eve = user(3, 'Eve');

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const button = (name: string) => screen.getByRole('button', { name });
const toasts = () => useUiStore.getState().toasts.map((x) => x.message);
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useAuthStore.setState({ backendUser: me as never });
  useUiStore.setState({ toasts: [] });
  vi.mocked(getAdminUsers).mockResolvedValue([me, bob, eve]);
  vi.mocked(getAdminSettings).mockResolvedValue({ registrationEnabled: false, oidcEnabled: true, oidcIssuer: 'https://ancien.example.com' } as never);
  vi.mocked(updateAdminSettings).mockResolvedValue({} as never);
});
afterEach(cleanup);

describe('un réglage refusé par le serveur', () => {
  // Chaque contrôle, ce qu'il montre tant que le serveur n'a pas changé.
  const controls: [string, () => HTMLElement][] = [
    ['inscriptions', () => screen.getByRole('switch', { name: 'admin.registration' })],
    ['animation', () => button('admin.animNone')],
    ['SSO', () => screen.getByRole('switch', { name: 'admin.ssoConfig' })],
    ['mode SSO', () => screen.getByRole('radio', { name: 'admin.authModeSsoOnly' })],
    ['configuration SSO', () => button('admin.save')],
  ];
  it.each(controls)('%s : le dit, et l’écran garde la valeur du serveur', async (_name, control) => {
    vi.mocked(updateAdminSettings).mockRejectedValue(new Error('500'));
    render(<AdminTab />);
    await settle();
    const before = document.body.innerHTML;
    fireEvent.click(control());
    await settle();
    expect(updateAdminSettings).toHaveBeenCalledTimes(1);
    expect(toasts()).toEqual(['admin.errorUpdate']);
    expect(document.body.innerHTML).toBe(before);
    expect(localStorage.getItem('frirss_loginAnimation')).toBeNull();
  });

  it('accepté : l’écran suit, sans message d’échec', async () => {
    render(<AdminTab />);
    await settle();
    // Interrupteurs au nom fixe, l'état dit à part (point 72) ; toute la ligne
    // se touche, texte compris, comme avant.
    const registration = screen.getByRole('switch', { name: 'admin.registration' });
    const state = () => [registration.getAttribute('aria-checked'), document.getElementById(registration.getAttribute('aria-describedby')!)?.textContent];
    expect(state()).toEqual(['false', 'admin.registrationClosed']);
    fireEvent.click(screen.getByText('admin.registrationClosed'));
    fireEvent.click(button('admin.animNone'));
    fireEvent.click(button('admin.save'));
    await settle();
    expect(state()).toEqual(['true', 'admin.registrationOpen']);
    expect(updateAdminSettings).toHaveBeenCalledTimes(3);
    expect(localStorage.getItem('frirss_loginAnimation')).toBe('none');
    expect(screen.getByText(/admin\.saved$/)).toBeTruthy();
    expect(toasts()).toEqual([]);
  });
});

describe('le formulaire SSO', () => {
  const issuer = () => screen.getByLabelText('admin.oidcIssuer') as HTMLInputElement;
  async function leaveAndReturn(rerender: (ui: React.ReactElement) => void) {
    rerender(<AdminTab active={false} />);
    rerender(<AdminTab active />);
    await settle();
  }

  it('une saisie en cours survit à un passage par une autre section', async () => {
    const { rerender } = render(<AdminTab active />);
    await settle();
    fireEvent.change(issuer(), { target: { value: 'https://nouveau.example.com' } });
    await leaveAndReturn(rerender);
    expect(getAdminSettings).toHaveBeenCalledTimes(2);
    expect(issuer().value).toBe('https://nouveau.example.com');
    // Un échec d'enregistrement ne la rend pas jetable.
    vi.mocked(updateAdminSettings).mockRejectedValueOnce(new Error('500'));
    fireEvent.click(button('admin.save'));
    await settle();
    await leaveAndReturn(rerender);
    expect(issuer().value).toBe('https://nouveau.example.com');
  });

  it('intact, ou enregistré, il se relit au retour', async () => {
    const { rerender } = render(<AdminTab active />);
    await settle();
    vi.mocked(getAdminSettings).mockResolvedValue({ oidcEnabled: true, oidcIssuer: 'https://ailleurs.example.com' } as never);
    await leaveAndReturn(rerender);
    expect(issuer().value).toBe('https://ailleurs.example.com');

    fireEvent.change(issuer(), { target: { value: 'https://nouveau.example.com' } });
    fireEvent.change(screen.getByLabelText('admin.oidcClientSecret'), { target: { value: 'secret-de-test' } });
    fireEvent.click(button('admin.save'));
    await settle();
    vi.mocked(getAdminSettings).mockResolvedValue({ oidcEnabled: true, oidcIssuer: 'https://nouveau.example.com/' } as never);
    await leaveAndReturn(rerender);
    expect(issuer().value).toBe('https://nouveau.example.com/');
    expect((screen.getByLabelText('admin.oidcClientSecret') as HTMLInputElement).value).toBe('');
  });

  it('modifié pendant l’enregistrement, il garde la suite de la saisie', async () => {
    const { rerender } = render(<AdminTab active />);
    await settle();
    const saving = deferred<never>();
    vi.mocked(updateAdminSettings).mockReturnValue(saving.promise);
    fireEvent.change(issuer(), { target: { value: 'https://a.example.com' } });
    fireEvent.click(button('admin.save'));
    fireEvent.change(issuer(), { target: { value: 'https://ab.example.com' } });
    saving.resolve({} as never);
    await settle();
    await leaveAndReturn(rerender);
    expect(issuer().value).toBe('https://ab.example.com');
  });
});

describe('modifier un compte', () => {
  // Deux champs « E-mail » : celui de l'éditeur, puis celui de la création.
  const email = () => screen.getAllByLabelText('admin.fieldEmail')[0] as HTMLInputElement;
  const name = () => screen.getAllByLabelText('admin.fieldDisplayName')[0] as HTMLInputElement;
  // « Enregistrer » de l'éditeur, avant celui du SSO.
  const save = () => screen.getAllByRole('button', { name: 'admin.save' })[0];

  it('chaque compte a ses boutons, nommés pour lui', async () => {
    render(<AdminTab />);
    await settle();
    for (const n of ['Root', 'Bob', 'Eve']) {
      expect(button(`admin.editUserName:${n}`)).toBeTruthy();
      expect(button(`admin.resetPasswordName:${n}`)).toBeTruthy();
    }
  });

  it('un champ vidé part vide, au lieu d’être tu', async () => {
    vi.mocked(updateAdminUser).mockResolvedValue({ ...bob, email: null, display_name: 'bob' } as never);
    render(<AdminTab />);
    await settle();
    fireEvent.click(button('admin.editUserName:Bob'));
    fireEvent.change(email(), { target: { value: '' } });
    fireEvent.change(name(), { target: { value: ' ' } });
    fireEvent.click(save());
    await settle();
    expect(updateAdminUser).toHaveBeenCalledWith(2, { displayName: '', email: '' });
    expect(screen.queryByText('bob@example.com')).toBeNull();
  });

  it('une réponse lente ne ferme pas l’éditeur ouvert depuis, et met sa ligne à jour', async () => {
    const saving = deferred<User>();
    vi.mocked(updateAdminUser).mockReturnValueOnce(saving.promise);
    render(<AdminTab />);
    await settle();
    fireEvent.click(button('admin.editUserName:Bob'));
    fireEvent.click(save());
    fireEvent.click(button('admin.editUserName:Eve'));
    fireEvent.change(email(), { target: { value: 'eve2@example.com' } });
    expect((save() as HTMLButtonElement).disabled).toBe(false);
    saving.resolve({ ...bob, display_name: 'Robert' } as User);
    await settle();
    expect(email().value).toBe('eve2@example.com');
    expect(screen.getByText('Robert')).toBeTruthy();
  });

  it('un échec lent se dit sans salir l’éditeur ouvert depuis', async () => {
    const saving = deferred<User>();
    vi.mocked(updateAdminUser).mockReturnValueOnce(saving.promise);
    render(<AdminTab />);
    await settle();
    fireEvent.click(button('admin.editUserName:Bob'));
    fireEvent.click(save());
    fireEvent.click(button('admin.editUserName:Eve'));
    saving.reject(new Error('500'));
    await settle();
    expect(email().value).toBe('eve@example.com');
    expect(screen.queryByText('admin.errorUpdate')).toBeNull();
    expect(toasts()).toEqual(['admin.errorUpdate']);
  });

  it('mot de passe : même règle', async () => {
    const saving = deferred<void>();
    vi.mocked(setAdminUserPassword).mockReturnValueOnce(saving.promise as never);
    render(<AdminTab />);
    await settle();
    const field = () => screen.getByLabelText('admin.newPassword') as HTMLInputElement;
    fireEvent.click(button('admin.resetPasswordName:Bob'));
    fireEvent.change(field(), { target: { value: 'secret-de-bob' } });
    fireEvent.click(button('admin.setPassword'));
    fireEvent.click(button('admin.resetPasswordName:Eve'));
    fireEvent.change(field(), { target: { value: 'secret-d-eve' } });
    saving.resolve();
    await settle();
    expect(field().value).toBe('secret-d-eve');
    expect(within(document.body).getByText('admin.passwordUpdated')).toBeTruthy();
  });

  it('seul, un enregistrement réussi ferme son éditeur, un échec le garde et le dit dedans', async () => {
    vi.mocked(updateAdminUser).mockRejectedValueOnce(new Error('500')).mockResolvedValueOnce(bob);
    render(<AdminTab />);
    await settle();
    fireEvent.click(button('admin.editUserName:Bob'));
    fireEvent.click(save());
    await settle();
    expect(screen.getByText('admin.errorUpdate')).toBeTruthy();
    expect(toasts()).toEqual([]);
    fireEvent.click(save());
    await settle();
    expect(button('admin.editUserName:Bob').getAttribute('aria-expanded')).toBe('false');
  });
});
