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

/**
 * Où reprendre chaque étiquette : la continuation FreshRSS (identifiant
 * décimal du dernier article déjà donné), `null` pour partir du début, `''`
 * pour une étiquette épuisée.
 */
export type LabelCursors = Record<string, string | null>;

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
    out[s] = typeof v === 'string' ? v : v === null ? null : '';
  }
  return out;
}

/** Une page lue pour une étiquette, avec le curseur d'où elle part. */
export interface LabelPage {
  source: string;
  from: string | null;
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
 * partout, identifiants uniques) : son curseur passe au dernier pris, que
 * FreshRSS sautera à la page suivante.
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

  const cursors: LabelCursors = {};
  for (const s of done) cursors[s] = '';
  for (const p of pages) {
    let lastTaken: GReaderItem | null = null;
    let all = true;
    for (const item of p.items) {
      if (takenIds.has(item.id)) lastTaken = item;
      else all = false;
    }
    if (all) cursors[p.source] = p.continuation ?? '';
    else if (lastTaken) cursors[p.source] = entryIdUsec(lastTaken.id) ?? p.from;
    else cursors[p.source] = p.from;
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
