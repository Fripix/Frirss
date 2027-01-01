// @vitest-environment jsdom
//
// « Cliquer sur Actif » : la commande vocale cherche un bouton dont le nom
// commence par le mot affiché. Les pastilles s'appelaient « Désactiver le
// compte de Bob » et restaient introuvables.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import type { User } from '../../types';

const locale = vi.hoisted(() => ({ dict: {} as Record<string, unknown> }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k: string, o: Record<string, unknown> = {}) => {
      const s = k.split('.').reduce<unknown>((n, p) => (n as Record<string, unknown> | undefined)?.[p], locale.dict);
      return (typeof s === 'string' ? s : k).replace(/\{\{(\w+)\}\}/g, (_, v: string) => String(o[v]));
    },
  }),
}));
vi.mock('../../api/backend', () => ({
  getInstanceStatus: vi.fn(() => new Promise(() => {})), getAdminUsers: vi.fn(), getAdminSettings: vi.fn(async () => ({})), createAdminUser: vi.fn(),
  updateAdminUser: vi.fn(), deleteAdminUser: vi.fn(), setAdminUserPassword: vi.fn(), updateAdminSettings: vi.fn(),
  unlinkAdminUserSso: vi.fn(),
}));
vi.mock('./admin/BackupBlock', () => ({ default: () => null }));

import AdminTab from './AdminTab';
import { getAdminUsers } from '../../api/backend';
import { useAuthStore } from '../../stores/authStore';

const user = (id: number, name: string, role: string, active: boolean) =>
  ({ id, username: name, display_name: name, role, active, auth_provider: 'local' }) as unknown as User;
const dir = path.resolve(__dirname, '../../locales');
const langs = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));

afterEach(cleanup);

describe('Administration — le nom d’une pastille commence par son mot', () => {
  it.each(langs)('%s', async (file) => {
    locale.dict = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const me = user(1, 'Root', 'admin', true);
    useAuthStore.setState({ backendUser: me as never });
    vi.mocked(getAdminUsers).mockResolvedValue([me, user(2, 'Bob', 'admin', true), user(3, 'Zoé', 'user', false)]);
    render(<AdminTab />);
    await screen.findByText('Zoé');
    const a = (locale.dict as { admin: Record<string, string> }).admin;
    const badges = screen.getAllByRole('button').filter((b) =>
      [a.admin, a.user, a.active, a.inactive].includes(b.textContent ?? '') && b.hasAttribute('aria-label'));
    expect(badges).toHaveLength(4);
    for (const b of badges) {
      const name = b.getAttribute('aria-label')!;
      expect(name.startsWith(b.textContent!)).toBe(true);
      expect(name).toMatch(/Bob|Zoé/);
    }
  });
});
