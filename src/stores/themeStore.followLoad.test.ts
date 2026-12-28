// @vitest-environment jsdom
//
// « Suivre le thème du système » allumé, un thème chargé à la main s'appliquait
// puis disparaissait sans un mot au premier retour sur l'onglet : le choix
// clair ou sombre, lui, n'avait pas bougé.
import { describe, it, expect, vi, beforeEach } from 'vitest';

let dark = false;
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: () => ({ get matches() { return dark; }, addEventListener() {}, removeEventListener() {} }),
});

const DEFAULT = 'FriRSS Default';
const NIGHT = 'FriRSS Night';
const PAPER = 'FriRSS Paper';
const DESK = 'FriRSS Desk';

/** Un démarrage : le module relit ce que ce navigateur a gardé. */
async function start({ follow = true } = {}) {
  vi.resetModules();
  const { useThemeStore } = await import('./themeStore');
  const s = () => useThemeStore.getState();
  if (follow) s().setFollowSystem(true);
  return {
    s,
    choices: () => [s().lightThemeName, s().darkThemeName],
    /** Retour sur l'onglet, le système étant passé (ou resté) en clair ou en sombre. */
    back: (toDark = dark) => { dark = toDark; s().syncSystemTheme(); return s().theme.name; },
  };
}

beforeEach(() => { localStorage.clear(); dark = false; });

describe('charger un thème à la main avec « suivre le système »', () => {
  it('il devient le thème du mode en cours : ni le retour sur l’onglet ni un rechargement ne le défont', async () => {
    let app = await start();
    app.s().loadSavedTheme(PAPER);
    expect(app.choices()).toEqual([PAPER, NIGHT]);
    expect(app.s().followSystem).toBe(true);
    expect(app.back()).toBe(PAPER);
    app = await start({ follow: false });
    expect(app.s().followSystem).toBe(true);
    expect(app.choices()).toEqual([PAPER, NIGHT]);
    expect(app.back()).toBe(PAPER);
  });

  it('la bascule jour/nuit marche toujours, et ramène ce thème', async () => {
    const app = await start();
    app.s().loadSavedTheme(PAPER);
    expect(app.back(true)).toBe(NIGHT);
    expect(app.back(false)).toBe(PAPER);
  });

  it('retouché sous un nouveau nom, Préférences ouvertes : changer d’application ne perd pas les couleurs', async () => {
    const app = await start();
    app.s().loadSavedTheme(PAPER);
    app.s().openPreferences('appearance');
    app.s().setColor('accent', '#123456');
    app.s().setThemeName('Mon thème');
    expect(app.back()).toBe('Mon thème');
    expect(app.s().theme.colors.accent).toBe('#123456');
    expect(app.s().saveCurrentTheme()).toBe('Mon thème');
    expect(app.choices()).toEqual(['Mon thème', NIGHT]);
    // Une vraie bascule jour/nuit passe toujours.
    app.s().setThemeName('Autre nom');
    expect(app.back(true)).toBe(NIGHT);
  });

  it('un thème clair chargé la nuit devient le thème sombre, le choix clair ne bouge pas', async () => {
    dark = true;
    const app = await start();
    app.s().loadSavedTheme(PAPER);
    expect(app.choices()).toEqual([DEFAULT, PAPER]);
    expect(app.back()).toBe(PAPER);
  });

  it('réglage éteint : charger ne touche à aucun des deux choix', async () => {
    const app = await start({ follow: false });
    app.s().loadSavedTheme(PAPER);
    app.s().loadSavedTheme(DESK);
    expect(app.choices()).toEqual([DEFAULT, NIGHT]);
    expect(app.back()).toBe(DESK);
  });

  it('un nom inconnu ne change rien', async () => {
    const app = await start();
    app.s().loadSavedTheme('Absent');
    expect(app.choices()).toEqual([DEFAULT, NIGHT]);
    expect(app.s().theme.name).toBe(DEFAULT);
  });

  it('les couleurs retouchées puis enregistrées sous un nom neuf restent aussi', async () => {
    dark = true;
    const app = await start();
    app.s().setColor('accent', '#123456');
    app.s().setThemeName('Ma nuit');
    app.s().saveCurrentTheme();
    expect(app.choices()).toEqual([DEFAULT, 'Ma nuit']);
    expect(app.back()).toBe('Ma nuit');
    expect(app.back(false)).toBe(DEFAULT);
    expect(app.back(true)).toBe('Ma nuit');
    expect(app.s().theme.colors.accent).toBe('#123456');
  });

  // Charger un thème à soi le met dans un des deux choix : le supprimer ne doit
  // pas laisser la bascule sur un nom absent.
  it('supprimer ce thème rend le choix au thème livré du même mode', async () => {
    const app = await start();
    app.s().setColor('accent', '#123456');
    app.s().setThemeName('Mon jour');
    app.s().saveCurrentTheme();
    app.s().deleteSavedTheme('Mon jour');
    expect(app.choices()).toEqual([DEFAULT, NIGHT]);
    expect(app.back()).toBe(DEFAULT);
    expect(app.back(true)).toBe(NIGHT);
    expect(app.back(false)).toBe(DEFAULT);
  });
});
