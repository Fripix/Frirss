import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/*
 * Bandeau de relève : `white-space: nowrap`, centré, sans largeur maximale.
 * À 320 px, « 12 nouveaux articles · FreshRSS n'a pas répondu à temps… »
 * mesurait de 687 à 799 px selon la langue : rogné des deux côtés, la croix
 * hors de l'écran. Et du blanc en dur sur l'accent (1,9:1).
 */
const css = fs.readFileSync(path.resolve(__dirname, '../styles/index.css'), 'utf8');
const rule = (sel: string) => css.match(new RegExp(`\\n${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

describe('bandeau de relève — tient dans l’écran et se lit', () => {
  it('passe à la ligne et ne dépasse pas la largeur de l’écran', () => {
    const r = rule('.refresh-banner');
    expect(r).not.toMatch(/white-space:\s*nowrap/);
    expect(r).toMatch(/max-width:\s*calc\(100vw - 32px - var\(--edge-l\) - var\(--edge-r\)\)/);
  });

  // À 320 px, « Activer » gardait sa largeur et poussait la croix hors de l'écran
  // dans six langues : ni la phrase ni les boutons ne pouvaient céder.
  it('avec ses boutons, la rangée passe à la ligne et rien n’y est rigide', () => {
    expect(rule('.refresh-banner--hint')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.refresh-banner__action')).not.toMatch(/flex-shrink:\s*0/);
  });

  // Un délai CSS ne repart pas quand le résultat change, et il ne se retient
  // qu'en le neutralisant classe par classe (`--held` oublié sous mouvement réduit).
  it('l’effacement ne dépend que de sa classe, mouvement réduit compris', () => {
    expect(css).not.toMatch(/refresh-banner-out[^;}]*\d\.\d+s\s+forwards/);
    expect(rule('.refresh-banner--leaving')).toMatch(/refresh-banner-out/);
    expect(css).not.toMatch(/refresh-banner--(running|held)/);
  });

  it('écrit avec l’encre calculée pour l’accent, pas du blanc', () => {
    expect(rule('.refresh-banner')).toMatch(/color:\s*var\(--on-accent/);
    expect(rule('.refresh-banner__action')).toMatch(/color:\s*var\(--on-accent/);
  });
});

/*
 * Le bandeau entrait en 420 ms avec un rebond, un agrandissement depuis 90 % et
 * un anneau qui s'étendait pendant 700 ms, puis s'effaçait en 450 ms — plus
 * lentement qu'il n'entrait. Trois effets pour un message, dans un outil
 * qu'on ouvre toute la journée : un glissement court et un fondu suffisent.
 */
describe('bandeau de relève — mouvement sobre', () => {
  const keyframes = (name: string) => css.match(new RegExp(`@keyframes ${name}\\s*\\{([\\s\\S]*?\\})\\s*\\}`))?.[1] ?? '';
  const seconds = (anim: string, name: string) => Number(anim.match(new RegExp(`${name}\\s+([\\d.]+)s`))?.[1]);

  it('entre sans rebond ni changement de taille, en un quart de seconde au plus', () => {
    const anim = rule('.refresh-banner').match(/animation:([^;]*);/)?.[1] ?? '';
    expect(keyframes('refresh-banner-in')).not.toMatch(/scale\(/);
    expect(seconds(anim, 'refresh-banner-in')).toBeLessThanOrEqual(0.25);
    // Un point de contrôle au-delà de 1 fait dépasser l'arrivée (le rebond).
    const curve = anim.match(/cubic-bezier\(([^)]*)\)/)?.[1].split(',').map(Number) ?? [];
    expect(Math.max(0, ...curve)).toBeLessThanOrEqual(1);
  });

  it('n’a plus d’anneau', () => {
    expect(css).not.toMatch(/refresh-banner-flare/);
    expect(css).not.toMatch(/\.refresh-banner::after/);
  });

  it('s’efface plus vite qu’il n’entre, au rythme que le chronomètre attend', () => {
    const leaving = rule('.refresh-banner--leaving');
    const out = seconds(leaving, 'refresh-banner-out');
    expect(out).toBeLessThanOrEqual(seconds(leaving, 'refresh-banner-in'));
    const tsx = fs.readFileSync(path.resolve(__dirname, 'RefreshBanner.tsx'), 'utf8');
    expect(Number(tsx.match(/const FADE_MS = (\d+);/)?.[1])).toBe(Math.round(out * 1000));
  });

  it('mouvement réduit : un fondu seul, à l’entrée comme à la sortie', () => {
    const reduced = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');
    const anims = [...reduced.matchAll(/\.refresh-banner(?:--leaving)?\s*\{\s*animation:([^;]*);/g)].map((m) => m[1]);
    expect(anims.length).toBe(2);
    for (const a of anims) expect(a).not.toMatch(/refresh-banner-(in|out)\b(?!-fade)/);
    expect(keyframes('refresh-banner-in-fade')).not.toMatch(/transform/);
    expect(keyframes('refresh-banner-out-fade')).not.toMatch(/transform/);
  });
});
