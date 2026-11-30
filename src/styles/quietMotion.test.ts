import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import postcss, { type Rule } from 'postcss';

/*
 * Un outil qu'on ouvre toute la journée : ce qu'on fait cent fois par jour, ou
 * au clavier, ne s'anime pas — à cette fréquence, toute durée se lit comme un
 * retard. Ce qui reste animé a une raison écrite à côté de sa règle.
 */
const css = fs.readFileSync(path.resolve(__dirname, 'index.css'), 'utf8');
const root = postcss.parse(css);

function rules(match: (selector: string) => boolean): Rule[] {
  const out: Rule[] = [];
  root.walkRules((r) => { if (r.selectors.some(match)) out.push(r); });
  return out;
}
const decls = (r: Rule, prop: string) => r.nodes.flatMap((n) => (n.type === 'decl' && n.prop === prop ? [n.value] : []));

describe('mouvement sobre', () => {
  // Lignes d'articles, flux de la barre latérale, boutons de l'article : des
  // listes qu'on balaie au pointeur. Un survol y change la couleur, pas la place.
  it('aucun survol ne déplace une ligne, un flux ou un bouton d’action', () => {
    const moved = rules((s) => /\.(article-row|sidebar-feed-item|action-btn)(:not\([^)]*\))?:hover$/.test(s))
      .filter((r) => decls(r, 'transform').some((v) => v !== 'none'))
      .map((r) => r.selector);
    expect(moved).toEqual([]);
  });

  it('la ligne choisie l’est tout de suite : la sélection suit la touche', () => {
    const active = rules((s) => s === '.article-row-active');
    expect(active.some((r) => decls(r, 'transition-duration').includes('0s'))).toBe(true);
  });

  // Ouvertes au clavier (⌘K, ?) : elles sont là, sans fondu, glissement ni flou.
  it.each(['.palette', '.palette-backdrop', '.shortcut-help', '.shortcut-help-backdrop'])('%s s’ouvre sans animation', (sel) => {
    for (const r of rules((s) => s === sel)) {
      expect(decls(r, 'animation').filter((v) => v !== 'none')).toEqual([]);
      expect(decls(r, 'backdrop-filter')).toEqual([]);
    }
  });

  // Deux courbes pour toute l'interface, écrites une fois. Elles étaient
  // recopiées à la main douze fois, dont cinq dans le code des gestes.
  it('les deux courbes de mouvement ne s’écrivent qu’à un endroit', () => {
    expect(css.match(/cubic-bezier\(0\.16, 1, 0\.3, 1\)/g)?.length).toBe(1);
    expect(css.match(/cubic-bezier\(0\.32, 0\.72, 0, 1\)/g)?.length).toBe(1);
    expect(css).toMatch(/--ease-out:\s*cubic-bezier\(0\.16, 1, 0\.3, 1\)/);
    expect(css).toMatch(/--ease-drawer:\s*cubic-bezier\(0\.32, 0\.72, 0, 1\)/);
  });

  it('le « ⋯ » d’un flux apparaît sans grossir', () => {
    expect(css).not.toMatch(/fadeSlideIn/);
    // Sans animation, plus d'état de départ caché : il resterait invisible.
    for (const r of rules((s) => s === '.sidebar-feed-edit-btn')) expect(decls(r, 'opacity')).not.toContain('0');
  });
});
