import type { GReaderItem } from '../types';
import type { ArticleOrder } from './effectiveOrder';
import { entryIdUsec } from './entryId';

/**
 * Vue « Toutes les étiquettes » : les articles qui portent au moins une
 * étiquette, réunis dans une seule liste (discussion #7).
 *
 * L'API greader de FreshRSS n'a pas de flux pour cela : `streamContents` ne
 * connaît qu'une étiquette à la fois (`user/-/label/Nom`), et le type « toutes
 * les étiquettes » de FreshRSS (`T`) n'est servi qu'à son interface web. La
 * vue lit donc chaque étiquette et fusionne les listes, page par page, dans
 * l'ordre de la vue, sans doublon (un article à deux étiquettes est dans les
 * deux flux).
 *
 * L'identifiant est virtuel : il ne part jamais tel quel vers FreshRSS, les
 * fonctions de `src/api/feeds.ts` le reconnaissent et le déplient. Il n'a pas
 * la forme `user/-/label/…` exprès : un vrai nom d'étiquette ne peut pas le
 * reproduire.
 */
export const ALL_LABELS_STREAM = 'user/-/state/org.frirss/all-labels';

export const isAllLabelsStream = (id?: string | null): boolean => id === ALL_LABELS_STREAM;

/**
 * Les étiquettes que réunit la vue : celles de la section Étiquettes de la
 * barre latérale, que le store fournit dès qu'il les a (`src/api/feeds.ts`
 * les demande à FreshRSS avant, pour une vue rouverte au démarrage).
 */
let knownSources: () => string[] = () => [];
export function provideAllLabelsSources(get: () => string[]): void {
  knownSources = get;
}
export function knownAllLabelsSources(): string[] {
  return knownSources();
}

/** Le serveur actif, que le store fournit : la même étiquette existe souvent sur l'autre. */
let currentServer: () => string = () => '';
export function provideActiveServer(get: () => string): void {
  currentServer = get;
}
export function activeServer(): string {
  return currentServer();
}

/**
 * Où reprendre chaque étiquette :
 * - `null` : depuis le début ;
 * - `''` : étiquette épuisée ;
 * - une chaîne : la continuation de FreshRSS, après une page prise en entier ;
 * - `{ c, after }` : une page prise en partie. On la redemande telle quelle
 *   (même `c`) et on écarte ce qui vient jusqu'à `after` compris (identifiant
 *   décimal du dernier article pris), au lieu de repartir de `after`.
 *
 * Pourquoi pas `c = after` : FreshRSS jette TOUJOURS le premier article de la
 * page qui suit une continuation, sans vérifier que c'est bien elle
 * (`LimitIterator`, offset 1, dans greader.php). Si l'article `after` sort du
 * flux entre-temps (lu sous le filtre Non lus, étiquette retirée), c'est un
 * article jamais montré qui serait jeté à sa place. Dans la vue fusionnée,
 * `after` est n'importe où dans la page déjà affichée, donc souvent déjà lu ;
 * redemander la même page ramène le risque à celui d'une vue ordinaire (le
 * dernier article d'une page entière).
 */
export type LabelCursor = string | null | { c: string | null; after: string };
export type LabelCursors = Record<string, LabelCursor>;

/** Préfixe de la continuation composée : rien d'autre ne la produit. */
const PREFIX = 'frirss-labels:';

export function encodeLabelCursors(cursors: LabelCursors): string {
  return PREFIX + encodeURIComponent(JSON.stringify(cursors));
}

/**
 * La continuation de la vue, rendue étiquette par étiquette. Sans
 * continuation (première page) ou illisible : toutes depuis le début. Une
 * étiquette créée entre deux pages n'a pas de curseur : elle est tenue pour
 * épuisée, sinon ses articles récents arriveraient au milieu de la liste.
 */
export function decodeLabelCursors(continuation: string | null, sources: readonly string[]): LabelCursors {
  const fresh = () => Object.fromEntries(sources.map((s) => [s, null])) as LabelCursors;
  if (!continuation || !continuation.startsWith(PREFIX)) return fresh();
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeURIComponent(continuation.slice(PREFIX.length)));
  } catch {
    return fresh();
  }
  if (!parsed || typeof parsed !== 'object') return fresh();
  const known = parsed as Record<string, unknown>;
  const out: LabelCursors = {};
  for (const s of sources) {
    const v = known[s];
    if (typeof v === 'string' || v === null) out[s] = v;
    else if (isPartial(v)) out[s] = { c: v.c, after: v.after };
    else out[s] = '';
  }
  return out;
}

function isPartial(v: unknown): v is { c: string | null; after: string } {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.after === 'string' && /^\d+$/.test(o.after) && (o.c === null || typeof o.c === 'string');
}

/** La continuation à demander à FreshRSS pour ce curseur (pas pour `''`). */
export function cursorRequest(cursor: LabelCursor): string | null {
  return cursor !== null && typeof cursor === 'object' ? cursor.c : cursor;
}

/**
 * Les articles d'une page relue qui viennent APRÈS `after` dans l'ordre de la
 * vue : ceux d'avant ont déjà été montrés. Comparés par date, pas par
 * identité : `after` peut avoir quitté le flux.
 */
export function itemsAfter(items: readonly GReaderItem[], cursor: LabelCursor, order: ArticleOrder): GReaderItem[] {
  if (cursor === null || typeof cursor !== 'object') return [...items];
  const bound = BigInt(cursor.after);
  const newestFirst = order !== 'oldest';
  return items.filter((it) => (newestFirst ? keyOf(it) < bound : keyOf(it) > bound));
}

/**
 * Une page lue pour une étiquette : `from` est le curseur d'où elle part,
 * `items` ses articles pas encore montrés (`itemsAfter`), `continuation` la
 * suite de FreshRSS.
 */
export interface LabelPage {
  source: string;
  from: LabelCursor;
  items: GReaderItem[];
  continuation: string | null;
}

function keyOf(item: GReaderItem): bigint {
  const usec = entryIdUsec(item.id);
  return usec === null ? 0n : BigInt(usec);
}

/**
 * Fusionne les pages lues pour chaque étiquette en une page de `count`
 * articles au plus, dans l'ordre de la vue.
 *
 * Une étiquette dont la page a une suite borne la fusion : au-delà de son
 * dernier article lu, la page suivante d'elle pourrait en contenir de plus
 * récents (ou de plus anciens, à l'envers) que ce qu'on prendrait chez les
 * autres. La fusion s'arrête donc à la borne la plus proche ; elle avance
 * toujours d'au moins un article, celui de l'étiquette qui fixe la borne.
 *
 * Les articles pris d'une étiquette forment le début de sa page (même ordre
 * partout, identifiants uniques). Page prise en entier : le curseur passe à
 * la suite de FreshRSS. En partie : la même page sera redemandée, en écartant
 * jusqu'au dernier pris (voir `LabelCursor`).
 */
export function mergeLabelPages(
  pages: readonly LabelPage[],
  count: number,
  order: ArticleOrder,
  done: readonly string[] = [],
): { items: GReaderItem[]; cursors: LabelCursors; more: boolean } {
  const newestFirst = order !== 'oldest';
  // `a` passe avant `b` dans l'ordre de la vue.
  const before = (a: bigint, b: bigint) => (newestFirst ? a > b : a < b);

  let bound: bigint | null = null;
  for (const p of pages) {
    if (p.continuation === null || p.items.length === 0) continue;
    const last = keyOf(p.items[p.items.length - 1]);
    if (bound === null || before(last, bound)) bound = last;
  }

  const seen = new Set<string>();
  const pool: { item: GReaderItem; key: bigint }[] = [];
  for (const p of pages) {
    for (const item of p.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const key = keyOf(item);
      if (bound !== null && before(bound, key)) continue;
      pool.push({ item, key });
    }
  }
  pool.sort((a, b) => (a.key === b.key ? 0 : before(a.key, b.key) ? -1 : 1));
  const taken = pool.slice(0, Math.max(0, count));
  const takenIds = new Set(taken.map((t) => t.item.id));

  // Le dernier article montré, toutes étiquettes confondues.
  const lastShown = taken.length ? String(taken[taken.length - 1].key) : null;

  const cursors: LabelCursors = {};
  for (const s of done) cursors[s] = '';
  for (const p of pages) {
    let lastTaken: GReaderItem | null = null;
    let all = true;
    for (const item of p.items) {
      if (takenIds.has(item.id)) lastTaken = item;
      else all = false;
    }
    const after = lastTaken ? entryIdUsec(lastTaken.id) : null;
    // Rien de neuf après cinq pages d'arrivées : la suite garde la borne.
    if (!p.items.length && p.continuation && p.from !== null && typeof p.from === 'object') cursors[p.source] = { c: p.continuation, after: p.from.after };
    else if (all) cursors[p.source] = p.continuation ?? '';
    else if (after) cursors[p.source] = { c: cursorRequest(p.from), after };
    // Rien de pris ici : ce qui y arrivera d'ici la page suivante est plus récent
    // que l'écran, et ne doit pas s'intercaler dessous.
    else cursors[p.source] = lastShown ? { c: cursorRequest(p.from), after: lastShown } : p.from;
  }
  const more = Object.values(cursors).some((c) => c !== '');
  return { items: taken.map((t) => t.item), cursors, more };
}

/**
 * Lance `run` sur chaque élément, `limit` à la fois : une requête par
 * étiquette, sans en envoyer cinquante d'un coup à FreshRSS.
 */
export async function eachLimited<T, R>(list: readonly T[], limit: number, run: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await run(list[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

/**
 * Réunit des listes d'identifiants décimaux (une par étiquette) : sans
 * doublon, du plus récent au plus ancien comme `stream/items/ids`.
 */
export function unionIdsNewestFirst(lists: readonly string[][]): string[] {
  const all = new Set<string>();
  for (const l of lists) for (const id of l) all.add(id);
  return [...all].sort((a, b) => {
    const ka = BigInt(entryIdUsec(a) ?? '0');
    const kb = BigInt(entryIdUsec(b) ?? '0');
    return ka === kb ? 0 : ka > kb ? -1 : 1;
  });
}
