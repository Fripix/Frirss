/** Marge conservée entre un menu flottant et le bord de la fenêtre. */
export const MENU_MARGIN = 8;

/**
 * Ce que l'encoche d'un téléphone couché prend de chaque côté (`--edge-l`,
 * `--edge-r`, `index.css`) : 0 partout ailleurs. Un menu flottant est placé en
 * pixels, il ne peut pas lire la feuille de style tout seul.
 */
export function edgeInsets(): { left: number; right: number } {
  if (typeof document === 'undefined') return { left: 0, right: 0 };
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => parseFloat(style.getPropertyValue(name)) || 0;
  return { left: read('--edge-l'), right: read('--edge-r') };
}

export interface ClampInput {
  /** Position souhaitée, en coordonnées de fenêtre. */
  x: number;
  y: number;
  /** Encombrement du menu. */
  w: number;
  h: number;
  /** Fenêtre visible. */
  vw: number;
  vh: number;
}

/**
 * Ramène un menu flottant à l'intérieur de la fenêtre.
 *
 * ⚠️ Le menu contextuel d'un flux portait le commentaire « keep menu in
 * viewport » au-dessus d'un `left: x, top: y` brut : l'intention était écrite,
 * jamais implémentée. Sur un iPhone, le tiroir de la barre latérale fait
 * `min(360, 85 %)` — 331 px sur 390 — et le menu s'ancre au bord droit de la
 * ligne : 331 + 236 de largeur minimale, il s'ouvrait presque entièrement hors
 * écran. Le geste paraissait donc sans effet, alors que le menu était bien là.
 *
 * Le débordement par la gauche ou par le haut l'emporte sur celui de droite ou
 * du bas : un menu plus large que la fenêtre doit montrer son coin supérieur
 * gauche, là où commencent ses libellés, plutôt que sa fin.
 */
export function clampToViewport({ x, y, w, h, vw, vh }: ClampInput): { left: number; top: number } {
  const edge = edgeInsets();
  return {
    left: Math.max(MENU_MARGIN + edge.left, Math.min(x, vw - w - MENU_MARGIN - edge.right)),
    top: Math.max(MENU_MARGIN, Math.min(y, vh - h - MENU_MARGIN)),
  };
}
