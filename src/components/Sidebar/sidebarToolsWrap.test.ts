import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/*
 * iPad, disposition bureau, barre latérale à 220 px : les deux boutons de
 * disposition n'existent qu'au doigt et poussaient le « + » (ajouter un flux)
 * sous la liste d'articles. À la souris, la barre réduite à 160 px faisait de même. jsdom ne met rien en page : on vérifie la règle ;
 * la mesure se fait dans un navigateur, à 160, 220 et 350 px.
 */
const css = fs.readFileSync(path.resolve(__dirname, '../../styles/index.css'), 'utf8');
const tsx = fs.readFileSync(path.resolve(__dirname, 'Sidebar.tsx'), 'utf8');
const touch = css.match(/@media \(pointer: coarse\) and \(min-width: 768px\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
/** Hors de toute `@media` : sélecteurs en début de ligne. */
const wide = css.match(/\n\.sidebar-tools \{[\s\S]*?\n(?=@media)/)?.[0] ?? '';
const rule = (sel: string, from: string) => from.match(new RegExp(`\\${sel}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

describe('rangée d’icônes de la barre latérale — le « + » reste atteignable', () => {
  it('les icônes passent à la ligne entre elles, à la souris comme au doigt', () => {
    const r = rule('.sidebar-tools__group', wide);
    expect(r).toMatch(/flex-wrap:\s*wrap/);
    expect(r).toMatch(/min-width:\s*0/);
  });

  it('à la souris, le groupe laisse au « + » sa place (2rem), et le « + » reste à droite', () => {
    expect(rule('.sidebar-tools__group', wide)).toMatch(/max-width:\s*calc\(100% - 2rem\)/);
    expect(wide).toMatch(/\.sidebar-tools__spacer \+ button \{ margin-left: auto; \}/);
    // Il suit l'espaceur dans le balisage : c'est ce que le sélecteur attend.
    expect(tsx).toMatch(/sidebar-tools__spacer" \/>\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<button\s+onClick=\{\(\) => setAddFeedOpen\(true\)\}/);
  });

  it('à toute largeur de fenêtre : la disposition bureau se force aussi sous 768 px', () => {
    expect(wide).toMatch(/\n\.sidebar-tools__group \{/);
    expect(css).not.toMatch(/\.sidebar-tools__group \{ display: contents; \}/);
  });

  it('au doigt, le groupe prend toute la largeur que le « + » lui laisse', () => {
    const r = rule('.sidebar-tools__group', touch);
    expect(r).toMatch(/flex:\s*1 1 0/);
    expect(r).toMatch(/max-width:\s*none/);
    // Même poids : la règle du doigt doit venir après.
    expect(css.indexOf(touch)).toBeGreaterThan(css.indexOf(wide));
  });

  it('au doigt, sept colonnes égales tiennent dans la barre par défaut (220 px)', () => {
    const cols = rule('.sidebar-tools__group', touch).match(/repeat\(auto-fit, minmax\(max\((\d+)px, [\d.]+rem\), 1fr\)\)/);
    const pad = Number(rule('.sidebar-tools', touch).match(/padding:\s*\d+px (\d+)px/)?.[1]);
    const add = Number(rule('.sidebar-tools button', touch).match(/min-width:\s*(\d+)px/)?.[1]);
    expect(rule('.sidebar-tools', touch)).toMatch(/column-gap:\s*0/);
    expect(rule('.sidebar-tools__group', touch)).toMatch(/gap:\s*0/);
    // Sous 24 px, une icône n'est plus une cible (WCAG 2.5.8).
    expect(Number(cols?.[1])).toBeGreaterThanOrEqual(24);
    expect(7 * Number(cols?.[1]) + add + 2 * pad).toBeLessThanOrEqual(220);
  });

  it('au doigt, « A A » reste d’un bloc quand la rangée se replie', () => {
    expect(rule('.sidebar-tools__group > div', touch)).toMatch(/grid-column:\s*span 2/);
  });

  it('« Ajouter un flux » est hors du groupe qui passe à la ligne', () => {
    const group = tsx.indexOf('className="sidebar-tools__group"');
    const spacer = tsx.indexOf('sidebar-tools__spacer');
    expect(group).toBeGreaterThan(0);
    expect(spacer).toBeGreaterThan(group);
    expect(tsx.indexOf("title={t('sidebar.addFeed')}")).toBeGreaterThan(spacer);
  });

  it('au doigt, le mot « Organisation » prend sa propre ligne au lieu de pousser le « + »', () => {
    expect(rule('.sidebar-tools__mode', touch)).toMatch(/flex-basis:\s*100%/);
  });
});
