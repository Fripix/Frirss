// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';

vi.stubGlobal('__APP_DEV_VERSION__', '');
vi.mock('../../../api/backend', () => ({ getInstanceStatus: vi.fn() }));
import i18n from '../../../i18n';
import InstanceStatus from './InstanceStatus';
import { getInstanceStatus } from '../../../api/backend';
import { useAuthStore } from '../../../stores/authStore';

const GOOD = {
  version: '1.12.1', uptime: 3 * 86400 + 4 * 3600,
  database: { ok: true, bytes: 1_500_000 },
  freshrss: { name: 'Maison', ok: true, ms: 120 },
  extractFailures: { count: 0, sites: [] as string[] },
};
const show = async (status: unknown) => {
  vi.mocked(getInstanceStatus).mockResolvedValue(status as never);
  render(<InstanceStatus active />);
  await act(async () => {});
};
/** La valeur lue en face d'un libellé. */
const value = (label: string) => screen.getByText(label).closest('div')!.querySelector('dd')!.textContent!.replace(/\s/g, ' ');

beforeAll(async () => { await i18n.changeLanguage('fr'); });
beforeEach(() => { vi.mocked(getInstanceStatus).mockReset(); useAuthStore.setState({ activeServerId: 7 } as never); });
afterEach(cleanup);

describe('Administration — état de l’instance', () => {
  it('tout va bien : chaque ligne a sa valeur, pour le serveur ouvert', async () => {
    await show(GOOD);
    expect(getInstanceStatus).toHaveBeenCalledWith(7);
    expect(screen.getByText('Tout va bien')).toBeTruthy();
    expect(value('Version')).toContain('1.12.1');
    expect(value('En marche depuis')).toBe('3 j 4 h');
    expect(value('FreshRSS')).toBe('répond en 120 ms');
    expect(value('Base de données')).toBe('1,5 Mo');
    expect(value('Articles complets en échec aujourd’hui')).toBe('0');
  });

  it('nomme les sites en échec, sans en faire une panne de l’instance', async () => {
    await show({ ...GOOD, extractFailures: { count: 3, sites: ['a.example', 'b.example'] } });
    expect(value('Articles complets en échec aujourd’hui')).toBe('3 (a.example, b.example)');
    expect(screen.getByText('Tout va bien')).toBeTruthy();
  });

  it.each([
    [{ name: 'M', ok: false }, 'ne répond pas'],
    [{ name: 'M', ok: false, httpStatus: 502 }, 'répond par une erreur (502)'],
    [{ name: 'M', ok: false, httpStatus: 200 }, 'l’API ne répond pas à cette adresse'],
  ])('FreshRSS en panne : « À vérifier »', async (freshrss, text) => {
    await show({ ...GOOD, freshrss });
    expect(value('FreshRSS')).toBe(text);
    expect(screen.getByText('À vérifier')).toBeTruthy();
    expect(screen.queryByText('Tout va bien')).toBeNull();
  });

  it('sans serveur FreshRSS, ce n’est pas une panne', async () => {
    await show({ ...GOOD, freshrss: null });
    expect(value('FreshRSS')).toBe('aucun serveur');
    expect(screen.getByText('Tout va bien')).toBeTruthy();
  });

  it('état illisible : le dit, et réessaie', async () => {
    vi.mocked(getInstanceStatus).mockRejectedValueOnce(new Error('503'));
    render(<InstanceStatus active />);
    await act(async () => {});
    expect(screen.getByRole('status').textContent).toContain('L’état de l’instance n’a pas pu être lu.');
    expect(screen.queryByText('Tout va bien')).toBeNull();
    vi.mocked(getInstanceStatus).mockResolvedValue(GOOD as never);
    const retry = screen.getByRole('button', { name: 'Réessayer' });
    retry.focus();
    fireEvent.click(retry);
    // Pendant la lecture : plus d'échec affiché, et le focus ne tombe pas sur la page.
    expect(screen.getByRole('status').textContent).toBe('…');
    await act(async () => {});
    expect(screen.getByText('Tout va bien')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('status'));
  });

  it('se relit au retour sur la section, pas tant qu’elle est cachée', async () => {
    vi.mocked(getInstanceStatus).mockResolvedValue(GOOD as never);
    const view = render(<InstanceStatus active={false} />);
    expect(getInstanceStatus).not.toHaveBeenCalled();
    await act(async () => { view.rerender(<InstanceStatus active />); });
    await act(async () => { view.rerender(<InstanceStatus active={false} />); });
    await act(async () => { view.rerender(<InstanceStatus active />); });
    expect(getInstanceStatus).toHaveBeenCalledTimes(2);
  });
});
