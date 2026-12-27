import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/*
 * Préférences : le libellé était 5 px plus haut que son interrupteur au doigt,
 * 3 px à la souris. jsdom ne met rien en page : on vérifie la règle ; la mesure
 * se fait dans un navigateur, sur tous les onglets (écart nul, et aucune ligne
 * qui change de hauteur).
 */
const css = fs.readFileSync(path.resolve(__dirname, '../../styles/index.css'), 'utf8');
const tsx = fs.readFileSync(path.resolve(__dirname, 'prefsUi.tsx'), 'utf8');
const SWITCH_ROW = '.prefs-row:has(> .prefs-row-control > .toggle-switch)';
const rule = (sel: string, from = css) => {
  const at = from.indexOf(`${sel} {`);
  return at < 0 ? '' : from.slice(from.indexOf('{', at) + 1, from.indexOf('}', at));
};
const decl = (r: string, name: string) => r.match(new RegExp(`(?:^|[;\\s])${name}:\\s*([^;]+);`))?.[1];

describe('ligne de réglage — l’interrupteur à la hauteur de la première ligne du libellé', () => {
  it('la commande occupe exactement une ligne du libellé, centrée dedans', () => {
    const r = rule(`${SWITCH_ROW} > .prefs-row-control`);
    expect(decl(r, 'height')).toBe('var(--prefs-label-line)');
    expect(decl(r, 'align-items')).toBe('center');
    expect(decl(r, 'margin-top')).toBe('0');
    expect(tsx).toMatch(/className="prefs-row-control /);
  });

  it('cette ligne est bien celle du libellé, sur ordinateur et au téléphone', () => {
    const line = Number(decl(rule('.prefs-label'), 'line-height'));
    const size = (sel: string) => parseFloat(decl(rule(sel), 'font-size')!);
    expect(decl(rule('.prefs-row'), '--prefs-label-line')).toBe(`calc(${size('.prefs-label')}px * ${line})`);
    expect(decl(rule("[data-layout=\"mobile\"] .prefs-row"), '--prefs-label-line')).toBe(`calc(${size('[data-layout="mobile"] .prefs-label')}px * ${line})`);
  });

  it('une ligne sans aide garde sa hauteur : 26 px utiles à la souris, 32 au doigt, le tout centré', () => {
    const base = rule(SWITCH_ROW);
    expect(decl(base, 'min-height')).toBe('26px');
    // La marge et le filet s'ajoutent, comme avant.
    expect(decl(base, 'box-sizing')).toBe('content-box');
    expect(decl(base, 'align-content')).toBe('center');
    const coarse = css.slice(css.indexOf(`${SWITCH_ROW} {`)).match(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(decl(rule(SWITCH_ROW, coarse), 'min-height')).toBe('32px');
  });
});
