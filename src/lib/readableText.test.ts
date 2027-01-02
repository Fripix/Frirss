import { describe, it, expect } from 'vitest';
import { readableTextOn, readableOn, contrastRatio, inactiveIconOn, isHighContrast, badgeInkOn, veiledInkOn, DARK_INK, LIGHT_INK } from './readableText';

describe('readableTextOn', () => {
  it('puts dark text on the star yellow', () => {
    // #f5c542 is a shipped theme colour, and the label pill wrote #fff on it.
    expect(readableTextOn('#f5c542')).toBe(DARK_INK);
  });

  it('puts light text on the read-later violet', () => {
    expect(readableTextOn('#8b5cf6')).toBe(LIGHT_INK);
  });

  it('puts dark text on the mint accent', () => {
    // White on #4cd4a1 is roughly 1.9:1 — the case that made this necessary.
    expect(readableTextOn('#4cd4a1')).toBe(DARK_INK);
  });

  it('puts light text on black and dark text on white', () => {
    expect(readableTextOn('#000000')).toBe(LIGHT_INK);
    expect(readableTextOn('#ffffff')).toBe(DARK_INK);
  });

  it('accepts three-digit hex', () => {
    expect(readableTextOn('#fff')).toBe(DARK_INK);
    expect(readableTextOn('#000')).toBe(LIGHT_INK);
  });

  it('accepts hex without the leading hash, in any case', () => {
    expect(readableTextOn('F5C542')).toBe(DARK_INK);
  });

  it('ignores a trailing alpha channel', () => {
    expect(readableTextOn('#ffffff80')).toBe(DARK_INK);
  });

  it('falls back to light text when the colour cannot be read', () => {
    // Label colours can be a CSS variable rather than a hex value; keeping the
    // previous behaviour (#fff) there means this can never make things worse.
    expect(readableTextOn('var(--accent)')).toBe(LIGHT_INK);
    expect(readableTextOn('')).toBe(LIGHT_INK);
    expect(readableTextOn(undefined)).toBe(LIGHT_INK);
    expect(readableTextOn('#12345')).toBe(LIGHT_INK);
  });
});

describe('contrastRatio', () => {
  it('is 21 for black on white and 1 for a colour on itself', () => {
    expect(Math.round(contrastRatio('#000000', '#ffffff'))).toBe(21);
    expect(contrastRatio('#4cd4a1', '#4cd4a1')).toBeCloseTo(1, 5);
  });
});

describe('readableOn', () => {
  it('leaves a colour that already reads well alone', () => {
    // Le menthe par défaut sur la barre latérale sombre : rien à corriger.
    expect(readableOn('#201f1b', '#4cd4a1')).toBe('#4cd4a1');
  });

  it('lightens a dark colour placed on a dark background', () => {
    // Le cas qui a cassé le badge de non-lus : dans un thème CLAIR, l'accent
    // est assombri pour tenir sur le panneau blanc — et devient illisible sur
    // la barre latérale, qui est sombre.
    const out = readableOn('#16233d', '#2a5db0');
    expect(out).not.toBe('#2a5db0');
    expect(contrastRatio(out, '#16233d')).toBeGreaterThanOrEqual(4.5);
  });

  it('darkens a light colour placed on a light background', () => {
    const out = readableOn('#ffffff', '#4cd4a1');
    expect(contrastRatio(out, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the hue recognisable rather than collapsing to black or white', () => {
    const out = readableOn('#16233d', '#2a5db0');
    expect(out).not.toBe('#ffffff');
    expect(out).not.toBe('#000000');
  });

  it('returns the colour untouched when it cannot be parsed', () => {
    expect(readableOn('#16233d', 'var(--accent)')).toBe('var(--accent)');
    expect(readableOn('nope', '#2a5db0')).toBe('#2a5db0');
  });
});

/*
 * Étoile, « plus tard », « ouvrir à la source » et ✓ éteints partagent un gris
 * fixe (#d0d1da), pensé pour le thème par défaut. Dans « Contraste élevé », ce
 * gris sur blanc fait 1,5:1 : les commandes d'une ligne y disparaissaient.
 */
describe('inactiveIconOn', () => {
  it('garde le gris d’origine dans un thème ordinaire', () => {
    expect(inactiveIconOn('#ffffff', '#8b8d9a')).toBe('#d0d1da'); // par défaut
    expect(inactiveIconOn('#201f1b', '#86847b')).toBe('#d0d1da'); // Nuit
  });

  it('atteint 3:1 sur le panneau dans un thème à fort contraste', () => {
    const icon = inactiveIconOn('#ffffff', '#3d3d3d');
    expect(icon).not.toBe('#d0d1da');
    expect(contrastRatio(icon, '#ffffff')).toBeGreaterThanOrEqual(3);
  });

  it('reconnaît un thème à fort contraste à son texte secondaire', () => {
    expect(isHighContrast('#ffffff', '#3d3d3d')).toBe(true);
    expect(isHighContrast('#ffffff', '#8b8d9a')).toBe(false);
    expect(isHighContrast('nope', '#3d3d3d')).toBe(false);
  });
});

/* Une pastille s'écrit sur un voile de sa couleur, lui-même sur le voile de la
 * ligne choisie : comptée sur le fond nu, son encre y tombait à 3,3:1. */
describe('badgeInkOn', () => {
  it('passe 4,5:1 sur la ligne choisie, voile compris', () => {
    for (const [color, veil] of [['#067a52', 0.12], ['#8a6100', 0.15], ['#5b21b6', 0.15]] as const) {
      const ink = badgeInkOn('#000000', color, veil);
      const n = (i: number) => parseInt(ink.slice(i, i + 2), 16);
      // 12 % de blanc sur noir, puis le voile de l'encre.
      const over = [1, 3, 5].map((i) => Math.round(31 * (1 - veil) + n(i) * veil).toString(16).padStart(2, '0')).join('');
      expect(contrastRatio(ink, `#${over}`), color).toBeGreaterThanOrEqual(4.45);
    }
  });

  it('rend telle quelle une couleur qu’il ne sait pas lire', () => {
    expect(badgeInkOn('#000000', 'var(--accent)', 0.12)).toBe('var(--accent)');
  });
});

describe('veiledInkOn', () => {
  const surfaces = [{ under: '#f0f0f0', veil: 0.18 }, { under: '#dff0e8', veil: 0.12 }];

  it('fonce d’un rien une couleur trop claire pour son propre voile, sans changer de teinte', () => {
    const ink = veiledInkOn('#067a52', surfaces);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(ink.slice(i, i + 2), 16));
    expect(g).toBeGreaterThan(b);
    expect(b).toBeGreaterThan(r);
    expect(g).toBeGreaterThan(0x7a * 0.8);
  });

  it('laisse telle quelle une couleur déjà lisible, ou qu’il ne sait pas lire', () => {
    expect(veiledInkOn('#003d28', surfaces)).toBe('#003d28');
    expect(veiledInkOn('var(--accent)', surfaces)).toBe('var(--accent)');
    expect(veiledInkOn('#067a52', [{ under: 'nope', veil: 0.12 }])).toBe('#067a52');
  });

  it('des surfaces claire et moyenne qu’aucune encre ne sert toutes : la moins mauvaise, jamais du blanc sur du clair', () => {
    const mixed = [{ under: '#f0f0f0', veil: 0.18 }, { under: '#767676', veil: 0.12 }];
    for (const color of ['#067a52', '#4f6f62', '#1f6f50']) expect(contrastRatio(veiledInkOn(color, mixed), '#f0f0f0')).toBeGreaterThan(4.5);
  });

  it('éclaircit sur un panneau sombre', () => {
    const ink = veiledInkOn('#067a52', [{ under: '#101010', veil: 0.12 }]);
    expect(contrastRatio(ink, '#101010')).toBeGreaterThan(4.5);
  });
});
