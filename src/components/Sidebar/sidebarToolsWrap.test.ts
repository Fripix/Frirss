import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/*
 * iPad, disposition bureau, barre latérale à 220 px : les deux boutons de
 * disposition n'existent qu'au doigt et poussaient le « + » (ajouter un flux)
 * sous la liste d'articles. jsdom ne met rien en page : on vérifie la règle ;
 * la mesure se fait dans un navigateur, à 160, 220 et 350 px.
 */
const css = fs.readFileSync(path.resolve(__dirname, '../../styles/index.css'), 'utf8');
const tsx = fs.readFileSync(path.resolve(__dirname, 'Sidebar.tsx'), 'utf8');
const touch = css.match(/@media \(pointer: coarse\) and \(min-width: 768px\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
const rule = (sel: string, from: string) => from.match(new RegExp(`\\${sel}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

describe('rangée d’icônes de la barre latérale — le « + » reste atteignable', () => {
  it('au doigt, les icônes passent à la ligne entre elles', () => {
    const r = rule('.sidebar-tools__group', touch);
    expect(r).toMatch(/flex-wrap:\s*wrap/);
    expect(r).toMatch(/flex:\s*1 1 0/);
    expect(r).toMatch(/min-width:\s*0/);
  });

  it('à la souris, le groupe n’a pas de boîte : la rangée ne change pas', () => {
    const base = css.slice(css.indexOf('.layout-toggle { display: none; }'), css.indexOf('@media (pointer: coarse) and (min-width: 768px)'));
    expect(rule('.sidebar-tools__group', base)).toMatch(/display:\s*contents/);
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
