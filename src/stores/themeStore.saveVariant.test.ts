// @vitest-environment jsdom
//
// Enregistrer des couleurs retouchées sous le nom d'un thème livré les perdait :
// au chargement suivant, le thème livré reprenait sa place dans la liste, et
// le recharger ramenait ses couleurs d'origine, sans un mot.
import { describe, it, expect, vi, beforeEach } from 'vitest';

let dark = false;
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: () => ({ get matches() { return dark; }, addEventListener() {}, removeEventListener() {} }),
});

const DEFAULT = 'FriRSS Default';
const NIGHT = 'FriRSS Night';
const MINE = '#123456';

/** Un démarrage : le module relit ce que ce navigateur a gardé. */
async function start() {
  vi.resetModules();
  const mod = await import('./themeStore');
  const s = () => mod.useThemeStore.getState();
  return {
    s,
    shipped: (name: string) => mod.SHIPPED_THEMES.find((t) => t.name === name)!,
    saved: (name: string) => s().savedThemes.find((t) => t.name === name),
    names: () => s().savedThemes.map((t) => t.name).filter((n) => !mod.SHIPPED_THEMES.some((t) => t.name === n)),
  };
}

beforeEach(() => { localStorage.clear(); dark = false; });

describe('enregistrer sous le nom d’un thème livré', () => {
  it('garde les couleurs sous un nom libre, rendu à l’appelant, et elles survivent au rechargement', async () => {
    let app = await start();
    app.s().setColor('accent', MINE);
    expect(app.s().saveCurrentTheme()).toBe(`${DEFAULT} 2`);
    expect(app.s().theme.name).toBe(`${DEFAULT} 2`);
    expect(app.saved(DEFAULT)!.colors).toEqual(app.shipped(DEFAULT).colors);
    expect(app.s().isColorModified('accent')).toBe(false);

    app = await start();
    app.s().loadSavedTheme(NIGHT);
    app.s().loadSavedTheme(`${DEFAULT} 2`);
    expect(app.s().theme.colors.accent).toBe(MINE);
  });

  it('réenregistrer la variante garde son nom, sans en créer une autre', async () => {
    const app = await start();
    app.s().setColor('accent', MINE);
    app.s().saveCurrentTheme();
    app.s().setColor('accent', '#654321');
    expect(app.s().saveCurrentTheme()).toBe(`${DEFAULT} 2`);
    expect(app.names()).toEqual([`${DEFAULT} 2`]);
    expect(app.saved(`${DEFAULT} 2`)!.colors.accent).toBe('#654321');
  });

  it('ne prend jamais le nom d’un thème déjà enregistré', async () => {
    const app = await start();
    app.s().setColor('accent', MINE);
    app.s().saveCurrentTheme();
    app.s().loadSavedTheme(DEFAULT);
    app.s().setColor('accent', '#654321');
    expect(app.s().saveCurrentTheme()).toBe(`${DEFAULT} 3`);
    expect(app.saved(`${DEFAULT} 2`)!.colors.accent).toBe(MINE);
  });

  it('une taille de police seule compte aussi', async () => {
    const app = await start();
    app.s().setFontSize('reading-body', '19');
    expect(app.s().saveCurrentTheme()).toBe(`${DEFAULT} 2`);
    expect(app.saved(`${DEFAULT} 2`)!.fontSizes['reading-body']).toBe('19');
  });

  it('un thème livré intact reste sous son nom', async () => {
    const app = await start();
    app.s().loadSavedTheme(NIGHT);
    expect(app.s().saveCurrentTheme()).toBe(NIGHT);
    expect(app.names()).toEqual([]);
  });

  it('les espaces autour du nom ne trompent pas la règle, un nom vide n’enregistre rien', async () => {
    const app = await start();
    app.s().setColor('accent', MINE);
    app.s().setThemeName(` ${DEFAULT} `);
    expect(app.s().saveCurrentTheme()).toBe(`${DEFAULT} 2`);
    app.s().setThemeName('  ');
    const before = app.s().savedThemes;
    expect(app.s().saveCurrentTheme()).toBeNull();
    expect(app.s().savedThemes).toBe(before);
  });

  it('un thème importé qui porte un nom livré devient une variante', async () => {
    const app = await start();
    expect(app.s().importTheme(`:root { --frirss-theme-name: "${NIGHT}"; --accent: ${MINE}; }`)).toBe(true);
    expect(app.s().theme.name).toBe(`${NIGHT} 2`);
    expect(app.s().saveCurrentTheme()).toBe(`${NIGHT} 2`);
    expect(app.saved(NIGHT)!.colors).toEqual(app.shipped(NIGHT).colors);
  });
});

describe('importer : le thème reste après un rechargement', () => {
  it('sous un nom que FriRSS a retiré, il prend un nom libre', async () => {
    let app = await start();
    app.s().importTheme(`:root { --frirss-theme-name: "FriRSS Lagoon"; --accent: ${MINE}; }`);
    const { name } = app.s().theme;
    app = await start();
    expect(app.saved(name)?.colors.accent).toBe(MINE);
  });

  it('le même vieux fichier, importé après chaque rechargement, ne fait qu’un thème', async () => {
    for (let i = 0; i < 3; i++) {
      const app = await start();
      app.s().importTheme(`:root { --frirss-theme-name: "Mine"; --accent: ${MINE}; --readlater-color: #a78bfa; }`);
      expect(app.names()).toEqual(['Mine']);
    }
  });
});

describe('avec « suivre le système »', () => {
  // Sans ce report, le retour au premier plan remettait le thème livré : les
  // couleurs tout juste enregistrées quittaient l'écran.
  it('le choix sombre suit la variante, le choix clair ne bouge pas', async () => {
    dark = true;
    const app = await start();
    app.s().setFollowSystem(true);
    expect(app.s().theme.name).toBe(NIGHT);
    app.s().setColor('accent', MINE);
    app.s().saveCurrentTheme();
    app.s().syncSystemTheme();
    expect(app.s().theme.colors.accent).toBe(MINE);
    expect(app.s().darkThemeName).toBe(`${NIGHT} 2`);
    expect(localStorage.getItem('frirss_darkThemeName')).toBe(`${NIGHT} 2`);
    expect(app.s().lightThemeName).toBe(DEFAULT);
    dark = false; app.s().syncSystemTheme();
    dark = true; app.s().syncSystemTheme();
    expect(app.s().theme.colors.accent).toBe(MINE);
  });

  it('réglage éteint : les deux choix restent ceux des thèmes livrés', async () => {
    const app = await start();
    app.s().setColor('accent', MINE);
    app.s().saveCurrentTheme();
    expect(app.s().lightThemeName).toBe(DEFAULT);
  });

  it('un nom livré tapé par-dessus un autre thème ne change pas le choix de ce nom', async () => {
    dark = true;
    const app = await start();
    app.s().setFollowSystem(true);
    app.s().setColor('accent', MINE);
    app.s().setThemeName(DEFAULT);
    expect(app.s().saveCurrentTheme()).toBe(`${DEFAULT} 2`);
    expect(app.s().lightThemeName).toBe(DEFAULT);
  });
});
