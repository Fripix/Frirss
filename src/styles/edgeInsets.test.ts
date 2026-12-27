import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/*
 * iPhone couché : la page va d'un bord à l'autre de l'écran
 * (`viewport-fit=cover`), et l'îlot recouvrait les boutons de l'en-tête, les
 * vignettes et la fin des lignes. Chaque surface qui touche un bord ajoute
 * `--edge-l` / `--edge-r` à sa marge.
 *
 * jsdom ne met rien en page et n'a pas d'encoche : on vérifie ici que chaque
 * surface porte bien sa part, et que les deux bords intérieurs s'annulent. La
 * mesure réelle se fait dans un navigateur, encoche simulée.
 */
const src = (f: string) => fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8');
const css = src('styles/index.css');
const rule = (sel: string) => css.match(new RegExp(`(?:^|\\n)\\s*${sel.replace(/[.\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

describe('encoche d’un téléphone couché — les deux bords', () => {
  it('les bords valent l’encoche, et zéro là où il n’y en a pas', () => {
    expect(css).toMatch(/--edge-l:\s*env\(safe-area-inset-left, 0px\)/);
    expect(css).toMatch(/--edge-r:\s*env\(safe-area-inset-right, 0px\)/);
  });

  it('un volet à côté d’un autre ne dégage que son bord extérieur', () => {
    expect(rule('.edge-l-inner')).toMatch(/--edge-l:\s*0px/);
    expect(rule('.edge-r-inner')).toMatch(/--edge-r:\s*0px/);
    const app = src('App.tsx');
    // La liste (téléphone couché, bureau) et la barre latérale ; le volet de lecture.
    expect(app.match(/edge-r-inner/g)?.length).toBe(3);
    expect(app.match(/edge-l-inner/g)?.length).toBe(3);
    expect(src('components/MobileDrawer.tsx')).toMatch(/edge-r-inner/);
  });

  it.each([
    ['0', '', ''], ['2', '0\\.5rem', '0\\.5rem'], ['2\\\\.5', '0\\.625rem', '0\\.625rem'], ['3', '0\\.75rem', '0\\.75rem'],
    ['4', '1rem', '1rem'], ['5', '1\\.25rem', '1\\.25rem'], ['6', '1\\.5rem', '1\\.5rem'], ['8', '2rem', '2rem'],
  ])('.edge-px-%s garde la marge de Tailwind et y ajoute le bord', (n, l) => {
    const line = css.split('\n').find((x) => x.trim().startsWith(`.edge-px-${n.replace('\\\\', '\\')} {`)) ?? '';
    expect(line).toMatch(new RegExp(`padding-left: ${l ? `calc\\(${l} \\+ var\\(--edge-l\\)\\)` : 'var\\(--edge-l\\)'}`));
    expect(line).toMatch(new RegExp(`padding-right: ${l ? `calc\\(${l} \\+ var\\(--edge-r\\)\\)` : 'var\\(--edge-r\\)'}`));
  });

  it('en-tête de liste, bandeau et feuilles du bas s’écartent des deux bords', () => {
    const r = css.match(/\.article-list-header,\s*\.new-articles-banner,\s*\.bottom-sheet\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(r).toMatch(/padding-left:\s*var\(--edge-l\)/);
    expect(r).toMatch(/padding-right:\s*var\(--edge-r\)/);
  });

  it.each(['.offline-banner', '.article-grid'])('%s compte les deux bords', (sel) => {
    expect(rule(sel)).toMatch(/var\(--edge-r\).*var\(--edge-l\)/);
  });

  it('le rail du ☰ prend l’encoche une seule fois : ses lignes ne la recomptent pas', () => {
    const r = rule('.list-body--rail');
    expect(r).toMatch(/--edge-l:\s*0px/);
    expect(r).toMatch(/border-left:\s*env\(safe-area-inset-left, 0px\)/);
  });

  it('article, barre du bas et article voisin du balayage : même marge', () => {
    const pane = src('components/ReadingPane/ReadingPane.tsx');
    expect(pane).toMatch(/overflow-y-auto nice-scroll outline-none edge-px-0"/);
    expect(pane).toMatch(/reading-bottombar [^"]*edge-px-0"/);
    expect(pane).toMatch(/className = 'swipe-ghost edge-px-0'/);
  });

  it('lignes et séparateurs de date : marge et bord, dans les deux formes de ligne', () => {
    const list = src('components/ArticleList/ArticleList.tsx');
    expect(list.match(/article-row w-full[^`]* edge-px-4 /g)?.length).toBe(2);
    expect(list).toMatch(/date-separator edge-px-4 /);
    expect(list).not.toMatch(/(?:article-row w-full|date-separator)[^"`]* px-4 /);
  });

  it('la liste d’un téléphone couché garde sa largeur utile', () => {
    expect(src('App.tsx')).toMatch(/calc\(38% \+ var\(--edge-l\)\)/);
  });
});

/*
 * App installée : l'en-tête du tiroir collait son logo juste sous l'heure. La
 * barre d'état remplaçait la marge (`max`) au lieu de s'y ajouter.
 */
describe('tiroir — l’en-tête garde sa marge sous la barre d’état', () => {
  it.each(['.sidebar-mobile .sidebar-header', ':where\\(\\[data-layout="mobile"\\], \\[data-layout="tablet"\\]\\) .sidebar-header'])('%s : la marge s’ajoute', (sel) => {
    const r = css.match(new RegExp(`\\n${sel}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
    expect(r).toMatch(/padding-top:\s*calc\((?:1\.25rem|20px) \+ env\(safe-area-inset-top, 0px\)\)/);
  });
});
