// @vitest-environment jsdom
//
// Un nom de thème avec des guillemets droits revenait coupé : « Mon "thème" à
// moi » devenait « Mon » une fois exporté puis importé.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SHIPPED_THEMES, useThemeStore } from './themeStore';

const s = () => useThemeStore.getState();
async function exported(): Promise<string> {
  let blob!: Blob;
  URL.createObjectURL = vi.fn((b: Blob) => { blob = b; return 'blob:x'; }) as never;
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  s().exportTheme();
  return new Promise((done) => { const r = new FileReader(); r.onload = () => done(String(r.result)); r.readAsText(blob); });
}

beforeEach(() => { localStorage.clear(); useThemeStore.setState({ savedThemes: [...SHIPPED_THEMES] }); s().loadSavedTheme('FriRSS Default'); });

describe('le nom d’un thème, exporté puis importé', () => {
  it.each(['Mon "thème" à moi', '"', 'Fin "', 'a\\b', 'fin\\', '\\"', 'Simple', 'Élodie ; 2 } /* x */', '« Nuit »'])('%s', async (name) => {
    s().setThemeName(name);
    s().setColor('accent', '#123456');
    const css = await exported();
    s().loadSavedTheme('FriRSS Default');
    expect(s().importTheme(css)).toBe(true);
    expect(s().theme.name).toBe(name);
    expect(s().theme.colors.accent).toBe('#123456');
  });

  it.each([
    ['"Mon thème"', 'Mon thème'], ['"C:\\themes"', 'C:\\themes'], ['"Mon "thème""', 'Mon '],
  ])('un fichier d’avant (%s) se lit comme avant', (written, name) => {
    s().importTheme(`:root {\n  --frirss-theme-name: ${written};\n  --accent: #123456;\n}`);
    expect(s().theme.name).toBe(name);
  });
});
