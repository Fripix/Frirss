/** Ce que fait le balayage d'une ligne, sur téléphone et tablette. */
export const SWIPE_ACTIONS = ['read', 'readLater', 'star', 'none'] as const;
export type SwipeAction = (typeof SWIPE_ACTIONS)[number];

/** Une action par sens : vers la gauche, vers la droite. */
export interface SwipeActions { left: SwipeAction; right: SwipeAction }

export const DEFAULT_SWIPE_ACTIONS: SwipeActions = { left: 'read', right: 'readLater' };

/** Un côté absent ou inconnu (autre version) reprend le geste d'origine. */
export function normalizeSwipeActions(value: unknown): SwipeActions {
  const v = (value ?? {}) as Partial<SwipeActions>;
  const pick = (side: keyof SwipeActions) => (SWIPE_ACTIONS.includes(v[side] as SwipeAction) ? v[side]! : DEFAULT_SWIPE_ACTIONS[side]);
  return { left: pick('left'), right: pick('right') };
}
