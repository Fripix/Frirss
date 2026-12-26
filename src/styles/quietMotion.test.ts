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

  // Animer `left` refait la mise en page à chaque image ; un `transform`
  // reste hors du fil principal. La barre de chargement tourne en boucle tant
  // que la liste charge, et l'interrupteur des réglages bouge sous le doigt.
  it('la barre de chargement glisse par transformation, pas par position', () => {
    const slide = css.match(/@keyframes top-progress-slide\s*\{([\s\S]*?\})\s*\}/)?.[1] ?? '';
    expect(slide).toMatch(/transform:\s*translateX/);
    expect(slide).not.toMatch(/\bleft:/);
  });

  it('le bouton d’un interrupteur glisse par transformation, pas par position', () => {
    const on = rules((s) => s.includes('.toggle-switch[aria-checked="true"] .toggle-switch-knob'));
    expect(on.length).toBeGreaterThan(0);
    for (const r of on) {
      expect(decls(r, 'left')).toEqual([]);
      expect(decls(r, 'transform').every((v) => /^translateX\(/.test(v))).toBe(true);
      expect(decls(r, 'transform').length).toBe(1);
    }
    const tsx = fs.readFileSync(path.resolve(__dirname, '../components/ToggleSwitch.tsx'), 'utf8');
    expect(tsx).not.toMatch(/transition-all/);
  });

  it('le « ⋯ » d’un flux apparaît sans grossir', () => {
    expect(css).not.toMatch(/fadeSlideIn/);
    // Sans animation, plus d'état de départ caché : il resterait invisible.
    for (const r of rules((s) => s === '.sidebar-feed-edit-btn')) expect(decls(r, 'opacity')).not.toContain('0');
  });
});

/*
 * Une ligne de liste qui garde l'état final de son entrée (`both`,
 * `forwards`) garde un `transform` après l'animation, et Chrome ne s'appuie
 * pas sur elle quand des articles arrivent au-dessus : au retour sur l'onglet,
 * la ligne qu'on lisait glissait. L'état final est le style normal : rien à
 * garder.
 */
describe('entrée des premières lignes de la liste', () => {
  const frames = css.match(/@keyframes rowSettle\s*\{([\s\S]*?\})\s*\}/)?.[1] ?? '';
  const entry = rules((s) => s === '.article-row[data-stagger]').flatMap((r) => decls(r, 'animation'));

  it('ne garde pas son état final une fois jouée', () => {
    const played = entry.filter((v) => v !== 'none');
    expect(played).toHaveLength(1);
    expect(played[0]).toMatch(/^rowSettle /);
    expect(played[0]).not.toMatch(/\b(both|forwards)\b/);
  });

  // Les retards de 25 ms par ligne : sans l'état de départ, la ligne
  // paraîtrait, disparaîtrait puis entrerait.
  it('tient l’état de départ pendant son retard', () => {
    expect(entry[0]).toMatch(/\bbackwards\b/);
    expect(frames).toMatch(/from\s*\{\s*opacity:\s*0;\s*transform:\s*translateY\(4px\)/);
  });

  // Sinon la fin de l'animation ferait un saut.
  it('finit exactement sur le style normal d’une ligne : ni opacité ni translation à elle', () => {
    expect(frames).toMatch(/to\s*\{\s*opacity:\s*1;\s*transform:\s*translateY\(0\)/);
    for (const r of rules((s) => /^\.article-row(\.article-row-active|\[data-unread\])?$/.test(s))) {
      expect(decls(r, 'opacity'), r.selector).toEqual([]);
      expect(decls(r, 'transform'), r.selector).toEqual([]);
    }
  });

  it('mouvement réduit : aucune entrée', () => {
    expect(entry).toContain('none');
  });
});
