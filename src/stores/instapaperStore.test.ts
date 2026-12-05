// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../api/backend', () => ({ getInstapaper: vi.fn() }));
import { getInstapaper } from '../api/backend';
import { useInstapaperStore, instapaperConnected } from './instapaperStore';
import { useAuthStore, sessionGuard } from './authStore';

/** Un jeton dont le serveur aurait signé `userId` (seule la charge compte ici). */
const jwt = (userId: number, n = 0) => `h.${btoa(JSON.stringify({ userId, n }))}.s`;
const CONNECTED = { connected: true, username: 'a@example.com' };

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ backendToken: null });
  useInstapaperStore.getState().reset();
  useAuthStore.setState({ backendToken: jwt(1) });
});

describe('instapaperStore : l’état reste au compte qui l’a', () => {
  it('oublie la connexion à la déconnexion', () => {
    useInstapaperStore.getState().set(CONNECTED);
    useAuthStore.setState({ backendToken: null });
    expect(instapaperConnected(useInstapaperStore.getState())).toBe(false);
  });

  it('oublie la connexion quand un autre compte prend la session sans déconnexion (retour SSO)', () => {
    useInstapaperStore.getState().set(CONNECTED);
    useAuthStore.setState({ backendToken: jwt(2) });
    expect(useInstapaperStore.getState().status).toBeNull();
  });

  it('garde la connexion quand le même utilisateur revient avec un nouveau jeton', () => {
    useInstapaperStore.getState().set(CONNECTED);
    useAuthStore.setState({ backendToken: jwt(1, 1) });
    expect(useInstapaperStore.getState().status).toEqual(CONNECTED);
  });

  it('un jeton dont on ne lit pas l’utilisateur compte comme un autre compte', () => {
    useAuthStore.setState({ backendToken: 'opaque-a' });
    useInstapaperStore.getState().set(CONNECTED);
    useAuthStore.setState({ backendToken: 'opaque-b' });
    expect(useInstapaperStore.getState().status).toBeNull();
  });

  it('ignore une lecture revenue après le changement de compte', async () => {
    let answer!: (v: typeof CONNECTED) => void;
    vi.mocked(getInstapaper).mockReturnValue(new Promise((r) => { answer = r; }) as never);
    const pending = useInstapaperStore.getState().load();
    useAuthStore.setState({ backendToken: jwt(2) });
    answer(CONNECTED);
    await pending;
    expect(useInstapaperStore.getState().status).toBeNull();
  });
});

describe('sessionGuard', () => {
  it('vrai tant que la session de départ est là, faux après un changement ou sans session', () => {
    const guard = sessionGuard();
    expect(guard()).toBe(true);
    useAuthStore.setState({ backendToken: jwt(1, 1) });
    expect(guard()).toBe(false);
    useAuthStore.setState({ backendToken: null });
    expect(sessionGuard()()).toBe(false);
  });
});
