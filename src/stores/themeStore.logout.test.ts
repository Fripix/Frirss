// @vitest-environment jsdom
//
// Après une restauration (qui déconnecte), la reconnexion rouvrait les
// Préférences, en tête : `preferencesOpen` vit en mémoire et aucune
// déconnexion ne le remettait à faux. Même chose après une session expirée
// pendant que les Préférences étaient ouvertes.
import { describe, it, expect, beforeEach } from 'vitest';
import { useThemeStore } from './themeStore';
import { useAuthStore } from './authStore';

const signedIn = () => useAuthStore.setState({
  backendToken: 'jwt', backendUser: { id: 7 }, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true,
} as never);

beforeEach(() => {
  signedIn();
  useThemeStore.getState().closePreferences();
});

describe('Préférences fermées à la fin de la session', () => {
  it('la déconnexion ferme les Préférences : la reconnexion ouvre le lecteur', () => {
    useThemeStore.getState().openPreferences('account', 'backup');
    useAuthStore.getState().logoutBackend();
    expect(useThemeStore.getState()).toMatchObject({ preferencesOpen: false, preferencesTab: null, preferencesIntent: null });
    signedIn();
    expect(useThemeStore.getState().preferencesOpen).toBe(false);
  });

  it('un jeton renouvelé du même compte les laisse ouvertes', () => {
    useThemeStore.getState().openPreferences('reading');
    useAuthStore.setState({ backendToken: 'jwt2' } as never);
    expect(useThemeStore.getState().preferencesOpen).toBe(true);
  });

  it('un changement de serveur les laisse ouvertes', () => {
    useThemeStore.getState().openPreferences('feeds');
    useAuthStore.getState().setFreshrssAuth('2', 'https://b.example');
    expect(useThemeStore.getState()).toMatchObject({ preferencesOpen: true, preferencesTab: 'feeds' });
  });

  it('la connexion n’ouvre rien', () => {
    useAuthStore.getState().logoutBackend();
    signedIn();
    expect(useThemeStore.getState().preferencesOpen).toBe(false);
  });

  it('ouvertes après la reconnexion, elles s’ouvrent normalement', () => {
    useAuthStore.getState().logoutBackend();
    signedIn();
    useThemeStore.getState().openPreferences('appearance');
    expect(useThemeStore.getState()).toMatchObject({ preferencesOpen: true, preferencesTab: 'appearance' });
  });
});
