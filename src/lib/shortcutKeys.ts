/**
 * Touches que l'éditeur de raccourcis refuse : celles que le navigateur ou le
 * système utilise déjà (règle du propriétaire, 2026-10-20). Les flèches restent
 * permises — elles sont aussi des touches de défilement, mais ce choix est
 * tranché : elles sont les raccourcis par défaut et « elles sont pratiques ».
 * Les autres touches de défilement, non : l'éditeur acceptait Début, Fin,
 * PgPréc et PgSuiv (campagne 1.9.0).
 */
const RESERVED_KEYS = new Set([
  'Tab', ' ', 'Enter',
  'Home', 'End', 'PageUp', 'PageDown',
  // Modificateurs pressés seuls : ils n'existent que pour être combinés.
  'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS', 'Fn', 'CapsLock',
  // Recherche rapide de Firefox (texte, puis liens seulement).
  '/', "'",
  // Aide-mémoire des raccourcis, traité avant les raccourcis configurables.
  '?',
  // Accent en attente, saisie en cours, touche inconnue : un même nom pour plusieurs touches.
  'Dead', 'Compose', 'Process', 'Unidentified',
]);

const FUNCTION_KEY = /^F([1-9]|1[0-2])$/;

/**
 * La touche d'un événement clavier, telle qu'un raccourci la compare et que
 * l'éditeur l'enregistre. Pour une lettre, la casse suit la touche Maj et non
 * le verrouillage des majuscules : verrou allumé, le navigateur envoie « A »
 * pour un simple `a` — il aurait valu Maj+A (« Tout marquer comme lu »,
 * discussion #40) et fait taire tous les raccourcis en minuscule.
 */
export function shortcutKey(e: { key: string; shiftKey: boolean }): string {
  const key = e.key;
  const lower = key.toLowerCase();
  const upper = key.toUpperCase();
  // Une seule lettre qui a deux casses d'une lettre chacune (`ß` → « SS » n'en est pas).
  if (key.length !== 1 || lower === upper || lower.length !== 1 || upper.length !== 1) return key;
  return e.shiftKey ? upper : lower;
}

export type ShortcutRefusal = { reason: 'reserved' } | { reason: 'taken'; action: string };

/** Pourquoi `key` ne peut pas devenir le raccourci de `action`, ou `null` s'il le peut. */
export function shortcutRefusal(
  key: string,
  action: string,
  shortcuts: Record<string, string>,
): ShortcutRefusal | null {
  // `''` est « aucune touche » : un événement sans nom de touche ne l'attribue pas.
  if (!key || RESERVED_KEYS.has(key) || FUNCTION_KEY.test(key)) return { reason: 'reserved' };
  const owner = Object.keys(shortcuts).find((a) => a !== action && shortcuts[a] === key);
  return owner ? { reason: 'taken', action: owner } : null;
}
