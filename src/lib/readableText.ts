/**
 * Pick a text colour that stays readable on an arbitrary background.
 *
 * Several places wrote `color: '#fff'` over a colour the *user* chooses — a
 * label pill takes the label's own colour, and `text-white` sits on
 * `var(--danger)`. A yellow or pale label made its own name disappear.
 *
 * Method is the WCAG one: relative luminance of the background, then the
 * contrast ratio against each candidate ink, keeping whichever is higher.
 *
 * A colour that cannot be read as hex — a CSS variable, an empty string —
 * returns the light ink, which is exactly what those call sites did before.
 * Falling back to the previous behaviour means this can never make a case
 * worse than it already was.
 */

export const LIGHT_INK = '#ffffff';
/** Not pure black: matches the warm ink already used across the interface. */
export const DARK_INK = '#1c1c1a';

function parseHex(input: string | undefined | null): [number, number, number] | null {
  if (!input) return null;
  const hex = input.trim().replace(/^#/, '');
  if (!/^[0-9a-f]+$/i.test(hex)) return null;

  if (hex.length === 3) {
    return [
      parseInt(hex[0] + hex[0], 16),
      parseInt(hex[1] + hex[1], 16),
      parseInt(hex[2] + hex[2], 16),
    ];
  }
  // 8 digits = an alpha channel we deliberately ignore: the pill is painted on
  // an opaque surface, so blending it would need that surface's colour too.
  if (hex.length === 6 || hex.length === 8) {
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ];
  }
  return null;
}

function channelLuminance(value255: number): number {
  const s = value255 / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  return (
    0.2126 * channelLuminance(r) +
    0.7152 * channelLuminance(g) +
    0.0722 * channelLuminance(b)
  );
}

function ratioOfLuminance(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Rapport de contraste WCAG entre deux couleurs hexadécimales. */
export function contrastRatio(a: string, b: string): number {
  const ca = parseHex(a);
  const cb = parseHex(b);
  if (!ca || !cb) return 1;
  return ratioOfLuminance(relativeLuminance(ca), relativeLuminance(cb));
}

/** Seuil AA pour du texte de taille normale. */
const READABLE = 4.5;

function toHex([r, g, b]: [number, number, number]): string {
  const part = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

function mix(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Le gris des commandes éteintes d'une ligne (étoile, « plus tard », ✓…). */
const INACTIVE_ICON = '#d0d1da';
/** Seuil WCAG 1.4.11 pour une commande. */
const CONTROL_VISIBLE = 3;

/**
 * Un thème « à fort contraste » se reconnaît à son texte secondaire : écrit à
 * 7:1 ou plus sur le panneau (AAA), là où les autres thèmes restent vers 3-4:1.
 * Lu sur les couleurs plutôt que sur le nom : une copie renommée du thème, ou
 * un thème réglé à la main dans ce sens, en profite aussi.
 */
export function isHighContrast(panel: string, readTitle: string): boolean {
  if (!parseHex(panel) || !parseHex(readTitle)) return false;
  return contrastRatio(readTitle, panel) >= 7;
}

/**
 * La couleur des commandes éteintes d'une ligne sur `panel`.
 *
 * Le gris d'origine reste tel quel dans un thème ordinaire (le thème par défaut
 * garde ses contrastes, décision du 2026-11-05). Dans un thème à fort
 * contraste, il fait 1,5:1 sur blanc : on le rapproche du texte secondaire par
 * petits pas, jusqu'au premier qui atteint 3:1.
 */
export function inactiveIconOn(panel: string, readTitle: string): string {
  if (!isHighContrast(panel, readTitle)) return INACTIVE_ICON;
  const from = parseHex(INACTIVE_ICON)!;
  const to = parseHex(readTitle)!;
  for (let step = 1; step <= 20; step++) {
    const candidate = toHex(mix(from, to, step / 20));
    if (contrastRatio(candidate, panel) >= CONTROL_VISIBLE) return candidate;
  }
  return readTitle;
}

/**
 * La même couleur, éclaircie ou assombrie juste assez pour être lisible sur
 * `background`.
 *
 * Le cas qui l'a rendue nécessaire : dans un thème CLAIR, l'accent est
 * assombri pour tenir sur le panneau blanc — et devient alors illisible sur la
 * barre latérale, qui est sombre. Le compteur de non-lus, qui prend l'accent,
 * disparaissait donc dans tous les thèmes clairs sauf celui par défaut, dont
 * l'accent est clair.
 *
 * On mélange vers le blanc ou vers le noir **par petits pas**, et on s'arrête
 * au premier qui passe : la teinte reste reconnaissable au lieu de s'effondrer
 * sur du blanc ou du noir. Une couleur illisible retournée telle quelle (CSS
 * variable, valeur invalide) est rendue inchangée.
 */
export function readableOn(background: string, color: string): string {
  const bg = parseHex(background);
  const fg = parseHex(color);
  if (!bg || !fg) return color;

  const bgLum = relativeLuminance(bg);
  if (ratioOfLuminance(relativeLuminance(fg), bgLum) >= READABLE) return color;

  // On s'éloigne du fond : vers le blanc s'il est sombre, vers le noir sinon.
  const target: [number, number, number] = bgLum < 0.5 ? [255, 255, 255] : [0, 0, 0];
  for (let step = 1; step <= 20; step++) {
    const candidate = mix(fg, target, step / 20);
    if (ratioOfLuminance(relativeLuminance(candidate), bgLum) >= READABLE) {
      return toHex(candidate);
    }
  }
  return toHex(target);
}

/**
 * L'encre d'une pastille de la barre latérale, dans un thème à fort contraste.
 *
 * `readableOn` compte sur le fond nu ; la pastille, elle, s'écrit sur un voile
 * de sa propre couleur (`veil`), posé sur le voile clair de la ligne choisie
 * ou survolée. Il en manquait un peu : 4,3:1, et 3,3:1 sur la ligne choisie.
 * L'encre est éclaircie jusqu'à passer dans ce pire cas.
 */
export function badgeInkOn(sidebar: string, color: string, veil: number): string {
  const bg = parseHex(sidebar);
  const fg = parseHex(color);
  if (!bg || !fg) return color;
  const target: [number, number, number] = relativeLuminance(bg) < 0.5 ? [255, 255, 255] : [0, 0, 0];
  // Le voile de la ligne choisie (`.tint`, 12 % du texte actif).
  const row = mix(bg, target, 0.12);
  for (let step = 0; step <= 20; step++) {
    const ink = mix(fg, target, step / 20);
    if (ratioOfLuminance(relativeLuminance(ink), relativeLuminance(mix(row, ink, veil))) >= READABLE) return toHex(ink);
  }
  return toHex(target);
}

/**
 * L'encre d'une pastille du PANNEAU, dans un thème à fort contraste : `color`
 * écrite sur un voile d'elle-même (`veil`) posé sur `under`. Assombrie (ou
 * éclaircie) par petits pas, jusqu'à passer sur toutes les surfaces données. Si
 * aucune n'y arrive (en-tête clair, survol moyen), celle dont le pire contraste
 * est le meilleur.
 */
export function veiledInkOn(color: string, surfaces: Array<{ under: string; veil: number }>): string {
  const fg = parseHex(color);
  const grounds = surfaces.map(({ under, veil }) => {
    const bg = parseHex(under);
    return bg && fg ? relativeLuminance(mix(bg, fg, veil)) : null;
  });
  if (!fg || !grounds.length || grounds.includes(null)) return color;
  const lums = grounds as number[];
  const worst = (ink: [number, number, number]) => Math.min(...lums.map((l) => ratioOfLuminance(relativeLuminance(ink), l)));
  let best = fg;
  for (const target of [[0, 0, 0], [255, 255, 255]] as Array<[number, number, number]>) {
    for (let step = 0; step <= 20; step++) {
      const ink = mix(fg, target, step / 20);
      if (worst(ink) >= READABLE) return toHex(ink);
      if (worst(ink) > worst(best)) best = ink;
    }
  }
  return toHex(best);
}

export function readableTextOn(background: string | undefined | null): string {
  const rgb = parseHex(background);
  if (!rgb) return LIGHT_INK;

  const bg = relativeLuminance(rgb);
  const onLight = ratioOfLuminance(bg, relativeLuminance(parseHex(LIGHT_INK)!));
  const onDark = ratioOfLuminance(bg, relativeLuminance(parseHex(DARK_INK)!));

  return onLight >= onDark ? LIGHT_INK : DARK_INK;
}
