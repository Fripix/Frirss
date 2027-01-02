import { entryIdUsec } from './entryId';
import { writeLocal } from './localStore';

/**
 * Ce qu'un « Annuler » de « Tout lu » doit encore rendre.
 *
 * La liste ne vivait qu'en mémoire : page rechargée, fermée ou réseau coupé en
 * route, les articles pas encore rendus restaient lus pour toujours, sans
 * bouton pour recommencer (700 rendus sur 10 050 au banc). Gardée dans
 * `localStorage`, écrit sur-le-champ : une base asynchrone perdrait l'écriture
 * d'une page qui se ferme. Seuls des numéros d'article y vont, rangés par
 * compte et par serveur ; un autre compte ne les envoie jamais.
 */
export interface UndoRest {
  key: string;
  /** Forme décimale de `stream/items/ids`. */
  ids: string[];
  /** Le flux ou la catégorie du « Tout lu », `''` pour l'accueil. */
  stream: string;
  at: number;
  /** Passes où le serveur a répondu une erreur sans rien rendre. */
  tries: number;
}

/** Au-delà, rendre ces articles surprendrait plus que de les laisser lus. */
export const UNDO_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PREFIX = 'frirss-undo:';

const isRest = (r: unknown): r is UndoRest => {
  const rest = r as Partial<UndoRest> | null;
  return !!rest && Array.isArray(rest.ids) && rest.ids.every((id) => typeof id === 'string')
    && typeof rest.key === 'string' && typeof rest.stream === 'string' && typeof rest.at === 'number' && typeof rest.tries === 'number';
};

function read(scope: string): string | null {
  try { return localStorage.getItem(PREFIX + scope); } catch { return null; }
}
function parse(raw: string | null): UndoRest[] {
  try {
    const stored: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(stored) ? stored.filter(isRest) : [];
  } catch {
    return [];
  }
}

export function createPendingUndo() {
  // Les objets rendus gardent leur identité d'un appel à l'autre : c'est elle
  // qui dit à une passe quel reste est le sien.
  const known = new Map<string, UndoRest[]>();
  /** Le stockage tel que cette page l'a laissé : différent, un autre onglet y a écrit. */
  const seen = new Map<string, string | null>();

  const save = (scope: string, rests: UndoRest[]) => {
    const kept = rests.filter((r) => r.ids.length);
    known.set(scope, kept);
    // Stockage plein ou interdit : la mémoire suffit à cette page.
    if (kept.length) writeLocal(PREFIX + scope, JSON.stringify(kept));
    else try { localStorage.removeItem(PREFIX + scope); } catch { /* idem */ }
    seen.set(scope, read(scope));
  };

  const list = (scope: string): UndoRest[] => {
    const raw = read(scope);
    if (!known.has(scope) || raw !== seen.get(scope)) {
      // Un autre onglet a rendu ou relu des articles : sa version l'emporte, sans
      // quoi celui-ci les remettait non lus.
      const mine = new Map((known.get(scope) ?? []).map((r) => [r.key, r]));
      const stored = parse(raw).map((r) => {
        const same = mine.get(r.key);
        mine.delete(r.key);
        return same ? Object.assign(same, r) : r;
      });
      for (const gone of mine.values()) gone.ids = [];
      known.set(scope, stored);
      seen.set(scope, raw);
    }
    const all = known.get(scope)!;
    const fresh = all.filter((r) => Date.now() - r.at <= UNDO_MAX_AGE_MS);
    if (fresh.length !== all.length) save(scope, fresh);
    return fresh;
  };

  return {
    list,
    add(scope: string, stream: string, ids: readonly string[], at = Date.now()): UndoRest {
      const rest: UndoRest = { key: `${Date.now()}-${Math.random()}`, ids: [...ids], stream, at, tries: 0 };
      save(scope, [...list(scope), rest]);
      return rest;
    },
    /** Rendus, ou relus depuis : ces articles ne sont plus à rendre. */
    withdraw(scope: string, ids: readonly string[], among?: ReadonlySet<string>): void {
      const rests = list(scope).filter((r) => !among || among.has(r.key));
      if (!rests.length) return;
      const gone = new Set(ids.map((id) => entryIdUsec(id) ?? id));
      let changed = false;
      for (const r of rests) {
        const left = r.ids.filter((id) => !gone.has(id));
        if (left.length !== r.ids.length) { r.ids = left; changed = true; }
      }
      if (changed) save(scope, list(scope));
    },
    /** Les « Annuler » demandés jusqu'ici : un marquage de masse ne couvre que ceux d'avant lui. */
    /** `before` : seulement les « Annuler » cliqués avant cet instant. */
    keys: (scope: string, before = Infinity): ReadonlySet<string> => new Set(list(scope).filter((r) => r.at < before).map((r) => r.key)),
    /** Un nouveau marquage les veut lus : dans les restes de ces flux, ceux qu'il couvre. */
    cover(scope: string, streams: readonly string[], covers: (id: string) => boolean, among: ReadonlySet<string>): void {
      const rests = list(scope).filter((r) => among.has(r.key) && streams.includes(r.stream));
      if (!rests.length) return;
      for (const r of rests) r.ids = r.ids.filter((id) => !covers(id));
      save(scope, list(scope));
    },
    drop(scope: string, rest: UndoRest): void {
      save(scope, list(scope).filter((r) => r !== rest));
    },
    /** Une passe refusée sans rien rendre. */
    failed(scope: string, rest: UndoRest): void {
      rest.tries++;
      save(scope, list(scope));
    },
    /** Pour les tests. */
    clear: () => { known.clear(); seen.clear(); },
  };
}

export const pendingUndo = createPendingUndo();
