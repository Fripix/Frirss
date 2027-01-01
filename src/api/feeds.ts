import client from './client';
import type { ArticleOrder, ListOrder } from '../lib/effectiveOrder';
import type { FeedPriority } from '../types';
import { entryIdUsec, isOlderEntry, newestEntryId } from '../lib/entryId';
import type { Subscription, Tag, UnreadCount, GReaderItem, GReaderStream } from '../types';
import { UNDO_PAGE, UNDO_PAGES } from '../lib/markAllRead';
import { fromFreshrssName } from '../lib/freshrssText';
import {
  isAllLabelsStream, knownAllLabelsSources, activeServer, decodeLabelCursors, encodeLabelCursors, mergeLabelPages, eachLimited, unionIdsNewestFirst,
  cursorRequest, itemsAfter,
  type LabelPage,
} from '../lib/allLabelsStream';
import { userLabels } from '../lib/labelNames';
import {
  releasePage, sortKeySec, encodePublishedCursor, decodePublishedCursor, isPublishedCursor, hasPublishedPrefix,
  PUBLISHED_MIN_OUT, PUBLISHED_HELD_MAX, PUBLISHED_READ_SIZES,
} from '../lib/publishedOrder';
import { isSavedCategory } from '../lib/savedCategories';
import { READ_LATER_LABEL } from '../lib/viewLists';

const BASE = '/api/greader.php/reader/api/0';
/** `i=` par requête de contenus : assez court pour toute limite de corps. */
const CONTENTS_BATCH = 100;

/** Requêtes en vol à la fois pour la vue « Toutes les étiquettes ». */
const LABEL_FANOUT = 4;
/** Pages de FreshRSS traversées au plus pour une étiquette relue sans rien de neuf. */
const LABEL_REREAD_HOPS = 5;

/** Les étiquettes de la vue « Toutes les étiquettes », demandées à FreshRSS si le store ne les a pas encore. */
async function allLabelsSources(): Promise<string[]> {
  const known = knownAllLabelsSources();
  if (known.length) return known;
  const tags = await getTagList();
  return userLabels(tags, [], READ_LATER_LABEL).filter((t) => !isSavedCategory(t.id)).map((t) => t.id);
}

const FEED_PRIORITIES: ReadonlySet<string> = new Set(['important', 'main', 'category', 'feed']);

/**
 * Un proxy d'authentification ou une page de maintenance répond 200 en HTML :
 * `data.items || []` en faisait une liste vide, sans erreur, qui écrasait la
 * copie hors ligne et posait le plancher de non-lus à 0. Une réponse qui n'est
 * pas du JSON est une panne : le repli hors ligne et l'erreur de liste jouent.
 */
function expectJson(data: unknown): void {
  if (data === null || typeof data !== 'object') throw new Error('FreshRSS did not answer in JSON');
}

export async function getSubscriptionList(): Promise<Subscription[]> {
  type RawSubscription = Subscription & { 'frss:priority'?: unknown };
  const { data } = await client.get<{ subscriptions?: RawSubscription[] }>(`${BASE}/subscription/list`, {
    params: { output: 'json' },
  });
  // FreshRSS 1.28+ names each feed's visibility (`frss:priority`); an older
  // server leaves the field out, and so do we — see `src/lib/mainStream.ts`.
  // Le nom du flux s'affiche en ASCII (« r／selfhosted », `freshrssText.ts`) ;
  // il ne sert pas d'identifiant, contrairement aux étiquettes et catégories.
  expectJson(data);
  return (data.subscriptions || []).map(({ 'frss:priority': raw, ...rest }) => {
    const sub = { ...rest, title: fromFreshrssName(rest.title) };
    return typeof raw === 'string' && FEED_PRIORITIES.has(raw) ? { ...sub, priority: raw as FeedPriority } : sub;
  });
}

export async function getTagList(): Promise<Tag[]> {
  const { data } = await client.get<{ tags?: Tag[] }>(`${BASE}/tag/list`, {
    params: { output: 'json' },
  });
  expectJson(data);
  return data.tags || [];
}

export async function getUnreadCounts(): Promise<UnreadCount[]> {
  const { data } = await client.get<{ unreadcounts?: UnreadCount[] }>(`${BASE}/unread-count`, {
    params: { output: 'json' },
  });
  expectJson(data);
  return data.unreadcounts || [];
}

export async function getStreamContents(
  streamId: string,
  count = 20,
  continuation: string | null = null,
  excludeTag: string | null = null,
  {
    cacheOnly = false, order = 'newest', singleRead = false, shown = false,
  }: {
    cacheOnly?: boolean;
    order?: ListOrder;
    /**
     * Lecture triée seulement : une seule lecture de `count` articles, jamais
     * agrandie. Pour le préchargement, qui ne doit pas relire 50 + 200 + 1 000
     * articles par flux survolé après un import massif. Sans effet ailleurs.
     */
    singleRead?: boolean;
    /** La liste que le lecteur attend : son adresse à part (`proxyReadUrl`). */
    shown?: boolean;
  } = {}
): Promise<GReaderStream | null> {
  if (order === 'published') return publishedPage(streamId, count, continuation, excludeTag, cacheOnly, singleRead, shown);
  // Une suite de la lecture triée arrivée dans une lecture ordinaire (le
  // critère ou l'ordre a changé entre deux pages) ne veut rien dire pour
  // FreshRSS : elle vaut « pas de suite », jamais un `c=` envoyé tel quel.
  if (hasPublishedPrefix(continuation)) continuation = null;
  if (isAllLabelsStream(streamId)) {
    return allLabelsPage(count, continuation, (source, from) =>
      getStreamContents(source, count, from, excludeTag, { cacheOnly, order, shown }), order === 'oldest' ? 'oldest' : 'newest');
  }
  const params: Record<string, string | number> = { output: 'json', n: count };
  if (continuation) params.c = continuation;
  if (excludeTag) params.xt = excludeTag;
  // `r=o` asks FreshRSS for the stream from the other end (ASC), continuation
  // included. Sorting locally would only reorder the pages already loaded.
  if (order === 'oldest') params.r = 'o';
  const url = `${BASE}/stream/contents/${buildStreamPath(streamId)}`;
  const config: { params: typeof params; shown: boolean; headers?: Record<string, string> } = { params, shown };
  // Cache-only read: backend returns the cached copy (200) or 204 on a miss,
  // without touching FreshRSS. Used for the instant SWR first paint.
  if (cacheOnly) config.headers = { 'X-Cache-Only': '1' };
  const { status, data } = await client.get<{ items?: GReaderItem[]; continuation?: string | null }>(url, config);
  if (cacheOnly && (status === 204 || !data)) return null; // cache miss
  expectJson(data);
  const page: GReaderStream = { items: data.items || [], continuation: data.continuation || null };
  return continuation ? page : withNewest(page, order);
}

/**
 * La première page d'une vue, avec l'identifiant le plus haut qu'elle prouve :
 * du plus récent au plus ancien, le sien ; dans l'autre sens, seulement si
 * elle porte toute la vue.
 */
function withNewest(page: GReaderStream, order: ListOrder): GReaderStream {
  if (order === 'oldest' && page.continuation !== null) return page;
  const newest = page.items.length ? newestEntryId(page.items.map((i) => i.id)) : '0';
  return newest === null ? page : { ...page, newest };
}

const READ_STATE = 'user/-/state/com.google/read';
const STARRED_STATE = 'user/-/state/com.google/starred';
const isReadItem = (item: GReaderItem) => (item.categories ?? []).some((c) => c.endsWith('/state/com.google/read'));

/**
 * Un retenu relu a-t-il toujours sa place dans la vue ? Relu par son
 * identifiant, il revient même s'il a quitté le flux entre deux pages : sous
 * « Non lus », lu ailleurs ; dans Favoris, son étoile retirée ; dans « À lire
 * plus tard », l'étiquette ôtée. Sans cela, il ressortait en défilant, encore
 * étoilé à l'écran (campagne 1.11.5, anomalie 9). Les autres flux (un flux,
 * une catégorie) ne perdent pas leurs articles de cette façon : rien n'est
 * écarté, à l'appartenance près dont l'article ne dirait rien de sûr.
 */
function heldStillInView(item: GReaderItem, streamId: string, excludeTag: string | null): boolean {
  const categories = item.categories ?? [];
  if (excludeTag === READ_STATE && isReadItem(item)) return false;
  if (streamId === STARRED_STATE) return categories.some((c) => c.endsWith('/state/com.google/starred'));
  if (streamId === READ_LATER_LABEL) return categories.includes(READ_LATER_LABEL);
  return true;
}

/** La taille de lecture suivante quand une lecture n'a rien rendu : elle ne fait que grandir. */
function nextReadSize(size: number): number {
  return PUBLISHED_READ_SIZES.find((s) => s > size) ?? size;
}

/** Identifiant décroissant (ordre de réception) ; un id illisible va à la fin, à sa place d'origine. */
function receptionNewestFirst(items: readonly GReaderItem[]): GReaderItem[] {
  return items
    .map((item, i) => ({ item, i, usec: entryIdUsec(item.id) }))
    .sort((a, b) => {
      if (a.usec === null || b.usec === null) return a.usec === b.usec ? a.i - b.i : a.usec === null ? 1 : -1;
      const x = BigInt(a.usec), y = BigInt(b.usec);
      return x === y ? a.i - b.i : x > y ? -1 : 1;
    })
    .map((e) => e.item);
}

/**
 * Une page triée par date de publication (spec : 2026-12-12-publication-date-sort).
 *
 * FreshRSS ne sert que l'ordre de réception. On lit ses pages dans ce sens,
 * on trie, et on ne rend que les articles dont la place est sûre
 * (`releasePage`) ; les autres restent en réserve. La réserve voyage dans la
 * suite rendue (ids décimaux + suite de FreshRSS) : le store n'en sait rien, et
 * les retenus sont relus à chaque reprise, avec leur état lu à jour.
 */
async function publishedPage(
  streamId: string,
  count: number,
  continuation: string | null,
  excludeTag: string | null,
  cacheOnly: boolean,
  singleRead = false,
  shown = false,
): Promise<GReaderStream | null> {
  const read = (from: string | null, n: number) =>
    getStreamContents(streamId, n, from, excludeTag, { cacheOnly, order: 'newest', shown });

  // Une suite qui n'est pas la nôtre : la vue a renoncé au tri (ou le réglage a
  // changé entre deux pages). On poursuit en ordre de réception, sans rien perdre.
  if (continuation && !isPublishedCursor(continuation)) {
    const page = await read(continuation, count);
    return page && { ...page, receptionOrder: true };
  }

  const cursor = decodePublishedCursor(continuation);
  // Les retenus se relisent sur le réseau : le cache seul n'a rien pour eux.
  if (cursor && cacheOnly) return null;

  // Renoncer : tout ce qui est en main, en ordre de réception, et la suite de
  // FreshRSS telle quelle — la page suivante passera par la lecture ordinaire.
  const giveUp = (inHand: readonly GReaderItem[], c: string | null): GReaderStream => ({
    items: receptionNewestFirst(inHand),
    continuation: c,
    receptionOrder: true,
    ...(newest === undefined ? {} : { newest }),
  });

  // La première lecture a la taille demandée : c'est l'adresse d'aujourd'hui,
  // celle que le cache du serveur connaît.
  let from = cursor?.c ?? null;
  let size = count;
  // Les pages de FreshRSS se lisent du plus récent au plus ancien : la première
  // dit ce qu'il avait de plus récent, retenus compris.
  let newest: string | undefined;
  const out: GReaderItem[] = [];
  // Les retenus se relisent en même temps que la première page : un aller-
  // retour de moins à chaque reprise. Une erreur de l'un ou de l'autre est
  // levée telle quelle (`Promise.all`), rien de partiel n'est rendu.
  // Les absents ont été supprimés entre-temps. Un retenu sorti de la vue depuis
  // (lu sous « Non lus », étoile ou étiquette retirée) n'y a plus sa place.
  const [heldItems, firstPage] = await Promise.all([
    cursor?.held.length ? getItemsByIds(cursor.held) : Promise.resolve([] as GReaderItem[]),
    read(from, size),
  ]);
  if (!continuation) newest = firstPage?.newest;
  let held = heldItems.filter((item) => heldStillInView(item, streamId, excludeTag));
  let pending: GReaderStream | null | undefined = firstPage;
  for (;;) {
    const asked = from;
    const page = pending !== undefined ? pending : await read(from, size);
    pending = undefined;
    if (!page) return null;
    // Un retenu doit pouvoir être relu par son id décimal : sans lui, on le perdrait.
    if (page.items.some((item) => entryIdUsec(item.id) === null)) {
      return giveUp([...out, ...held, ...page.items], page.continuation);
    }
    // Une suite qui n'avance pas (page vide, même suite) : FreshRSS est bloqué
    // là, relire ne changerait rien et la boucle ne finirait pas. Comme une fin
    // bloquée : ce qui est en main est rendu, les retenus restent dans la suite
    // pour un essai plus tard (une page vide avec une suite, `loadMore` sait la dire).
    if (!page.items.length && page.continuation !== null && page.continuation === asked) break;
    const released = releasePage(held, page.items, page.continuation !== null);
    out.push(...released.out);
    held = released.held;
    from = page.continuation;
    if (held.length > PUBLISHED_HELD_MAX) return giveUp([...out, ...held], from);
    if (!from || out.length >= PUBLISHED_MIN_OUT) break;
    // Les pages plus grandes ne se lisent jamais en cache seul : le proxy les
    // garde coupées à la taille ordinaire, la vue serait trouée. Ni pour le
    // préchargement (`singleRead`) : une seule lecture, ce qui sort ou rien.
    if (cacheOnly || singleRead) {
      if (!out.length) return null;
      break;
    }
    if (!released.out.length) size = nextReadSize(size);
  }

  // L'heure affichée et les séparateurs de date suivent la clé du tri.
  const items = out.map((item) => ({ ...item, published: sortKeySec(item) }));
  const seen = newest === undefined ? {} : { newest };
  if (!from) return { items, continuation: null, ...seen };
  return {
    items,
    ...seen,
    continuation: encodePublishedCursor({ c: from, held: held.map((item) => entryIdUsec(item.id)!) }),
  };
}

/**
 * Une page de la vue « Toutes les étiquettes » : chaque étiquette pas encore
 * épuisée est lue depuis son curseur, puis les pages sont fusionnées
 * (`mergeLabelPages`). `null` si une lecture en cache seul manque : la vue
 * attend alors la vraie réponse, comme pour un flux ordinaire.
 */
async function allLabelsPage(
  count: number,
  continuation: string | null,
  read: (source: string, from: string | null) => Promise<GReaderStream | null>,
  order: ArticleOrder,
): Promise<GReaderStream | null> {
  const sources = await allLabelsSources();
  const cursors = decodeLabelCursors(continuation, sources);
  const live = sources.filter((s) => cursors[s] !== '');
  const done = sources.filter((s) => cursors[s] === '');
  // Le plus récent de toutes les étiquettes, si chacune a dit le sien.
  const tops: (string | undefined)[] = [];
  const pages = await eachLimited(live, LABEL_FANOUT, async (source): Promise<LabelPage | null> => {
    let from = cursors[source];
    // Une page relue (curseur `{ c, after }`) peut n'avoir plus rien de neuf :
    // tout ce qu'elle porte a déjà été montré. On passe alors à la suite de
    // FreshRSS, sans quoi sa borne figerait la fusion sur place. La borne suit :
    // des arrivées ont pu repousser les lignes déjà montrées dans cette suite.
    for (let hop = 0; ; hop++) {
      const page = await read(source, cursorRequest(from));
      if (!page) return null;
      if (!continuation) tops.push(page.newest);
      const items = itemsAfter(page.items, from, order);
      if (items.length || !page.continuation || hop >= LABEL_REREAD_HOPS) {
        return { source, from, items, continuation: page.continuation };
      }
      from = from !== null && typeof from === 'object' ? { c: page.continuation, after: from.after } : page.continuation;
    }
  });
  if (pages.some((p) => p === null)) return null;
  const merged = mergeLabelPages(pages as LabelPage[], count, order, done);
  const newest = continuation || tops.includes(undefined) ? null : newestEntryId(['0', ...tops]);
  return {
    items: merged.items,
    continuation: merged.more ? encodeLabelCursors(merged.cursors) : null,
    ...(newest === null ? {} : { newest }),
  };
}

/**
 * Build the URL path for a stream ID.
 *
 * FreshRSS parses label streams by matching a regex on REQUEST_URI:
 *   /stream/contents/user/[^/+]/label/([A-Za-z0-9'!*()%$_.~+-]+)
 *
 * The regex captures the label name (potentially percent-encoded) and
 * calls urldecode() on it.  So we must keep the structural slashes in
 * "user/-/label/" as literal '/' in the URL path and only percent-
 * encode the label name itself (e.g.  "test1/films" → "test1%2Ffilms").
 *
 * For feeds, the same pattern applies: structural "feed/" stays literal,
 * then the feed URL is percent-encoded.
 *
 * State streams (reading-list, starred, …) have no special chars in
 * practice and are left as-is.
 */
function buildStreamPath(streamId: string): string {
  // Label streams: user/-/label/LabelName  or  user/1/label/LabelName
  const labelMatch = streamId.match(/^(user\/[^/]+\/label\/)(.+)$/);
  if (labelMatch) {
    return `${labelMatch[1]}${encodeURIComponent(labelMatch[2])}`;
  }
  // Feed streams: feed/https://example.com/rss
  if (streamId.startsWith('feed/')) {
    return `feed/${encodeURIComponent(streamId.substring(5))}`;
  }
  // State streams & everything else — no encoding needed for path segments
  // (reading-list, starred, etc. contain only safe chars)
  return streamId;
}

export async function getStarredItems(
  count = 20,
  continuation: string | null = null,
  cacheOnly = false,
  order: ListOrder = 'newest',
  shown = false,
): Promise<GReaderStream | null> {
  return getStreamContents('user/-/state/com.google/starred', count, continuation, null, { cacheOnly, order, shown });
}

/**
 * Plafond des relevés par identifiants (totaux et non-lus des étiquettes, de
 * Favoris et d'« À lire plus tard »). Était 1000 jusqu'en 1.9.0 : une
 * étiquette de plus de mille articles affichait 1000 (issue #29). FreshRSS
 * passe `n` tel quel à la requête (vérifié dans `p/api/greader.php` en
 * 1.30.4, aucune borne) ; 9999 identifiants font ~250 Ko de JSON.
 */
export const COUNT_CAP = 9999;

/**
 * Count items in a stream cheaply via the IDs-only endpoint (no article
 * content fetched). Returns the number of IDs returned, capped at `cap`.
 * `excludeRead` ne compte que les non-lus (`xt`, comme `getUnreadItemIds`).
 */
export async function getStreamItemCount(
  streamId: string,
  cap = COUNT_CAP,
  opts: { excludeRead?: boolean } = {},
): Promise<number> {
  if (isAllLabelsStream(streamId)) {
    const ids = await getStreamIdsSince(streamId, { excludeRead: !!opts.excludeRead, cutoffUsec: null, max: cap });
    return ids.length;
  }
  const params: Record<string, string | number> = { output: 'json', s: streamId, n: cap };
  if (opts.excludeRead) params.xt = 'user/-/state/com.google/read';
  const { data } = await client.get<{ itemRefs?: { id: string }[] }>(
    `${BASE}/stream/items/ids`,
    { params }
  );
  expectJson(data);
  return data.itemRefs?.length ?? 0;
}

/**
 * Les identifiants des articles NON LUS d'un flux, PAGINÉS jusqu'au bout.
 *
 * Sert au retour en arrière de « tout marquer comme lu » : `mark-all-as-read`
 * ne rend pas ce qu'il a touché, donc la seule façon de rendre exactement les
 * bons articles est de les relever AVANT. `xt` exclut les déjà-lus, qui ne
 * doivent surtout pas redevenir non lus.
 *
 * Une seule page ne suffit pas : passé quelques dizaines de flux, plusieurs
 * milliers de non-lus sont ordinaires, et s'arrêter à mille privait justement
 * ces comptes-là du retour en arrière. `maxPages` n'est donc pas une limite de
 * confort mais une borne de sûreté — au-delà, `complete` vaut faux et
 * l'appelant sait qu'il ne peut rien promettre.
 *
 * ⚠️ Ces identifiants sont la forme DÉCIMALE de `stream/items/ids`, pas la
 * forme hexadécimale que porte `Article.id` : ils repartent tels quels vers
 * `edit-tag` (qui les accepte), jamais comparés à une ligne à l'écran.
 */
export async function getUnreadItemIds(
  streamId: string,
  maxPages = UNDO_PAGES,
): Promise<{ ids: string[]; complete: boolean }> {
  if (isAllLabelsStream(streamId)) {
    const parts = await eachLimited(await allLabelsSources(), LABEL_FANOUT, (s) => getUnreadItemIds(s, maxPages));
    return { ids: unionIdsNewestFirst(parts.map((p) => p.ids)), complete: parts.every((p) => p.complete) };
  }
  const ids: string[] = [];
  let continuation: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const params: Record<string, string | number> = {
      output: 'json', s: streamId, n: UNDO_PAGE, xt: 'user/-/state/com.google/read',
    };
    if (continuation) params.c = continuation;
    const { data } = await client.get<{ itemRefs?: { id: string }[]; continuation?: string | null }>(
      `${BASE}/stream/items/ids`,
      { params },
    );
    expectJson(data);
    for (const ref of data.itemRefs || []) ids.push(ref.id);
    continuation = data.continuation || null;
    if (!continuation) return { ids, complete: true };
  }
  return { ids, complete: false };
}

/**
 * Envoyer une écriture greader. Le jeton d'écriture (`T`) n'y figure pas : il
 * vaut le jeton FreshRSS complet, donc le SERVEUR l'obtient, signe l'écriture
 * et la rejoue une fois si le jeton qu'il gardait est périmé
 * (`server/writeToken.ts`). Un échec ressort tel quel : rollback pour un refus,
 * file d'attente pour un incident réseau, décidés par les appelants.
 */
async function postSigned(path: string, build: () => URLSearchParams): Promise<void> {
  await client.post(`${BASE}${path}`, build());
}

async function editTag(
  itemIds: string | string[],
  addTag: string | null = null,
  removeTag: string | null = null
): Promise<void> {
  return postSigned('/edit-tag', () => {
    const params = new URLSearchParams();
    const ids = Array.isArray(itemIds) ? itemIds : [itemIds];
    ids.forEach((id) => params.append('i', id));
    if (addTag) params.append('a', addTag);
    if (removeTag) params.append('r', removeTag);
    return params;
  });
}

export function markAsRead(itemIds: string | string[]): Promise<void> {
  return editTag(itemIds, 'user/-/state/com.google/read');
}

export function markAsUnread(itemIds: string | string[]): Promise<void> {
  return editTag(itemIds, null, 'user/-/state/com.google/read');
}

export function markAsStarred(itemIds: string | string[]): Promise<void> {
  return editTag(itemIds, 'user/-/state/com.google/starred');
}

export function removeStarred(itemIds: string | string[]): Promise<void> {
  return editTag(itemIds, null, 'user/-/state/com.google/starred');
}

// Mark all items in a stream as read (up to a timestamp)
export async function markAllAsRead(streamId: string, timestampUsec: string | number | null = null): Promise<void> {
  // Une étiquette après l'autre. FreshRSS répond 400 pour un nom qu'il ne
  // connaît plus (étiquette supprimée ailleurs depuis la dernière lecture de
  // la liste) : il n'y a rien à y marquer, on passe à la suivante. Toute autre
  // erreur arrête là, comme pour un flux seul ; recommencer ne fait pas de tort.
  // Le serveur changé (ou la session finie) en route arrête aussi : la suite
  // marquait les étiquettes du même nom de l'AUTRE serveur.
  if (isAllLabelsStream(streamId)) {
    const server = activeServer();
    for (const source of await allLabelsSources()) {
      if (activeServer() !== server) return;
      try {
        await markAllAsRead(source, timestampUsec);
      } catch (err) {
        if ((err as { response?: { status?: number } })?.response?.status !== 400) throw err;
      }
    }
    return;
  }
  return postSigned('/mark-all-as-read', () => {
    const params = new URLSearchParams();
    params.append('s', streamId);
    if (timestampUsec) {
      params.append('ts', String(timestampUsec));
    }
    return params;
  });
}

/**
 * Une page brute d'un flux greader, suivie par continuation.
 *
 * Pas de `q` : l'API greader de FreshRSS n'a pas de paramètre de recherche
 * (`streamContents` ne lit que `xt`, `it`, `n`, `r`, `ot`, `nt`, `c`, `s`,
 * `output`). Le filtrage se fait côté client, voir `src/lib/searchMatch.ts`.
 */
export async function fetchStreamPage(
  streamId: string,
  count: number,
  continuation: string | null = null,
  excludeTag: string | null = null,
): Promise<GReaderStream> {
  if (isAllLabelsStream(streamId)) {
    const page = await allLabelsPage(count, continuation, (s, from) => fetchStreamPage(s, count, from, excludeTag), 'newest');
    return page ?? { items: [], continuation: null };
  }
  const params: Record<string, string | number> = { output: 'json', n: count };
  if (excludeTag) params.xt = excludeTag;
  if (continuation) params.c = continuation;
  const { data } = await client.get<{ items?: GReaderItem[]; continuation?: string | null }>(
    `${BASE}/stream/contents/${buildStreamPath(streamId)}`,
    { params, shown: true },
  );
  expectJson(data);
  return { items: data.items || [], continuation: data.continuation || null };
}

/**
 * L'identifiant (décimal) de l'article le plus récemment inséré dans un flux,
 * ou `null` s'il est vide. Une seule référence, sans contenu : de quoi savoir
 * si une liste « plus anciens d'abord » a quelque chose au-delà de son dernier
 * article sans relire toute sa queue (RO-03, `loadMore`). `stream/items/ids`
 * rend les identifiants du plus récent au plus ancien.
 */
export async function newestItemId(streamId: string, excludeTag: string | null, signal?: AbortSignal): Promise<string | null> {
  if (isAllLabelsStream(streamId)) {
    const ids = await eachLimited(await allLabelsSources(), LABEL_FANOUT, (s) => newestItemId(s, excludeTag, signal));
    return unionIdsNewestFirst([ids.filter((id): id is string => id !== null)])[0] ?? null;
  }
  const params: Record<string, string | number> = { output: 'json', n: 1, s: streamId };
  if (excludeTag) params.xt = excludeTag;
  const { data } = await client.get<{ itemRefs?: { id: string }[] }>(`${BASE}/stream/items/ids`, { params, ...(signal ? { signal } : {}) });
  expectJson(data);
  return data.itemRefs?.[0]?.id ?? null;
}

/**
 * Les identifiants d'un flux pour l'affichage aléatoire, du plus récent au plus
 * ancien, jusqu'au seuil (`randomCutoffUsec`) ou au plafond. Pas de `ot`, pour la
 * même raison qu'`itemIdsNewerThanEntry` ci-dessous.
 */
export async function getStreamIdsSince(
  streamId: string,
  { excludeRead, cutoffUsec, max }: { excludeRead: boolean; cutoffUsec: bigint | null; max: number },
): Promise<string[]> {
  if (isAllLabelsStream(streamId)) {
    const parts = await eachLimited(await allLabelsSources(), LABEL_FANOUT, (s) =>
      getStreamIdsSince(s, { excludeRead, cutoffUsec, max }));
    return unionIdsNewestFirst(parts).slice(0, max);
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  let continuation: string | null = null;
  do {
    const params: Record<string, string | number> = { output: 'json', n: 1000, s: streamId };
    if (excludeRead) params.xt = 'user/-/state/com.google/read';
    if (continuation) params.c = continuation;
    const { data }: { data: { itemRefs?: { id: string }[]; continuation?: string | null } } = await client.get(
      `${BASE}/stream/items/ids`,
      { params },
    );
    expectJson(data);
    for (const { id } of data.itemRefs || []) {
      const usec = cutoffUsec === null ? null : entryIdUsec(id);
      if (cutoffUsec !== null && usec !== null && BigInt(usec) < cutoffUsec) return ids;
      ids.push(id);
      if (ids.length >= max) return ids;
    }
    continuation = data.continuation || null;
    if (continuation && seen.has(continuation)) return ids;
    if (continuation) seen.add(continuation);
  } while (continuation);
  return ids;
}

/** Des articles par identifiant. Une lecture : FreshRSS n'y demande pas de jeton d'écriture. */
export async function getItemsByIds(ids: readonly string[]): Promise<GReaderItem[]> {
  const items: GReaderItem[] = [];
  for (let i = 0; i < ids.length; i += CONTENTS_BATCH) {
    const params = new URLSearchParams();
    ids.slice(i, i + CONTENTS_BATCH).forEach((id) => params.append('i', id));
    const { data } = await client.post<{ items?: GReaderItem[] }>(`${BASE}/stream/items/contents`, params);
    expectJson(data);
    items.push(...(data.items || []));
  }
  return items;
}

/**
 * Les identifiants des articles NON LUS insérés après celui qu'on a cliqué.
 *
 * Pas de `ot` : FreshRSS l'interprète comme « publié après OU modifié après »,
 * donc un vieux billet corrigé ce matin s'y glisserait. Les identifiants étant
 * rendus du plus récent au plus ancien, on s'arrête dès qu'on atteint l'article
 * cliqué — ce qui évite aussi de balayer tout le flux.
 *
 * `withRead` : les lus aussi.
 */
export async function itemIdsNewerThanEntry(streamId: string, stopAtArticleId: string, withRead = false): Promise<string[]> {
  if (isAllLabelsStream(streamId)) {
    const parts = await eachLimited(await allLabelsSources(), LABEL_FANOUT, (s) => itemIdsNewerThanEntry(s, stopAtArticleId, withRead));
    return unionIdsNewestFirst(parts);
  }
  const stop = entryIdUsec(stopAtArticleId);
  if (stop === null) return [];
  const ids: string[] = [];
  const vues = new Set<string>();
  let continuation: string | null = null;
  for (;;) {
    const params: Record<string, string | number> = {
      output: 'json', n: 1000, s: streamId, ...(withRead ? {} : { xt: 'user/-/state/com.google/read' }),
    };
    if (continuation) params.c = continuation;
    const { data } = await client.get<{ itemRefs?: { id: string }[]; continuation?: string | null }>(
      `${BASE}/stream/items/ids`,
      { params },
    );
    expectJson(data);
    for (const ref of data.itemRefs || []) {
      if (!isOlderEntry(stop, ref.id)) return ids; // atteint l'article cliqué, ou plus ancien
      ids.push(ref.id);
    }
    const suivante = data.continuation || null;
    if (suivante && vues.has(suivante)) return ids;
    if (suivante) vues.add(suivante);
    continuation = suivante;
    if (!continuation) return ids;
  }
}

// Subscribe to a new feed
export async function subscribeFeed(
  feedUrl: string,
  title = '',
  categoryId = '',
  categoryLabel = ''
): Promise<void> {
  return postSigned('/subscription/edit', () => {
    const params = new URLSearchParams();
    params.append('ac', 'subscribe');
    params.append('s', `feed/${feedUrl}`);
    if (title) params.append('t', title);
    if (categoryId && categoryLabel) {
      params.append('a', categoryId);
      params.append('l', categoryLabel);
    }
    return params;
  });
}

// Rename / move a feed
export async function editFeed(
  feedId: string,
  title?: string,
  categoryId?: string,
  categoryLabel?: string
): Promise<void> {
  return postSigned('/subscription/edit', () => {
    const params = new URLSearchParams();
    params.append('ac', 'edit');
    params.append('s', feedId);
    if (title) params.append('t', title);
    if (categoryId && categoryLabel) {
      params.append('a', categoryId);
      params.append('l', categoryLabel);
    }
    return params;
  });
}

// Unsubscribe from a feed
export async function unsubscribeFeed(feedId: string): Promise<void> {
  return postSigned('/subscription/edit', () => {
    const params = new URLSearchParams();
    params.append('ac', 'unsubscribe');
    params.append('s', feedId);
    return params;
  });
}

/**
 * La liste des flux du serveur actif, en OPML. Lue en fichier (`blob`) : en
 * texte, `client.ts` prendrait ce XML pour la page d'un portail (`isHtmlPage`).
 */
export async function exportOpml(): Promise<Blob> {
  const { data } = await client.get<Blob>(`${BASE}/subscription/export`, { responseType: 'blob' });
  if (!/<opml[\s>]/i.test(await data.text())) throw new Error('FreshRSS did not answer in OPML');
  return data;
}

/**
 * Importer un fichier OPML, octet pour octet. Pas `postSigned` : FreshRSS lit le
 * corps entier comme le fichier et ne demande pas de jeton ici. Il ajoute les
 * flux, puis va chercher leurs articles AVANT de répondre : l'échéance du proxy
 * passe souvent d'abord (504) alors que les flux sont là. Il répond 400 dès
 * qu'un seul flux est refusé, les autres ajoutés quand même. L'appelant relit
 * donc les abonnements dans tous les cas.
 */
export async function importOpml(file: ArrayBuffer): Promise<void> {
  await client.post(`${BASE}/subscription/import`, file, { headers: { 'Content-Type': 'application/xml' } });
}

// Rename a label / tag
export async function renameTag(oldTag: string, newTag: string): Promise<void> {
  return postSigned('/rename-tag', () => {
    const params = new URLSearchParams();
    params.append('s', oldTag);
    params.append('dest', newTag);
    return params;
  });
}

// Delete a label / tag
export async function deleteTag(tagId: string): Promise<void> {
  return postSigned('/disable-tag', () => {
    const params = new URLSearchParams();
    params.append('s', tagId);
    return params;
  });
}

// Add/remove a label on articles
export async function setArticleLabel(
  itemIds: string | string[],
  labelId: string,
  add = true
): Promise<void> {
  return editTag(itemIds, add ? labelId : null, add ? null : labelId);
}
