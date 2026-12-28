// @vitest-environment jsdom
// La barre des serveurs : masquée d'office avec un seul serveur, sans toucher
// au choix de qui en a fait un, ni faire se répondre une 1.12.0 et une 1.12.1.
import { describe, it, expect, beforeEach } from 'vitest';
import { useUiStore, UI_SYNC_KEYS } from './uiStore';
import { useAuthStore } from './authStore';
import { serverBarShown } from '../lib/serverList';
import type { ServerConnection } from '../types';

const server = (id: number) => ({ id, name: `s${id}`, url: `https://${id}.example`, freshrss_user: 'a', has_token: true }) as ServerConnection;
const shown = () => serverBarShown(useUiStore.getState(), useAuthStore.getState());
const pair = () => { const { topbarVisible, topbarChosen } = useUiStore.getState(); return { topbarVisible, topbarChosen }; };
const receive = (prefs: Record<string, unknown>) => useUiStore.getState().applyServerPrefs(prefs, { onlyPresent: true });

beforeEach(() => {
  localStorage.clear();
  useUiStore.setState({ topbarVisible: true, topbarChosen: false });
  useAuthStore.setState({ servers: [server(1)], serverCount: 1, activeServerId: 1, serverUrl: 'https://1.example', backendToken: null });
});

describe('barre des serveurs', () => {
  it('apparaît d’elle-même au deuxième serveur, et repart avec lui', () => {
    expect(shown()).toBe(false);
    useAuthStore.getState().setServers([server(1), server(2)]);
    expect(shown()).toBe(true);
    useAuthStore.getState().setServers([server(1)]);
    expect(shown()).toBe(false);
  });

  it('le bouton inverse ce qui est à l’écran, et c’est un choix', () => {
    useUiStore.getState().toggleTopbar();
    expect(shown()).toBe(true);
    expect(pair()).toEqual({ topbarVisible: true, topbarChosen: true });
    useUiStore.getState().toggleTopbar();
    expect(shown()).toBe(false);
    useAuthStore.getState().setServers([server(1), server(2)]);
    expect(shown()).toBe(false);
  });

  it('avec deux serveurs, un seul clic la masque', () => {
    useAuthStore.getState().setServers([server(1), server(2)]);
    useUiStore.getState().toggleTopbar();
    expect(shown()).toBe(false);
  });

  it('les deux clés partent ensemble au serveur', () => {
    expect(UI_SYNC_KEYS).toEqual(expect.arrayContaining(['topbarVisible', 'topbarChosen']));
  });

  it('réglages d’un compte 1.12.0 : rien n’est réécrit, « masquée » le reste même à deux serveurs', () => {
    receive({ topbarVisible: true });
    expect(pair()).toEqual({ topbarVisible: true, topbarChosen: false });
    receive({ topbarVisible: false });
    useAuthStore.getState().setServers([server(1), server(2)]);
    expect(shown()).toBe(false);
    expect(pair()).toEqual({ topbarVisible: false, topbarChosen: false });
  });

  it('« toujours » choisi ici survit à un aller-retour fait sur un appareil en 1.12.0', () => {
    useUiStore.getState().setServerBarMode('show');
    receive({ topbarVisible: false });
    expect(shown()).toBe(false);
    receive({ topbarVisible: true });
    expect(shown()).toBe(true);
  });

  it('une valeur étrangère ne passe pas pour un choix', () => {
    receive({ topbarChosen: 'oui' });
    expect(useUiStore.getState().topbarChosen).toBe(false);
  });

  it('le nombre de serveurs est retenu, puis oublié avec la session', () => {
    useAuthStore.getState().setServers([server(1), server(2)]);
    expect(localStorage.getItem('frirss_serverCount')).toBe('2');
    useAuthStore.getState().logoutBackend();
    expect(localStorage.getItem('frirss_serverCount')).toBeNull();
    expect(shown()).toBe(false);
  });
});
