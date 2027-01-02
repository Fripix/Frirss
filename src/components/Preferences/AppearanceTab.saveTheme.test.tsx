// @vitest-environment jsdom
//
// Le bouton « Enregistrer » du thème : il dit sous quel nom il a gardé une
// variante, demande avant de remplacer un AUTRE thème, et n'accepte pas un nom
// vide.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, act, within } from '@testing-library/react';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';
import AppearanceTab from './AppearanceTab';
import { SHIPPED_THEMES, useThemeStore } from '../../stores/themeStore';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { name?: string }) => (o?.name ? `${k}:${o.name}` : k) }),
}));

const [shipped] = SHIPPED_THEMES;
const mine = { ...shipped, name: 'Mon thème', colors: { ...shipped.colors, accent: '#111111' } };
const store = () => useThemeStore.getState();
const accentOf = (name: string) => store().savedThemes.find((t) => t.name === name)?.colors.accent;
const toasts = () => useUiStore.getState().toasts.map((x) => x.message);
const field = () => screen.getByLabelText('preferences.themes.themeName') as HTMLInputElement;
const save = () => screen.getByRole('button', { name: 'preferences.themes.save' }) as HTMLButtonElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const armed = () => act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });

beforeEach(() => {
  localStorage.clear();
  useUiStore.setState({ toasts: [] });
  useThemeStore.setState({ savedThemes: [...SHIPPED_THEMES, mine], followSystem: false });
  store().loadSavedTheme(shipped.name);
  render(<AppearanceTab onHighlight={() => {}} />);
});
afterEach(cleanup);

describe('Préférences › Apparence › Thème — enregistrer', () => {
  it('sous le nom d’un thème livré : dit le nom de la variante, et le champ le montre', () => {
    act(() => store().setColor('accent', '#222222'));
    fireEvent.click(save());
    expect(accentOf(`${shipped.name} 2`)).toBe('#222222');
    expect(toasts()).toEqual([`preferences.themes.savedAs:${shipped.name} 2`]);
    expect(field().value).toBe(`${shipped.name} 2`);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // La réenregistrer ne dit et ne demande plus rien.
    act(() => store().setColor('accent', '#333333'));
    fireEvent.click(save());
    expect(accentOf(`${shipped.name} 2`)).toBe('#333333');
    expect(toasts()).toHaveLength(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('sous un nom neuf, ou le sien : sans question', () => {
    type('Neuf');
    fireEvent.click(save());
    act(() => store().setColor('accent', '#444444'));
    fireEvent.click(save());
    expect(accentOf('Neuf')).toBe('#444444');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(toasts()).toEqual([]);
  });

  it('sous le nom d’un autre thème : demande, Annuler garde l’autre, Remplacer le remplace', async () => {
    act(() => store().setColor('accent', '#555555'));
    type('Mon thème');
    fireEvent.click(save());
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'dialog.cancel' }));
    expect(accentOf('Mon thème')).toBe('#111111');
    expect(store().theme.colors.accent).toBe('#555555');

    fireEvent.click(save());
    await armed();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'preferences.themes.replace' }));
    expect(accentOf('Mon thème')).toBe('#555555');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // Il est devenu le thème en cours.
    act(() => store().setColor('accent', '#666666'));
    fireEvent.click(save());
    expect(accentOf('Mon thème')).toBe('#666666');
  });

  it('un import qui porte le nom d’un de mes thèmes ne le remplace pas : il prend un nom libre', () => {
    act(() => { store().importTheme(':root { --frirss-theme-name: "Mon thème"; --accent: #777777; }'); });
    expect(accentOf('Mon thème')).toBe('#111111');
    expect(accentOf('Mon thème 2')).toBe('#777777');
    expect(field().value).toBe('Mon thème 2');
    fireEvent.click(save());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('un nom vide, ou fait d’espaces, ne s’enregistre pas', () => {
    const before = store().savedThemes;
    for (const value of ['', '   ']) {
      type(value);
      expect(save().disabled).toBe(true);
      fireEvent.click(save());
    }
    expect(store().savedThemes).toBe(before);
  });
});

/** Le fichier choisi dans « Importer ». */
/** Attend la lecture du fichier elle-même : un délai fixe ne suffisait pas sur une machine chargée. */
async function importFile(css: string) {
  const readAsText = FileReader.prototype.readAsText;
  const read = new Promise<void>((done) => {
    vi.spyOn(FileReader.prototype, 'readAsText').mockImplementationOnce(function (this: FileReader, file) {
      this.addEventListener('loadend', () => done());
      readAsText.call(this, file);
    });
  });
  const input = document.querySelector('input[type="file"][accept=".css,.json"]')!;
  await act(async () => {
    fireEvent.change(input, { target: { files: [new File([css], 'theme.css', { type: 'text/css' })] } });
    await read;
  });
  vi.mocked(FileReader.prototype.readAsText).mockRestore();
}
const undo = () => useUiStore.getState().toasts.find((x) => x.action)?.action;

// Un thème importé n'entrait pas dans la liste : le premier autre thème le
// faisait disparaître, et rien ne disait que l'import avait réussi.
describe('Préférences › Apparence › Thème — importer', () => {
  it('le thème entre dans la liste, un message le dit, et il survit à un autre thème', async () => {
    await importFile(':root { --frirss-theme-name: "Reçu"; --accent: #777777; }');
    expect(toasts()).toEqual(['preferences.themes.imported:Reçu']);
    // Un fichier sans nom reçoit un nom traduit, pas « Imported Theme ».
    store().importTheme(':root { --accent: #abcdef; }', 'Thème importé');
    expect(store().theme.name).toBe('Thème importé');
    act(() => store().loadSavedTheme(shipped.name));
    expect(accentOf('Reçu')).toBe('#777777');
    expect(JSON.parse(localStorage.getItem('frirss_savedThemes')!).map((x: { name: string }) => x.name)).toContain('Reçu');
  });

  it('le même fichier importé deux fois ne fait pas deux thèmes', async () => {
    const css = ':root { --frirss-theme-name: "Reçu"; --accent: #777777; }';
    await importFile(css); await importFile(css);
    expect(store().savedThemes.filter((x) => x.name.startsWith('Reçu'))).toHaveLength(1);
  });

  it('un fichier illisible : l’erreur, sans rien changer', async () => {
    const before = store().theme;
    await importFile('rien');
    expect(screen.getByText('preferences.themes.importError')).toBeTruthy();
    expect(store().theme).toBe(before);
    expect(toasts()).toEqual([]);
  });
});

// Charger un thème efface les couleurs et les tailles retouchées, sans un mot.
describe('Préférences › Apparence › Thème — charger par-dessus des retouches', () => {
  const preset = (name: string) => screen.getByRole('button', { name: name.replace('FriRSS ', '') });
  const NIGHT = 'FriRSS Night';

  it('un message propose d’annuler, et tout revient : couleurs, tailles, nom, bouton de remise à zéro', () => {
    act(() => { store().setColor('accent', '#222222'); store().setFontSize('reading-body', '19'); });
    fireEvent.click(preset(NIGHT));
    expect(store().theme.name).toBe(NIGHT);
    expect(toasts()).toEqual(['preferences.themes.changesReplaced']);
    act(() => { void undo()!.run(); });
    expect(store().theme).toMatchObject({ name: shipped.name, colors: { accent: '#222222' }, fontSizes: { 'reading-body': '19' } });
    expect(store().isColorModified('accent')).toBe(true);
    expect(JSON.parse(localStorage.getItem('frirss_theme')!).colors.accent).toBe('#222222');
  });

  it('« Suivre le système » : le thème visé revient aussi', () => {
    act(() => { store().setFollowSystem(true); store().setColor('accent', '#222222'); });
    const before = store().lightThemeName;
    fireEvent.click(preset(NIGHT));
    expect(store().lightThemeName).toBe(NIGHT);
    act(() => { void undo()!.run(); });
    expect(store().lightThemeName).toBe(before);
  });

  it('sans retouche, ou retouches enregistrées : rien à dire', () => {
    fireEvent.click(preset(NIGHT));
    act(() => store().setColor('accent', '#222222'));
    fireEvent.click(save());
    useUiStore.setState({ toasts: [] });
    fireEvent.click(preset(shipped.name));
    expect(toasts()).toEqual([]);
  });

  it('importer par-dessus des retouches se rattrape aussi, sans perdre le thème importé', async () => {
    act(() => store().setColor('accent', '#222222'));
    await importFile(':root { --frirss-theme-name: "Reçu"; --accent: #777777; }');
    act(() => { void undo()!.run(); });
    expect(store().theme.colors.accent).toBe('#222222');
    expect(accentOf('Reçu')).toBe('#777777');
  });

  it('le logo d’avant revient aussi', async () => {
    useUiStore.setState({ appLogo: 'data:image/png;base64,AAAA' });
    act(() => store().setColor('accent', '#222222'));
    await importFile(':root { --frirss-theme-name: "Avec logo"; --accent: #777777; --frirss-logo: url("data:image/png;base64,BBBB"); }');
    expect(useUiStore.getState().appLogo).toBe('data:image/png;base64,BBBB');
    act(() => { void undo()!.run(); });
    expect(useUiStore.getState().appLogo).toBe('data:image/png;base64,AAAA');
    useUiStore.setState({ appLogo: null });
  });

  it('après une déconnexion, « Annuler » ne remet pas le thème de l’ancien compte', () => {
    useAuthStore.setState({ backendToken: 'A' });
    act(() => store().setColor('accent', '#222222'));
    fireEvent.click(preset(NIGHT));
    const run = undo()!.run;
    useAuthStore.setState({ backendToken: 'B' });
    act(() => { void run(); });
    expect(store().theme.name).toBe(NIGHT);
    useAuthStore.setState({ backendToken: null });
  });
});
