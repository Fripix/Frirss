// @vitest-environment jsdom
//
// « Suivre le système » : une couleur retouchée, pas enregistrée, était perdue
// sans un mot quand l'appareil passait du clair au sombre, au retour aussi.
import { describe, it, expect, vi, beforeEach } from 'vitest';

let dark = false;
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: () => ({ get matches() { return dark; }, addEventListener() {}, removeEventListener() {} }),
});

const DEFAULT = 'FriRSS Default';
const NIGHT = 'FriRSS Night';
const PAPER = 'FriRSS Paper';
const PINK = '#cc3366';
const BLUE = '#3366cc';

/** Un démarrage : le module relit ce que ce navigateur a gardé. */
async function start() {
  vi.resetModules();
  const store = await import('./themeStore');
  const s = () => store.useThemeStore.getState();
  return {
    ...store, s,
    accent: () => s().theme.colors.accent,
    mode: (toDark: boolean) => { dark = toDark; s().syncSystemTheme(); },
  };
}
const shippedAccent = async (name: string) => (await import('./themeStore')).SHIPPED_THEMES.find((t) => t.name === name)!.colors.accent;

beforeEach(() => { localStorage.clear(); dark = false; });

describe('couleur retouchée, pas enregistrée, puis clair ↔ sombre', () => {
  it('elle revient avec son mode, et reste marquée comme modifiée', async () => {
    const app = await start();
    app.s().setFollowSystem(true);
    app.s().setColor('accent', PINK);
    app.mode(true);
    expect(app.s().theme.name).toBe(NIGHT);
    expect(app.accent()).toBe(await shippedAccent(NIGHT));
    app.mode(false);
    expect([app.s().theme.name, app.accent()]).toEqual([DEFAULT, PINK]);
    expect(app.s().isColorModified('accent')).toBe(true);
    app.s().resetColors();
    expect(app.accent()).toBe(await shippedAccent(DEFAULT));
  });

  it('rechargé entre-temps, et une retouche dans chaque mode : chacune garde la sienne', async () => {
    let app = await start();
    app.s().setFollowSystem(true);
    app.s().setColor('accent', PINK);
    app.mode(true);
    app = await start();
    app.s().setColor('accent', BLUE);
    app.mode(false);
    expect(app.accent()).toBe(PINK);
    app = await start();
    app.mode(true);
    expect(app.accent()).toBe(BLUE);
  });

  it('remise à zéro avant la bascule : rien ne revient', async () => {
    const app = await start();
    app.s().setFollowSystem(true);
    app.s().setColor('accent', PINK);
    app.mode(true);
    app.mode(false);
    app.s().resetColors();
    app.mode(true);
    app.mode(false);
    expect(app.accent()).toBe(await shippedAccent(DEFAULT));
  });

  it('les tailles du moment restent, comme avant', async () => {
    const app = await start();
    app.s().setFollowSystem(true);
    app.s().setColor('accent', PINK);
    app.mode(true);
    app.s().setFontSize('list-title', '21');
    app.mode(false);
    expect(app.s().theme.fontSizes['list-title']).toBe('21');
    expect(app.accent()).toBe(PINK);
  });

  it('un autre thème choisi pour ce mode, ou le même rechargé à la main : lui, sans retouche', async () => {
    const app = await start();
    app.s().setFollowSystem(true);
    app.s().setColor('accent', PINK);
    app.mode(true);
    app.s().setSchemeTheme('light', PAPER);
    app.mode(false);
    expect(app.accent()).toBe(await shippedAccent(PAPER));
    app.s().setSchemeTheme('light', DEFAULT);
    expect(app.accent()).toBe(await shippedAccent(DEFAULT));

    app.s().setColor('accent', PINK);
    app.mode(true);
    app.s().loadSavedTheme(DEFAULT); // le thème clair, chargé la nuit
    expect(app.accent()).toBe(await shippedAccent(DEFAULT));
  });

  it('charger un autre thème sombre la nuit ne perd pas la retouche du jour', async () => {
    const app = await start();
    app.s().setFollowSystem(true);
    app.s().setColor('accent', PINK);
    app.mode(true);
    app.s().loadSavedTheme('FriRSS Desk');
    app.mode(false);
    expect(app.accent()).toBe(PINK);
  });

  it.each([
    ['choisir un autre thème sombre dans la liste', (app: Awaited<ReturnType<typeof start>>) => app.s().setSchemeTheme('dark', 'FriRSS Desk')],
    ['supprimer le thème sombre affiché', (app: Awaited<ReturnType<typeof start>>) => {
      app.s().setThemeName('Ma nuit'); app.s().saveCurrentTheme(); app.s().deleteSavedTheme('Ma nuit');
    }],
  ])('%s, la nuit : la retouche du jour reste', async (_cas, geste) => {
    const app = await start();
    app.s().setFollowSystem(true);
    app.s().setColor('accent', PINK);
    app.mode(true);
    app.s().setColor('accent', BLUE); // la nuit retouchée aussi : elle ne prend pas sa place
    geste(app);
    app.mode(false);
    expect([app.s().theme.name, app.accent()]).toEqual([DEFAULT, PINK]);
  });

  it('un thème enregistré la nuit sous le nom de celui du jour : lui, pas l’ancienne retouche', async () => {
    const app = await start();
    app.s().setFollowSystem(true);
    app.s().setThemeName('Jour');
    app.s().saveCurrentTheme();
    app.s().setColor('accent', PINK);
    app.mode(true);
    app.s().setColor('accent', BLUE);
    app.s().setThemeName('Jour');
    app.s().saveCurrentTheme();
    app.s().loadSavedTheme(NIGHT);
    app.mode(false);
    expect([app.s().theme.name, app.accent()]).toEqual(['Jour', BLUE]);
  });

  it('un thème enregistré pendant ce temps ne l’emporte pas dans sa copie', async () => {
    const app = await start();
    app.s().setFollowSystem(true);
    app.s().setColor('accent', PINK);
    app.mode(true);
    app.s().setThemeName('Ma nuit');
    app.s().saveCurrentTheme();
    expect(Object.keys(app.s().savedThemes.at(-1)!).sort()).toEqual(['colors', 'fontSizes', 'name']);
    app.mode(false);
    expect(app.accent()).toBe(PINK);
  });

  // La 1.12.0 enregistrait aussi les couleurs rangées dans le thème de la liste.
  it.each(['de ce navigateur', 'du serveur'])('un thème enregistré qui en porte d’anciennes, venu %s : elles ne reviennent pas', async (from) => {
    const old = { ...(await import('./themeStore')).SHIPPED_THEMES.find((t) => t.name === NIGHT)!, name: 'Ma nuit', aside: { name: DEFAULT, colors: { accent: PINK } } };
    if (from === 'de ce navigateur') localStorage.setItem('frirss_savedThemes', JSON.stringify([old]));
    const app = await start();
    if (from === 'du serveur') app.s().applyServerPrefs({ savedThemes: [old] });
    app.s().setFollowSystem(true);
    app.s().setSchemeTheme('dark', 'Ma nuit');
    app.mode(true);
    expect(app.s().theme.name).toBe('Ma nuit');
    app.mode(false);
    expect(app.accent()).toBe(await shippedAccent(DEFAULT));
  });

  it('une valeur abîmée, venue du serveur, ne casse rien', async () => {
    const app = await start();
    app.s().setFollowSystem(true);
    app.mode(true);
    for (const aside of [null, 'x', { name: DEFAULT }, { name: DEFAULT, colors: 'x' }]) {
      app.s().applyServerPrefs({ theme: { ...app.s().theme, aside } });
      app.mode(false);
      expect(app.accent()).toBe(await shippedAccent(DEFAULT));
      expect(Object.keys(app.s().theme.colors)).not.toContain('0');
      app.mode(true);
    }
  });

  it('au compte suivant, il n’en reste rien', async () => {
    const app = await start();
    app.s().setFollowSystem(true);
    app.s().setColor('accent', PINK);
    app.mode(true);
    app.resetSyncedThemePrefs();
    expect(Object.values(localStorage).join()).not.toContain(PINK);
    app.s().setFollowSystem(true);
    app.mode(false);
    expect(app.accent()).toBe(await shippedAccent(DEFAULT));
  });
});
