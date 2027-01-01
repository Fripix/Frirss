// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import AdminTab from './AdminTab';
import { useAuthStore } from '../../stores/authStore';
import { getAdminUsers, getAdminSettings } from '../../api/backend';
import type { User } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));
vi.mock('../../api/backend', () => ({
  getInstanceStatus: vi.fn(() => new Promise(() => {})), getAdminUsers: vi.fn(), getAdminSettings: vi.fn(), createAdminUser: vi.fn(),
  updateAdminUser: vi.fn(), deleteAdminUser: vi.fn(), setAdminUserPassword: vi.fn(), updateAdminSettings: vi.fn(),
  unlinkAdminUserSso: vi.fn(),
}));
vi.mock('./admin/BackupBlock', () => ({ default: () => null }));

/*
 * Un nom sans espace débordait de la carte et de l'écran : `truncate` posé sur
 * un <span> en ligne ne coupe rien, et « @nom » passait sous les boutons.
 * jsdom ne calcule aucune mise en page : on vérifie les classes qui la
 * décident (largeur bornée, coupure), le rendu réel se juge dans un navigateur.
 */
const LONG = 'a'.repeat(80);
const me = { id: 1, username: 'root', role: 'admin', active: true, auth_provider: 'local' } as unknown as User;
const long = { id: 2, username: LONG, display_name: LONG + 'N', email: `${LONG}@example.org`, role: 'user', active: true, auth_provider: 'local' } as unknown as User;
const short = { id: 3, username: 'bob', display_name: 'Bob', role: 'user', active: true, auth_provider: 'local' } as unknown as User;

beforeEach(() => {
  useAuthStore.setState({ backendUser: me as never });
  vi.mocked(getAdminUsers).mockResolvedValue([me, long, short]);
  vi.mocked(getAdminSettings).mockResolvedValue({});
});
afterEach(cleanup);

const hasClass = (el: Element, c: string) => el.classList.contains(c);

describe('Administration › Utilisateurs — noms très longs', () => {
  it('le nom affiché est un bloc tronqué (truncate sur un élément en ligne ne coupe rien)', async () => {
    render(<AdminTab />);
    const name = await screen.findByText(LONG + 'N');
    expect(hasClass(name, 'truncate')).toBe(true);
    // Un bloc, ou un enfant de flex (blockifié) dont le parent peut rétrécir.
    expect(hasClass(name, 'block') || hasClass(name.parentElement!, 'flex')).toBe(true);
  });

  it('« @nom » et l’e-mail se coupent dans la carte au lieu de passer sous les boutons', async () => {
    render(<AdminTab />);
    const at = await screen.findByText(`@${LONG}`);
    expect(hasClass(at, 'break-all') || hasClass(at, 'min-w-0')).toBe(true);
    expect(hasClass(at, 'break-all')).toBe(true);
    const mail = screen.getByText(`${LONG}@example.org`);
    expect(hasClass(mail, 'break-all')).toBe(true);
  });

  it('le badge « Vous » ne se laisse pas écraser par un long nom', async () => {
    render(<AdminTab />);
    const you = await screen.findByText('admin.you');
    expect(hasClass(you, 'shrink-0')).toBe(true);
  });

  // jsdom ne met rien en page : on vérifie ce qui déclenche le passage à la
  // ligne. Mesuré dans Chromium à 320 px : 18 px de nom avant, 261 après.
  it('la colonne du nom part d’une vraie largeur, et les boutons passent dessous ensemble', async () => {
    render(<AdminTab />);
    const column = (await screen.findByText('@bob')).parentElement!.parentElement!;
    expect(hasClass(column, 'basis-20')).toBe(true);
    expect(hasClass(column.parentElement!, 'flex-wrap')).toBe(true);
    expect(column.parentElement!.children).toHaveLength(2);
    const buttons = column.nextElementSibling!;
    expect(hasClass(buttons, 'flex-wrap')).toBe(true);
    expect(buttons.querySelector('[data-admin-delete]')).toBeTruthy();
  });

  it('un nom court garde son texte tel quel', async () => {
    render(<AdminTab />);
    expect((await screen.findByText('Bob')).textContent).toBe('Bob');
    expect(screen.getByText('@bob')).toBeTruthy();
  });

  it('le nom reste lisible en entier pour un lecteur d’écran et au survol', async () => {
    render(<AdminTab />);
    const name = await screen.findByText(LONG + 'N');
    expect(name.getAttribute('title')).toBe(LONG + 'N');
  });
});
