import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import postcss, { type AtRule, type Rule } from 'postcss';
import tailwindConfig from '../../tailwind.config.js';

/*
 * Sur un écran tactile, `:hover` reste appliqué après un toucher, jusqu'au
 * toucher suivant : la ligne dont on vient de toucher le ✓ gardait la teinte
 * du survol, presque celle de l'article ouvert ; la carte de grille restait
 * soulevée ; sur un iPad en paysage (disposition « ordinateur »), lignes et
 * flux restaient décalés de 2 à 4 px. Les exceptions par `data-layout` ne
 * couvraient que la largeur de l'écran, pas l'appareil.
 *
 * Règle : un survol ne s'écrit que sous `@media (hover: hover)`. Sans survol,
 * le retour au doigt vient de l'état pressé (`:active`).
 */
const css = fs.readFileSync(path.resolve(__dirname, 'index.css'), 'utf8');
const root = postcss.parse(css);

function medias(rule: Rule): string[] {
  const out: string[] = [];
  for (let p = rule.parent; p && p.type !== 'root'; p = p.parent) {
    if (p.type === 'atrule' && (p as AtRule).name === 'media') out.push((p as AtRule).params);
  }
  return out;
}

// Ce qui reste permis hors de `(hover: hover)` :
//  - les ascenseurs dessinés (`::-webkit-scrollbar`), sans objet au doigt ;
//  - une règle qui ANNULE un survol (disposition forcée, mouvement réduit).
function allowed(rule: Rule, selector: string): boolean {
  if (selector.includes('::-webkit-scrollbar')) return true;
  if (selector.includes('[data-layout=')) return true;
  return medias(rule).some((m) => /hover:\s*hover|prefers-reduced-motion/.test(m));
}

describe('survol réservé aux pointeurs qui survolent', () => {
  it('aucune règle `:hover` hors de `@media (hover: hover)`', () => {
    const stray: string[] = [];
    root.walkRules((rule) => {
      for (const selector of rule.selectors) {
        if (selector.includes(':hover') && !allowed(rule, selector)) {
          stray.push(`${rule.source?.start?.line}: ${selector}`);
        }
      }
    });
    expect(stray).toEqual([]);
  });

  it('les classes `hover:` de Tailwind suivent la même règle', () => {
    expect((tailwindConfig as { future?: { hoverOnlyWhenSupported?: boolean } }).future?.hoverOnlyWhenSupported).toBe(true);
  });

  // Sans survol, plus rien ne répondait sous le doigt : l'état pressé le remplace.
  it('lignes, cartes et boutons teintés répondent à l’appui', () => {
    for (const sel of [/\.hover-tint:active/, /\.hover-tint-strong:active/, /\.article-row[^{,]*:active/, /\.article-card:active/]) {
      expect(sel.test(css), String(sel)).toBe(true);
    }
  });
});
