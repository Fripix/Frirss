import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const css = fs.readFileSync(path.resolve(__dirname, 'index.css'), 'utf8');
const rule = (sel: string) =>
  css.match(new RegExp(`(?:^|\\n|,\\s*)${sel.replace(/[.\\]/g, '\\$&')}\\s*(?:,[^{]*)?\\{([^}]*)\\}`))?.[1] ?? '';

/*
 * Un mot sans espace — mot composé allemand, adresse en guise de titre — ne se
 * coupait nulle part : à 320 px il passait sous les boutons de la ligne puis
 * était rogné au bord, et le titre du volet (24 px gras) sortait de l'écran
 * sans défilement possible. Le corps de l'article, lui, était déjà protégé.
 */
describe('un mot trop long se coupe au lieu de déborder', () => {
  it.each(['.article-title', '.article-title-target', '.toast__message'])('%s', (sel) => {
    expect(rule(sel)).toMatch(/overflow-wrap:\s*anywhere/);
  });
});

/*
 * Dans un article écrit de droite à gauche (arabe, persan), chaque bloc porte
 * `dir="auto"` — mais la barre de citation, le retrait des listes et
 * l'alignement des cellules étaient écrits « à gauche » : la barre restait du
 * mauvais côté et les puces sortaient dans la marge.
 */
describe('le corps de l’article suit le sens de lecture', () => {
  it('citation : barre et retrait du côté où la ligne commence', () => {
    const r = rule('.article-content blockquote');
    expect(r).toMatch(/border-inline-start:/);
    expect(r).toMatch(/padding-inline-start:/);
    expect(r).not.toMatch(/(border|padding)-left:/);
  });

  it('listes : retrait du côté où la ligne commence', () => {
    const r = rule('.article-content ul');
    expect(r).toMatch(/padding-inline-start:/);
    expect(r).not.toMatch(/padding-left:/);
  });

  it('cellules : alignées au début de la ligne', () => {
    expect(rule('.article-content th')).toMatch(/text-align:\s*start/);
  });
});

// Le rideau « mise à jour » couvre tout l'écran : il partait de 80 % de sa
// taille (`fadeSlideIn`) et laissait voir les bords pendant 200 ms.
describe('rideau de mise à jour', () => {
  it('apparaît par un fondu, sans changer de taille', () => {
    const r = rule('.update-overlay');
    expect(r).toMatch(/animation:\s*backdropFadeIn/);
    expect(r).not.toMatch(/fadeSlideIn/);
  });
});
