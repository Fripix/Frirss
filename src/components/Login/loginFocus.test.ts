// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { contrastRatio, readableOn } from '../../lib/readableText';
import { SHIPPED_THEMES } from '../../stores/themeStore';

/*
 * Un champ actif de l'écran de connexion, et des formulaires de serveur des
 * Préférences, portait le cadre bleu de Tailwind. Il prend l'anneau du reste de
 * l'application ; à la connexion, avec l'accent éclairci pour un fond sombre.
 */
const ROOT = path.resolve(__dirname, '../..');
const tsx = fs.readFileSync(path.join(ROOT, 'components/Login/Login.tsx'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'styles/index.css'), 'utf8');

const sources = (fs.readdirSync(ROOT, { recursive: true }) as string[])
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
  .map((f) => ({ f, text: fs.readFileSync(path.join(ROOT, f), 'utf8') }));

describe('champ actif — un seul anneau dans toute l’application', () => {
  it('aucun composant ne dessine son propre cadre de focus, ni ne masque l’anneau commun', () => {
    expect(sources.length).toBeGreaterThan(200);
    expect(sources.filter(({ text }) => /focus(-visible|-within)?:(ring|outline|shadow)/.test(text)).map(({ f }) => f)).toEqual([]);
  });

  it('un cadre `ring-2` dit toujours sa couleur : sans elle, Tailwind le peint en bleu', () => {
    const bare = sources.filter(({ text }) => (text.match(/\bring-[1248]\b/g)?.length ?? 0) > (text.match(/--tw-ring-color|ring-\[var\(--accent\)\]/g)?.length ?? 0));
    expect(bare.map(({ f }) => f)).toEqual([]);
  });
});

describe('écran de connexion — champ actif', () => {
  it('l’écran porte la classe qui règle la couleur de l’anneau', () => {
    expect(tsx).toMatch(/className="login-screen /);
  });

  it('champs, boutons, liens et dépliants : la couleur de la surface sombre', () => {
    const rule = css.match(/((?:\.login-screen [a-z]+:focus-visible,?\s*)+)\{([^}]*)\}/);
    for (const tag of ['a', 'button', 'input', 'summary']) expect(rule?.[1]).toContain(`.login-screen ${tag}:focus-visible`);
    expect(rule?.[2]).toMatch(/outline-color:\s*var\(--sidebar-badge-text\)/);
  });

  it('l’anneau se voit sur la carte dans tous les thèmes livrés (3:1)', () => {
    for (const { name, colors } of SHIPPED_THEMES) {
      expect(contrastRatio(readableOn(colors['sidebar-bg'], colors.accent), '#141417'), name).toBeGreaterThanOrEqual(3);
    }
  });
});
