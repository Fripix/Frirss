import type { QueuedAction } from './actionQueue';
import { writeLocal } from './localStore';
import { TIMEOUT_DEFAULT_MS } from './requestTimeouts';

/**
 * Les gestes partis dont personne n'a encore répondu, rangés au moment où la
 * page est cachée ou quittée.
 *
 * Sur un réseau muet, une demande met jusqu'à 75 s à échouer, et un geste
 * n'entrait en file qu'à cet échec : app fermée, rechargée ou tuée avant, il
 * était perdu sans un mot. `localStorage` s'écrit sur-le-champ ; une base
 * asynchrone perdrait l'écriture d'une page qui se ferme. Rien ne s'écrit tant
 * que la page est à l'écran, et la relance verse tout dans la file (`claim`).
 *
 * Un emplacement par page ouverte. Cachée mais vivante, elle envoie encore, et
 * peut revenir défaire le geste : un autre onglet ne le reprend qu'à sa mort. Un
 * verrou le dit, rendu par le navigateur. Sans verrous (http), elle l'écrit en
 * partant (`dead`) ; tuée sans pouvoir le faire, on attend que ses demandes
 * n'aient plus de réponse à recevoir, et l'emplacement est relu à ce moment-là.
 */
const PREFIX = 'frirss-flying:';
/** Une demande a échoué ou abouti d'ici là : la page, vivante, a retiré son geste. */
const ANSWERED_BY_MS = TIMEOUT_DEFAULT_MS + 5_000;

const isAction = (a: unknown): a is QueuedAction => {
  const action = a as Partial<QueuedAction> | null;
  return !!action && typeof action.key === 'string' && typeof action.articleId === 'string' && typeof action.scope === 'string'
    && typeof action.value === 'boolean' && typeof action.at === 'number'
    && ['read', 'star', 'readLater', 'label'].includes(action.type as string);
};
function read(key: string): { dead: boolean; actions: QueuedAction[] } {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? 'null') as { dead?: unknown; actions?: unknown } | null;
    return { dead: stored?.dead === true, actions: Array.isArray(stored?.actions) ? stored.actions.filter(isAction) : [] };
  } catch {
    return { dead: true, actions: [] };
  }
}
/** Combien attendre, sans verrou, avant de tenir la page de cet emplacement pour morte. */
function aliveFor(key: string): number {
  const { dead, actions } = read(key);
  if (dead || !actions.length) return 0;
  // Bornée : l'horloge de l'appareil a pu reculer depuis.
  return Math.min(ANSWERED_BY_MS, Math.max(0, Math.max(...actions.map((a) => a.at)) + ANSWERED_BY_MS - Date.now()));
}
function remove(key: string): void {
  try { localStorage.removeItem(key); } catch { /* stockage indisponible */ }
}

export function createFlyingGestures() {
  const own = PREFIX + Math.random().toString(36).slice(2);
  const lockManager = () => (typeof navigator !== 'undefined' ? navigator.locks : undefined);
  let written = false;
  let locked = false;

  const others = (): string[] => {
    try { return Object.keys(localStorage).filter((key) => key.startsWith(PREFIX) && key !== own); } catch { return []; }
  };
  /** Retiré une fois la file rangée : tuée entre les deux, l'app relit les deux, sans effet. */
  const take = async (key: string, adopt: (actions: QueuedAction[]) => Promise<void>) => {
    const { actions } = read(key);
    if (actions.length) await adopt(actions);
    remove(key);
  };

  return {
    /** Remplace ce que cette page avait rangé. `dying` : elle s'en va, son verrou retarderait la suivante. */
    keep(actions: QueuedAction[], dying: boolean): void {
      if (!actions.length) { if (written) remove(own); written = false; return; }
      if (!writeLocal(own, JSON.stringify({ dead: dying, actions }))) return; // plein ou refusé : comme avant, rien de gardé
      written = true;
      if (locked || dying) return;
      locked = true;
      lockManager()?.request(own, () => new Promise<void>(() => {})).catch(() => {});
    },
    /** `null` quand aucune page n'a rien laissé : le cas de presque toutes les ouvertures. */
    claim(adopt: (actions: QueuedAction[], late: boolean) => Promise<void>): Promise<void> | null {
      const keys = others();
      if (!keys.length) return null;
      const now = (key: string, late = false) => take(key, (actions) => adopt(actions, late));
      const unlocked = async (key: string, late = false): Promise<void> => {
        const wait = aliveFor(key);
        if (wait) setTimeout(() => void unlocked(key, true).catch(() => {}), wait);
        else await now(key, late);
      };
      return (async () => {
        const locks = lockManager();
        for (const key of keys) {
          if (!locks) { await unlocked(key); continue; }
          try {
            const free = await locks.request(key, { ifAvailable: true }, async (lock) => { if (lock) await now(key); return !!lock; });
            // Sa page vit encore : ce qu'elle n'aura pas fait revient ici quand elle mourra.
            if (!free) void locks.request(key, () => now(key, true)).catch(() => {});
          } catch { await unlocked(key); }
        }
      })();
    },
  };
}
