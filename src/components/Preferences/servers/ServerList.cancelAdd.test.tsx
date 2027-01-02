// @vitest-environment jsdom
//
// Annuler « Ajouter un serveur » pendant la connexion fermait la fenêtre, mais
// la suite continuait : le serveur était créé et FriRSS basculait dessus.
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act, within } from '@testing-library/react';
import type { ServerConnection } from '../../../types';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock('../../../api/backend', () => ({
  addServer: vi.fn(), updateServer: vi.fn(), getServers: vi.fn(), deleteServer: vi.fn(), setDefaultServer: vi.fn(),
}));
vi.mock('../../../api/auth', () => ({ login: vi.fn() }));

import { addServer, deleteServer, getServers, updateServer } from '../../../api/backend';
import { login } from '../../../api/auth';
import { useAuthStore } from '../../../stores/authStore';
import { useFeedStore } from '../../../stores/feedStore';
import { CONFIRM_GRACE_MS } from '../../ConfirmDialog';
import ServerList from './ServerList';

const one = { id: 1, name: 'Un', url: 'https://un.example.com', has_token: true, is_default: true } as unknown as ServerConnection;
const two = { id: 2, name: 'Deux', url: 'https://deux.example.com' } as unknown as ServerConnection;
const switchServer = vi.fn();
const setHasRefreshToken = vi.fn();

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

let view: ReturnType<typeof render>;
async function submit(token = '') {
  view = render(<StrictMode><ServerList /></StrictMode>);
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'servers.addTitle' }));
  fireEvent.change(screen.getByLabelText('login.serverUrl'), { target: { value: two.url } });
  fireEvent.change(screen.getByLabelText('login.freshrssUser'), { target: { value: 'alice' } });
  fireEvent.change(screen.getByLabelText('login.freshrssPassword'), { target: { value: 'test' } });
  if (token) fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('preferences.refresh.tokenLabel'), { target: { value: token } });
  await act(async () => { fireEvent.submit(screen.getByLabelText('login.serverUrl').closest('form')!); });
}
const cancels: [string, () => void][] = [
  ['Annuler', () => fireEvent.click(screen.getByRole('button', { name: 'sidebar.cancel' }))],
  ['Échap', () => fireEvent.keyDown(document, { key: 'Escape' })],
  ['Préférences fermées', () => view.unmount()],
];

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ backendToken: 'jeton', servers: [one], activeServerId: 1, serverUrl: one.url, switchServer } as never);
  useFeedStore.setState({ setHasRefreshToken } as never);
  vi.mocked(getServers).mockResolvedValue([one]);
  vi.mocked(updateServer).mockResolvedValue({} as never);
});
afterEach(cleanup);

describe('annuler l’ajout d’un serveur', () => {
  it.each(cancels)('%s pendant la connexion : rien n’est créé, rien ne bascule', async (_name, cancel) => {
    const connecting = deferred<string>();
    vi.mocked(login).mockReturnValue(connecting.promise);
    await submit();
    cancel();
    expect(screen.queryByRole('dialog')).toBeNull();
    connecting.resolve('jeton');
    await settle();
    expect(addServer).not.toHaveBeenCalled();
    expect(switchServer).not.toHaveBeenCalled();
  });

  it.each(cancels)('%s une fois la création partie : la liste le montre, sans basculer', async (_name, cancel) => {
    vi.mocked(login).mockResolvedValue('jeton');
    const creating = deferred<ServerConnection>();
    vi.mocked(addServer).mockReturnValue(creating.promise);
    await submit('maître');
    expect(addServer).toHaveBeenCalledTimes(1);
    cancel();
    setHasRefreshToken.mockClear();
    vi.mocked(getServers).mockResolvedValue([one, two]);
    creating.resolve(two);
    await settle();
    expect(switchServer).not.toHaveBeenCalled();
    expect(useAuthStore.getState().servers).toEqual([one, two]);
    // Le jeton maître du serveur 2 n'est pas celui du serveur ouvert.
    expect(setHasRefreshToken).not.toHaveBeenCalledWith(true);
  });

  it('la création échoue après l’annulation : rien ne bouge', async () => {
    vi.mocked(login).mockResolvedValue('jeton');
    const creating = deferred<ServerConnection>();
    vi.mocked(addServer).mockReturnValue(creating.promise);
    await submit();
    cancels[0][1]();
    creating.reject(new Error('500'));
    await settle();
    expect(switchServer).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sans annuler : créé, listé, ouvert', async () => {
    vi.mocked(login).mockResolvedValue('jeton');
    vi.mocked(addServer).mockResolvedValue(two);
    await submit('maître');
    await settle();
    expect(updateServer).toHaveBeenCalledWith(2, { refreshToken: 'maître' });
    expect(switchServer).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('déconnexion pendant la relecture de la liste', () => {
  it.each(['ajout', 'suppression'])('%s : aucun serveur ne s’ouvre, rien n’est gardé', async (geste) => {
    vi.mocked(login).mockResolvedValue('jeton');
    vi.mocked(addServer).mockResolvedValue(two);
    vi.mocked(deleteServer).mockResolvedValue(undefined as never);
    const liste = deferred<ServerConnection[]>();
    if (geste === 'ajout') {
      vi.mocked(getServers).mockResolvedValueOnce([one]).mockResolvedValueOnce([one]).mockReturnValue(liste.promise);
      await submit();
    } else {
      useAuthStore.setState({ servers: [one, two] } as never);
      vi.mocked(getServers).mockResolvedValueOnce([one, two]).mockResolvedValueOnce([one, two]).mockReturnValue(liste.promise);
      view = render(<StrictMode><ServerList /></StrictMode>);
      await settle();
      fireEvent.click(screen.getAllByRole('button', { name: 'servers.expand' })[0]);
      fireEvent.click(screen.getByRole('button', { name: 'servers.delete' }));
      await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'servers.delete' }));
    }
    await settle();
    expect(getServers).toHaveBeenCalledTimes(3);
    act(() => useAuthStore.getState().logout());
    liste.resolve([two]);
    await settle();
    expect(switchServer).not.toHaveBeenCalled();
    expect(useAuthStore.getState().servers).toEqual([]);
  });
});
