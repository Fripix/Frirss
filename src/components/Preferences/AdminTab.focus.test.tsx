// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';
import AdminTab from './AdminTab';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';
import { getAdminUsers, getAdminSettings, updateAdminUser, deleteAdminUser } from '../../api/backend';
import type { User } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { name?: string; label?: string; value?: string }) => (k === 'app.labelValue' ? `${o?.label} : ${o?.value}` : o?.name ? `${k}:${o.name}` : k) }),
}));
vi.mock('../../api/backend', () => ({
  getInstanceStatus: vi.fn(() => new Promise(() => {})), getAdminUsers: vi.fn(), getAdminSettings: vi.fn(), createAdminUser: vi.fn(),
  updateAdminUser: vi.fn(), deleteAdminUser: vi.fn(), setAdminUserPassword: vi.fn(), updateAdminSettings: vi.fn(),
  unlinkAdminUserSso: vi.fn(),
}));
vi.mock('./admin/BackupBlock', () => ({ default: () => null }));

const user = (id: number, name: string, extra: Partial<User> = {}) =>
  ({ id, username: name.toLowerCase(), display_name: name, role: 'user', active: true, auth_provider: 'local', ...extra }) as unknown as User;
const me = user(1, 'Root', { role: 'admin' } as Partial<User>);
const bob = user(2, 'Bob');
const carol = user(3, 'Carol');

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ backendUser: me as never });
  useUiStore.setState({ toasts: [] });
  vi.mocked(getAdminUsers).mockResolvedValue([me, bob, carol]);
  vi.mocked(getAdminSettings).mockResolvedValue({});
});
afterEach(cleanup);

async function ouvrirEtValider(trigger: string, confirm: string) {
  const btn = await screen.findByRole('button', { name: trigger });
  btn.focus();
  fireEvent.click(btn);
  await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: confirm })); });
}

// Campagne r3, T2B-R3-3 : la carte du compte supprimé emporte son bouton, et
// le focus tombait sur <body> (Tab repartait de « Theme »).
describe('Administration — le focus après la suppression d’un compte', () => {
  it('va au bouton Supprimer de la carte suivante', async () => {
    vi.mocked(deleteAdminUser).mockResolvedValue(undefined as never);
    render(<AdminTab />);
    await ouvrirEtValider('admin.deleteUserName:Bob', 'admin.confirmDelete');
    expect(screen.queryByRole('button', { name: 'admin.deleteUserName:Bob' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'admin.deleteUserName:Carol' }));
  });

  it('la dernière carte supprimée : la précédente', async () => {
    vi.mocked(deleteAdminUser).mockResolvedValue(undefined as never);
    render(<AdminTab />);
    await ouvrirEtValider('admin.deleteUserName:Carol', 'admin.confirmDelete');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'admin.deleteUserName:Bob' }));
  });

  it('il ne reste que son propre compte (sans Supprimer) : son premier bouton utilisable', async () => {
    vi.mocked(getAdminUsers).mockResolvedValue([me, bob]);
    vi.mocked(deleteAdminUser).mockResolvedValue(undefined as never);
    render(<AdminTab />);
    await ouvrirEtValider('admin.deleteUserName:Bob', 'admin.confirmDelete');
    const own = screen.getByRole('button', { name: 'admin.editUserName:Root' });
    expect(document.activeElement).toBe(own);
  });

  it('une suppression en échec : la carte reste, le focus revient à son bouton Supprimer', async () => {
    vi.mocked(deleteAdminUser).mockRejectedValue(new Error('HTTP 500'));
    render(<AdminTab />);
    await ouvrirEtValider('admin.deleteUserName:Bob', 'admin.confirmDelete');
    expect(useUiStore.getState().toasts.map((x) => x.message)).toContain('admin.errorUpdate');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'admin.deleteUserName:Bob' }));
  });

  it('Annuler la suppression : le focus revient au bouton Supprimer', async () => {
    render(<AdminTab />);
    const del = await screen.findByRole('button', { name: 'admin.deleteUserName:Bob' });
    del.focus();
    fireEvent.click(del);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'dialog.cancel' })); });
    expect(deleteAdminUser).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'admin.deleteUserName:Bob' }));
  });

  it('désactiver (la carte reste) : le focus garde le bouton, devenu « Réactiver »', async () => {
    vi.mocked(updateAdminUser).mockResolvedValue({ ...bob, active: false } as User);
    render(<AdminTab />);
    await ouvrirEtValider('admin.active : admin.deactivateUser:Bob', 'admin.confirmDeactivate');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'admin.inactive : admin.activateUser:Bob' }));
  });
});
