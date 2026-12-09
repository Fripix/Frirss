import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Idée de la campagne 1.9.2 : « Mode Focus (pleine largeur) » promettait une
// largeur que la colonne de lecture limitée ne donne pas. Le mode masque la
// barre latérale et la liste : le libellé dit maintenant « article seul ».
const dir = path.resolve(__dirname, '../locales');
const locales = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
const OLD = /pleine largeur|full width|volle Breite|ancho completo|larghezza piena|volledige breedte|pełna szerokość|largura total|на всю ширину|全宽/;
const get = (o: unknown, p: string) => p.split('.').reduce<unknown>((x, k) => (x as Record<string, unknown>)?.[k], o);

describe('libellés du mode Focus', () => {
  it.each(locales)('%s : ne promettent plus la pleine largeur', (file) => {
    const d = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const key of ['readingPane.focusEnter', 'preferences.shortcuts.doubleClickFocus', 'preferences.toolbars.items.focus']) {
      const v = get(d, key);
      expect(typeof v, key).toBe('string');
      expect(v as string, key).not.toMatch(OLD);
    }
  });
});
