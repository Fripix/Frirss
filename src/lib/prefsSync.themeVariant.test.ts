// @vitest-environment jsdom
//
// Les couleurs d'un thème livré, retouchées puis enregistrées, suivies jusqu'au
// serveur et relues : la vraie synchronisation, le vrai magasin, un serveur
// simulé. Une reprise des anciennes sauvegardes tenait dans une seule session
// et perdait les couleurs au rechargement ; seul ce chemin-là le montrait.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Theme } from '../types';

let dark = false;
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: () => ({ get matches() { return dark; }, addEventListener() {}, removeEventListener() {} }),
});

const DEFAULT = 'FriRSS Default';
const NIGHT = 'FriRSS Night';
const MINE = '#123456';
const b64 = (v: string) => btoa(v).replace(/=+$/, '');
const token = `${b64('{"alg":"HS256"}')}.${b64('{"userId":1,"jti":"a"}')}.sig`;
type Prefs = Record<string, unknown>;

/** Un chargement de page : ce navigateur, plus ce que le serveur a gardé. */
async function open(server: Prefs) {
  vi.resetModules();
  vi.doMock('../api/backend', () => ({
    getPreferences: async () => structuredClone(server),
    savePreferences: async (p: Prefs) => { Object.assign(server, structuredClone(p)); },
  }));
  const { useAuthStore } = await import('../stores/authStore');
  const { useThemeStore, SHIPPED_THEMES } = await import('../stores/themeStore');
  const sync = await import('./prefsSync');
  const settle = () => vi.advanceTimersByTimeAsync(2000);
  useAuthStore.getState().setBackendAuth(token, null);
  await sync.hydratePrefs();
  await settle();
  const s = () => useThemeStore.getState();
  return {
    s, settle, SHIPPED_THEMES,
    own: () => s().savedThemes.map((t) => t.name).filter((n) => !SHIPPED_THEMES.some((t) => t.name === n)),
    turn: (toDark: boolean) => { dark = toDark; s().syncSystemTheme(); },
  };
}

/** Ce qu'une 1.12.0 laissait au serveur : des couleurs sous le nom livré. */
async function savedByOldVersion(name: string): Promise<Theme> {
  const { SHIPPED_THEMES } = await import('../stores/themeStore');
  const t = structuredClone(SHIPPED_THEMES.find((x) => x.name === name)!);
  t.colors.accent = MINE;
  return t;
}

beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); dark = false; });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('couleurs enregistrées sous un nom livré par une version d’avant : rien ne change', () => {
  it('« suivre le système », une retouche, des rechargements : elles restent à l’écran', async () => {
    dark = true;
    const old = await savedByOldVersion(NIGHT);
    const server: Prefs = { theme: old, savedThemes: [old], followSystem: true, lightThemeName: DEFAULT, darkThemeName: NIGHT };
    let app = await open(server);
    expect([app.s().theme.name, app.s().theme.colors.accent]).toEqual([NIGHT, MINE]);
    app.s().setFontSize('reading-body', '17');
    await app.settle();
    for (let i = 0; i < 2; i++) {
      app = await open(server);
      expect([app.s().theme.name, app.s().theme.colors.accent]).toEqual([NIGHT, MINE]);
      expect(app.s().theme.fontSizes['reading-body']).toBe('17');
      expect(app.own()).toEqual([]);
      expect(app.s().darkThemeName).toBe(NIGHT);
    }
  });

  it('les enregistrer maintenant les met à l’abri', async () => {
    const old = await savedByOldVersion(DEFAULT);
    const server: Prefs = { theme: old, savedThemes: [old] };
    let app = await open(server);
    expect(app.s().saveCurrentTheme()).toBe(`${DEFAULT} 2`);
    app.s().loadSavedTheme(NIGHT);
    await app.settle();
    app = await open(server);
    app.s().loadSavedTheme(`${DEFAULT} 2`);
    expect(app.s().theme.colors.accent).toBe(MINE);
  });
});

describe('une variante enregistrée, relue du serveur', () => {
  // Le violet « À lire plus tard » de Night est un ancien défaut : dans
  // « FriRSS Night 2 », il s'assombrissait au rechargement.
  it('aucun thème livré n’y perd une couleur, dans la liste comme à l’écran', async () => {
    const server: Prefs = { viewMode: 'list' };
    let app = await open(server);
    const names = app.SHIPPED_THEMES.map((t) => t.name);
    for (const name of names) {
      app.s().loadSavedTheme(name);
      app.s().setColor('accent', MINE);
      app.s().saveCurrentTheme();
    }
    app.s().loadSavedTheme(`${NIGHT} 2`);
    await app.settle();
    const before = structuredClone(app.s().savedThemes);
    app = await open(server);
    expect(app.own()).toEqual(names.map((n) => `${n} 2`));
    expect(app.s().savedThemes).toEqual(before);
    expect(app.s().theme.colors).toEqual(before.find((t) => t.name === `${NIGHT} 2`)!.colors);
  });

  it('un thème personnel, lui, suit toujours le nouveau violet', async () => {
    const app0 = await open({ viewMode: 'list' });
    const base = app0.SHIPPED_THEMES.find((t) => t.name === DEFAULT)!;
    const old = (name: string): Theme => ({ ...base, name, colors: { ...base.colors, 'readlater-color': '#a78bfa' } });
    const app = await open({ savedThemes: [old('Le mien'), old('Le mien 2'), old(`${DEFAULT} 2`)] });
    expect(app.own()).toEqual(['Le mien', 'Le mien 2', `${DEFAULT} 2`]);
    for (const name of app.own()) {
      expect(app.s().savedThemes.find((t) => t.name === name)!.colors['readlater-color']).toBe('#8b5cf6');
    }
  });

  it('« suivre le système » : jour, nuit, rechargements', async () => {
    dark = true;
    const server: Prefs = { viewMode: 'list', followSystem: true };
    let app = await open(server);
    app.s().setColor('accent', MINE);
    app.s().saveCurrentTheme();
    await app.settle();
    app.turn(false);
    await app.settle();
    app = await open(server);
    expect(app.s().theme.name).toBe(DEFAULT);
    app.turn(true);
    expect([app.s().theme.name, app.s().theme.colors.accent]).toEqual([`${NIGHT} 2`, MINE]);
  });
});

// FriRSS avait lui-même visé la variante : la supprimer laissait le choix sur
// un nom absent, et la nuit ne changeait plus rien.
describe('supprimer la variante que « suivre le système » visait', () => {
  async function nightVariant(server: Prefs) {
    dark = true;
    const app = await open(server);
    app.s().setColor('accent', MINE);
    app.s().saveCurrentTheme();
    await app.settle();
    return app;
  }

  it('le choix revient au thème livré dont elle vient, tout de suite et après rechargement', async () => {
    const server: Prefs = { viewMode: 'list', followSystem: true };
    let app = await nightVariant(server);
    app.s().deleteSavedTheme(`${NIGHT} 2`);
    expect(app.s().darkThemeName).toBe(NIGHT);
    expect(app.s().lightThemeName).toBe(DEFAULT);
    expect(app.s().theme.name).toBe(NIGHT);
    app.turn(false);
    await app.settle();
    app = await open(server);
    expect(app.own()).toEqual([]);
    expect(app.s().theme.name).toBe(DEFAULT);
    app.turn(true);
    expect(app.s().theme.name).toBe(NIGHT);
  });

  it('visée le jour aussi : les deux choix reviennent', async () => {
    const app = await nightVariant({ viewMode: 'list', followSystem: true });
    app.s().setSchemeTheme('light', `${NIGHT} 2`);
    app.s().deleteSavedTheme(`${NIGHT} 2`);
    expect([app.s().lightThemeName, app.s().darkThemeName]).toEqual([NIGHT, NIGHT]);
  });

  it('supprimer un autre thème ne touche ni aux choix, ni à l’écran', async () => {
    const app = await nightVariant({ viewMode: 'list', followSystem: true });
    // Réglage éteint le temps de créer l'autre thème : le charger et l'enregistrer
    // le ferait sinon thème de la nuit (`themeStore.followLoad.test.ts`).
    app.s().setFollowSystem(false);
    app.s().loadSavedTheme('FriRSS Desk');
    app.s().setColor('accent', '#654321');
    app.s().saveCurrentTheme();
    const [other] = app.own().filter((n) => n !== `${NIGHT} 2`);
    app.s().deleteSavedTheme(other);
    expect(app.s().darkThemeName).toBe(`${NIGHT} 2`);
    expect(app.s().theme.colors.accent).toBe('#654321');
  });

  it('réglage éteint : l’affichage ne bouge pas', async () => {
    const app = await nightVariant({ viewMode: 'list', followSystem: true });
    app.s().setFollowSystem(false);
    app.s().deleteSavedTheme(`${NIGHT} 2`);
    expect(app.s().theme.colors.accent).toBe(MINE);
    expect(app.s().darkThemeName).toBe(NIGHT);
  });
});

// Deux appareils du même compte, l'un en clair, l'autre en sombre : chacun
// garde son mode, et le thème chargé sur l'un devient le choix de l'autre.
describe('charger un thème avec « suivre le système », vu d’un autre appareil', () => {
  it('l’appareil en sombre garde son thème sombre, et trouve l’autre au matin', async () => {
    const server: Prefs = { viewMode: 'list', followSystem: true };
    const day = await open(server);
    day.s().loadSavedTheme('FriRSS Paper');
    await day.settle();
    expect(server).toMatchObject({ lightThemeName: 'FriRSS Paper' });

    localStorage.clear();
    dark = true;
    const night = await open(server);
    expect(night.s().theme.name).toBe(NIGHT);
    expect([night.s().lightThemeName, night.s().darkThemeName]).toEqual(['FriRSS Paper', NIGHT]);
    night.turn(false);
    expect(night.s().theme.name).toBe('FriRSS Paper');
  });

  it('un thème chargé la nuit ne change pas le jour du premier appareil', async () => {
    const server: Prefs = { viewMode: 'list', followSystem: true };
    dark = true;
    const night = await open(server);
    night.s().loadSavedTheme('FriRSS Desk');
    await night.settle();
    localStorage.clear();
    dark = false;
    const day = await open(server);
    expect(day.s().theme.name).toBe(DEFAULT);
    day.turn(true);
    expect(day.s().theme.name).toBe('FriRSS Desk');
  });
});
