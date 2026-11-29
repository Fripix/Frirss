// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { username?: string }) => (o?.username ? `${k}:${o.username}` : k), i18n: { language: 'fr' } }),
}));
vi.mock('../../api/backend', async (orig) => {
  const real = await orig<typeof import('../../api/backend')>();
  return {
    instapaperErrorCode: real.instapaperErrorCode,
    getInstapaper: vi.fn(),
    connectInstapaper: vi.fn(),
    disconnectInstapaper: vi.fn(),
  };
});

import InstapaperSection, { INSTAPAPER_CREATE_APP_URL } from './InstapaperSection';
import { useInstapaperStore } from '../../stores/instapaperStore';
import { useAuthStore } from '../../stores/authStore';
import { getInstapaper, connectInstapaper, disconnectInstapaper } from '../../api/backend';

const http = (status: number, error: string) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { error } } });
const typeToken = (v: string) => fireEvent.change(screen.getByLabelText('instapaper.tokenLabel'), { target: { value: v } });
const clickConnect = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'instapaper.connect' })); });

describe('Préférences › Compte › Instapaper', () => {
  beforeEach(() => {
    useAuthStore.setState({ backendToken: 'session' } as never);
    useInstapaperStore.setState({ status: { connected: false, username: null } });
    vi.mocked(getInstapaper).mockResolvedValue({ connected: false, username: null });
    vi.mocked(connectInstapaper).mockReset();
    vi.mocked(disconnectInstapaper).mockReset();
  });
  afterEach(cleanup);

  it('déconnecté : les étapes, le lien de création, un champ masqué', async () => {
    await act(async () => { render(<InstapaperSection />); });
    expect(screen.getByRole('link', { name: 'instapaper.step1Link' }).getAttribute('href')).toBe(INSTAPAPER_CREATE_APP_URL);
    expect(screen.getByRole('link', { name: 'instapaper.step1Link' }).getAttribute('rel')).toContain('noreferrer');
    expect((screen.getByLabelText('instapaper.tokenLabel') as HTMLInputElement).type).toBe('password');
    expect(screen.getByText('instapaper.privacy')).toBeTruthy();
  });

  it('connecte un jeton rogné et passe à « connecté »', async () => {
    vi.mocked(connectInstapaper).mockResolvedValue({ connected: true, username: 'alice@example.com' });
    await act(async () => { render(<InstapaperSection />); });
    typeToken('  abc  ');
    await clickConnect();
    expect(connectInstapaper).toHaveBeenCalledWith('abc');
    expect(screen.getByText('instapaper.connectedAs:alice@example.com')).toBeTruthy();
    expect(screen.queryByLabelText('instapaper.tokenLabel')).toBeNull();
  });

  it('un jeton refusé reste à l’écran avec le message, sans rien garder', async () => {
    vi.mocked(connectInstapaper).mockRejectedValue(http(422, 'token_invalid'));
    await act(async () => { render(<InstapaperSection />); });
    typeToken('faux');
    await clickConnect();
    expect(screen.getByRole('alert').textContent).toBe('instapaper.errors.tokenInvalid');
    expect(useInstapaperStore.getState().status?.connected).toBe(false);
  });

  it('déconnecter repasse au formulaire', async () => {
    useInstapaperStore.setState({ status: { connected: true, username: 'alice@example.com' } });
    vi.mocked(getInstapaper).mockResolvedValue({ connected: true, username: 'alice@example.com' });
    vi.mocked(disconnectInstapaper).mockResolvedValue({ connected: false, username: null });
    await act(async () => { render(<InstapaperSection />); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'instapaper.disconnect' })); });
    expect(disconnectInstapaper).toHaveBeenCalled();
    expect(screen.getByLabelText('instapaper.tokenLabel')).toBeTruthy();
  });

  it('le store s’efface à la déconnexion de FriRSS', () => {
    useInstapaperStore.setState({ status: { connected: true, username: 'x' } });
    useAuthStore.setState({ backendToken: null } as never);
    expect(useInstapaperStore.getState().status).toBeNull();
  });
});
