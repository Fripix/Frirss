import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/*
 * La disposition « ordinateur » se calait sur `100vh`, qui compte la barre du
 * navigateur comme repliée : sur une tablette Android à l'horizontale ou un
 * grand iPad dans Safari, le bas de l'app (Préférences, Déconnexion, dernière
 * ligne de l'article) restait hors de l'écran, sans défilement possible.
 */
const SRC = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(__dirname, 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const app = fs.readFileSync(path.join(SRC, 'App.tsx'), 'utf8');
const block = (head: string) => [...css.matchAll(new RegExp(`${head}\\s*\\{([\\s\\S]*?)\\n\\}`, 'g'))].map((m) => m[1]).join('\n');
const sources = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  if (e.isDirectory()) return sources(p);
  return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
});

describe('hauteur de la coque', () => {
  it('les trois dispositions (téléphone, tablette, ordinateur) ont la même coque', () => {
    expect(app.match(/className="app-shell /g)).toHaveLength(3);
  });

  it("aucun écran ne se cale sur la hauteur barre repliée (`h-screen`, `min-h-screen`, `h-[100vh]`)", () => {
    const bad = sources(SRC).filter((f) => /\b(?:min-|max-)?h-(?:screen\b|\[100vh\])|[hH]eight:\s*['"]100vh/.test(fs.readFileSync(f, 'utf8')));
    expect(bad.map((f) => path.relative(SRC, f))).toEqual([]);
  });

  it('dans un navigateur : la hauteur visible, qui suit la barre de Safari et la fenêtre partagée', () => {
    expect(css).toMatch(/\n\.app-shell\s*\{\s*height:\s*var\(--app-height,\s*100dvh\)/);
  });

  // Chrome avant 108, Safari avant 15.4 : `100dvh` y est inconnu, et la valeur
  // d'une règle à `var()` invalide devient `auto` au lieu de la précédente.
  it('navigateur sans `dvh` : `100vh` pour la coque, la connexion, l’erreur et la page', () => {
    const old = block('@supports not \\(height: 100dvh\\)');
    expect(old).toMatch(/\.app-shell\s*\{\s*height:\s*var\(--app-height,\s*100vh\)/);
    expect(old).toMatch(/\.screen-min-height\s*\{\s*min-height:\s*var\(--app-height,\s*100vh\)/);
    expect(old).toMatch(/body\s*\{\s*min-height:\s*var\(--app-height,\s*100vh\)/);
  });

  // `dvh` y laisse une bande claire en bas ; et une tablette Android en « site
  // pour ordinateur » n'a pas de `--app-height`.
  it('app installée (iPad, tablette Android) : toujours `100vh`', () => {
    expect(block('@media \\(display-mode: standalone\\)')).toMatch(/\.app-shell\s*\{\s*height:\s*var\(--app-height,\s*100vh\)/);
  });

  it('Android : la hauteur mesurée passe avant toute unité de la feuille', () => {
    const heights = [...css.matchAll(/\.app-shell\s*\{\s*height:\s*([^;}]+)/g)].map((m) => m[1].trim());
    expect(heights.length).toBeGreaterThanOrEqual(3);
    for (const h of heights) expect(h).toMatch(/^var\(--app-height,/);
  });
});
