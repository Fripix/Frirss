// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act, within } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { name?: string; date?: string; label?: string }) => (o ? `${k}:${o.label ?? o.name ?? o.date}` : k), i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import SilentFeeds from './SilentFeeds';
import { useFeedStore } from '../../stores/feedStore';
import { useAuthStore } from '../../stores/authStore';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';

const removeFeed = vi.fn(async () => true);
beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ activeServerId: '1' } as never);
  useFeedStore.setState({
    subscriptions: [{ id: 'feed/1', title: 'Muet', categories: [] }, { id: 'feed/2', title: 'Actif', categories: [] }],
    newestItems: { 'feed/1': Date.UTC(2020, 7, 15), 'feed/2': Date.now() }, removeFeed,
  } as never);
});
afterEach(cleanup);

describe('Préférences › Flux › Flux silencieux', () => {
  it('nomme le flux et le mois de son dernier article, et s’en désabonne après confirmation', async () => {
    render(<SilentFeeds />);
    expect(screen.getByText('Muet')).toBeTruthy();
    expect(screen.queryByText('Actif')).toBeNull();
    expect(screen.getByText('sidebar.silentSince:août 2020')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /sidebar.unsubscribe/ }));
    expect(removeFeed).not.toHaveBeenCalled();
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'sidebar.unsubscribe' })); });
    expect(removeFeed).toHaveBeenCalledExactlyOnceWith('feed/1');
  });

  it('la question se ferme si le serveur change', () => {
    render(<SilentFeeds />);
    fireEvent.click(screen.getByRole('button', { name: /sidebar.unsubscribe/ }));
    act(() => { useAuthStore.setState({ activeServerId: '2' } as never); });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('aucun flux silencieux : rien à l’écran', () => {
    useFeedStore.setState({ newestItems: {} } as never);
    expect(render(<SilentFeeds />).container.textContent).toBe('');
  });
});
