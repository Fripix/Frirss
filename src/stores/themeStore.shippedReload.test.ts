// @vitest-environment jsdom
//
// Le violet « À lire plus tard » du thème Night (`#a78bfa`) est aussi un ancien
// défaut du thème par défaut : à chaque ouverture, la migration des défauts le
// remplaçait par `#8b5cf6`, plus sombre, et rechoisir Night ne tenait que
// jusqu'au rechargement suivant.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  SHIPPED_THEMES, DEFAULT_THEME_NAME, NIGHT_THEME_NAME, ensureShippedThemes, useThemeStore,
} from './themeStore';
import type { Theme } from '../types';

const shipped = (name: string) => SHIPPED_THEMES.find((t) => t.name === name)!;
const night = shipped(NIGHT_THEME_NAME);
const byDefault = shipped(DEFAULT_THEME_NAME);

/** Démarrage : le thème actif relu depuis ce navigateur, par un module neuf. */
async function restart(theme: Partial<Theme>) {
  localStorage.setItem('frirss_theme', JSON.stringify(theme));
  vi.resetModules();
  return (await import('./themeStore')).useThemeStore.getState();
}
/** Le thème actif arrivé du serveur. */
function fromServer(theme: Partial<Theme>) {
  useThemeStore.getState().applyServerPrefs({ theme });
  return useThemeStore.getState();
}

beforeEach(() => localStorage.clear());

describe('un thème livré garde ses couleurs au rechargement', () => {
  // Toutes les couleurs, de tous les thèmes livrés : la table des anciens
  // défauts peut s'allonger d'une valeur qu'un autre thème emploie.
  it.each(SHIPPED_THEMES.map((t) => t.name))('%s : au démarrage et depuis le serveur, aucune couleur ne change', async (name) => {
    const theme = shipped(name);
    for (const state of [await restart(theme), fromServer(theme)]) {
      expect(state.theme.colors).toEqual(theme.colors);
      expect(Object.keys(theme.colors).filter((k) => state.isColorModified(k))).toEqual([]);
    }
  });

  it('Night, avec une couleur réglée à la main : le violet reste, le réglage aussi', async () => {
    const mine = { ...night, colors: { ...night.colors, accent: '#ff8800' } };
    expect((await restart(mine)).theme.colors).toEqual(mine.colors);
  });

  it('Night d’avant les couleurs du panneau IA : elles s’ajoutent, le violet reste', async () => {
    const colors: Record<string, string> = { ...night.colors };
    delete colors['ai-bg'];
    delete colors['ai-border'];
    expect((await restart({ ...night, colors })).theme.colors).toEqual(night.colors);
  });
});

describe('les anciens défauts migrent toujours ailleurs', () => {
  const old = { 'readlater-color': '#a78bfa', 'list-hover': '#f5f5f8', 'panel-bg': '#faf9f6' };
  const migrated = { 'readlater-color': '#8b5cf6', 'list-hover': '#e9f8f2', 'panel-bg': '#ffffff' };

  it('le thème par défaut enregistré avec l’ancien violet', async () => {
    const theme = { ...byDefault, colors: { ...byDefault.colors, ...old } };
    expect((await restart(theme)).theme.colors).toMatchObject(migrated);
    expect(fromServer(theme).theme.colors).toMatchObject(migrated);
  });

  it('un thème sans nom (ancien enregistrement, import)', async () => {
    expect((await restart({ colors: { ...byDefault.colors, ...old } })).theme.colors).toMatchObject(migrated);
  });

  it('un thème personnel, actif ou enregistré', () => {
    const mine: Theme = { name: 'Le mien', colors: { ...byDefault.colors, ...old }, fontSizes: { ...byDefault.fontSizes } };
    expect(fromServer(mine).theme.colors).toMatchObject(migrated);
    expect(ensureShippedThemes([mine]).at(-1)!.colors).toMatchObject(migrated);
  });

  it('sous le nom de Night, un ancien défaut que Night n’emploie pas', () => {
    const colors = fromServer({ ...night, colors: { ...night.colors, 'list-hover': '#f5f5f8' } }).theme.colors;
    expect(colors['list-hover']).toBe('#e9f8f2');
    expect(colors['readlater-color']).toBe('#a78bfa');
  });
});

// Un appareil resté sur l'ancienne version assombrit l'affichage, sans écrire
// au serveur : la valeur du serveur reste celle de Night.
it('la valeur du serveur l’emporte sur la copie assombrie gardée ici', async () => {
  const dark = { ...night, colors: { ...night.colors, 'readlater-color': '#8b5cf6' } };
  localStorage.setItem('frirss_theme', JSON.stringify(dark));
  expect(fromServer(night).theme.colors['readlater-color']).toBe('#a78bfa');
  expect(JSON.parse(localStorage.getItem('frirss_theme')!).colors['readlater-color']).toBe('#a78bfa');
});

/*
 * Un nom à soi : le thème d'où il vient se reconnaît à ses couleurs. La copie de
 * Night perdait son violet au rechargement, et un nom tapé sans enregistrer
 * faisait de « Réinitialiser les couleurs » un retour au thème clair.
 */
describe('sous un nom à soi, le thème livré d’où il vient', () => {
  const copie = (over: Record<string, string> = {}): Theme => ({ name: 'Ma nuit', colors: { ...night.colors, ...over }, fontSizes: { ...night.fontSizes } });

  it.each([['intacte', {}], ['au fond changé', { 'panel-bg': '#000000', accent: '#ff0000' }]])('copie de Night, %s : le violet reste, à l’écran et dans la liste', async (_cas, over) => {
    expect((await restart(copie(over))).theme.colors['readlater-color']).toBe('#a78bfa');
    expect(fromServer(copie(over)).theme.colors['readlater-color']).toBe('#a78bfa');
    expect(ensureShippedThemes([copie(over)]).at(-1)!.colors['readlater-color']).toBe('#a78bfa');
  });

  it('nom tapé, pas enregistré, page rechargée : réinitialiser rend Night, pas le clair', async () => {
    const s = await restart(copie({ accent: '#ff0000' }));
    expect(Object.keys(night.colors).filter((k) => s.isColorModified(k))).toEqual(['accent']);
    s.resetColors();
    expect((await import('./themeStore')).useThemeStore.getState().theme.colors).toEqual(night.colors);
  });

  it('le thème par défaut retouché, ou inconnu : toujours le thème par défaut', async () => {
    const s = await restart({ name: 'Autre', colors: { ...byDefault.colors, accent: '#ff0000' }, fontSizes: { ...byDefault.fontSizes } });
    expect(s.baseTheme.name).toBe(byDefault.name);
    expect((await restart({ name: 'Vide', colors: {} })).baseTheme.name).toBe(byDefault.name);
  });
});
