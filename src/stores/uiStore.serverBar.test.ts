// @vitest-environment jsdom
// La barre des serveurs : masquée d'office avec un seul serveur, sans toucher
// au choix de qui en a fait un, ni faire se répondre une 1.12.0 et une 1.12.1.
import { describe, it, expect, beforeEach } from 'vitest';
import { useUiStore, UI_SYNC_KEYS } from './uiStore';
import { useAuthStore } from './authStore';
import { serverBarMode, serverBarShown } from '../lib/serverList';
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

  // Le bouton de l'en-tête inverse ce qui est à l'écran. Il ne retient un choix
  // que s'il s'écarte d'« Automatique » : montrer puis masquer avec un seul
  // serveur laissait « Jamais », et la barre ne revenait plus avec un second.
  const clicks = (n: number) => { for (let i = 0; i < n; i++) useUiStore.getState().toggleTopbar(); };
  const mode = () => serverBarMode(useUiStore.getState().topbarVisible, useUiStore.getState().topbarChosen);
  it.each([
    // serveurs, réglage de départ, réglage après un clic, puis deux
    [1, 'auto', 'show', 'auto'],
    [1, 'show', 'auto', 'show'],
    [1, 'hide', 'show', 'auto'],
    [2, 'auto', 'hide', 'auto'],
    [2, 'show', 'hide', 'auto'],
    [2, 'hide', 'auto', 'hide'],
  ] as const)('%i serveur(s), réglage « %s » : un clic donne « %s », deux « %s »', (n, start, once, twice) => {
    useAuthStore.getState().setServers([1, 2].slice(0, n).map(server));
    useUiStore.getState().setServerBarMode(start);
    const before = shown();
    clicks(1);
    expect([mode(), shown()]).toEqual([once, !before]);
    clicks(1);
    expect([mode(), shown()]).toEqual([twice, before]);
  });

  it('montrée puis masquée avec un serveur : un second la fait revenir', () => {
    clicks(2);
    expect(shown()).toBe(false);
    useAuthStore.getState().setServers([server(1), server(2)]);
    expect(shown()).toBe(true);
  });

  it('masquée avec deux serveurs : elle le reste, au rechargement, à un puis à trois serveurs', () => {
    useAuthStore.getState().setServers([server(1), server(2)]);
    clicks(1);
    expect(localStorage.getItem('frirss_topbarVisible')).toBe('false');
    for (const list of [[1], [1, 2, 3]]) {
      useAuthStore.getState().setServers(list.map(server));
      expect(shown()).toBe(false);
    }
  });

  it('dans les Préférences, « Jamais » et « Toujours » restent tels quels', () => {
    useUiStore.getState().setServerBarMode('hide');
    expect(mode()).toBe('hide');
    useAuthStore.getState().setServers([server(1), server(2)]);
    useUiStore.getState().setServerBarMode('show');
    expect(mode()).toBe('show');
  });

  it('un clic ici, puis un aller-retour en 1.12.0 : chacun lit le même choix', () => {
    useAuthStore.getState().setServers([server(1), server(2)]);
    clicks(1); // masquée ici : la 1.12.0 reçoit `false` et la masque aussi
    expect(pair().topbarVisible).toBe(false);
    receive({ topbarVisible: true }); // réaffichée là-bas
    expect(shown()).toBe(true);
    receive({ topbarVisible: false }); // masquée là-bas
    expect(shown()).toBe(false);
    clicks(1); // réaffichée ici : la 1.12.0 reçoit `true`
    expect(pair().topbarVisible).toBe(true);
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
