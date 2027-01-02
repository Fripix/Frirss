import { create } from 'zustand';
import { isOffline } from '../lib/network';
import { nextUnreadView, orderSidebarCategories, UNCATEGORIZED } from '../lib/sidebarOrder';
import { newestItemTimes } from '../lib/silentFeeds';
import { addFeedFailure, type AddFeedFailure } from '../lib/addFeedError';
import {
  getSubscriptionList,
  getUnreadCounts,
  getStreamContents,
  getStarredItems,
  markAsRead,
  markAsUnread,
  markAsStarred,
  removeStarred,
  markAllAsRead,
  getUnreadItemIds,
  fetchStreamPage,
  subscribeFeed,
  editFeed,
  unsubscribeFeed,
  getTagList,
  getStreamItemCount,
  COUNT_CAP,
  setArticleLabel,
  renameTag,
  deleteTag,
  itemIdsNewerThanEntry, getStreamIdsSince, getItemsByIds, newestItemId,
} from '../api/feeds';
import { isAllLabelsStream, provideActiveServer, provideAllLabelsSources } from '../lib/allLabelsStream';
import { isSavedCategory } from '../lib/savedCategories';
import { mutedMatcher, type MutedWhere } from '../lib/mutedWords';
import { entryIdUsec, exclusiveOlderThanEntryId, greaderEntryId, isOlderEntry, newestEntryId } from '../lib/entryId';
import { pendingUndo, type UndoRest } from '../lib/pendingUndo';
import { continuationAfterRemoval } from '../lib/removedFeedContinuation';
import { unreadPageStart } from '../lib/unreadPageStart';
import { articleHaystack, parseQuery, matchesTerms } from '../lib/searchMatch';
import { previewText } from '../lib/articlePreview';
import { createWriteSerial } from '../lib/writeSerial';
import { scanErrorKind } from '../lib/scanError';
import {
  createCorpus, addPage, corpusIsUsable, corpusMatches, matchPage, newerEntries, prependEntries,
  patchCorpusArticle, patchCorpusByEntry, inEntryRange, applyArticlePatch, withLabel,
  type Corpus, type CorpusEntry, type ArticlePatch, type EntryRange,
} from '../lib/searchCorpus';
import { canMarkAllRead, countUpTo, OLDER_DAYS, olderThanBound, type MarkAllDays } from '../lib/markAllRead';
import { afterReadChange, afterMembershipChange, type SpecialUnread } from '../lib/specialUnread';
import { labelUnreadFromServer, afterLabelMembershipChange } from '../lib/labelUnread';
import { useAuthStore } from './authStore';
import { jwtUserId } from '../lib/jwtUserId';
import { isBackendAuthFailure } from '../lib/loginErrors';
import { isFreshrssRefusal, isOuterRefusal } from '../lib/upstreamMark';
import { PortalPageError } from '../lib/outerAuth';
import { useUiStore, isUnreadOnly } from './uiStore';
import { effectiveOrder, effectiveListOrder, type ListOrder } from '../lib/effectiveOrder';
import { effectiveAutoExtract } from '../lib/effectiveAutoExtract';
import { worthAutoExtracting } from '../lib/extractFailures';
import { categoryStreamFeedIds, homeStreamId, mainStreamFeedIds, READING_LIST_STREAM } from '../lib/mainStream';
import type { HomeEntry } from '../lib/unreadScope';
import { dropExtracts, peekExtract, getExtract, getOutdatedExtract, putExtract, pinExtract, unpinExtractsExcept } from '../lib/extractCache';
import { articleFind, listGet, listPut, listsPatch, listEvictOlderThan, listsWithoutSource, subsGet, subsPut, countsGet, countsPut, labelsGet, labelsPut, queueGet, queuePut, clearOfflineViews } from '../lib/offlineStore';
import { computeRefreshDelta, type RefreshDelta } from '../lib/refreshDelta';
import { countNewInView, viewFeedIds, arrivalsLeftAfterPage } from '../lib/newArticles';
import { isValidCategoryName } from '../lib/feedCategories';
import { nameOf, nameOwners, takenBy, userLabels } from '../lib/labelNames';
import { newCategoryChoice } from '../lib/addFeedCheck';
import {
  actionKey, mergeAction, isNetworkFailure, shouldRetry, hadNoAnswer, replayOrder, MAX_UNANSWERED_IN_A_ROW,
  type QueuedAction, type QueuedActionType,
} from '../lib/actionQueue';
import { createFlyingGestures } from '../lib/flyingGestures';
import { articleImageUrls, imageBudget, prioritizeForOffline } from '../lib/offlineImages';
import { DAY_MS, droppedByChoice, isFeedKept, retentionDays } from '../lib/offlineChoice';
import { PREP_BUSY_RETRY_DELAYS_MS, waitUnless } from '../lib/prepBusyRetry';
import { getStorageEstimate } from '../lib/storageEstimate';
import { cacheImages, pruneImages } from '../lib/imageCache';
import { nextPhase, shouldTriggerRealRefresh, POLL_INTERVAL_MS, type RefreshPhase } from '../lib/refreshPolling';
import { shouldLeaveList } from '../lib/removeOnRead';
import { shouldTopUpAfterRemoval } from '../lib/listTopUp';
import { listCanScroll } from '../lib/listOverflow';
import { planRowRestore } from '../lib/rollbackRow';
import { writeFailureNotice } from '../lib/writeFailureNotice';
import { canLoadMore, shouldReportInvisibleProgress } from '../lib/listPagination';
import { createWarmRunner } from '../lib/warmSchedule';
import { startActualize, getActualizeStatus, type ActualizeJob } from '../api/backend';
import { fromFreshrssTitle, fromFreshrssName } from '../lib/freshrssText';
import { canRandomView, drawIds, inDrawOrder, randomCutoffUsec, randomViewKey, RANDOM_MAX_IDS } from '../lib/randomDraw';
import { createLocalWrites, applyField, LOCAL_WRITE_TTL_MS, type WriteField } from '../lib/localWrites';
import { createKeptCounts } from '../lib/keptCounts';
import { mergeRefreshedPage, appendPage, keepOpenRow, nothingBeyondTail, duplicatePageLimit, dropGoneRows } from '../lib/refreshMerge';
import { arrivalSec, decodePublishedCursor } from '../lib/publishedOrder';
import { isValidTime } from '../utils/exactDate';
import { publishedRange } from '../lib/publishedRange';
import {
  viewListKey, viewListKeys, parseViewKey, preparedListKey, READ_LATER_LABEL, fallbackSources, offlineViewList, markStreamRead, PREPARED_MAX,
  type ViewAddress, type ViewList, type StoredView, type OfflineView, type OfflineSources,
} from '../lib/viewLists';
import type {
  Article,
  Subscription,
  FeedCategory,
  Tag,
  Filter,
  GReaderItem,
  GReaderStream,
} from '../types';

export { READ_LATER_LABEL };

// Default page size for article streams.
// Smaller pages load far faster (FreshRSS returns full content per item);
// infinite scroll fetches more on demand.
const PAGE_SIZE = 50;

/**
 * Taille d'une tranche de balayage de recherche.
 * Mesuré : 1 000 articles en ~830 ms, ~2 Mo. `PAGE_SIZE` reste la taille des
 * tranches VISIBLES (résultats rendus d'un coup) — deux constantes à 50 dans
 * ce même fichier seraient un doublon.
 */
const SCAN_PAGE = 1000;

/** Le seul corpus gardé — celui du dernier périmètre balayé. */
let searchCorpus: Corpus | null = null;
/**
 * Jeton du balayage courant. Toute nouvelle recherche, tout arrêt, tout
 * changement de serveur l'incrémente : la boucle en vol se voit périmée et rend
 * la main sans rien écrire. Même garde que `countsEpoch` pour les compteurs.
 */
let scanToken = 0;
/** Les mots du balayage en cours, pour que `retrySearch` reprenne les mêmes. */
let scanTerms: string[] = [];

export function __resetSearchStateForTests(): void {
  searchCorpus = null;
  scanToken = 0;
  scanTerms = [];
}

/**
 * Le corpus n'appartient qu'au serveur qui l'a produit — et qu'à la session
 * FriRSS qui l'a balayé : il est aussi libéré à la déconnexion (abonnement à
 * `useAuthStore`, en bas de ce fichier), un autre compte pouvant ouvrir le
 * même navigateur.
 */
export function dropSearchCorpus(): void {
  searchCorpus = null;
  scanToken++;
}

/**
 * Répercute une écriture locale (lu, favori, à lire plus tard, étiquette) sur
 * le corpus gardé ET sur `searchResults` — le point unique pour les deux.
 * Sans le second, « Afficher plus » recopiait les résultats d'avant l'écriture
 * et une coche posée dans les résultats se défaisait à la tranche suivante.
 */
function patchSearchCorpus(id: string, patch: ArticlePatch): void {
  if (searchCorpus) searchCorpus = patchCorpusArticle(searchCorpus, id, patch);
  const { searchResults } = useFeedStore.getState();
  if (!searchResults.some((a) => a.id === id)) return;
  useFeedStore.setState((s) => ({
    searchResults: s.searchResults.map((a) => (a.id === id ? applyArticlePatch(a, patch) : a)),
  }));
}

/** Répercute un marquage de plage sur le corpus gardé, s'il y en a un, et sur ses résultats. */
function patchSearchCorpusByEntry(
  bound: EntryRange,
  patch: Partial<Article>,
  exclude?: (id: string) => boolean,
): void {
  if (!searchCorpus) return;
  searchCorpus = patchCorpusByEntry(searchCorpus, bound, patch, exclude);
  // Les résultats sont des articles du corpus : même critère, même exclusion.
  if (!useFeedStore.getState().searchResults.length) return;
  const touche = (id: string) => inEntryRange(bound, id) && !exclude?.(id);
  useFeedStore.setState((s) => ({
    searchResults: s.searchResults.map((a) => (touche(a.id) ? { ...a, ...patch } : a)),
  }));
}

// Lazy (dynamic) import of i18n, not a static one at the top of the file:
// `feedStore.ts` is imported by nearly every component, and a static import
// of `../i18n` ran its `i18n.init()` as soon as the module loaded — including
// in isolated component tests that stub `react-i18next` without
// `initReactI18next`. In the real app `../i18n` is already loaded by
// `main.tsx` well before a click is possible, so this dynamic import resolves
// from cache — no real cost.
// `renew` : le même message déjà à l'écran laisse sa place, au lieu de s'empiler.
async function pushI18nToast(key: string, opts?: { tone: 'error' }, renew = false): Promise<void> {
  const { default: i18n } = await import('../i18n');
  const { toasts, dismissToast, pushToast } = useUiStore.getState();
  const message = i18n.t(key);
  if (renew) toasts.filter((t) => t.message === message).forEach((t) => dismissToast(t.id));
  pushToast(message, opts);
}

/**
 * Dire à l'utilisateur qu'une écriture d'article n'est pas passée.
 *
 * Le ✓ retire la ligne avant la réponse de FreshRSS : sans ce message, un
 * échec est indiscernable d'une réussite jusqu'au prochain rechargement, où
 * tout ce qu'on croyait avoir lu revient non lu. `writeFailureNotice`
 * (`src/lib/writeFailureNotice.ts`) décide seul s'il faut parler et de quoi ;
 * le hors-ligne véritable reste muet, le bandeau global le couvre déjà.
 */
async function notifyWriteFailure(err: unknown): Promise<void> {
  const notice = writeFailureNotice({
    networkFailure: isNetworkFailure(err),
    online: !isOffline(),
  });
  if (!notice) return;
  await pushI18nToast(
    notice === 'refused' ? 'toast.markFailed' : 'toast.markQueued',
    { tone: 'error' },
  );
}

/**
 * Un favori, une étiquette, « À lire plus tard » ou la lecture d'un article
 * ouvert, refusés et remis comme avant : l'étoile s'éteignait sans un mot
 * (mot de passe d'API changé). Une panne de réseau n'arrive pas ici, elle met
 * en file. Notre propre session refusée non plus : l'écran de connexion le dit.
 * Serveur quitté depuis (`scope`) : rien, le message parlerait du suivant.
 */
async function notifyUndone(err: unknown, scope: string): Promise<void> {
  if (isBackendAuthFailure(err) || offlineScope() !== scope) return;
  await pushI18nToast('toast.changeUndone', { tone: 'error' }, true);
}

/**
 * Même décision que `notifyWriteFailure`, pour un marquage de PLAGE
 * (`markReadRelative`) plutôt qu'une ligne : le refus ne se dit que si le
 * serveur a répondu, le hors-ligne véritable reste muet. Seul le texte
 * change — « ces articles » (`toast.markRangeFailed`), pas « cet article : sa
 * ligne a été remise », qui décrit le rollback d'une seule ligne.
 *
 * Le plafond du proxy (429, `FRIRSS_PROXY_RATE_LIMIT`) est écarté AVANT cette
 * décision : `writeFailureNotice` le rangerait sous « refus » (un 429 n'est
 * ni un 5xx ni une absence de réponse, donc `isNetworkFailure` dit faux), ce
 * qui mentirait deux fois — le serveur n'a pas refusé, il a demandé de
 * ralentir, et la plupart des lots ont déjà été acceptés au moment où il le
 * demande. `scanErrorKind` (`src/lib/scanError.ts`) porte déjà cette
 * distinction pour le balayage de recherche ; on la réutilise ici plutôt que
 * d'en écrire une deuxième.
 */
async function notifyRangeFailure(err: unknown): Promise<void> {
  if (scanErrorKind(err) === 'rate-limit') {
    await pushI18nToast('toast.markRangeThrottled', { tone: 'error' });
    return;
  }
  const notice = writeFailureNotice({
    networkFailure: isNetworkFailure(err),
    online: !isOffline(),
  });
  if (!notice) return;
  await pushI18nToast(
    notice === 'refused' ? 'toast.markRangeFailed' : 'toast.markQueued',
    { tone: 'error' },
  );
}

// ── Shared stream resolver ──────────────────────────────────────────
// All three loaders (initial, load-more, silent refresh) resolve the
// right FreshRSS stream the same way; this keeps that logic in one place.
async function fetchArticleStream(
  filter: Filter,
  selectedFeed: Subscription | null,
  count: number,
  continuation: string | null,
  cacheOnly = false,
  // Préchargement : la lecture triée par publication s'en tient à une lecture
  // (`singleRead`, voir `getStreamContents`). Absente sinon : les requêtes
  // ordinaires restent celles d'avant.
  singleRead = false
): Promise<GReaderStream | null> {
  // The view's order travels with every page, including the SWR first paint:
  // the server cache keys on the full URL, so the two orders never mix.
  const order = viewOrder(selectedFeed);
  // Toute lecture d'ici est celle de la liste affichée, sauf le préchargement.
  const once = singleRead ? { singleRead } : { shown: true };
  // Global starred — dedicated API
  if (filter === 'starred' && !selectedFeed) {
    return getStarredItems(count, continuation, cacheOnly, order, !singleRead);
  }
  // Read Later — label stream
  if (filter === 'readlater') {
    return getStreamContents(READ_LATER_LABEL, count, continuation, null, { cacheOnly, order, ...once });
  }
  // Specific feed, or the home view — the main stream when FreshRSS knows
  // about feed visibility, the whole reading-list otherwise.
  const streamId = selectedFeed
    ? selectedFeed.id
    : homeStreamId(useFeedStore.getState().subscriptions);
  // Server-side filtering: exclude read items when showing unread only
  const excludeTag = filter === 'unread' ? 'user/-/state/com.google/read' : null;
  const result = await getStreamContents(streamId, count, continuation, excludeTag, { cacheOnly, order, ...once });
  if (result == null) return null; // cache miss (cacheOnly)
  // Starred within a specific feed — filter client-side
  if (filter === 'starred' && selectedFeed) {
    result.items = result.items.filter((item) =>
      item.categories?.some((c) => c.endsWith('/state/com.google/starred'))
    );
  }
  return result;
}

const UNREAD_HOP_LIMIT = 10;
/**
 * La page qui suit `continuation`. Sous « Non lus », son point de départ se
 * décide d'après ce qui est affiché : jusqu'à la 1.31.0, FreshRSS jette le
 * premier article d'une suite sans vérifier que c'est la borne, et sautait un
 * non-lu quand elle avait été lue (`unreadPageStart`). Une seule requête, sauf
 * quand la page n'apporte rien après la suite (plus d'une page d'arrivées, ou
 * de lectures que FreshRSS n'a pas reçues) : on continue depuis SA suite, que
 * FreshRSS vient de donner pour non lue. Au-delà de `UNREAD_HOP_LIMIT` pages,
 * la suite de la liste est demandée telle quelle, comme avant.
 */
async function fetchNextPage(filter: Filter, selectedFeed: Subscription | null, continuation: string | null): Promise<GReaderStream | null> {
  const order = viewOrder(selectedFeed);
  const start = filter === 'unread' && order !== 'published'
    ? unreadPageStart({ continuation, articles: useFeedStore.getState().articles, ascending: order === 'oldest' })
    : null;
  if (start) {
    let from = start.from;
    for (let hop = 0; hop < UNREAD_HOP_LIMIT; hop++) {
      const page = await fetchArticleStream(filter, selectedFeed, PAGE_SIZE, from);
      const items = (page?.items ?? []).filter((item) => start.isBeyond(item.id));
      if (!page || items.length || page.continuation === null) return page && { ...page, items };
      // La vue a changé : `loadMore` jettera la page, inutile d'en lire d'autres.
      if (useFeedStore.getState().continuation !== continuation) return null;
      from = page.continuation;
    }
  }
  return fetchArticleStream(filter, selectedFeed, PAGE_SIZE, continuation);
}

// ── Client-side memory cache ─────────────────────────────────────────
// Keeps recently-opened views in memory so switching back is instant (0 ms,
// no round-trip, no empty flash). Revalidated live on every load. Bounded
// (LRU-ish) and cleared on server switch / logout.
const MEM_CACHE_MAX = 60; // room for prefetched feed views alongside active ones
const memCache = new Map<string, StoredView>();
/**
 * Les vues dont la liste affichée a été construite hors ligne
 * (`offlineViewList`, `rebuilt`). Elle n'a rien d'une lecture du serveur : rangée
 * sous la clé de la vue par un geste, elle s'y figeait, tronquée, sans page
 * suivante, et la préparation suivante ne l'atteignait plus. Rendues à leur clé
 * par la première vraie réponse.
 */
const rebuiltViews = new Set<string>();
/**
 * Order in effect for a view — the only reader of the global + per-feed settings.
 * Le critère de tri s'y ajoute : `published` est une autre liste que `newest`.
 */
function viewOrder(feed: Subscription | null): ListOrder {
  const ui = useUiStore.getState();
  const order = effectiveOrder(ui.articleOrder, ui.feedSettings, feed?.id, useAuthStore.getState().activeServerId);
  return effectiveListOrder(order, ui.articleSort);
}
// The order is part of the view: the same feed read from the other end is
// another list, in memory and in the offline store alike. So are the account
// and the server (`offlineScope`): `feed/12` names another feed elsewhere,
// and a response from the server just left must not land in this one's view,
// memory cache or offline store (relecture 1.8.0).
const viewAddress = (feed: Subscription | null, filter: Filter): ViewAddress =>
  ({ scope: offlineScope(), feedId: feed?.id || '', filter, order: viewOrder(feed) });
const viewKey = (feed: Subscription | null, filter: Filter) => viewListKey(viewAddress(feed, filter));

/**
 * `listReceptionOrder` pour une liste montrée dans cette vue. Seule la date de
 * publication peut se dire « pas triée » ; une recherche et un tirage ont leur
 * propre ordre. Une vue qui n'est pas `published` alors que le réglage l'est,
 * c'est « Plus anciens d'abord » : en ordre de réception, toujours.
 */
function receptionFlag(
  s: { selectedFeed: Subscription | null; searchQuery: string; randomView: boolean },
  list: { receptionOrder?: true } | null | undefined,
): boolean {
  if (useUiStore.getState().articleSort !== 'published' || s.searchQuery || s.randomView) return false;
  return viewOrder(s.selectedFeed) !== 'published' || !!list?.receptionOrder;
}
/** Une liste à garder, avec son état de réception seulement s'il est vrai. */
const keptList = (articles: Article[], continuation: string | null, receptionOrder: boolean | undefined, bound?: string | null): ViewList =>
  ({ articles, continuation, ...(receptionOrder ? { receptionOrder: true } : {}), ...(bound ? { bound } : {}) });

/**
 * Jusqu'où va une première page (`ViewList.bound`) : ce que FreshRSS avait de
 * plus récent, si elle le dit. « Plus anciens d'abord », une page suivie d'une
 * autre l'ignore : `null`, et jamais la plus récente de ses lignes, qui
 * laisserait non lu tout ce qui n'est pas chargé (`learnBound`).
 */
const pageBound = (page: GReaderStream): string | null => page.newest ?? null;
const newestRow = (rows: readonly Article[]): string | null => newestEntryId(rows.map((a) => a.id));
/**
 * La borne de la liste affichée ne redescend jamais : sous Non lus, la relecture
 * ne porte plus un article lu à la main, qui reste connu de l'utilisateur.
 */
const higherBound = (a: string | null, b: string | null): string | null => newestEntryId([a, b]);
/**
 * Des lignes viennent d'être montrées en bas d'une liste « plus anciens
 * d'abord » : la borne va jusqu'à elles. Inconnue, elle le reste, sauf si la
 * liste va jusqu'au bout.
 */
const boundWithRows = (bound: string | null, rows: readonly Article[], ended: boolean): string | null =>
  (bound === null && !ended ? null : higherBound(bound, newestRow(rows)));

/**
 * Le temps laissé à une vue avant de demander sa borne : en passant vite d'un
 * flux à l'autre, aucune demande ne part. Les lectures se suivent une par une
 * (`proxyReadUrl`), chacune retarderait la suivante.
 */
const BOUND_PAUSE_MS = 300;
/** La demande de borne de la vue affichée, une seule à la fois. `asked` : elle est partie. */
interface BoundAsk { key: string; abort: AbortController; asked: Promise<string | null> | null; held: boolean }
let boundAsk: BoundAsk | null = null;

/** La vue change, ou se relit : sa demande ne sert plus, sauf à un « Tout lu » qui l'attend. */
function dropBoundAsk(): void {
  if (boundAsk && !boundAsk.held) boundAsk.abort.abort();
  boundAsk = null;
}

/**
 * « Plus anciens d'abord » : demander à FreshRSS son article le plus récent (une
 * référence, sans contenu), une fois la page à l'écran et la vue restée
 * affichée. Refusée, la borne reste inconnue : « Tout lu » la redemandera.
 */
function learnBound(): void {
  const s = useFeedStore.getState();
  const { selectedFeed: feed, filter } = s;
  const key = viewKey(feed, filter);
  if (s.loading || s.revalidating) return; // la page d'abord : elle repassera ici
  if (s.listBound !== null || s.searchQuery || s.randomView || s.savedList || !canMarkAllRead(filter) || viewOrder(feed) !== 'oldest') return;
  if (boundAsk?.key === key) return;
  dropBoundAsk();
  const scope = offlineScope();
  const ask: BoundAsk = { key, abort: new AbortController(), asked: null, held: false };
  boundAsk = ask;
  const current = () => boundAsk === ask && offlineScope() === scope;
  setTimeout(() => {
    if (!current()) return;
    const then = useFeedStore.getState();
    // Un « Tout lu » l'a apprise, ou un tirage a pris l'écran : plus rien à demander.
    if (then.listBound !== null || then.randomView) { boundAsk = null; return; }
    const streamId = resolveSearchStreamId(feed, filter, then.subscriptions);
    ask.asked = newestItemId(streamId, filter === 'unread' ? 'user/-/state/com.google/read' : null, ask.abort.signal)
      .then((id) => id ?? '0', () => null);
    void ask.asked.then((id) => {
      if (!current()) return;
      boundAsk = null;
      const now = useFeedStore.getState();
      if (id === null || now.listBound !== null) return;
      useFeedStore.setState({ listBound: higherBound(id, newestRow(viewRows(now))) });
      const kept = memGet(key);
      if (!kept) return;
      const bound = higherBound(id, newestRow(kept.articles));
      memCache.set(key, { ...kept, ...(bound ? { bound } : {}) });
      listPut(key, kept.articles, kept.continuation, kept.at, kept.receptionOrder, bound).catch(() => {});
    });
  }, BOUND_PAUSE_MS);
}
/** Les lignes de la vue ; pendant une recherche, celles de la vue recouverte, pas les résultats. */
const viewRows = (s: FeedState): readonly Article[] =>
  (s.searchQuery ? memGet(viewKey(s.selectedFeed, s.filter))?.articles ?? [] : s.articles);

/**
 * La liste est-elle tout en haut ? Publiée par `ArticleList` à chaque
 * défilement, remise à vrai quand la vue change. Une liste triée par
 * publication ne se remplace au retour d'onglet que là (`silentRefresh`) :
 * ailleurs, des lignes changeraient de place sous les yeux. Pas un état
 * réactif : personne n'a à se redessiner quand elle change.
 */
let listAtTop = true;
export function noteListAtTop(atTop: boolean): void {
  listAtTop = atTop;
}

/**
 * La vue affichée est-elle triée par date de publication ? Pour le geste
 * « tirer pour recharger » : une telle liste ne se recoud pas par le haut, la
 * relecture discrète n'y fait rien entrer quand elle est défilée ou qu'un
 * article est ouvert. Le geste la recharge alors, comme la pastille.
 */
export function viewSortsByPublication(): boolean {
  return viewOrder(useFeedStore.getState().selectedFeed) === 'published';
}

/**
 * Compte et serveur actifs. Tout ce qui est gardé pour le hors ligne (listes,
 * barre latérale) leur est rangé : un navigateur sert plusieurs comptes et
 * plusieurs serveurs, et les numéros de flux (`feed/12`) se recouvrent d'un
 * serveur à l'autre. Sans cela, le compte suivant voyait les abonnements et
 * l'accueil du précédent, et un serveur servait les listes d'un autre.
 */
function offlineScope(): string {
  return scopeOf(useAuthStore.getState());
}
/**
 * Le compte vient du jeton d'abord, comme `prefsSync` : au retour SSO,
 * `backendUser` reste nul tant que `getMe` n'a pas abouti — souvent pendant
 * une panne, justement — et les actions mises en file sous `@1` ne passaient
 * plus le filtre du rejeu une fois l'utilisateur connu (`7@1`).
 */
function accountOf(auth: Pick<AuthSnapshot, 'backendToken' | 'backendUser'>): string {
  return String(jwtUserId(auth.backendToken) ?? auth.backendUser?.id ?? '');
}
function scopeOf(auth: AuthSnapshot): string {
  return `${accountOf(auth)}@${auth.activeServerId ?? ''}`;
}
type AuthSnapshot = Pick<ReturnType<typeof useAuthStore.getState>, 'backendToken' | 'backendUser' | 'activeServerId'>;
const storedKey = (key: string) => `${offlineScope()}|${key}`; // la barre latérale (les listes passent par `viewKey`)

// A category is opened as its Google Reader label stream (user/-/label/Name).
// When such a stream is the selected "feed", the view aggregates every feed in
// the category — so the article list should behave like the multi-source
// "all feeds" view (show per-article source), not a single feed.
export const isCategoryStreamId = (id?: string | null): boolean =>
  !!id && (id.startsWith('user/-/label/') || isAllLabelsStream(id));

const STARRED_STREAM = 'user/-/state/com.google/starred';

// The Google Reader stream a search should be scoped to, matching the current
// view: the selected feed/category, else the active filter's stream, else the
// whole reading-list (the "all feeds" view — search everywhere).
export function resolveSearchStreamId(
  selectedFeed: Subscription | null,
  filter: Filter,
  subscriptions: readonly Subscription[] = [],
): string {
  if (filter === 'readlater') return READ_LATER_LABEL;
  if (filter === 'starred' && !selectedFeed) return STARRED_STREAM;
  if (selectedFeed) return selectedFeed.id;
  // Home: the same stream the list is loaded from, so a search, a range
  // mark and "mark all" never reach a feed the home view does not show.
  return subscriptions.length ? homeStreamId(subscriptions) : READING_LIST_STREAM;
}
function memGet(key: string): StoredView | undefined {
  return memCache.get(key);
}
function memSet(key: string, data: ViewList): void {
  rebuiltViews.delete(key);
  memCache.delete(key);
  memCache.set(key, { ...data, at: Date.now() });
  if (memCache.size > MEM_CACHE_MAX) {
    const oldest = memCache.keys().next().value;
    if (oldest !== undefined) memCache.delete(oldest);
  }
}
// A recent article URL for a feed, from any cached view — used to resolve a
// feed's real website when its htmlUrl is unusable (see feedSiteUrl / "Open
// site"). Feeds with unread items are prefetched at startup, so this is usually
// populated by the time the user opens a feed's menu.
export function getSampleArticleUrl(feedId: string): string | undefined {
  for (const view of memCache.values()) {
    for (const a of view.articles) {
      if (a.sourceId === feedId && a.url) return a.url;
    }
  }
  return undefined;
}
// Une liste gardée vient de changer sous un geste : elle est à jour de ce geste,
// ce que dit sa date, face à une préparation plus ancienne (`offlineViewList`).
function memPatch(key: string, view: StoredView, articles: Article[]): void {
  memCache.set(key, { ...view, articles, at: Date.now() });
}
// Reflect a read/unread change in EVERY cached view, so coming back to any of
// them (from the memory cache) shows the current state instead of the stale
// list captured at load time.
function memMarkRead(articleId: string, read: boolean): void {
  for (const [key, view] of memCache) {
    let changed = false;
    const articles = view.articles.map((a) => {
      if (a.id === articleId && a.read !== read) { changed = true; return { ...a, read }; }
      return a;
    });
    if (changed) memPatch(key, view, articles);
  }
}
// Retirer une ligne du cache mémoire de TOUTES les vues portant un filtre
// donné. Sans cela, un retrait ne dure que le temps de la vue : `loadArticles`
// repeint depuis ce cache et pose `loading: !cached`, donc y revenir
// réaffichait la ligne retirée, sans spinner et sans limite de temps hors
// ligne. Le filtre est lu dans la clé, ordre inverse compris (`parseViewKey`) :
// un simple suffixe `:unread` manquait les vues en « plus anciens d'abord ».
//
// Générique parce que DEUX écrivains retirent une ligne : le ✓ sous « Non
// lus » (`toggleRead`) et le retrait de l'étiquette depuis « À lire plus
// tard » (`toggleReadLater`). Le second avait été oublié — même défaut, même
// symptôme.
function memRemoveFromViews(articleId: string, filter: Filter): void {
  for (const [key, view] of memCache) {
    if (parseViewKey(key)?.filter !== filter) continue;
    const articles = view.articles.filter((a) => a.id !== articleId);
    if (articles.length !== view.articles.length) memPatch(key, view, articles);
  }
}
// Ce qu'un « Tout lu » réussi change aux AUTRES vues du même flux, et à l'accueil.
// FreshRSS a tout marqué dans le flux : pas besoin de la liste des identifiants,
// le flux des articles suffit, et le relevé peut d'ailleurs avoir échoué.
//
// `marked` est le flux marqué (vide pour l'accueil), `sourceIds` les flux qu'il
// couvre. `whole` ne vaut que pour « Tous » et « Non lus » : Favoris et À lire
// plus tard traversent les flux, et leurs lignes d'un flux gardé hors de
// l'accueil n'ont pas été marquées.
//
// En mémoire, toutes les vues de la portée. Hors ligne, celles du flux marqué, sa
// liste préparée comprise, et de l'accueil : lire une liste de préparation par
// flux pour un « Tout lu » de l'accueil chargerait des centaines de listes, pour
// un état qu'une relecture en ligne remet d'aplomb.
function markStreamReadInViews(marked: string, sourceIds: ReadonlySet<string>, skipKey: string | null, upTo: string | null): void {
  const scope = offlineScope();
  const patch = (v: ViewAddress) => ({
    whole: v.feedId === marked && (v.filter === 'all' || v.filter === 'unread'),
    sourceIds,
    drop: v.filter === 'unread',
    upTo,
  });
  for (const [key, view] of memCache) {
    const v = parseViewKey(key);
    if (!v || v.scope !== scope) continue;
    const articles = markStreamRead(view.articles, patch(v));
    if (articles !== view.articles) memPatch(key, view, articles);
  }
  void (async () => {
    for (const feedId of new Set([marked, ''])) {
      for (const filter of ['all', 'unread', 'starred', 'readlater'] as const) {
        for (const order of ['newest', 'oldest', 'published'] as const) {
          const v: ViewAddress = { scope, feedId, filter, order };
          const key = viewListKey(v);
          if (key === skipKey) continue;
          const stored = await listGet(key);
          // Rien sous une portée quittée : ses vues viennent peut-être d'être effacées.
          if (offlineScope() !== scope) return;
          if (!stored) continue;
          const articles = markStreamRead(stored.articles, patch(v));
          if (articles !== stored.articles) await listPut(key, articles, stored.continuation, undefined, stored.receptionOrder, stored.bound);
        }
      }
    }
    if (!marked) return;
    const key = preparedListKey(scope, marked);
    const stored = await listGet(key);
    if (!stored || offlineScope() !== scope) return;
    const articles = markStreamRead(stored.articles, { whole: true, sourceIds, drop: false, upTo });
    // Sa date reste celle de sa lecture : un « Tout lu » ne la fait pas passer
    // devant une liste visitée après elle.
    if (articles !== stored.articles) await listPut(key, articles, null, stored.cachedAt);
  })().catch(() => {});
}
/** Les flux qu'un « Tout lu » couvre, vu de la vue marquée. */
function markedSources(feed: Subscription | null, subscriptions: readonly Subscription[]): Set<string> {
  if (!feed) return new Set(mainStreamFeedIds(subscriptions));
  if (!isCategoryStreamId(feed.id)) return new Set([feed.id]);
  return new Set(categoryStreamFeedIds(subscriptions, feed.id));
}
/**
 * Ce qu'une vue sert hors ligne : la liste de `offlineViewList`, dans laquelle
 * `loadArticles` et la recherche lisent la même chose. Pour une même source, la
 * mémoire d'abord et le disque seulement si elle manque : un « Tout lu » de
 * l'accueil patche la première et pas les listes des flux sur le second. Comparer
 * leurs longueurs allait à contre-sens : sous Non lus, la liste la plus à jour
 * est la plus courte. La mémoire est aussi le seul recours quand le stockage est
 * bloqué (navigation privée, quota).
 *
 * Tout ce que le registre connaît s'applique (`since` à 0) : une liste rangée
 * n'est pas une réponse partie après un geste, elle n'a pas le dernier mot.
 *
 * Une liste dont toutes les lignes sont filtrées reste une réponse : « Non lus »
 * affiche alors « tout est lu », et non un échec de chargement.
 */
async function offlineList(view: ViewAddress): Promise<OfflineView | null> {
  await ensureQueue();
  const read = async (address: ViewAddress): Promise<StoredView | undefined> => {
    const key = viewListKey(address);
    const cached = rebuiltViews.has(key) ? undefined : memGet(key);
    return cached ?? asStored(await listGet(key).catch(() => undefined));
  };
  const sources: OfflineSources = { own: await read(view) };
  if (!sources.own) {
    for (const source of fallbackSources(view)) {
      const list = await read(source);
      if (list) { sources.fallback = { list, source }; break; }
    }
  }
  if (view.feedId && (view.filter === 'all' || view.filter === 'unread')) {
    sources.prepared = asStored(await listGet(preparedListKey(view.scope, view.feedId)).catch(() => undefined));
  }
  return offlineViewList(view, sources, {
    overlay: (rows) => localWrites.overlay(view.scope, applyQueued(rows, view.scope), 0),
    stays: (row) => useFeedStore.getState().selectedArticle?.id === row.id,
  });
}
/**
 * Un article gardé hors ligne, par son numéro d'entrée. Le disque d'abord, qui
 * date ses listes ; la liste affichée et les vues en mémoire quand il n'a rien
 * (stockage bloqué). Sous le compte et le serveur actifs seulement : le même
 * numéro désigne un autre article ailleurs.
 */
async function keptArticle(decimalId: string): Promise<Article | undefined> {
  const scope = offlineScope();
  const wanted = (a: Article) => entryIdUsec(a.id) === decimalId;
  await ensureQueue();
  let kept = await articleFind(`${scope}|`, wanted) ?? useFeedStore.getState().articles.find(wanted);
  for (const [key, view] of memCache) if (!kept && key.startsWith(`${scope}|`)) kept = view.articles.find(wanted);
  return kept && localWrites.overlay(scope, applyQueued([kept], scope), 0)[0];
}
const asStored = (record: Awaited<ReturnType<typeof listGet>>): StoredView | undefined =>
  record && { ...keptList(record.articles, record.continuation, record.receptionOrder, record.bound), at: record.cachedAt ?? 0 };

// Re-persist the current view's list to the offline store after ANY optimistic
// change, so an offline return to it reflects the latest state. Longtemps
// appelé par les seuls chemins de lecture : le favori et « à lire plus tard »
// étaient donc perdus du cache, et un rechargement hors ligne les affichait
// dans leur état d'avant.
// Identité de la vue affichée : le flux, le filtre, et la recherche en cours.
// Le rollback d'un retrait optimiste s'en sert pour vérifier qu'il réinsère
// bien dans la liste d'où la ligne vient — `selectView` remplace `articles` en
// bloc, et une recherche aussi. La clé du cache (`viewKey`) ne suffit pas : une
// recherche ne change ni le flux ni le filtre, mais bien la liste à l'écran.
function viewIdentity(s: FeedState): string {
  return `${offlineScope()}|${s.selectedFeed?.id || ''}:${s.filter}:${s.searchQuery || ''}`;
}
function persistCurrentView(get: () => FeedState): void {
  const s = get();
  // `viewKey` ignore `searchQuery` : persister pendant une recherche
  // écrirait les résultats filtrés sous la clé de la vue nue, que le
  // prochain retour hors ligne sur ce flux resservirait comme s'il n'y avait
  // jamais eu de recherche.
  if (s.searchQuery) return;
  // Pareil pour un tirage : mélangé, il fausserait la lecture normale de la vue.
  if (s.randomView) return;
  // Une liste pas encore chargée n'est pas une liste vide : un geste sur l'article
  // ouvert, en sortant d'un tirage, écrasait la copie gardée par un `[]`.
  if (s.loading && !s.articles.length) return;
  const key = viewKey(s.selectedFeed, s.filter);
  // La mémoire aussi : elle passe avant le disque hors ligne (`offlineList`), et
  // seul l'état `read` la suivait. Un favori posé y était perdu.
  const cached = memGet(key);
  // Liste gardée montrée pendant un silence du serveur : une page qu'il a rendue
  // depuis est la bonne copie. Le geste s'y ajoute, les anciennes lignes jamais.
  if (showsLeftResults(s) && !cached) return;
  if ((s.savedList || showsLeftResults(s)) && cached) {
    const scope = offlineScope();
    const rows = localWrites.overlay(scope, applyQueued(cached.articles, scope), 0);
    memPatch(key, cached, rows);
    listPut(key, rows, cached.continuation, undefined, cached.receptionOrder, cached.bound).catch(() => {});
    return;
  }
  // La suite va avec ses lignes : gardée d'avant une relecture, elle sautait, au
  // retour sur la vue, les articles entre les deux.
  if (cached) memPatch(key, { ...cached, continuation: s.continuation, ...(s.listBound ? { bound: s.listBound } : {}) }, s.articles);
  if (rebuiltViews.has(key)) return;
  // Ni recherche ni tirage ici : pour une vue `published`, l'état affiché est
  // celui de la liste. Pour les autres, il ne se garde pas.
  const reception = viewOrder(s.selectedFeed) === 'published' && s.listReceptionOrder;
  listPut(key, s.articles, s.continuation, undefined, reception, s.listBound).catch(() => {});
}

// Incrémentée par un « Tout lu » : la page suivante en vol est celle d'une liste
// qui n'existe plus. Ni le flux ni le filtre n'ont changé, `viewIdentity` ne le
// voit pas.
let listGeneration = 0;

/**
 * Un « Lu en dessous » (ou au-dessus) en cours, ou fini depuis peu. La page
 * suivante, demandée avant lui, rapporte ses lignes non lues : absentes de la
 * liste au clic, le registre ne les connaît pas, et elles restaient en gras
 * alors que FreshRSS les a lues.
 */
interface RangeMark {
  view: string;
  covers: (a: Article) => boolean;
  /** Les lignes passées lues à l'écran ; un refus les rend. */
  taken: Set<string>;
  /** Le numéro du registre à la fin, `null` tant qu'il est en vol. */
  doneAt: number | null;
}
const rangeMarks = new Set<RangeMark>();
function readByRange(rows: Article[], view: string, since: number): Article[] {
  for (const mark of rangeMarks) {
    if (mark.view !== view || (mark.doneAt !== null && since > mark.doneAt)) continue;
    rows = rows.map((a) => {
      if (a.read || !mark.covers(a)) return a;
      if (mark.doneAt === null && !mark.taken.has(a.id)) { mark.taken.add(a.id); noteWrite(a.id, 'read', true); }
      return { ...a, read: true };
    });
  }
  return rows;
}

/**
 * Une recherche qu'on referme laisse ses résultats à l'écran jusqu'à la
 * réponse : ils ne sont pas la liste de la vue, et un geste dessus les rangeait
 * à sa place, seuls, mémoire et hors ligne.
 */
let leftResults: { view: string; ids: Set<string> } | null = null;
const noteLeftResults = (s: FeedState) => {
  leftResults = s.searchQuery ? { view: viewIdentity({ ...s, searchQuery: '' }), ids: new Set(s.articles.map((a) => a.id)) } : null;
};
const showsLeftResults = (s: FeedState) =>
  !!leftResults && leftResults.view === viewIdentity(s) && s.articles.every((a) => leftResults!.ids.has(a.id));
/**
 * Sans réponse au bout de ce délai, l'attente le dit (`serverSlow`). Au-delà
 * d'un chargement ordinaire, téléphone qui se réveille compris (1 à 3 s) : un
 * serveur sain ne montre jamais ce message. En deçà des 10 s où l'on renonce.
 */
export const SLOW_ANSWER_MS = 5000;
let slowTicket = 0;
/** Numéro du dernier `loadArticles` parti. */
let loadSeq = 0;
/** Pour quelle vue la liste gardée est montrée ; les chargements jusqu'à `load` ne la remplacent plus. */
let savedFor: { key: string; load: number } | null = null;

/** Une attente commence : elle se dira longue si rien n'est venu d'ici là. */
function watchSlowAnswer(): void {
  const ticket = ++slowTicket;
  const { selectedFeed, filter } = useFeedStore.getState();
  const view = viewAddress(selectedFeed, filter);
  const over = () => {
    const s = useFeedStore.getState();
    return ticket !== slowTicket || !s.loading || viewKey(s.selectedFeed, s.filter) !== viewListKey(view);
  };
  setTimeout(() => {
    if (over()) return;
    void offlineList(view).catch(() => null).then((kept) => {
      if (!over()) useFeedStore.setState({ serverSlow: kept?.articles.length ? 'kept' : 'none' });
    });
  }, SLOW_ANSWER_MS);
}

/**
 * Le serveur a rendu la vue pendant que la liste gardée est à l'écran. La page
 * est rangée telle quelle, avec sa suite, jamais mêlée aux lignes affichées ;
 * l'écran ne bouge pas et dit qu'elle attend. Identique à ce qui est affiché :
 * il n'y a rien à dire, la liste est à jour.
 */
function answerBehindSavedList(key: string, list: ViewList): void {
  memSet(key, list);
  listPut(key, list.articles, list.continuation, undefined, list.receptionOrder, list.bound).catch(() => {});
  useFeedStore.setState((s) => {
    const same = s.articles.length === list.articles.length && s.continuation === list.continuation
      && s.articles.every((a, i) => {
        const b = list.articles[i];
        return a.id === b.id && a.read === b.read && a.starred === b.starred && sameLabels(a.labels, b.labels);
      });
    return {
      savedList: same ? null : 'answered', serverRefused: false,
      ...(same ? { listReceptionOrder: receptionFlag(s, list), listBound: list.bound ?? null } : {}),
    };
  });
}
const sameLabels = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((l) => b.includes(l));

/** Articles ajoutés au plus par clic sur le bandeau, en fin de liste (`appendNewArticles`). */
const APPEND_NEW_MAX = 200;
/** Numéro de la dernière demande de page de suite (`loadMore`, R3T3-2). */
let loadMoreTicket = 0;
/**
 * Pages de doublons traversées d'affilée au plus dans une vue filtrée côté
 * client (favoris d'un flux), où la taille de la liste ne borne rien (RZ-02).
 */
const CLIENT_FILTERED_HOP_LIMIT = 40;

/**
 * La vue « plus anciens d'abord » a-t-elle quelque chose au-delà de son
 * dernier article ? Une référence d'identifiant, sans contenu (RO-03). Dans le
 * doute (échec, identifiant illisible), `true` : la suite est parcourue.
 * Les favoris d'un flux sont filtrés côté client : la question porte alors sur
 * tout le flux, ce qui ne peut que répondre « oui » à tort, jamais « non ».
 */
async function viewHasBeyond(filter: Filter, feed: Subscription | null, rows: readonly Article[]): Promise<boolean> {
  try {
    const streamId = resolveSearchStreamId(feed, filter, useFeedStore.getState().subscriptions);
    const newest = await newestItemId(streamId, filter === 'unread' ? 'user/-/state/com.google/read' : null);
    return !nothingBeyondTail(rows, newest);
  } catch {
    return true;
  }
}

// Les écritures locales récentes : une réponse partie avant l'une d'elles est
// recalée à son arrivée (`src/lib/localWrites.ts`). Le rang de départ se prend
// AVANT l'appel réseau, comme `beginCountsReading` pour les compteurs.
const localWrites = createLocalWrites();
const noteWrite = (id: string, field: WriteField, value: boolean) => {
  localWrites.record(offlineScope(), id, field, value);
  // Relu : un marquage de masse en cours n'a plus à le rendre non lu.
  if (field === 'read' && value) for (const since of unreadSinceMarkAll.keys()) since.delete(id);
};
/** Une écriture déjà confirmée : elle ne passe pas par le vol. */
function noteConfirmed(scope: string, id: string, field: WriteField, value: boolean): void {
  localWrites.record(scope, id, field, value);
  localWrites.touch(scope, id, field);
}
const labelField = (labelId: string): WriteField => `label:${labelId}`;
/**
 * Les lignes d'une réponse, recalées. Une ligne qu'un geste a sortie de la vue
 * (✓ sous Non lus, retrait d'« À lire plus tard ») n'y revient pas ; celle qui y
 * est encore y reste, comme l'article ouvert sous Non lus, qui ne disparaît pas
 * sous les yeux de qui le lit.
 */
function reconcile(articles: Article[], filter: Filter, since: number): Article[] {
  const scope = offlineScope();
  const keep = (row: Article) => {
    const left = (filter === 'unread' && row.read)
      || (filter === 'readlater' && !row.labels?.includes(READ_LATER_LABEL));
    if (!left) return true;
    const s = useFeedStore.getState();
    return s.selectedArticle?.id === row.id || s.articles.some((a) => a.id === row.id);
  };
  return localWrites.overlay(scope, applyQueued(hideMutedArrivals(articles, keep), scope, keep), since, keep);
}

/**
 * L'article ouvert qu'une relecture ne rend plus. Sous Non lus : lu, c'est
 * pourquoi il en est sorti, sauf remis en non lu depuis le départ de cette
 * relecture (`since`). Ailleurs (favori retiré…), son absence ne dit rien de lu.
 */
const goneRead = (open: Article, since: number, filter: Filter): Article =>
  (filter === 'unread' ? { ...open, read: !putBackUnread(offlineScope(), [open], since).size } : open);
/** Au-delà de la fin de cette page : 50 arrivées l'en ont poussé, elle ne dit rien de lui. */
const beyondPage = (open: Article, page: readonly Article[], continuation: string | null, order: 'newest' | 'oldest'): boolean => {
  const last = page[page.length - 1];
  return continuation !== null && !!last && (order === 'oldest' ? isOlderEntry(last.id, open.id) : isOlderEntry(open.id, last.id));
};

/**
 * Relit Favoris et « À lire plus tard » (les cent premiers de chacun) et les
 * range pour le hors ligne. `null` pour une liste illisible, qui garde sa copie ;
 * `null` tout court quand le serveur ou le compte a changé entre-temps.
 * Les clés et la portée sont celles du départ : une bascule pendant la lecture
 * rangerait ceux du serveur quitté sous le nouveau.
 */
async function storeFavoriteLists(scope: string) {
  const starredKey = viewKey(null, 'starred');
  const readLaterKey = viewKey(null, 'readlater');
  const since = localWrites.mark();
  const [starred, readLater] = await Promise.all([
    getStarredItems(100).catch(() => null),
    getStreamContents(READ_LATER_LABEL, 100, null).catch(() => null),
  ]);
  if (offlineScope() !== scope) return null;
  const keep = async (key: string, filter: Filter, read: typeof starred) => {
    // Vide aussi : le dernier favori retiré ailleurs revenait hors ligne.
    if (!Array.isArray(read?.items)) return null;
    const articles = reconcile(read.items.map(normalizeArticle), filter, since);
    // Lue du plus récent au plus ancien : sous la clé de l'ordre inverse, elle se
    // range retournée, sans sa suite, qui va dans l'autre sens. Et en ordre de
    // réception : sous une clé `published`, elle le dit.
    const order = parseViewKey(key)?.order;
    if (order === 'oldest') await listPut(key, [...articles].reverse(), null);
    else await listPut(key, articles, read.continuation, undefined, order === 'published');
    return { articles, continuation: read.continuation };
  };
  return { starred: await keep(starredKey, 'starred', starred), readLater: await keep(readLaterKey, 'readlater', readLater) };
}

// ── Mots masqués ────────────────────────────────────────────────────
// FreshRSS n'a pas de recherche dans son API, et ses propres filtres n'y sont
// pas réglables : FriRSS examine donc lui-même ce qui arrive. Il marque lus les
// articles concernés AVANT de lire les compteurs, qui restent ainsi ceux de
// FreshRSS, justes partout. Seul ce qui est arrivé depuis `mutedUpTo` est
// examiné : un article remis en non lu le reste.

const READ_TAG = 'user/-/state/com.google/read';
/** Articles examinés, ou marqués, par requête. */
const MUTE_BATCH = 100;
/** Ce que les compteurs attendent au plus. Au-delà, ils sont relus après. */
const MUTE_WAIT_MS = 3_000;
/** … dont, pour les seuls réglages : trop lents, l'examen finit derrière. */
const PREFS_WAIT_MS = 1_000;

let muteMatch: { words: readonly string[]; where: MutedWhere; matches: ReturnType<typeof mutedMatcher> } | null = null;
/** `slow` : les réglages se font attendre. `announced` : arrivées déjà annoncées par des compteurs lus avant la fin de cet examen. `writing` : il a des articles à marquer. */
interface MutePass { key: string; pass: Promise<string[]>; slow: Promise<void>; announced: number; writing: boolean }
let muting: MutePass | null = null;

/**
 * Relit les réglages du compte ; `false` s'ils n'ont pas pu l'être. Fourni par
 * `prefsSync`, qui importe déjà ce fichier. Sans lui (tests), ceux d'ici valent.
 */
let readLatestPrefs: () => Promise<boolean> = async () => true;
export const setPrefsReader = (read: () => Promise<boolean>): void => { readLatestPrefs = read; };

export function __resetMutedForTests(): void {
  muteMatch = null;
  muting = null;
  hiddenArrivals.clear();
}

/** Le serveur et la règle d'un examen. Le contenu : relire les réglages repose la même liste. */
const muteKey = () => JSON.stringify([offlineScope(), useUiStore.getState().mutedWords, useUiStore.getState().mutedWhere]);

/** La règle en vigueur, ou `null` sans mot. Les favoris et « À lire plus tard » n'y sont jamais soumis. */
function muteRule(): ((a: Article) => boolean) | null {
  const { mutedWords: words, mutedWhere: where } = useUiStore.getState();
  if (muteMatch?.words !== words || muteMatch.where !== where) muteMatch = { words, where, matches: mutedMatcher(words, where) };
  const { matches } = muteMatch;
  return matches && ((a) => !a.read && !a.starred && !a.labels?.includes(READ_LATER_LABEL) && matches(a));
}

/** Jusqu'où les arrivées ont été examinées. `0` (posé sur une liste vide jusqu'à la 1.12.0) ne dit rien : tout l'ancien passerait pour une arrivée. */
const mutedUpTo = () => {
  const mark = useUiStore.getState().mutedUpTo[String(useAuthStore.getState().activeServerId)];
  return mark === '0' ? undefined : mark;
};

/** Parmi ces articles, ceux dont le dernier geste d'ici, plus récent que `since`, est « non lu ». */
function putBackUnread(scope: string, rows: readonly Article[], since = 0): Set<string> {
  // Tous donnés pour lus : ceux qui ne le sont plus après les gestes ont été remis en non lu.
  const last = localWrites.overlay(scope, applyQueued(rows.map((a) => ({ ...a, read: true })), scope), since);
  return new Set(last.filter((a) => !a.read).map((a) => a.id));
}

/**
 * Ceux que l'examen peut encore marquer. Il a lu ces articles il y a un moment :
 * remis en non lu, mis en favori ou « À lire plus tard » depuis, le geste gagne.
 */
function untouchedHere(scope: string, rows: readonly Article[]): Article[] {
  const back = putBackUnread(scope, rows);
  const now = new Map(localWrites.overlay(scope, applyQueued([...rows], scope), 0).map((a) => [a.id, a]));
  return rows.filter((a) => {
    const row = now.get(a.id) ?? a;
    return !back.has(a.id) && !row.starred && !row.labels?.includes(READ_LATER_LABEL);
  });
}

/** Ceux que l'examen marquera : arrivés depuis le repère, et masqués. */
function awaitingMute(rows: readonly Article[]): Article[] {
  const rule = muteRule();
  const upTo = mutedUpTo();
  return rule && upTo ? untouchedHere(offlineScope(), rows.filter((row) => isOlderEntry(upTo, row.id) && rule(row))) : [];
}

/** Cachés d'une liste avant que l'examen les ait marqués (`compte@serveur|id`). */
const hiddenArrivals = new Map<string, Article>();

/** Une liste peut arriver avant la fin de l'examen : ses articles masqués n'apparaissent pas un instant. */
function hideMutedArrivals(rows: Article[], keep: (row: Article) => boolean): Article[] {
  const hidden = new Set(awaitingMute(rows));
  if (!hidden.size) return rows;
  for (const row of hidden) hiddenArrivals.set(`${offlineScope()}|${row.id}`, row);
  return rows.flatMap((row) => {
    if (!hidden.has(row)) return [row];
    const read = { ...row, read: true };
    return keep(read) ? [read] : [];
  });
}

/**
 * La règle ou le repère a changé, souvent reçu d'un autre appareil après la liste :
 * un article caché que l'examen ne marquera pas y manquerait, alors que le compteur
 * le compte. La liste est relue, une fois : ce qui n'attend plus rien est oublié.
 */
function showWronglyHidden(): void {
  const scope = `${offlineScope()}|`;
  const rows = [...hiddenArrivals].filter(([key]) => key.startsWith(scope)).map(([, row]) => row);
  hiddenArrivals.clear();
  const waiting = new Set(awaitingMute(rows));
  for (const row of waiting) hiddenArrivals.set(scope + row.id, row);
  // Marqués d'ici depuis : rien à rendre.
  if (localWrites.overlay(offlineScope(), rows, 0).some((a) => !a.read && !waiting.has(a))) void useFeedStore.getState().silentRefresh();
}
useUiStore.subscribe((now, before) => {
  const reworded = now.mutedWords !== before.mutedWords || now.mutedWhere !== before.mutedWhere;
  if (!reworded && now.mutedUpTo === before.mutedUpTo) return;
  showWronglyHidden();
  // Des mots reçus d'un autre appareil après l'ouverture attendaient le relevé de la
  // minute suivante. Le contenu seul compte, et pas le repère : l'examen le déplace
  // lui-même. Un examen en cours se refait seul ; celui qui change les mots ici a pu
  // lancer le sien, d'où l'attente de la fin du geste.
  if (!reworded || JSON.stringify([now.mutedWords, now.mutedWhere]) === JSON.stringify([before.mutedWords, before.mutedWhere])) return;
  queueMicrotask(() => {
    if (!muting && muteRule() && useAuthStore.getState().isAuthenticated) void useFeedStore.getState().syncCounts();
  });
});

/**
 * Les marque lus chez FreshRSS, puis partout où FriRSS les garde. `pick` choisit,
 * au moment d'envoyer, lesquels d'un lot partent. Rend ceux qui ont été marqués.
 */
async function markMutedRead(
  articles: readonly Article[], holds: () => boolean, pick: (batch: readonly Article[]) => readonly Article[] = (batch) => batch,
): Promise<Article[]> {
  const scope = offlineScope();
  const marked: Article[] = [];
  for (let i = 0; i < articles.length; i += MUTE_BATCH) {
    if (!holds()) return marked;
    const batch = articles.slice(i, i + MUTE_BATCH);
    let sent: readonly Article[] = [];
    let since = 0;
    readWritesInFlight++;
    try {
      // À leur tour parmi les gestes sur ces articles : celui qui suit part après.
      await readBatchInOrder(scope, batch.map((a) => a.id), async () => {
        if (!holds()) return;
        since = localWrites.mark();
        sent = pick(batch);
        if (sent.length) await markAsRead(sent.map((a) => a.id));
      });
    } finally {
      readWritesInFlight--;
      bumpCountsEpoch();
      redoSpecialWhenSettled();
    }
    marked.push(...sent);
    // Remis en non lu pendant l'envoi : ce geste part après lui, l'écran le garde.
    const back = putBackUnread(scope, sent, since);
    const ids = new Set(sent.filter((a) => !back.has(a.id)).map((a) => a.id));
    if (!ids.size) continue;
    for (const id of ids) noteConfirmed(scope, id, 'read', true);
    reportRangeRead(scope, new Set(sent.map((a) => a.sourceId)), (a) => ids.has(a.id));
    if (!holds()) return marked;
    for (const id of ids) memRemoveFromViews(id, 'unread');
    const read = (a: Article) => (ids.has(a.id) && !a.read ? { ...a, read: true } : a);
    useFeedStore.setState((s) => {
      const leaves = s.filter === 'unread' && !s.searchQuery && !s.randomView;
      return {
        articles: s.articles.filter((a) => !leaves || !ids.has(a.id) || a.id === s.selectedArticle?.id).map(read),
        selectedArticle: s.selectedArticle && read(s.selectedArticle),
      };
    });
    patchSearchCorpusByEntry((id) => ids.has(id), { read: true });
    persistCurrentView(useFeedStore.getState);
  }
  return marked;
}

/** Examine ce qui est arrivé depuis la dernière fois. Rend le flux de chaque article marqué. */
async function examineArrivals(onSlow: () => void, onWrite: () => void): Promise<string[]> {
  const key = muteKey();
  const serverId = String(useAuthStore.getState().activeServerId);
  const scope = offlineScope();
  const rule = muteRule();
  // Le serveur quitté, ou les mots changés : ce passage ne vaut plus.
  const holds = () => muteKey() === key;
  if (!rule) return [];
  // Les lus comptent : lu ailleurs puis remis en non lu, un article n'est plus une arrivée.
  const newest = await newestItemId(READING_LIST_STREAM, null);
  // Rien du tout : aucun repère à poser, le prochain examen le fera sans rien marquer.
  if (!holds() || !newest) return [];
  const arrived = (since: string | undefined) => !since || isOlderEntry(since, newest);
  if (!arrived(mutedUpTo())) return [];
  // Un onglet à l'arrière-plan ou qui se rouvre a peut-être d'anciens mots : il
  // marquerait lu ce que l'utilisateur ne masque plus, et avancerait le repère de
  // tous ses appareils. Réglages illisibles : rien n'est touché, on recommencera.
  const slow = setTimeout(onSlow, PREFS_WAIT_MS);
  const known = await readLatestPrefs().finally(() => clearTimeout(slow));
  if (!known || !holds()) return [];
  const upTo = mutedUpTo();
  const reached = (id: string) => {
    const now = mutedUpTo();
    if (holds() && (!now || isOlderEntry(now, id))) useUiStore.getState().setMutedUpTo(serverId, id);
  };
  if (!upTo) { reached(newest); return []; }
  if (!arrived(upTo)) return [];
  // Du plus ancien au plus récent : interrompu, l'examen reprend où il en était.
  const ids = (await itemIdsNewerThanEntry(READING_LIST_STREAM, upTo)).reverse();
  const marked: string[] = [];
  let done = upTo;
  try {
    for (let i = 0; i < ids.length && holds(); i += MUTE_BATCH) {
      const batch = ids.slice(i, i + MUTE_BATCH);
      const hits = (await getItemsByIds(batch)).map(normalizeArticle).filter(rule);
      if (!holds()) break;
      if (hits.length) onWrite();
      marked.push(...(await markMutedRead(hits, holds, (rows) => untouchedHere(scope, rows))).map((a) => a.sourceId));
      done = batch[batch.length - 1];
    }
    done = newestEntryId([done, newest]) ?? done;
  } finally {
    reached(done);
  }
  return marked;
}

/** L'examen en cours s'il vaut encore, sinon un neuf derrière lui ; refait si la règle a changé en route. */
function mutePass(): MutePass {
  const key = muteKey();
  if (muting?.key === key) return muting;
  const before: Promise<unknown> = muting?.pass ?? Promise.resolve();
  const scope = offlineScope();
  let onSlow = () => {};
  const slow = new Promise<void>((r) => { onSlow = r; });
  const pass = before.then(async () => {
    const marked: string[] = [];
    for (let turn = 0; turn < 3 && offlineScope() === scope; turn++) {
      const at = muteKey();
      marked.push(...await examineArrivals(onSlow, () => { mine.writing = true; }).catch(() => []));
      if (muteKey() === at) break;
    }
    return marked;
  }).finally(() => { if (muting?.pass === pass) muting = null; });
  const mine: MutePass = { key, pass, slow, announced: 0, writing: false };
  return (muting = mine);
}

/**
 * À attendre avant de lire les compteurs. Ne rejette jamais, et ne les retient que
 * `MUTE_WAIT_MS`, `PREFS_WAIT_MS` pour les réglages. Rend l'examen s'il n'est pas fini : ces compteurs-là portent
 * encore ses articles, et l'appelant y note ce qu'il en annonce.
 */
async function muteArrivals(): Promise<MutePass | null> {
  if (!useAuthStore.getState().backendToken) return null;
  const scope = offlineScope();
  const pass = mutePass();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = await Promise.race([
    pass.pass.then(() => false),
    pass.slow.then(() => true),
    new Promise<boolean>((r) => { timer = setTimeout(() => r(true), MUTE_WAIT_MS); }),
  ]);
  clearTimeout(timer);
  if (!late) return null;
  void pass.pass.then((marked) => {
    if (!marked.length || offlineScope() !== scope) return;
    // Le bandeau a pu les annoncer : il ne promet plus que ce qu'on verra.
    const shown = new Set(shownFeedIds() ?? []);
    const extra = Math.min(pass.announced, marked.filter((feedId) => shown.has(feedId)).length);
    pass.announced = 0;
    useFeedStore.setState((s) => ({ newInView: Math.max(0, s.newInView - extra) }));
    void useFeedStore.getState().syncCounts();
  });
  return pass;
}

/**
 * Le seul point où la file rejoint une liste : toute liste servie, réponse du
 * serveur, disque ou repli, y passe. Une action en attente n'est pas encore sur
 * le serveur, et personne d'autre ne l'y porte sur une liste : la ligne repassait
 * en gras à la relecture suivante, pour toute la session après un 502 (le rejeu
 * ne part qu'au montage et sur `online`), et rouvrir la ligne la décomptait une
 * seconde fois. Une action sans portée (d'avant 1.8.0) partira avec celle-ci.
 */
function applyQueued(rows: Article[], scope: string, keep?: (row: Article) => boolean): Article[] {
  const pending = new Map<string, QueuedAction[]>();
  for (const action of actionQueue) {
    if (action.scope && action.scope !== scope) continue;
    const same = pending.get(action.articleId);
    if (same) same.push(action);
    else pending.set(action.articleId, [action]);
  }
  if (!pending.size) return rows;
  let changed = false;
  const out: Article[] = [];
  for (const row of rows) {
    let next = row;
    for (const action of pending.get(row.id) ?? []) {
      next = applyField(next, writeFieldOf(action.type, action.labelId), action.value);
    }
    if (next === row) { out.push(row); continue; }
    changed = true;
    if (!keep || keep(next)) out.push(next);
  }
  return changed ? out : rows;
}

// Feeds we just confirmed as fully read (0 unread), kept for a short grace
// window: FreshRSS's own unread-count is eventually consistent, so without this
// the 60s server-count poll (or a subscription refresh) would briefly re-show a
// phantom "1 unread" before it catches up. `scope|feedId` → expiry timestamp:
// FreshRSS numbers feeds from 1, so `feed/3` exists on every server.
const zeroUnreadFloor = new Map<string, number>();
const ZERO_FLOOR_MS = 30_000;
function setZeroFloor(feedId: string, on: boolean): void {
  const key = `${offlineScope()}|${feedId}`;
  if (on) zeroUnreadFloor.set(key, Date.now() + ZERO_FLOOR_MS);
  else zeroUnreadFloor.delete(key);
}
/** Un « Annuler » rend des non-lus : tenu à zéro, le flux vidé paraîtrait encore lu. `''` : tout le serveur. */
function liftZeroFloors(feedId: string): void {
  const scope = `${offlineScope()}|`;
  for (const key of zeroUnreadFloor.keys()) if (feedId ? key === scope + feedId : key.startsWith(scope)) zeroUnreadFloor.delete(key);
}
// Flux dont le plancher zéro vient d'expirer au dernier `applyZeroFloor` : ils
// sautent de 0 au compte réel, ce qui n'est pas une arrivée pour la pastille
// « nouveaux articles » (`syncCounts` la consomme et la vide — voir plus bas).
const zeroFloorJustExpired = new Set<string>();
// Force still-in-window feeds to 0 (server count is lagging) and drop expired
// entries. Applied wherever server unread counts overwrite the local ones.
function applyZeroFloor(counts: Record<string, number>): Record<string, number> {
  const now = Date.now();
  const scope = `${offlineScope()}|`;
  for (const [key, until] of zeroUnreadFloor) {
    const feedId = key.startsWith(scope) ? key.slice(scope.length) : null;
    if (until <= now) {
      zeroUnreadFloor.delete(key);
      if (feedId) zeroFloorJustExpired.add(feedId);
    } else if (feedId) {
      counts[feedId] = 0;
    }
  }
  return counts;
}

// ── Pastille « nouveaux articles » : garde contre les fausses arrivées ─────
// (revue finale, discussion #14, 2026-09-17)
//
// `syncCounts` lit les compteurs du serveur APRÈS un aller-retour réseau. Si
// l'app écrit `unreadCounts` localement (✓, tout marquer lu, une nouvelle vue
// qui repart de zéro) pendant que ce relevé est en vol, le compteur local a
// déjà bougé avant que le serveur ne le sache : le relevé qui répond ensuite
// avec l'ancien compte ressemble à une arrivée, alors que ce n'est que l'écho
// du propre changement de l'app.
//
// `countsEpoch` sert d'horodatage grossier : toute écriture locale
// l'incrémente. `syncCounts` retient sa valeur avant son attente réseau et la
// compare à sa valeur après — un écart dit qu'une écriture locale a eu lieu
// entre-temps, et ce relevé ne compte alors aucune arrivée (les compteurs
// eux-mêmes sont quand même appliqués : une arrivée manquée se voit au
// prochain relevé).
let countsEpoch = 0;
// Les écritures locales seules : `countsEpoch` avance aussi quand une vue se
// charge (`loadArticles`), qui ne change aucun non-lu. Le relevé des Favoris et
// d'« À lire plus tard » (`loadSpecialUnread`) lit celui-ci : le saut au flux
// suivant après « tout lu » (issue #35) écartait sinon le relevé lancé juste
// avant, et les deux compteurs restaient faux jusqu'au relevé suivant (~60 s).
let writeEpoch = 0;
function bumpCountsEpoch(): void { countsEpoch++; writeEpoch++; }

// Posé chaque fois qu'un relevé qui suit pourrait lire une écriture locale
// non encore reflétée côté serveur, sans que ce soit une hausse : une action
// mise en file (`enqueueAction`, hors-ligne ou après un 5xx transitoire) et
// une file rejouée qui abandonne une action (`replayQueue` — un refus ET des
// échecs répétés atterrissent tous deux dans `failed`, donc les deux posent
// ce drapeau) laissent un ✓ local sans correspondant côté serveur. Consommé
// (remis à faux) par le PROCHAIN RELEVÉ RÉUSSI seulement — un relevé qui
// échoue (exception avant d'atteindre la ligne qui le consomme) le laisse
// posé, sans quoi l'arrivée resterait masquée pour rien à la panne suivante.
let skipNextArrivals = false;
/** La dernière lecture de `tag/list` a échoué : le prochain relevé la refait. */
let labelsReadFailed = false;
/** Les abonnements n'ont pas pu être lus et aucune copie n'est à l'écran : pareil. */
let subsReadFailed = false;
/** Numéro de la dernière lecture de `tag/list` partie (`loadLabels`). */
let labelsReadSeq = 0;
/** Une lecture complète des étiquettes doit leurs nombres : si une autre la remplace, c'est elle qui les compte. */
let labelCountsDue = false;
/** Le dernier relevé à avoir demandé le nombre de chaque étiquette : lui seul l'écrit. */
const labelCountAsker = new Map<string, symbol>();
/** La portée dont le serveur a donné la liste des étiquettes, même vide. */
let labelsReadFor: string | null = null;
/** Lectures des étiquettes en route : une suppression les périme toutes (`deleteLabel`). */
let labelsReadsInFlight = 0;
/** Renommages d'étiquette en route : l'ancien nom peut avoir déjà quitté la liste relue. */
let labelRenamesInFlight = 0;

// Contrôle du 2026-09-17 (Important 1) : `countsEpoch` est incrémenté au
// moment de l'écriture LOCALE optimiste (juste avant l'appel réseau), pas à
// sa confirmation. Un relevé qui démarre APRÈS ce bump mais alors que
// `markAsRead`/`markAsUnread` n'a pas encore atteint FreshRSS capture donc un
// epoch déjà à jour : la comparaison avant/après de `syncCounts` n'y voit
// aucun écart, alors que le compte local a déjà bougé et que le serveur, lui,
// répond encore avec l'ancien. `readWritesInFlight` couvre ce trou : posé à
// vrai dès que l'appel réseau démarre, il reste vrai tant que la réponse
// (succès ou échec) n'est pas revenue. `syncCounts` le lit AVANT sa propre
// attente réseau ; s'il était vrai à ce moment-là, ce relevé ne compte aucune
// arrivée — l'écriture qui se règle PENDANT le relevé reste couverte par le
// second bump d'epoch posé à son règlement (voir les sites d'appel).
// `markAllAsRead` n'a pas besoin de ce compteur : elle n'écrit
// `unreadCounts` qu'APRÈS la confirmation du serveur, jamais avant.
let readWritesInFlight = 0;

// Même garde, pour les non-lus des Favoris et d'« À lire plus tard »
// (`loadSpecialCounts`). Le relevé est écarté si un geste les a changés
// pendant son vol (`specialEpoch`, posé à l'écriture optimiste ET à son
// règlement), ou si une écriture était déjà en vol à son départ : le serveur
// répondrait alors avec l'état d'avant le geste. Les ✓ passent par
// `readWritesInFlight` / `writeEpoch` ci-dessus ; étoile et « plus tard »,
// qui ne touchent pas `unreadCounts`, ont leur propre paire pour ne pas
// priver la pastille « nouveaux articles » d'un relevé.
let specialEpoch = 0;
let specialWritesInFlight = 0;
// Tant qu'aucun relevé n'a abouti (démarrage, serveur changé), le store n'a
// qu'un 0 d'attente : un geste pendant ce premier relevé n'a rien à protéger.
// Le relevé écarté est alors refait dès que plus aucune écriture n'est en vol
// (`specialRedo`, lancé au règlement de chaque écriture), sinon le 0 restait
// jusqu'au relevé suivant (60 s et plus) — systématique depuis qu'un lien
// `/?article=` ouvre, et marque lu, un article au démarrage. La relance reste
// liée à la session et au serveur du relevé écarté.
let specialUnreadKnown = false;
let specialRedo: (() => void) | null = null;
const SPECIAL_REDOS = 10; // garde-fou : des gestes en continu écarteraient chaque relance

/** Lance le relevé écarté qui attend, si plus aucune écriture n'est en vol. */
function redoSpecialWhenSettled(): void {
  if (!specialRedo || readWritesInFlight > 0 || specialWritesInFlight > 0) return;
  const redo = specialRedo;
  specialRedo = null;
  redo();
}

// Identifiants de la DERNIÈRE réponse `unread-count`, pour savoir si le serveur
// liste les étiquettes (FreshRSS ≥ 1.26) sans se fier à `unreadCounts`, où un
// geste local crée aussi des clés (voir `labelUnreadFromServer`).
let serverCountIds: ReadonlySet<string> = new Set();

/** La même table, la valeur de `from` passée sous `to`. */
function moveKey<T>(table: Record<string, T>, from: string, to: string): Record<string, T> {
  if (!(from in table)) return table;
  const { [from]: value, ...rest } = table;
  return { ...rest, [to]: value };
}

/** Le relevé des non-lus des deux listes, gardé comme décrit ci-dessus. */
async function loadSpecialUnread(set: (p: { specialUnread: SpecialUnread }) => void, redos = 0): Promise<void> {
  if (!useUiStore.getState().showSpecialUnread) return;
  const scope = offlineScope();
  const reading = { writes: writeEpoch, writeWasInFlight: readWritesInFlight > 0 };
  const special = { epoch: specialEpoch, inFlight: specialWritesInFlight > 0 };
  try {
    const [starred, readLater] = await Promise.all([
      getStreamItemCount('user/-/state/com.google/starred', COUNT_CAP, { excludeRead: true }),
      getStreamItemCount(READ_LATER_LABEL, COUNT_CAP, { excludeRead: true }),
    ]);
    if (offlineScope() !== scope) return;
    if (reading.writes !== writeEpoch || reading.writeWasInFlight
      || special.epoch !== specialEpoch || special.inFlight) {
      if (!specialUnreadKnown && redos < SPECIAL_REDOS) {
        specialRedo = () => {
          if (!specialUnreadKnown && offlineScope() === scope) void loadSpecialUnread(set, redos + 1);
        };
        redoSpecialWhenSettled();
      }
      return;
    }
    specialUnreadKnown = true;
    set({ specialUnread: { starred, readLater } });
  } catch { /* garde la dernière valeur */ }
}

/**
 * Remet à l'état neutre l'état module-level de la garde anti-fausse-arrivée
 * de la pastille « nouveaux articles ». N'existe QUE pour l'isolation des
 * tests (`feedStore.test.ts`) : ce module-level n'est jamais remis à zéro
 * entre les fichiers/tests d'un même run, contrairement au store Zustand
 * lui-même (`useFeedStore.setState`).
 */
export function __resetNewArticlesStateForTests(): void {
  skipNextArrivals = false;
  readWritesInFlight = 0;
  zeroFloorJustExpired.clear();
  zeroUnreadFloor.clear();
}

// ── Décompte des arrivées, partagé par les deux relevés de compteurs ───────
// `syncCounts` (toutes les 60 s) et `loadSubscriptions` (démarrage, renommage
// ou suppression de catégorie, déplacement ou ajout de flux, rafraîchissement)
// écrasent tous deux `unreadCounts` par les compteurs du serveur. Si seul le
// premier comptait, les arrivées de la minute qui précède un renommage
// disparaîtraient : le relevé suivant partirait d'une base déjà relevée.
// Les deux passent donc par ici, avec les mêmes gardes.

/** Les flux de la vue affichée, ou `null` si elle n'a pas de bandeau. */
function shownFeedIds(): string[] | null {
  const s = useFeedStore.getState();
  return viewFeedIds({ feedId: s.selectedFeed?.id ?? null, filter: s.filter, searching: !!s.searchQuery }, s.subscriptions);
}
/** Ces arrivées comptent peut-être des articles que l'examen en cours va marquer lus. */
function noteAnnounced(late: MutePass | null, arrived: number): void {
  if (late) late.announced += arrived;
}

/** Ce qu'un relevé doit retenir AVANT son attente réseau. */
interface CountsReading {
  epoch: number;
  serverId: string | number | null;
  /** Un ✓/non-lu était en vol au démarrage (Important 1, voir plus haut). */
  writeWasInFlight: boolean;
}
function beginCountsReading(): CountsReading {
  return {
    epoch: countsEpoch,
    serverId: useAuthStore.getState().activeServerId,
    writeWasInFlight: readWritesInFlight > 0,
  };
}

/**
 * Arrivées dans la vue entre `before` (compteurs du store au retour du relevé)
 * et `next` (compteurs du serveur, plancher zéro appliqué). Rend 0 si une
 * garde tient (voir la garde en tête de fichier et Fix 2 dans `syncCounts`),
 * sans compteur connu (premier relevé : tout le stock passerait pour une
 * arrivée), ou si la vue n'a pas de bandeau (`feedIds === null`).
 *
 * Consomme `skipNextArrivals` et vide `zeroFloorJustExpired` dans tous les
 * cas : ce relevé a écrasé le compte local, ce qu'ils décrivaient est réglé.
 * `skip` laisse l'appelant écarter ce relevé du décompte sans le priver de
 * cette consommation (le rafraîchissement manuel, qui a son propre bandeau).
 */
function arrivalsInView(
  reading: CountsReading,
  before: Record<string, number>,
  next: Record<string, number>,
  feedIds: readonly string[] | null,
  refreshPhase: RefreshPhase,
  opts: { ignoreUnknownFeeds?: boolean; skip?: boolean } = {},
): number {
  const skipThisPoll = !!opts.skip
    || reading.epoch !== countsEpoch
    || reading.writeWasInFlight
    || replayInFlight !== null
    || undoHidesArrivals()
    || refreshPhase === 'running'
    || skipNextArrivals
    || String(useAuthStore.getState().activeServerId) !== String(reading.serverId);
  skipNextArrivals = false;
  let arrived = 0;
  if (!skipThisPoll && feedIds && Object.keys(before).length) {
    const newByFeed = {
      ...computeRefreshDelta(before, next, { ignoreUnknownFeeds: opts.ignoreUnknownFeeds }).newByFeed,
    };
    // Un flux qui vient de quitter son plancher zéro saute de 0 à son vrai
    // compte : ce n'est pas une arrivée.
    for (const id of zeroFloorJustExpired) delete newByFeed[id];
    arrived = countNewInView(newByFeed, feedIds);
  }
  zeroFloorJustExpired.clear();
  return arrived;
}

function memClear(): void {
  memCache.clear();
}

// Background-extract the auto-extract articles of a freshly loaded view so the
// WHOLE page is available offline (not only the ones the user opened).
// Sequential + delayed (doesn't compete with rendering), skips already-cached,
// writes through to the persistent cache.
//
// L'ordonnancement — quand annuler, quand étendre, quand payer le délai
// d'installation — vit dans `src/lib/warmSchedule.ts`. Il tenait ici dans un
// compteur de jetons que CHAQUE appel incrémentait, donc que chaque appel
// annulait ; le rattrapage de pagination, qui redemande une page à chaque
// retrait de ligne, le relançait alors sans fin sur une même vue.
const warmRunner = createWarmRunner<Article>({
  isCached: async (a) => !!peekExtract(a.id) || !!(await getExtract(a.id)),
  extract: async (a) => {
    // Import dynamique : résolu depuis le cache de modules dès la deuxième
    // extraction, et jamais chargé sur une vue qui n'extrait rien.
    const { extractFullContent } = await import('../utils/extractContent');
    await putExtract(a.id, await extractFullContent(a.url!));
  },
  settle: () => new Promise((r) => setTimeout(r, 2000)), // let the view settle first
});
/** « Annuler » a été demandé pour la préparation hors ligne en cours. */
let prepCancelRequested = false;

function warmExtracts(articles: Article[], view: string): void {
  const ui = useUiStore.getState();
  // Ni vidéo YouTube, ni page déjà en échec cette session (L-03).
  void warmRunner.schedule(view, articles.filter((a) => worthAutoExtracting(a.url) && effectiveAutoExtract(ui.autoExtractDefault, ui.feedSettings, a.sourceId)));
}

// ── First-page prefetch ─────────────────────────────────────────────
// Warm a feed's default view into the memory cache so opening it is instant.
// Bounded (only unread feeds, capped) so it stays cheap even with 500+ feeds.
const PREFETCH_CAP = 40;
const prefetchInFlight = new Set<string>();
let warmListsToken = 0;
/** La dernière préparation de fond demandée (`warmAfterLoad`) : la suivante la remplace. */
let warmAfterLoadToken = 0;

// Which feeds to prefetch: those with unread, most-unread first, capped.
// Exported for testing.
export function pickPrefetchFeeds(
  subs: Subscription[],
  counts: Record<string, number>,
  cap = PREFETCH_CAP,
): Subscription[] {
  return subs
    .filter((f) => (counts[f.id] || 0) > 0)
    .sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0))
    .slice(0, cap);
}

// Skip background prefetch on data-saver / very slow connections (PWA/mobile).
function connectionTooSlow(): boolean {
  const c = (navigator as unknown as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !!c && (c.saveData === true || c.effectiveType === 'slow-2g' || c.effectiveType === '2g');
}

/** État du balayage de recherche en cours (ou du dernier terminé). */
export interface SearchScan {
  running: boolean;
  scanned: number;
  done: boolean;
  stopped: boolean;
  error: 'network' | 'rate-limit' | 'offline' | null;
}

/** Pourquoi une lecture n'a pas abouti : FreshRSS refuse le mot de passe d'API, ou tout le reste. */
type ReadFailure = 'refused' | 'failed';
const readFailure = (err: unknown): ReadFailure => (isFreshrssRefusal(err) ? 'refused' : 'failed');

export interface FeedState {
  subscriptions: Subscription[];
  unreadCounts: Record<string, number>;
  articles: Article[];
  continuation: string | null;
  selectedFeed: Subscription | null;
  selectedArticle: Article | null;
  filter: Filter;
  /** Entrée d'accueil choisie — voir `homeEntryActive` (`src/lib/unreadScope.ts`). */
  homeEntry: HomeEntry;
  loading: boolean;
  loadingMore: boolean;
  /**
   * Vrai pendant la requête AUTHORITATIVE de `loadArticles` (celle qui
   * confirme/actualise ce que le cache mémoire vient de peindre), du hit de
   * cache jusqu'à sa résolution. `loading` reste faux dans ce cas — la vue
   * est déjà peinte, pas de spinner — donc rien d'autre ne dit qu'une requête
   * est en vol. Sert à bloquer « charger la suite » : un clic dans cette
   * fenêtre lancerait `loadMore` en même temps que cette requête, qui gagne
   * presque toujours la course et écraserait la page ajoutée en
   * réinitialisant `continuation`. Voir `canLoadMore` dans `listPagination.ts`.
   */
  revalidating: boolean;
  searchQuery: string;
  /** Toutes les correspondances trouvées par le balayage en cours. */
  searchResults: Article[];
  /** Combien de `searchResults` sont montrés dans `articles` (pagination locale, par tranches). */
  searchVisible: number;
  /** Avancement / issue du balayage de recherche — voir `SearchScan`. */
  searchScan: SearchScan;
  labels: Tag[];
  labelCounts: Record<string, number>;
  /** Le serveur liste-t-il les étiquettes dans `unread-count` (FreshRSS ≥ 1.26) ? `null` : pas encore su. Voir `src/lib/labelUnread.ts`. */
  labelUnreadServer: boolean | null;
  categoryIds: string[];
  /** Catégories annoncées par `tag/list` (type `folder`), vides comprises — voir `src/lib/labelNames.ts`. */
  folderIds: string[];
  starredCount: number;
  readLaterCount: number;
  /** Non-lus des deux listes (réglage `showSpecialUnread`) — voir `src/lib/specialUnread.ts`. */
  specialUnread: SpecialUnread;
  feedErrors: Record<string, number>;
  /** Dernier article reçu par flux, en ms, lu avec les compteurs (`lib/silentFeeds`). */
  newestItems: Record<string, number>;
  // Le dernier chargement de la vue a échoué sans liste de secours : la liste
  // vide n'est pas un « tout est lu », elle le dit (`listBodyState`).
  listFailed: boolean;
  // FreshRSS a refusé le dernier chargement (401 de LUI, pas de FriRSS) : le
  // mot de passe d'API a sans doute changé. La liste vide le dit, et une liste
  // hors ligne affichée à la place n'empêche pas de le dire.
  serverRefused: boolean;
  /**
   * La vue se charge et le serveur ne répond toujours pas (`SLOW_ANSWER_MS`).
   * `kept` : une liste de cette vue est gardée sur l'appareil, l'attente la
   * propose (`showSavedList`) ; `none` : rien à proposer. Ne se lit que sous
   * `loading`.
   */
  serverSlow: 'kept' | 'none' | null;
  /**
   * La liste à l'écran est celle gardée sur l'appareil, demandée par le lecteur
   * pendant que le serveur se taisait (`showSavedList`). `waiting` : toujours
   * rien de lui ; `answered` : il a répondu, la liste à jour attend un geste
   * (`loadNewArticles`). Rien ne la remplace ni ne la complète d'ici là.
   */
  savedList: 'waiting' | 'answered' | null;
  // True while the initial subscriptions load is in flight — drives the thin
  // top progress bar so the user sees the app is revalidating (esp. after a
  // service-worker update reload, when every in-memory cache is cold).
  syncing: boolean;

  offlinePrep: {
    running: boolean;
    phase: 'lists' | 'articles' | 'done';
    /** Des flux lus pendant `lists`, des articles ensuite. */
    done: number;
    total: number;
    /** Image URLs the sweep found, and how many it actually stored. */
    imagesFound?: number;
    imagesStored?: number;
    /** True when the budget guard cut image caching short. */
    budgetStopped?: boolean;
    /** Images stopped because the device ran out of space. */
    deviceFull?: boolean;
    /** Images that could not be fetched — a minority always fails. */
    imagesFailed?: number;
    /** First error met while caching images — a silent 0 is undiagnosable. */
    imagesError?: string;
    /** Début de la phase des articles (ms) : base de l'estimation de durée. */
    startedAt?: number;
    /** Arrêtée par « Annuler » (`cancelOfflinePrep`). */
    cancelled?: boolean;
    /** Arrêtée avant d'avoir tout vu : « Annuler », réseau coupé, autre serveur. */
    stopped?: boolean;
    /** Aucun flux lisible (`feeds`), ou une erreur imprévue (`error`). */
    failed?: 'feeds' | 'error';
    /** Flux dont la liste n'a pas pu être lue : ils gardent leur copie précédente. */
    feedsFailed?: number;
    /** Articles refusés pour occupation qui attendent leur reprise : posé
     *  pendant l'attente seulement (l'onglet dit qu'il attend le serveur). */
    waitingServer?: number;
    /** Articles faits qui devaient s'ouvrir en article complet et n'en ont
     *  aucun (extraction refusée ou en échec) : ils ne se disent pas prêts. */
    missingFull?: number;
    /** Articles faits qui devaient s'ouvrir en article complet (pas ceux
     *  d'un flux réglé « Non ») : la base du bilan, pas `done`. */
    wantFull?: number;
  } | null;
  /** Arrête la préparation en cours après l'article en cours. Sans effet sinon. */
  cancelOfflinePrep: () => void;
  setFilter: (filter: Filter) => void;
  setUnreadFilter: (on: boolean) => void;
  /** Compte les articles de chaque étiquette, ou des seules `ids`. */
  loadLabelCounts: (ids?: string[]) => Promise<void>;
  warmOfflineCache: () => Promise<void>;
  /** `userInitiated`: started by a click (asks for protected storage). */
  prepareOffline: (opts?: { userInitiated?: boolean }) => Promise<void>;
  prefetchView: (feed: Subscription) => Promise<void>;
  warmFeedLists: () => Promise<void>;
  /** Prépare flux non lus, favoris et « À lire plus tard » une fois le serveur lu. Rend de quoi y renoncer. */
  warmAfterLoad: (loaded: Promise<unknown>) => () => void;
  selectView: (feed: Subscription | null, filter?: Filter) => void;
  /** Entrée « Tous les flux » (barre latérale, palette). */
  selectHomeAll: () => void;
  selectCategory: (cat: FeedCategory) => void;
  /**
   * Issue #35 : ouvre le flux (ou la catégorie) suivant qui a encore des
   * non-lus, dans l'ordre de la barre latérale, sinon la vue Non lus.
   * `afterMarkAll` : appelé par « Tout marquer comme lu », il ne fait rien
   * hors d'un flux ou d'une catégorie (l'accueil vidé n'a pas de « suivant »).
   */
  selectNextUnreadFeed: (opts?: { afterMarkAll?: boolean }) => void;
  /**
   * En mode Focus (ni liste ni barre latérale), une vue qu'on vient d'ouvrir
   * ne montrait rien : ouvre son premier article non lu dès que la liste est
   * là, ou sort du Focus si elle arrive vide ou en échec. Hors Focus : rien.
   */
  openFirstUnreadInFocus: () => void;
  selectArticle: (article: Article | null) => void;
  /** Ouvre l'article de ce numéro FreshRSS (décimal), dans la liste s'il y est,
   *  sinon demandé au serveur sans toucher à la liste. `abandoned` : le lecteur
   *  a changé de vue ou d'article pendant l'attente, on ne lui impose rien.
   *  `keepUnread` : sans le marquer lu (page rechargée sur un article remis en non lu). */
  openArticleById: (decimalId: string, opts?: { keepUnread?: boolean }) => Promise<'opened' | 'notFound' | 'failed' | 'abandoned'>;
  /** Recharge abonnements et compteurs, et compte les arrivées comme
   *  `syncCounts`. `countArrivals: false` : ne rien ajouter à `newInView`
   *  (le rafraîchissement manuel, qui a son propre bandeau).
   *  Rend l'échec de la lecture, pour ce que dit Rafraîchir ; rien si elle a
   *  abouti ou ne concerne plus l'écran. */
  loadSubscriptions: (opts?: { countArrivals?: boolean }) => Promise<ReadFailure | void>;
  /** Ouvre l'accueil au démarrage, sans vue mémorisée : avec son choix d'aléatoire. */
  openHome: () => void;
  /**
   * Instant paint from the offline snapshot of the subscriptions (structure
   * only; counts arrive with the live load). Resolves once applied, so the
   * startup view can be chosen with the feeds' visibility known — the home
   * stream depends on it (`homeStreamId`). Never clobbers loaded data.
   */
  restoreSubscriptionsSnapshot: () => Promise<void>;
  loadSpecialCounts: () => Promise<void>;
  /** Rend l'échec de la lecture, comme `loadSubscriptions`. */
  loadArticles: () => Promise<ReadFailure | void>;
  /** Montre la liste gardée sur l'appareil pendant que le serveur se tait. */
  showSavedList: () => Promise<void>;
  /**
   * La page suivante. `once` : jamais plus d'UNE page, même si elle ne
   * rapporte que des articles déjà là — le rattrapage d'un ✓ (`listTopUp.ts` :
   * un geste ⇒ au plus une page).
   */
  loadMore: (opts?: { once?: boolean }) => Promise<void>;
  /** Un tirage au hasard dans la vue affichée. Jamais enregistré ni rangé. */
  randomView: boolean;
  /** Numéro du tirage affiché : un nouveau tirage remonte la liste. */
  randomDraw: number;
  setRandomView: (on: boolean) => void;
  /** Recale la vue sur son réglage quand les préférences arrivent après elle. */
  syncRandomView: (before: Record<string, true>) => void;
  toggleRead: (article: Article, opts?: { implicit?: boolean }) => Promise<void>;
  toggleStar: (article: Article) => Promise<void>;
  search: (query: string) => Promise<void>;
  clearSearch: () => void;
  /** Interrompt le balayage en cours, résultats conservés. */
  stopSearch: () => void;
  /** Reprend un balayage interrompu à sa continuation, sans refaire ce qui est déjà acquis. */
  retrySearch: () => Promise<void>;
  /** Montre la tranche de résultats suivante — purement local, aucun réseau. */
  showMoreSearchResults: () => void;
  /** `days` : seulement ce que FreshRSS a reçu il y a plus de tant de jours ; `0`, tout. */
  markAllAsRead: (days?: MarkAllDays) => Promise<void>;
  /** Prépare le retour en arrière pendant que la confirmation est à l'écran. */
  prepareMarkAllUndo: () => void;
  /** La question de « Tout lu » annulée : son relevé est abandonné. */
  cancelMarkAllUndo: () => void;
  /**
   * L'écriture de masse en cours, ou `null`. Elle existe pour être MONTRÉE :
   * un « tout lu » sur un gros flux et son annulation prennent plusieurs
   * secondes, et sans rien à l'écran ils passent pour des clics perdus —
   * remonté le 2026-09-30, « je n'ai pas de vision sur les tâches en cours ».
   */
  bulkWork: { done: number; total: number | null } | null;
  markReadRelative: (article: Article, direction: 'above' | 'below') => Promise<void>;
  /** `newCountsOnly` : les comptes ne sont redemandés que si une étiquette n'en a pas (relecture d'onglet).
   *  `stale` : revu après la lecture ; vrai, la réponse n'est pas écrite (une mutation locale l'a périmée). */
  loadLabels: (opts?: { newCountsOnly?: boolean; noCounts?: boolean; stale?: () => boolean }) => Promise<void>;
  toggleReadLater: (article: Article) => Promise<void>;
  toggleArticleLabel: (article: Article, labelId: string) => Promise<void>;
  renameLabel: (oldLabelId: string, newName: string) => Promise<boolean>;
  deleteLabel: (labelId: string) => Promise<boolean>;
  renameFeed: (feedId: string, newTitle: string) => Promise<boolean>;
  /** Catégories de flux — voir `src/lib/feedCategories.ts` pour le modèle. */
  renameCategory: (categoryId: string, newName: string) => Promise<boolean>;
  deleteCategory: (categoryId: string) => Promise<boolean>;
  moveFeedToCategory: (feedId: string, categoryName: string) => Promise<boolean>;
  addFeed: (feedUrl: string, title?: string, categoryId?: string, categoryLabel?: string) => Promise<boolean>;
  /** Motif du dernier `addFeed` échoué, pour le message de la boîte ; `null` après un succès. */
  addFeedError: AddFeedFailure | null;
  /** Un fichier OPML vient d'être envoyé : relire les abonnements. Rend l'échec de la lecture. */
  reloadAfterImport: () => Promise<ReadFailure | void>;
  removeFeed: (feedId: string) => Promise<boolean>;
  selectNextArticle: () => void;
  selectPrevArticle: () => void;
  /** Relève les compteurs, et reprend un rejeu resté sans réponse (`resumeReplay`)
   *  sans l'attendre. `resume: false` : le relevé seul. `recover` : si FreshRSS
   *  refusait la liste, le relevé qui aboutit la recharge (le relevé de la
   *  minute ; les autres appelants relisent déjà la liste). `examine: false` : sans l'examen des mots masqués. */
  syncCounts: (opts?: { resume?: boolean; recover?: boolean; examine?: boolean }) => Promise<void>;
  /** Les non-lus déjà reçus qui contiennent un mot masqué ; `null` si le serveur a changé entre-temps. */
  findMuted: () => Promise<Article[] | null>;
  markMuted: (articles: readonly Article[]) => Promise<void>;
  /** Le mot de passe d'API de ce serveur vient d'être accepté : s'il est actif,
   *  recharger ce que le refus avait laissé vide, sans toucher à une liste lue
   *  normalement. */
  reloadAfterRepair: (serverId: string | number) => Promise<void>;
  /** Le réseau est revenu : la liste restée en échec se relit seule. */
  retryFailedList: () => Promise<void>;
  /** `byUser` : la liste tirée. Sinon une relecture de fond, qui n'élargit pas « Tout lu ». */
  silentRefresh: (byUser?: boolean) => Promise<void>;
  /** Remet `newInView` à zéro et recharge la liste. */
  loadNewArticles: () => Promise<void>;
  /**
   * « Plus anciens d'abord », liste chargée jusqu'au bout : ajoute dessous ce
   * qui est arrivé depuis (issue #44) et rend l'id du premier ajouté, `null`
   * si rien n'a été ajouté.
   */
  appendNewArticles: () => Promise<string | null>;
  reloadForSort: () => void;
  /** Ignore le bandeau : remet `newInView` à zéro sans rien charger. Il
   *  réapparaîtra à la prochaine arrivée. */
  dismissNewArticles: () => void;
  refresh: () => Promise<void>;
  resetAndReload: () => void;
  // Feedback after a manual refresh: how many new articles arrived and where.
  // Drives the "X new articles" banner + the per-feed pulse; cleared after a
  // few seconds by the banner.
  refreshResult: { totalNew: number; newByFeed: Record<string, number> } | null;
  /** Articles arrivés dans la vue affichée depuis son chargement (bandeau, discussion #14). */
  newInView: number;
  /** La borne de la liste affichée, voir `ViewList.bound` ; `null` : inconnue. */
  listBound: string | null;
  /**
   * Ce que « Tout lu » marquerait, compté pendant que la question est à
   * l'écran ; `null` tant que FreshRSS n'a pas répondu, ou trop d'articles.
   */
  markAllCount: number | null;
  /** Pareil pour chaque « plus vieux que… » (`OLDER_DAYS`), `null` tant que le relevé n'a rien dit. */
  markAllOlder: Record<number, number> | null;
  /** Pourquoi le nombre manque : trop d'articles pour les relever (rien à annuler), ou relevé en échec. */
  markAllUnsure: 'capped' | 'failed' | null;
  /**
   * Le réglage demande la date de publication, mais la liste affichée est en
   * ordre de réception : « Plus anciens d'abord », renoncement de la lecture
   * triée, liste préparée hors connexion. Faux pendant une recherche ou un
   * tirage, et toujours faux avec la date de réception (`receptionFlag`).
   */
  listReceptionOrder: boolean;
  clearRefreshResult: () => void;
  /** Phase of a real (server-side) feed refresh; 'idle' when none is running. */
  refreshPhase: RefreshPhase;
  /** Whether the active server has a master token configured. */
  hasRefreshToken: boolean;
  setHasRefreshToken: (v: boolean) => void;
  /** Actions made offline, waiting for the network. */
  pendingActions: number;
  /** Actions given up on after repeated failures, since the last replay. */
  failedActions: number;
  /** FreshRSS answered the replay with its own 401 (not FriRSS's): the queue
   *  is kept whole and waits; the banner says so. Cleared by the next replay
   *  that gets an action through, by a change of scope, or as soon as the
   *  active scope has nothing pending (`pendingPatch`). Set only if the
   *  replay's session is still the active one. */
  replayRefusedByServer: boolean;
  /** `resume` : sans les actions qui ont déjà reçu une erreur du serveur. */
  replayQueue: (opts?: { resume?: boolean }) => Promise<void>;
}

/** Le lecteur ne veut plus de l'article demandé par `openArticleById` (Retour
 *  pressé avant son arrivée) : la réponse en vol n'ouvrira rien. */
let openByIdAttempt = 0;
export function abandonOpenById(): void {
  openByIdAttempt++;
}

// The queue lives in IndexedDB; this mirror avoids a read on every toggle.
let actionQueue: QueuedAction[] = [];
let queueLoaded = false;
/**
 * Rejeu en cours, s'il y en a un.
 *
 * `replayQueue` est déclenché au montage de l'application, à chaque événement
 * `online` (`App.tsx`), au changement de portée (fin de fichier) et par un
 * relevé qui aboutit (`resumeReplay`). Deux passes pouvaient donc se
 * chevaucher : elles lisaient la même file, envoyaient chaque action deux fois,
 * et la plus lente réécrivait ensuite la file de la plus rapide — ressuscitant
 * au passage des actions déjà traitées. Les appelants concurrents attendent
 * désormais la même exécution.
 */
let replayInFlight: Promise<void> | null = null;
/** Incrémentée à chaque changement de portée (abonnement en fin de fichier) :
 *  le rejeu la compare, pour qu'un aller-retour de serveur ne passe pas pour
 *  « rien n'a changé ». */
let scopeGeneration = 0;
/** Dit si le serveur ou le compte a changé depuis l'appel, retour compris. */
const scopeWatch = (): (() => boolean) => {
  const scope = offlineScope();
  const generation = scopeGeneration;
  return () => offlineScope() !== scope || scopeGeneration !== generation;
};
/**
 * Une catégorie ou une étiquette renommée : les réglages rangés sous son ancien
 * nom la suivent, sur le serveur du départ même s'il n'est plus affiché. Rien si
 * le compte a changé : ces réglages sont alors ceux d'un autre.
 */
function followInSettings(oldId: string, newId: string, name: string, { category = false } = {}): () => void {
  const { activeServerId } = useAuthStore.getState();
  const account = accountOf(useAuthStore.getState());
  return () => {
    if (accountOf(useAuthStore.getState()) !== account) return;
    const ui = useUiStore.getState();
    ui.moveViewRandom(activeServerId, oldId, newId);
    if (category) ui.moveOfflineCategory(activeServerId, oldId, newId);
    ui.renameSavedSearches(activeServerId, oldId, newId, name);
  };
}
/** Actions que FreshRSS a prises en rejeu : dit si un rejeu a livré quelque chose. */
let deliveries = 0;
/** La génération de portée dont une reprise est en vol, `null` sinon. */
let resumingFor: number | null = null;

/**
 * Un relevé vient d'aboutir : FreshRSS répond. Des actions restées SANS RÉPONSE
 * repartent (réseau annoncé revenu trop tôt, geste perdu sans qu'aucun `online`
 * ne suive) ; rien d'autre ne les renvoyait tant que l'app restait ouverte.
 *
 * Rend la reprise, ou `null` s'il n'y a rien à reprendre. L'état est lu dans la
 * file elle-même : il suit la portée, et disparaît avec la dernière action. Un
 * rejeu qui n'atteint personne s'arrête à trois envois ; pas pendant une
 * actualisation, dont le sondage relève les compteurs toutes les 3 s.
 */
function resumeReplay(): Promise<void> | null {
  const scope = offlineScope();
  const { refreshPhase, replayQueue } = useFeedStore.getState();
  if (replayInFlight || refreshPhase === 'running') return null;
  if (!actionQueue.some((a) => a.scope === scope && a.unanswered) && !(undoDue(scope) && pendingUndo.list(scope).some((r) => !undoing.has(r)))) return null;
  const generation = scopeGeneration;
  resumingFor = generation;
  return replayQueue({ resume: true }).catch(() => {}).finally(() => {
    if (resumingFor === generation) resumingFor = null;
  });
}

/**
 * Les actions d'avant 1.8.0, sans portée, prennent `scope`. Une action de la
 * portée sur le même article est forcément plus récente (faite après la mise
 * à jour) : l'ancienne lui cède la place.
 *
 * Jamais sous une portée sans compte ou sans serveur (`@`, `@1`, `7@`) :
 * aucune session réelle n'y revient, et une action adoptée là n'était plus
 * ni rejouée, ni comptée, ni retirée par `dropUnscopedActions`.
 */
async function adoptUnscopedActions(scope: string): Promise<void> {
  if (scope.startsWith('@') || scope.endsWith('@')) return;
  if (!actionQueue.some((a) => !a.scope)) return;
  const own = new Set(actionQueue.filter((a) => a.scope === scope).map((a) => a.key));
  actionQueue = actionQueue.flatMap((a) => {
    if (a.scope) return [a];
    const key = `${scope}|${actionKey(a.articleId, a.type, a.labelId)}`;
    if (own.has(key)) return [];
    own.add(key);
    return [{ ...a, key, scope }];
  });
  await saveQueue();
  useFeedStore.setState(pendingPatch());
}

/**
 * La lecture de la file, une seule par session. La PROMESSE est gardée, pas
 * un booléen posé après l'attente : deux premiers appels concurrents (un
 * geste qui échoue, le rejeu de l'événement `online`) lisaient chacun la file,
 * et le plus lent remplaçait en mémoire ce que l'autre venait d'y mettre —
 * puis la prochaine écriture l'effaçait du stockage.
 */
let queueLoading: Promise<void> | null = null;
/**
 * Un marquage de masse ou un « Annuler » vient de passer : les « lu » / « non lu »
 * contraires faits avant lui, et gardés après une panne, sont dépassés. Renvoyés à la
 * réouverture, ils l'emportaient sur le dernier geste.
 */
async function dropOutdatedReads(scope: string, value: boolean, before: number, covers: (a: QueuedAction) => boolean): Promise<void> {
  await ensureQueue();
  const kept = actionQueue.filter((a) => !(a.scope === scope && a.type === 'read' && a.value === value && a.at < before && covers(a)));
  if (kept.length === actionQueue.length) return;
  actionQueue = kept;
  useFeedStore.setState(pendingPatch());
  await saveQueue();
}
/** Avant de servir une liste : relancée hors ligne, l'app n'a pas encore lu sa file. */
async function ensureQueue(): Promise<void> {
  if (!queueLoaded) await loadQueue().catch(() => {});
}
/**
 * Des actions relues du stockage. La marque « jamais partie » (`unsent`) ne vaut
 * que dans sa session : la file n'est rangée qu'en fin de rejeu, et une app tuée
 * pendant un envoi la relisait encore — le geste contraire retirait alors une
 * action que FreshRSS avait reçue. Relue sans elle, l'action nulle est rejouée
 * (sûr). Et tout geste à venir est plus récent qu'elles, l'horloge de l'appareil
 * eût-elle reculé.
 */
function readBack(stored: QueuedAction[]): QueuedAction[] {
  for (const a of stored) lastGestureAt = Math.max(lastGestureAt, a.at);
  return stored.map(({ unsent: _unsent, ...a }) => a);
}
async function loadQueue(): Promise<QueuedAction[]> {
  queueLoading ??= queueGet().then(
    // Les gestes sans réponse d'une page fermée rejoignent la file avant que
    // quiconque la lise : listes servies, compteurs, rejeu.
    (stored): Promise<void> | null => {
      actionQueue = readBack(stored);
      return flyingGestures.claim(adoptFlying);
    },
  ).then(
    () => {
      queueLoaded = true;
      // Le bandeau annonce ce que la file relue contient : relancée hors
      // ligne, l'app ne disait plus qu'il restait des actions en attente
      // (L-22) — rien d'autre ne pose le compteur avant le premier geste.
      useFeedStore.setState(pendingPatch());
    },
    () => { queueLoading = null; }, // illisible : le prochain appel réessaie
  );
  await queueLoading;
  return actionQueue;
}

/**
 * Le compteur du bandeau, et l'avertissement « FreshRSS refuse » qui tombe
 * dès que la portée active n'a plus rien en attente : sans actions, la
 * phrase « les actions en attente » ne décrit plus rien.
 */
function pendingPatch(scope: string = offlineScope()): Partial<FeedState> {
  const n = pendingHere(scope);
  return n === 0 ? { pendingActions: 0, replayRefusedByServer: false } : { pendingActions: n };
}

/** Ce que le compteur du bandeau annonce : les actions qui partiront ICI.
 *  Celles d'un autre compte ou serveur attendent le leur, sans rien devoir
 *  à celui-ci ; les anciennes, sans portée, partiront avec la première
 *  portée active (voir le rejeu) — elles comptent donc ici. */
const pendingHere = (scope: string = offlineScope()) =>
  actionQueue.filter((a) => !a.scope || a.scope === scope).length;

/**
 * Un geste d'article (lu, favori, étiquette), relevé AVANT son appel réseau.
 *
 * La portée est celle du moment du geste : l'échec peut arriver jusqu'à 75 s
 * plus tard (`TIMEOUT_DEFAULT_MS`), après un changement de serveur, et
 * l'action était alors rangée — puis rejouée — sous le serveur suivant, où
 * le même numéro désigne un autre article. L'heure du geste (`at`) départage deux
 * gestes sur le même article, dans les trois sens : un ancien qui échoue
 * après qu'un plus récent a réussi n'entre pas en file ; un ancien qui
 * réussit tard ne retire pas de la file un plus récent qui avait échoué
 * (`settleAction`) ; un ancien qui échoue tard n'y écrase pas un plus récent
 * (`mergeAction`). L'action garde cette heure, file rangée, app rouverte et autre
 * onglet compris : c'est partout la même règle.
 */
interface Gesture {
  scope: string;
  at: number;
  /** Le navigateur se disait hors ligne au moment de l'envoi (`inOrder`) :
   *  la requête n'est jamais partie. Absent : elle a pu atteindre FreshRSS. */
  offline?: boolean;
  /** Ce que le geste change aux compteurs, et les relevés déjà reçus à son
   *  départ : voir `countsAfterGesture` et `keepSettled`. */
  change: CountChange;
  readings: number;
  /** Les annulations demandées avant ce « lu » : les suivantes passent après lui. */
  undos?: ReadonlySet<string>;
}
/** L'heure du dernier geste connu, d'ici ou relu : deux dans la même milliseconde gardent leur ordre. */
let lastGestureAt = 0;
const gestureTime = (): number => (lastGestureAt = Math.max(Date.now(), lastGestureAt + 1));
function gesture(article: CountChange['article'], type: QueuedActionType, value: boolean, labelId?: string): Gesture {
  const scope = offlineScope();
  const change = { article, type, value, labelId };
  const g: Gesture = { scope, at: gestureTime(), change, readings: readingsFor(scope, change) };
  if (type === 'read' && value) g.undos = pendingUndo.keys(scope);
  unsettledGestures.add(g);
  unrecorded.add(g);
  // Ce qu'une page fermée en avait laissé est plus ancien, quoi que dise l'horloge.
  if (article.id) flyingGestures.forget(`${scope}|${actionKey(article.id, type, labelId)}`);
  if (away) keepUnrecorded();
  return g;
}

/**
 * Les gestes dont il ne reste trace nulle part : ni réponse du serveur, ni file
 * rangée. La page les écrit en partant (`src/lib/flyingGestures.ts`). Plus large
 * que `unsettledGestures`, qui rend la main à la file en mémoire : celle-ci meurt
 * avec la page.
 */
const unrecorded = new Set<Gesture>();
const flyingGestures = createFlyingGestures();
/** La page est cachée ou quittée. */
let away = false;
let dying = false;
/** Le stockage a refusé la file : elle ne tient plus qu'en mémoire. */
let queueUnsaved = false;
/** Ce qui mourrait avec la page : rien d'autre que la file refusée tant qu'elle est à l'écran. */
function keepUnrecorded(): void {
  const actions = [...(away ? unrecorded : [])].flatMap(({ scope, at, change: { article, type, value, labelId } }): QueuedAction[] => {
    if (!article.id) return [];
    const key = `${scope}|${actionKey(article.id, type, labelId)}`;
    if ((settledGestures.get(key) ?? 0) >= at) return []; // lui, ou un suivant, est déjà passé
    return [{ key, articleId: article.id, type, value, labelId, at, attempts: 0, scope, sourceId: article.sourceId, unanswered: 1, ...listedMark(type, value, labelId) }];
  });
  flyingGestures.keep(actions.reduce(mergeAction, queueUnsaved ? actionQueue : []), dying);
}
/** Range la file. Refusée (stockage plein, base fermée), elle suit les gestes sans réponse. */
async function saveQueue(): Promise<void> {
  const saved = (await queuePut(actionQueue)) !== false;
  if (saved && !queueUnsaved) return;
  queueUnsaved = !saved;
  keepUnrecorded();
}
/** Ce geste a sa réponse, ou sa place en file. Cachée, la page le retire de ce qu'elle a laissé. */
function recorded(g: Gesture): void {
  if (unrecorded.delete(g) && away) keepUnrecorded();
}
function leavePage(): void {
  away = true;
  keepUnrecorded();
}
/** De retour : la page s'en charge elle-même. */
function pageBack(): void {
  if (!away) return;
  away = false;
  dying = false;
  keepUnrecorded();
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => { dying = true; leavePage(); });
  window.addEventListener('pageshow', pageBack); // rendue par « Retour », sans être rechargée
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? leavePage() : pageBack()));
}
/** Un geste plus récent que `at` sur ce même attribut, confirmé ou encore en route. */
const outrunHere = (key: string, at: number): boolean => (settledGestures.get(key) ?? 0) > at
  || [...unsettledGestures].some((g) => g.at > at && !!g.change.article.id
    && `${g.scope}|${actionKey(g.change.article.id, g.change.type, g.change.labelId)}` === key);
/**
 * Des gestes laissés par une autre page entrent dans la file, à leur heure : un
 * plus récent, en file ou fait ici, reste. `late` : celle-ci est ouverte depuis un
 * moment, ses lignes les montrent aussi.
 */
async function adoptFlying(actions: QueuedAction[], late: boolean): Promise<void> {
  actionQueue = readBack(actions).filter((a) => !outrunHere(a.key, a.at)).reduce(mergeAction, actionQueue);
  await saveQueue();
  if (!late) return;
  useFeedStore.setState((s) => ({ ...pendingPatch(), articles: applyQueued(s.articles, offlineScope()) }));
  void useFeedStore.getState().replayQueue().catch(() => {});
}
/** Refusé, ou dépassé par un geste plus récent : plus rien à suivre ni à garder. */
function dropGesture(g: Gesture): void {
  unsettledGestures.delete(g);
  recorded(g);
}
/** L'étiquette posée existait au moment du geste (`QueuedAction.listed`). */
const listedMark = (type: QueuedActionType, value: boolean, labelId?: string): Pick<QueuedAction, 'listed'> =>
  (type === 'label' && labelId && value && !isSavedCategory(labelId) && useFeedStore.getState().labels.some((l) => l.id === labelId) ? { listed: true } : {});

// ── Compteurs gardés pour une relance hors ligne ───────────────────────────
// Deux copies, rangées près des abonnements et effacées avec eux à la
// déconnexion : les non-lus (`unread-count`) et les totaux de Favoris et d'« À
// lire plus tard ». Relancée sans réseau, l'app n'affichait plus aucun
// compteur. Voir `src/lib/keptCounts.ts` pour ce qu'elles comptent.
const keptIn = (name: string) => createKeptCounts(
  (scope) => countsGet(`${scope}|${name}`),
  (scope, counts) => { try { countsPut(`${scope}|${name}`, counts).catch(() => {}); } catch { /* stockage indisponible */ } },
);
const keptUnread = keptIn('unreadCounts');
const keptTotals = keptIn('specialTotals');

/** La portée dont les compteurs affichés viennent du serveur ou de la copie :
 *  un geste seul y crée aussi des clés, elles ne disent pas qu'on les connaît. */
let unreadShownFor: string | null = null;
let totalsShownFor: string | null = null;

/** Ce qu'un geste sur un article change aux compteurs. */
interface CountChange {
  article: Pick<Article, 'sourceId'> & Partial<Pick<Article, 'id' | 'labels' | 'read'>>;
  type: QueuedActionType;
  value: boolean;
  labelId?: string;
}
/** Les gestes partis dont le sort n'est pas connu : ni confirmés, ni en file. */
const unsettledGestures = new Set<Gesture>();
const isTotal = (type: QueuedActionType) => type === 'star' || type === 'readLater';
const keptFor = (c: CountChange) => (isTotal(c.type) ? keptTotals : keptUnread);
const readingsFor = (scope: string, c: CountChange) => keptFor(c).readings(scope);

function countsAfterGesture(counts: Record<string, number>, { article, type, value, labelId }: CountChange): Record<string, number> {
  if (type === 'read') return updateCount(counts, { sourceId: article.sourceId, labels: article.labels ?? [] }, value ? -1 : 1);
  if (type === 'label') {
    return labelId ? afterLabelMembershipChange(counts, { read: article.read ?? true }, labelId, value) : counts;
  }
  const key = type === 'star' ? 'starred' : 'readLater';
  // Total jamais relevé (réglage éteint) : un geste ne l'invente pas.
  if (typeof counts[key] !== 'number') return counts;
  return { ...counts, [key]: Math.max(0, counts[key] + (value ? 1 : -1)) };
}

/** Une action de la file, vue de FreshRSS : `null` si elle ne change rien pour
 *  lui (lu puis non lu). Ses étiquettes n'y sont pas gardées. */
function queuedChange(a: QueuedAction): CountChange | null {
  if (!a.sourceId || a.type === 'label' || (a.before ?? !a.value) === a.value) return null;
  return { article: { sourceId: a.sourceId, labels: [] }, type: a.type, value: a.value };
}

/**
 * Le geste est confirmé : la copie gardée en tient compte. Sauf si un relevé
 * est arrivé pendant son envoi (rien ne dit s'il y était déjà : la copie garde
 * ce que l'écran montre), ou s'il ne fait que revenir à l'état que FreshRSS
 * avait gardé (`replaced`, l'action en attente qu'il remplace).
 */
function keepSettled(g: Gesture, replaced: QueuedAction | undefined): void {
  const { change } = g;
  const moot = replaced && (replaced.before ?? !replaced.value) === change.value;
  if (moot || readingsFor(g.scope, change) !== g.readings) { unsettledGestures.delete(g); return; }
  void keptFor(change).patch(g.scope, (counts) => {
    unsettledGestures.delete(g); // au même instant : compté une seule fois à la relance
    return countsAfterGesture(counts, change);
  }).then(() => { unsettledGestures.delete(g); });
}
/** Clé d'action → heure du dernier geste confirmé en direct par le serveur. */
const settledGestures = new Map<string, number>();
/**
 * Les écritures d'un même attribut d'un même article partent dans l'ordre des
 * gestes (M-12, `src/lib/writeSerial.ts`) : la clé est celle de la file hors
 * ligne, portée comprise — étiquette comprise pour une étiquette ordinaire.
 *
 * L'article y est nommé par son numéro d'entrée décimal (`entryIdUsec`) : les
 * écritures groupées (marquage de plage, retour en arrière de « tout lu »)
 * portent la forme décimale de `stream/items/ids`, les lignes la forme
 * greader. Dans le même espace, un lot attend les écritures en vol des
 * articles qu'il contient (`writeSerial.many`, relecture R2), et le rejeu de
 * la file passe par la même clé que le geste direct.
 */
const writeSerial = createWriteSerial({ groupOf: (key) => readGroupOfKey(key) });
/**
 * Le groupe des écritures « lu » d'une portée : celles qu'une écriture À BORNE
 * (« tout lu », marquage « en dessous ») attend, et qui l'attendent
 * (`writeSerial.barrier`, limites restantes du second round). La borne ne
 * nomme aucun article : rien ne dit lesquels elle touche avant la réponse.
 * La portée (`compte@serveur`) et le numéro d'article ne portent pas de `|`.
 */
const readGroup = (scope: string): string => `${scope}|read`;
function readGroupOfKey(key: string): string | null {
  const [scope, id, type, ...rest] = key.split('|');
  return id !== undefined && type === 'read' && rest.length === 0 ? readGroup(scope) : null;
}
/** Une écriture à borne : après les écritures « lu » en vol de la portée. */
const boundInOrder = <T>(scope: string, write: () => Promise<T>): Promise<T> =>
  writeSerial.barrier(readGroup(scope), write);
const serialKey = (scope: string, articleId: string, type: QueuedActionType, labelId?: string): string =>
  `${scope}|${actionKey(entryIdUsec(articleId) ?? articleId, type, labelId)}`;
/**
 * Le contexte d'un geste a changé pendant son attente dans la série (R3-01,
 * troisième round 1.9.0) : l'écriture ne part pas. Le client envoie au serveur
 * ACTIF au moment de la requête (`api/client.ts`) : un « non lu » qui attendait
 * la fin d'un « tout lu » partait vers le serveur suivant, et le premier ne le
 * recevait jamais. Sans réponse, l'erreur passe pour une absence de réseau
 * (`isNetworkFailure`) : le geste entre dans la file de SA portée, et part au
 * retour de celle-ci, comme une écriture hors ligne.
 */
class WriteContextMoved extends Error {
  constructor() {
    super('write context moved');
    this.name = 'WriteContextMoved';
  }
}
/** Portée du geste encore active : son écriture peut partir. La déconnexion
 *  vide compte et serveur (`authStore.logout`), la portée la voit donc aussi. */
const gestureContextHolds = (g: Gesture): boolean => offlineScope() === g.scope;
class HeldBack extends Error { code = 'ERR_NETWORK'; }
/** Liste gardée à l'écran, serveur muet : l'envoi n'échouerait qu'au bout de
 *  75 s, et l'app fermée avant perdrait le geste. Il va droit à la file, comme
 *  hors ligne ; le premier relevé qui passe l'envoie (`unanswered`). */
const heldBack = (g: Gesture): Promise<never> => {
  g.offline = true;
  return Promise.reject(new HeldBack('server not answering'));
};
const inOrder = <T>(g: Gesture, articleId: string, type: QueuedActionType, write: () => Promise<T>, labelId?: string): Promise<T> =>
  writeSerial(serialKey(g.scope, articleId, type, labelId), () =>
    // Revu au moment de partir, pas seulement au geste : l'attente derrière
    // une écriture en vol ou une borne peut durer.
    gestureContextHolds(g) && useFeedStore.getState().savedList === 'waiting' ? heldBack(g) : gestureContextHolds(g)
      ? (g.offline = isOffline(), write())
      : Promise.reject(new WriteContextMoved()));
/**
 * Génération de la structure (abonnements, catégories, étiquettes), relecture
 * R2-4 : chaque mutation locale terminée (désabonnement, renommage, suppression,
 * déplacement, ajout) l'incrémente. Une relecture du retour sur l'onglet
 * (`rereadStructure`) partie avant ne s'écrit pas : sa réponse, lue avant la
 * mutation, ramenait le flux désabonné ou l'ancien nom de l'étiquette.
 */
let structureGeneration = 0;
const structureChanged = () => { structureGeneration++; };
/** Un lot « lu »/« non lu » : il part après les écritures « lu » en vol de ses articles. */
const readBatchInOrder = <T>(scope: string, ids: readonly string[], write: () => Promise<T>): Promise<T> =>
  writeSerial.many(ids.map((id) => serialKey(scope, id, 'read')), write);

function writeFieldOf(type: QueuedActionType, labelId?: string): WriteField {
  if (type === 'read') return 'read';
  if (type === 'star') return 'starred';
  return labelField(type === 'readLater' ? READ_LATER_LABEL : labelId ?? '');
}

/**
 * Le serveur vient de confirmer un geste en direct : toute action en attente
 * sur le même article et le même attribut est périmée. Laissée en file, elle
 * écrasait ce geste au rejeu suivant — une action qui attend le retour de sa
 * portée peut attendre longtemps.
 */
async function settleAction(
  set: (partial: Partial<FeedState>) => void,
  g: Gesture,
  article: Pick<Article, 'id' | 'sourceId'>,
  type: QueuedActionType,
  value: boolean,
  labelId?: string,
): Promise<void> {
  recorded(g);
  const articleId = article.id;
  const key = `${g.scope}|${actionKey(articleId, type, labelId)}`;
  const outrun = (settledGestures.get(key) ?? 0) > g.at;
  if (!outrun) settledGestures.set(key, g.at);
  // Le vol est terminé, et une lecture partie pendant lui a pu passer au serveur
  // avant ce geste : elle compte comme partie avant.
  const field = writeFieldOf(type, labelId);
  localWrites.touch(g.scope, articleId, field);
  // Relu depuis : un « Annuler » interrompu n'a plus à le rendre non lu. Avant toute
  // attente : le lot de l'annulation part dès que cette écriture est réglée.
  // Seulement un « Annuler » d'avant ce geste : cliqué pendant qu'il traînait, il est le dernier.
  if (type === 'read' && value) pendingUndo.withdraw(g.scope, [articleId], g.undos);
  await loadQueue();
  if (!outrun && !actionQueue.some((a) => a.key === key && a.at > g.at)) {
    reportOnLists(g.scope, article.sourceId, articleId, field, value);
  }
  // Seulement une action PLUS ANCIENNE que ce geste : le geste suivant, mis
  // en file pendant que celui-ci traînait (un 502 rapide), est la dernière
  // intention — le retirer laissait le serveur sur « lu » et l'écran sur
  // « non lu », sans rien à rejouer.
  const stale = (a: QueuedAction) => a.key === key && a.at < g.at;
  if (outrun) unsettledGestures.delete(g);
  else keepSettled(g, actionQueue.find(stale));
  if (!actionQueue.some(stale)) return;
  actionQueue = actionQueue.filter((a) => !stale(a));
  await saveQueue();
  set(pendingPatch());
}

/**
 * Un geste se reporte sur les listes gardées de son flux, préparée comprise, et
 * sur celles de l'accueil. Une vue construite hors ligne ne s'écrit pas
 * (`rebuiltViews`) et un geste fait ailleurs n'écrivait que sa vue : la liste
 * préparée disait encore non lu, et l'article revenait sous Non lus au trajet
 * suivant. Leur date ne bouge pas : rien n'a été relu. Les listes de catégorie
 * n'en sont pas : trouver celles d'un flux demanderait de les parcourir toutes.
 * Les vues en mémoire suivent : `offlineList` les lit avant le disque, et
 * `memMarkRead` ne couvre que la lecture.
 */
function reportOnLists(scope: string, sourceId: string | undefined, articleId: string, field: WriteField, value: boolean): void {
  if (!sourceId) return;
  const change = (rows: Article[]) => {
    const i = rows.findIndex((a) => a.id === articleId);
    if (i < 0) return rows;
    const row = applyField(rows[i], field, value);
    if (row === rows[i]) return rows;
    const next = [...rows];
    next[i] = row;
    return next;
  };
  for (const [key, view] of memCache) {
    if (!key.startsWith(`${scope}|`)) continue;
    const articles = change(view.articles);
    if (articles !== view.articles) memPatch(key, view, articles);
  }
  void listsPatch(feedListKeys(scope, [sourceId]), change);
}

/** Les listes gardées de ces flux et de l'accueil : ce qu'un geste atteint. */
function feedListKeys(scope: string, sourceIds: Iterable<string>): string[] {
  const keys = viewListKeys(scope, '');
  for (const id of sourceIds) keys.push(preparedListKey(scope, id), ...viewListKeys(scope, id));
  return keys;
}

/** Comme `reportOnLists`, pour une plage lue : mêmes listes, un seul passage. */
function reportRangeRead(scope: string, sourceIds: ReadonlySet<string>, inRange: (a: Article) => boolean): void {
  const change = (rows: Article[]) => {
    if (!rows.some((a) => !a.read && sourceIds.has(a.sourceId) && inRange(a))) return rows;
    return rows.map((a) => (!a.read && sourceIds.has(a.sourceId) && inRange(a) ? { ...a, read: true } : a));
  };
  for (const [key, view] of memCache) {
    if (!key.startsWith(`${scope}|`)) continue;
    const articles = change(view.articles);
    if (articles !== view.articles) memPatch(key, view, articles);
  }
  void listsPatch(feedListKeys(scope, sourceIds), change);
}

/** Un relevé du serveur vient de s'afficher (sous la portée active : ceux d'un
 *  serveur quitté n'arrivent pas jusqu'ici). */
function keepCounts(counts: Record<string, number>): void {
  unreadShownFor = offlineScope();
  keptUnread.fresh(unreadShownFor, counts);
}

/**
 * La liste des étiquettes, gardée pour une relance hors ligne comme les
 * abonnements (même portée, effacée avec eux à la déconnexion) : relancée sans
 * réseau, la barre latérale n'en montrait plus aucune.
 */
function keepLabels(state: Pick<FeedState, 'labels' | 'folderIds' | 'labelUnreadServer'>): void {
  try {
    labelsPut(storedKey('labels'), {
      labels: state.labels, folderIds: state.folderIds, labelUnreadServer: state.labelUnreadServer,
    }).catch(() => {});
  } catch { /* stockage indisponible */ }
}

/** La dernière liste d'étiquettes gardée, si aucune n'est affichée et que le
 *  serveur n'a encore rien dit des siennes. */
async function showKeptLabels(): Promise<void> {
  const scope = offlineScope();
  const wanted = () => labelsReadFor !== scope && !useFeedStore.getState().labels.length;
  if (!wanted()) return;
  let kept: Awaited<ReturnType<typeof labelsGet>>;
  try { kept = await labelsGet(storedKey('labels')); } catch { return; }
  if (!kept?.labels.length || offlineScope() !== scope || !wanted()) return;
  useFeedStore.setState({ labels: kept.labels, folderIds: kept.folderIds, labelUnreadServer: kept.labelUnreadServer });
}

/**
 * Relancée hors ligne : les derniers compteurs gardés, la file en attente
 * appliquée comme sur les listes (`applyQueued`) — un article lu hors ligne
 * avant la relance ne compte plus. Une action nette nulle (lu puis non lu)
 * ne bouge rien ; les étiquettes de l'article, que l'action ne porte pas,
 * restent comme le serveur les a comptées. S'y ajoutent les gestes encore en
 * route : sur un réseau muet, on lit pendant plus d'une minute avant que la
 * lecture des abonnements échoue, et les clés créées par ces gestes ne sont
 * pas des compteurs (`unreadShownFor`). Le premier relevé en ligne ne
 * compte pas d'arrivées : comme au premier chargement, la différence avec ces
 * vieux compteurs n'en est pas.
 */
async function restoreKeptCounts(set: (partial: Partial<FeedState>) => void): Promise<void> {
  const scope = offlineScope();
  await loadQueue().catch(() => {});
  const [unread, totals] = [await keptUnread.get(scope), await keptTotals.get(scope)];
  if (offlineScope() !== scope) return;
  const changes = [
    ...actionQueue.filter((a) => !a.scope || a.scope === scope).map(queuedChange),
    ...[...unsettledGestures].filter((g) => g.scope === scope).map((g) => g.change),
  ].filter((c) => c !== null);
  const apply = (counts: Record<string, number>, total: boolean) =>
    changes.filter((c) => isTotal(c.type) === total).reduce(countsAfterGesture, counts);
  if (unread && unreadShownFor !== scope) {
    unreadShownFor = scope;
    skipNextArrivals = true;
    set({ unreadCounts: apply(unread, false) });
  }
  if (totals && totalsShownFor !== scope) {
    totalsShownFor = scope;
    const { starred, readLater } = apply(totals, true);
    set({
      ...(typeof starred === 'number' ? { starredCount: starred } : {}),
      ...(typeof readLater === 'number' ? { readLaterCount: readLater } : {}),
    });
  }
}

/**
 * Remember an action that failed for lack of network, so it can be replayed.
 * Business refusals never come here — see isNetworkFailure.
 */
async function enqueueAction(
  set: (partial: Partial<FeedState>) => void,
  g: Gesture,
  article: Pick<Article, 'id' | 'sourceId'>,
  type: QueuedActionType,
  value: boolean,
  err: unknown,
  labelId?: string,
): Promise<void> {
  // Posé EN PREMIER, avant tout `await` (dernier contrôle, 2026-09-17) : le
  // caller a déjà décrémenté `readWritesInFlight` et bumpé `countsEpoch` dans
  // son propre `finally`, AVANT d'appeler `enqueueAction` (voir
  // `selectArticle`/`toggleRead`) — un relevé qui démarre entre ce moment-là
  // et la fin des deux `await` ci-dessous (IndexedDB) ne verrait ni l'un ni
  // l'autre signal, seulement `skipNextArrivals`. La mise en file EST le
  // changement local qui a échoué à atteindre le serveur : le relevé qui
  // suit ne doit rien en conclure. Un seul relevé suffit à l'ignorer : ce
  // relevé-là écrase le compte local par celui du serveur (`syncCounts`
  // applique toujours `next`), donc à partir du suivant les deux compteurs
  // sont d'accord et une vraie arrivée redevient détectable — inutile
  // d'attendre que la file entière soit rejouée : une action toujours en
  // attente aurait sinon masqué la pastille pour toute une session.
  skipNextArrivals = true;
  const { scope } = g;
  const articleId = article.id;
  const key = `${scope}|${actionKey(articleId, type, labelId)}`;
  const field = writeFieldOf(type, labelId);
  // Un geste plus récent sur le même article a déjà été confirmé : celui-ci,
  // resté en vol jusqu'au délai d'attente, est dépassé.
  if ((settledGestures.get(key) ?? 0) > g.at) { localWrites.touch(scope, articleId, field); dropGesture(g); return; }
  await loadQueue();
  // Revu après l'attente : les écritures d'un article partant en série
  // (M-12), le geste suivant part dès que celle-ci a échoué, et il a pu être
  // confirmé pendant la lecture de la file.
  if ((settledGestures.get(key) ?? 0) > g.at) { localWrites.touch(scope, articleId, field); dropGesture(g); return; }
  actionQueue = mergeAction(actionQueue, {
    key, articleId, type, value, labelId, at: g.at, attempts: 0, scope, sourceId: article.sourceId,
    ...(g.offline ? { unsent: true } : {}),
    ...(hadNoAnswer(err) ? { unanswered: 1 } : {}), // le prochain relevé la reprend
    ...listedMark(type, value, labelId),
  });
  unsettledGestures.delete(g); // c'est la file qui le porte
  // La valeur que la file a gardée : un ancien geste qui échoue tard n'y écrase
  // pas un plus récent, et il ne doit pas l'écraser sur les listes non plus.
  // Plus d'action : un aller-retour jamais parti (`mergeAction`), les listes
  // reprennent l'état d'avant, celui de ce geste.
  const kept = actionQueue.find((a) => a.key === key);
  reportOnLists(scope, article.sourceId, articleId, field, kept ? kept.value : value);
  // La file prend le relais du registre : c'est elle qui porte désormais la valeur
  // sur les listes servies (`applyQueued`), sans limite de temps.
  localWrites.touch(scope, articleId, field);
  await saveQueue();
  recorded(g); // pas avant : fermée pendant l'écriture, l'app perdait le geste
  set(pendingPatch());
}

const IDLE_SCAN: SearchScan = { running: false, scanned: 0, done: false, stopped: false, error: null };

/**
 * Referme la recherche : périme un balayage en vol et remet la recherche à
 * son état neutre (requête, résultats, tranche visible, barre d'état).
 *
 * Appelée par les trois actions de changement de vue (`setFilter`,
 * `selectView`, `selectCategory` — cette dernière via `selectView`) et par `markAllAsRead` juste après `dropSearchCorpus()`.
 * Sans ce geste, un balayage abandonné (`runScan` rend la main sur `stale()`
 * sans rien écrire) laissait `searchScan.running` bloqué à vrai pour
 * toujours — squelette sans fin dans `listBodyState`, ou barre d'état
 * flottant au-dessus d'un tout autre flux (revue finale, C1). Et sans lui,
 * `loadMore` se fiait au seul `searchQuery` (toujours renseigné) pour
 * décider de paginer localement, et REMPLAÇAIT la liste de la nouvelle vue
 * par les résultats de l'ancienne recherche (C2).
 *
 * `scanToken++` — pas seulement le `set` — car une page déjà en vol ne doit
 * plus rien écrire une fois la vue quittée, même après coup.
 *
 * Inoffensif quand aucune recherche n'est en cours (démarrage, restauration
 * de la dernière vue via `App.tsx`) : `scanToken` avance d'un cran pour
 * rien, et le `set` ne fait que réécrire des champs déjà à leur valeur
 * neutre.
 */
function closeSearch(set: (partial: Partial<FeedState>) => void): void {
  scanToken++;
  // Seulement si une recherche l'avait interrompu : ce chemin sert aussi hors
  // recherche, sur une liste normale que rien ne doit déclarer tirage.
  const state = useFeedStore.getState();
  if (state.searchQuery) set({ randomView: viewOpensRandom(state) });
  set({ searchQuery: '', searchResults: [], searchVisible: PAGE_SIZE, searchScan: { ...IDLE_SCAN } });
}

/**
 * Les étiquettes connues que la liste relue ne porte plus (renommées ou
 * supprimées sur un autre appareil) quittent l'article ouvert et les lignes
 * affichées : `silentRefresh` ne relit que la première page de la vue, et
 * l'article ouvert depuis une étiquette renommée n'y est plus. Il gardait
 * l'ancien nom, qu'un appui recréait.
 *
 * Rien n'est retiré sur une réponse vide (douteuse : FreshRSS y met toujours
 * les favoris), pour un nom qui est devenu une catégorie, ni pour une étiquette
 * posée ici que FreshRSS n'a pas encore reçue : son envoi la recréera.
 */
function dropGoneLabels(before: readonly Tag[], tags: readonly Tag[]): void {
  if (!tags.length || !queueLoaded) return;
  const listed = new Set(tags.map((t) => t.id));
  const gone = new Set(before.map((l) => l.id).filter((id) => !listed.has(id)));
  for (const a of actionQueue) if (a.type === 'label' && a.value && a.labelId) gone.delete(a.labelId);
  for (const { change } of unsettledGestures) {
    if (change.type === 'label' && change.value && change.labelId) gone.delete(change.labelId);
  }
  if (!gone.size) return;
  const strip = (a: Article): Article =>
    (a.labels?.some((l) => gone.has(l)) ? { ...a, labels: a.labels.filter((l) => !gone.has(l)) } : a);
  useFeedStore.setState((state) => ({
    articles: state.articles.some((a) => strip(a) !== a) ? state.articles.map(strip) : state.articles,
    selectedArticle: state.selectedArticle && strip(state.selectedArticle),
  }));
}

/**
 * L'étiquette ou la catégorie affichée vient d'être renommée : la vue passe
 * sous son nouveau nom et se recharge, filtre et article ouvert gardés. Elle
 * restait sur l'ancien identifiant, qui ne désigne plus rien : une liste vide
 * (L-16).
 */
function followRenamedView(set: (partial: Partial<FeedState>) => void, get: () => FeedState, oldId: string, newId: string, title: string): void {
  const shown = get().selectedFeed;
  if (shown?.id !== oldId) return;
  set({ selectedFeed: { ...shown, id: newId, title } });
  void get().loadArticles();
}

/**
 * « Tout lu » et les plages s'adressent au serveur, qui a peut-être des articles
 * que la liste gardée ne montre pas : le lecteur les perdrait sans les avoir
 * vus. Refusé comme hors ligne, et dit.
 */
function refuseOnSavedList(get: () => FeedState): Promise<void> {
  return pushI18nToast(get().savedList === 'waiting' ? 'toast.markAllOffline' : 'toast.markAllSavedList', { tone: 'error' });
}

/** Supprimée alors qu'affichée : retour à l'accueil, au même filtre (L-16). */
function leaveDeletedView(get: () => FeedState, id: string): void {
  if (get().selectedFeed?.id !== id) return;
  get().selectView(null, get().filter);
}

/**
 * Hors ligne : aucun balayage possible. Filtre ce qui est disponible
 * localement — la liste en mémoire et ce que la vue sert hors ligne
 * (`offlineList`), doublons entre les deux écartés — et le dit dans la barre
 * d'état plutôt que de prétendre avoir tout vu. La même source que la vue, pas
 * la seule clé exacte : sans liste exacte, le corpus se réduisait aux résultats
 * de la recherche précédente.
 *
 * Partagée entre `search()` et `retrySearch()` (I3, revue finale) :
 * `retrySearch` empruntait jusque-là le seul chemin réseau même hors ligne,
 * échouait à coup sûr, et réécrivait la panne en « connexion perdue pendant
 * le balayage » — un mensonge sur la cause. `scanTerms` (module-level) porte
 * déjà les mots de la recherche en cours, posés par `search()` avant tout
 * appel possible à `retrySearch()`.
 */
async function scanOffline(
  set: (partial: Partial<FeedState>) => void,
  get: () => FeedState,
  selectedFeed: Subscription | null,
  filter: Filter,
): Promise<void> {
  const served = await offlineList(viewAddress(selectedFeed, filter));
  const pool = [...get().articles, ...(served?.articles ?? [])];
  // `scanned` compte les articles DISTINCTS effectivement examinés — voir la
  // même remarque dans l'ancien emplacement de ce code, `search()`.
  const seen = new Set<string>();
  const hits: Article[] = [];
  let scanned = 0;
  for (const a of pool) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    scanned++;
    if (matchesTerms(articleHaystack(a), scanTerms)) hits.push(a);
  }
  set({
    searchResults: hits,
    articles: hits.slice(0, PAGE_SIZE),
    searchScan: { running: false, scanned, done: true, stopped: false, error: 'offline' },
  });
}

/**
 * Fermer l'article ouvert quitte le mode Focus, comme Échap : sans article, le
 * Focus ne montrait qu'un volet vide, sans liste ni barre latérale. Chaque
 * chemin qui vide l'article sans passer par une vue nouvelle l'appelle
 * (`selectArticle(null)`, retrait de « À lire plus tard » dans sa vue,
 * désabonnement de son flux, changement de serveur). Changer de vue en Focus
 * ne l'appelle pas : `openFirstUnreadInFocus` ouvre le premier article.
 */
function leaveFocusWithArticle(): void {
  if (useUiStore.getState().readingFocus) useUiStore.getState().setReadingFocus(false);
}

export const useFeedStore = create<FeedState>()((set, get) => ({
  subscriptions: [],
  unreadCounts: {},
  bulkWork: null,
  articles: [],
  continuation: null,
  selectedFeed: null,
  selectedArticle: null,
  // Honour the persisted per-feed "unread only" preference for the startup
  // (landing / "all feeds") view.
  filter: isUnreadOnly('') ? 'unread' : 'all',
  homeEntry: 'all',
  loading: false,
  loadingMore: false,
  revalidating: false,
  randomView: false,
  randomDraw: 0,
  refreshResult: null,
  newInView: 0,
  listBound: null,
  markAllCount: null,
  markAllOlder: null,
  markAllUnsure: null,
  listReceptionOrder: false,
  refreshPhase: 'idle',
  hasRefreshToken: false,
  replayRefusedByServer: false,
  pendingActions: 0,
  failedActions: 0,
  searchQuery: '',
  searchResults: [],
  searchVisible: PAGE_SIZE,
  searchScan: { ...IDLE_SCAN },
  labels: [],
  labelCounts: {},
  labelUnreadServer: null,
  categoryIds: [],
  folderIds: [],
  starredCount: 0,
  readLaterCount: 0,
  specialUnread: { starred: 0, readLater: 0 },
  offlinePrep: null,
  syncing: false,
  newestItems: {},
  feedErrors: {}, // { [feedId]: timestamp } — tracks feeds that errored on load
  listFailed: false,
  serverRefused: false,
  serverSlow: null,
  savedList: null,

  setFilter: (filter) => {
    closeSearch(set);
    const randomView = canRandomView(filter) && opensRandom(get().selectedFeed);
    const c = randomView ? undefined : memGet(viewKey(get().selectedFeed, filter));
    const listReceptionOrder = receptionFlag({ selectedFeed: get().selectedFeed, searchQuery: '', randomView }, c);
    set({ filter, randomView, articles: c?.articles || [], continuation: c?.continuation || null, listBound: c?.bound ?? null, selectedArticle: null, savedList: null, listReceptionOrder });
    get().loadArticles();
  },

  // Toggle the "unread only" reading mode. Where the choice is stored depends
  // on the scope (Preferences → General): per feed, for the CURRENT feed/label
  // only; all feeds, one state for every view. Synced, survives reloads.
  setUnreadFilter: (on) => {
    const ui = useUiStore.getState();
    if (ui.unreadOnlyScope === 'all') ui.setUnreadOnlyAll(on);
    else ui.setFeedUnreadOnly(get().selectedFeed?.id ?? '', on);
    get().setFilter(on ? 'unread' : 'all');
  },

  // Combined action: set feed + filter in one go, single loadArticles call.
  // When no filter is given (feed/label navigation), fall back to that feed's
  // own persisted "unread only" preference instead of always showing everything.
  selectView: (feed, filter) => {
    closeSearch(set);
    const f = filter ?? (isUnreadOnly(feed?.id ?? '') ? 'unread' : 'all');
    const randomView = canRandomView(f) && opensRandom(feed ?? null);
    const c = randomView ? undefined : memGet(viewKey(feed ?? null, f));
    // Entrée d'accueil surlignée (`homeEntryActive`) : « Non lus » seulement
    // quand la vue non lus est DEMANDÉE ; toute autre vue d'accueil relève de
    // « Tous les flux ». Ouvrir un flux ne la change pas.
    const homeEntry: HomeEntry = feed ? get().homeEntry : filter === 'unread' ? 'unread' : 'all';
    const listReceptionOrder = receptionFlag({ selectedFeed: feed ?? null, searchQuery: '', randomView }, c);
    set({ selectedFeed: feed ?? null, filter: f, homeEntry, randomView, articles: c?.articles || [], continuation: c?.continuation || null, listBound: c?.bound ?? null, selectedArticle: null, savedList: null, listReceptionOrder });
    get().loadArticles();
  },

  // Entrée « Tous les flux ». Par flux, elle montre tout, comme avant. En
  // portée « Tous les flux », elle suit l'état global : sans filtre explicite,
  // `selectView` résout par `isUnreadOnly('')`.
  selectHomeAll: () => {
    get().selectView(null, useUiStore.getState().unreadOnlyScope === 'all' ? undefined : 'all');
  },

  // Open a whole category: its Google Reader label stream aggregates every feed
  // in the category server-side. Modelled as a synthetic "feed" (id = the label
  // stream, title = the category name) so the existing view machinery — paging,
  // caching, unread filter, "mark all read" — works unchanged.
  selectCategory: (cat) => {
    get().selectView({ id: cat.id, title: cat.label ?? cat.id } as Subscription);
  },

  selectNextUnreadFeed: (opts) => {
    const { selectedFeed, subscriptions, unreadCounts } = get();
    const ui = useUiStore.getState();
    // Le libellé de la catégorie synthétique ne sert pas : on ne saute jamais dessus.
    const categories = orderSidebarCategories(subscriptions, ui.categoryOrder, ui.feedOrder, '');
    const currentId = selectedFeed?.id ?? null;
    if (opts?.afterMarkAll) {
      const isFeed = !!currentId && subscriptions.some((f) => f.id === currentId);
      const isCategory = !!currentId && categories.some((c) => c.id === currentId && c.id !== UNCATEGORIZED);
      if (!isFeed && !isCategory) return;
    }
    const next = nextUnreadView(currentId, categories, unreadCounts);
    if (next.kind === 'feed') {
      // Le flux ouvert se voit dans la barre latérale : sa catégorie repliée
      // s'ouvre (la barre ne rend pas les flux d'une catégorie repliée).
      const home = categories.find((c) => c.feeds.some((f) => f.id === next.feed.id));
      if (home && ui.collapsedCategories[home.id]) ui.toggleCategoryCollapsed(home.id);
      get().selectView(next.feed);
    } else if (next.kind === 'category') get().selectCategory({ id: next.category.id, label: next.category.label });
    else get().selectView(null, 'unread');
    // En Focus, la vue ouverte montre son premier article (ou rend la liste
    // si elle est vide) : sinon, un écran blanc.
    get().openFirstUnreadInFocus();
  },

  openFirstUnreadInFocus: () => {
    if (!useUiStore.getState().readingFocus) return;
    const viewId = get().selectedFeed?.id ?? null;
    const viewFilter = get().filter;
    // `true` : c'est réglé (ouvert, abandonné ou Focus quitté), on cesse d'écouter.
    const settle = (): boolean => {
      const st = get();
      if ((st.selectedFeed?.id ?? null) !== viewId || st.filter !== viewFilter) return true;
      if (st.selectedArticle || !useUiStore.getState().readingFocus) return true;
      // La liste à jour, pas celle en mémoire : un article lu ailleurs depuis,
      // ou un plus récent arrivé en tête, tromperaient le choix.
      if (st.loading || st.revalidating) return false;
      const first = st.articles.find((a) => !a.read) ?? st.articles[0];
      if (first) { st.selectArticle(first); return true; }
      useUiStore.getState().setReadingFocus(false);
      return true;
    };
    if (settle()) return;
    const stop = useFeedStore.subscribe(() => { if (settle()) stop(); });
  },

  openArticleById: async (decimalId, opts) => {
    const open = (a: Article) => (opts?.keepUnread ? set({ selectedArticle: applyQueued([a], offlineScope())[0] }) : get().selectArticle(a));
    const attempt = openByIdAttempt;
    const snap = () => { const s = get(); return [useAuthStore.getState().activeServerId, s.selectedFeed?.id, s.filter, s.searchQuery, s.randomView, s.selectedArticle?.id, openByIdAttempt === attempt]; };
    const before = snap();
    // Le « non lu » peut encore attendre son envoi : FreshRSS le dit lu.
    if (opts?.keepUnread) {
      await ensureQueue();
      if (snap().some((v, i) => v !== before[i])) return 'abandoned';
    }
    const found = get().articles.find((a) => entryIdUsec(a.id) === decimalId);
    if (found) { open(found); return 'opened'; }
    let items: GReaderItem[];
    try {
      items = await getItemsByIds([decimalId]);
    } catch (err) {
      // Un refus du serveur (hors réseau et 5xx) veut dire : cet article n'existe pas pour nous.
      if (snap().some((v, i) => v !== before[i])) return 'abandoned';
      // Un portail ou un proxy inverse a répondu à sa place, ou trop de demandes
      // (429) : FreshRSS n'a rien dit de l'article.
      if (!isNetworkFailure(err) && !isOuterRefusal(err) && !hadNoAnswer(err)) return 'notFound';
      const kept = await keptArticle(decimalId);
      if (snap().some((v, i) => v !== before[i])) return 'abandoned';
      if (!kept) return 'failed';
      open(kept);
      return 'opened';
    }
    if (snap().some((v, i) => v !== before[i])) return 'abandoned';
    // Seul l'article demandé s'ouvre : une autre réponse du serveur ne compte pas.
    const wanted = items.find((it) => entryIdUsec(it.id) === decimalId);
    if (!wanted) return 'notFound';
    open(normalizeArticle(wanted));
    return 'opened';
  },

  selectArticle: (article) => {
    // Fermer l'article quitte le mode Focus, comme Échap : sinon le volet
    // restait vide, sans liste ni barre latérale (bouton « Retour » en 2
    // colonnes ou en grille), et le Focus resté allumé revenait sans article
    // au passage du format téléphone au grand format (sur Android, avec une
    // entrée d'historique poussée sans geste, que Chrome saute). Changer de
    // vue passe par `set` directement : le Focus y reste, et
    // `openFirstUnreadInFocus` ouvre le premier article de la vue.
    if (!article) leaveFocusWithArticle();
    if (!article || article.read) {
      set({ selectedArticle: article });
      return;
    }
    // Optimistic update — mark read instantly in the UI, sync in the background.
    noteWrite(article.id, 'read', true);
    set((state) => ({
      selectedArticle: { ...article, read: true },
      articles: state.articles.map((a) =>
        a.id === article.id ? { ...a, read: true } : a
      ),
      unreadCounts: updateCount(state.unreadCounts, article, -1),
      specialUnread: afterReadChange(state.specialUnread, article, -1),
    }));
    bumpCountsEpoch(); // écriture locale — voir la garde en tête de fichier
    memMarkRead(article.id, true);
    persistCurrentView(get);
    // Le corpus gardé suit l'optimisme, comme sur `toggleRead`.
    patchSearchCorpus(article.id, { read: true });
    // Fire-and-forget; revert if the server call fails.
    // NOTE: reading an article goes through here, NOT through toggleRead —
    // this is the path that must survive being offline.
    readWritesInFlight++; // Important 1 — voir la garde en tête de fichier
    const g = gesture(article, 'read', true);
    // Le règlement de la file ne doit jamais passer pour un échec de l'écriture.
    inOrder(g, article.id, 'read', () => markAsRead(article.id)).then(() => { settleAction(set, g, article, 'read', true).catch(() => {}); }).catch((err) => {
      // No network: keep it read and replay later. Only a refusal is reverted.
      if (isNetworkFailure(err)) {
        enqueueAction(set, g, article, 'read', true, err);
        return;
      }
      dropGesture(g);
      localWrites.rollback(g.scope, article.id, 'read', false);
      // Refusé par un serveur quitté : l'écran, ses compteurs et ses caches sont ceux
      // du suivant, où le même numéro désigne un autre article. Le registre suffit.
      if (offlineScope() !== g.scope) return;
      set((state) => ({
        articles: state.articles.map((a) =>
          a.id === article.id ? { ...a, read: false } : a
        ),
        selectedArticle:
          state.selectedArticle?.id === article.id
            ? { ...state.selectedArticle, read: false }
            : state.selectedArticle,
        unreadCounts: updateCount(state.unreadCounts, article, 1),
        specialUnread: afterReadChange(state.specialUnread, article, 1),
      }));
      bumpCountsEpoch(); // écriture locale (rollback) — voir la garde en tête de fichier
      memMarkRead(article.id, false);
      persistCurrentView(get);
      // Rollback : le corpus revient avec la ligne.
      patchSearchCorpus(article.id, { read: false });
      void notifyUndone(err, g.scope);
    }).finally(() => {
      readWritesInFlight--;
      bumpCountsEpoch(); // règlement (succès ou échec) — voir Important 1 en tête de fichier
      redoSpecialWhenSettled(); // premier relevé écarté par cette écriture
    });
  },

  restoreSubscriptionsSnapshot: async () => {
    if (get().subscriptions.length > 0) return;
    try {
      const snap = await subsGet(storedKey('subscriptions'));
      // Les catégories avec : sans elles, celle du flux passait pour une
      // étiquette de l'article jusqu'à la réponse.
      if (snap?.length && get().subscriptions.length === 0) set({ subscriptions: snap, categoryIds: categoryIdsOf(snap) });
    } catch {
      // No snapshot (first launch, blocked storage): the live load fills in.
    }
  },

  loadSubscriptions: async (opts) => {
    // Stale-while-revalidate: the snapshot paints the sidebar while FreshRSS
    // responds. Not awaited here — the startup effect awaits it itself,
    // before choosing the view (see `restoreSubscriptionsSnapshot`).
    void get().restoreSubscriptionsSnapshot();
    set({ syncing: true });
    subsReadFailed = false;
    // Pris avant l'attente réseau, comme dans `syncCounts`.
    let reading = beginCountsReading();
    let late: MutePass | null = null;
    try {
      let subs: Subscription[];
      let counts: Awaited<ReturnType<typeof getUnreadCounts>>;
      // Un flux renommé, déplacé ou retiré pendant la requête la périme, comme dans
      // `rereadStructure` : elle ramenait le flux désabonné ou l'ancien nom.
      for (let relu = 0; ; relu++) {
        const generation = structureGeneration;
        [subs, counts] = await Promise.all([
          getSubscriptionList(),
          muteRule() ? muteArrivals().then((pass) => { late = pass; return getUnreadCounts(); }) : getUnreadCounts(),
        ]);
        if (structureGeneration === generation || relu === 2) break;
        if (String(useAuthStore.getState().activeServerId) !== String(reading.serverId)) return;
        reading = beginCountsReading();
      }
      // Fix 3 de `syncCounts`, appliqué ici : un chargement parti sur un autre
      // serveur que l'actif n'écrit rien. Revenu après le `unreadCounts: {}`
      // de `resetAndReload`, il donnerait au nouveau serveur la base de
      // l'ancien (les ids `feed/1`, `feed/2`… se recouvrent d'un serveur à
      // l'autre) et son premier chargement annoncerait des « arrivées » qui ne
      // sont que des différences entre deux serveurs. Avant `applyZeroFloor` :
      // les planchers zéro sont eux aussi ceux du nouveau serveur.
      if (String(useAuthStore.getState().activeServerId) !== String(reading.serverId)) return;
      const normalizedSubs = withPublicIcons(subs);
      set({ newestItems: newestItemTimes(counts) });
      const countMap: Record<string, number> = {};
      counts.forEach((c) => {
        countMap[c.id] = c.count;
      });
      const catIds = categoryIdsOf(normalizedSubs);
      serverCountIds = new Set(Object.keys(countMap));
      const next = applyZeroFloor(countMap);
      // Arrivées depuis le dernier relevé (voir `arrivalsInView`). Un flux que
      // le store ne connaissait pas (on vient de l'ajouter) apporte tout son
      // stock, pas des arrivées : il est écarté (`ignoreUnknownFeeds`). Les
      // flux déjà abonnés sont posés à 0 dans la base s'ils n'y ont pas de
      // compteur, pour que leurs vraies arrivées comptent quand même. La vue
      // est lue sur les NOUVEAUX abonnements : c'est ce que montrera le
      // rechargement que propose le bandeau (un flux déplacé dans la
      // catégorie affichée y apparaîtra).
      const prev = get();
      const before: Record<string, number> = {};
      if (Object.keys(prev.unreadCounts).length) {
        for (const sub of prev.subscriptions) before[sub.id] = 0;
        Object.assign(before, prev.unreadCounts);
      }
      const feedIds = viewFeedIds(
        { feedId: prev.selectedFeed?.id ?? null, filter: prev.filter, searching: !!prev.searchQuery },
        normalizedSubs,
      );
      // `refresh()` passe `countArrivals: false` : son propre bandeau
      // (`refreshResult`, calculé depuis `before`) annonce déjà ces arrivées,
      // elles ne doivent pas l'être une seconde fois dans `newInView`.
      const arrived = arrivalsInView(reading, before, next, feedIds, prev.refreshPhase, {
        ignoreUnknownFeeds: true,
        skip: opts?.countArrivals === false,
      });
      noteAnnounced(late, arrived);
      set((st) => ({
        subscriptions: normalizedSubs,
        unreadCounts: next,
        categoryIds: catIds,
        labelUnreadServer: labelUnreadFromServer(serverCountIds, st.labels),
        newInView: st.randomView ? 0 : st.newInView + arrived,
      }));
      subsPut(storedKey('subscriptions'), normalizedSubs).catch(() => {}); // persist for offline
      keepCounts(next);
      // Auto-load user labels now that we know categories
      get().loadLabels();
      // Load starred & read-later counts in background
      get().loadSpecialCounts();
    } catch (err) {
      // Même garde que le succès : un chargement parti sur un autre serveur
      // n'écrit rien — la clé persistée est commune à tous les serveurs.
      if (String(useAuthStore.getState().activeServerId) !== String(reading.serverId)) return;
      // Offline fallback: persisted subscriptions so the sidebar still works.
      const persisted = await subsGet(storedKey('subscriptions'));
      if (String(useAuthStore.getState().activeServerId) !== String(reading.serverId)) return;
      if (persisted && persisted.length) {
        set({ subscriptions: persisted, categoryIds: categoryIdsOf(persisted) });
        get().loadLabels();
        await restoreKeptCounts(set);
      } else subsReadFailed = true;
      return readFailure(err);
    } finally {
      // L'indicateur appartient au chargement du serveur actif : celui d'un
      // serveur quitté ne l'éteint pas sous le chargement du suivant.
      if (String(useAuthStore.getState().activeServerId) === String(reading.serverId)) set({ syncing: false });
    }
  },

  loadSpecialCounts: async () => {
    const scope = offlineScope(); // la réponse d'un serveur quitté n'a rien à dire ici
    // Indépendant du total ci-dessous : son échec garde la dernière valeur
    // connue (hors ligne, un « 0 » mentirait), et rien n'est demandé tant que
    // le réglage est éteint.
    const unreadTask = loadSpecialUnread(set);
    // Le total, par identifiants et au même plafond (`COUNT_CAP`) que les non-lus :
    // il comptait une page de 200 articles COMPLETS, donc au-delà de 200
    // favoris la paire se lisait « 300 non lus · 200 » (R-6), et chaque
    // relevé téléchargeait deux pages entières pour n'en garder que la
    // longueur. Un échec garde la dernière valeur, comme les non-lus : un 0
    // posé à côté d'eux hors ligne contredirait la pastille voisine.
    // Réglage éteint : rien n'est demandé (deux réponses de 9999 identifiants
    // par minute, sinon, pour un chiffre que personne ne voit) ; l'allumage
    // relance le relevé depuis la sidebar, comme pour les non-lus.
    const wantTotals = useUiStore.getState().showSpecialTotals;
    const total = async (stream: string): Promise<number | null> => {
      if (!wantTotals) return null;
      try { return await getStreamItemCount(stream, COUNT_CAP); } catch { return null; }
    };
    const [starred, readLater] = await Promise.all([
      total('user/-/state/com.google/starred'),
      total(READ_LATER_LABEL),
    ]);
    if (offlineScope() === scope) {
      set((st) => ({
        starredCount: typeof starred === 'number' ? starred : st.starredCount,
        readLaterCount: typeof readLater === 'number' ? readLater : st.readLaterCount,
      }));
      if (starred !== null || readLater !== null) {
        totalsShownFor = scope;
        // Un des deux en échec garde sa valeur dans la copie, comme à l'écran.
        const kept = await keptTotals.get(scope);
        if (offlineScope() === scope) {
          keptTotals.fresh(scope, {
            ...kept, ...(starred !== null ? { starred } : {}), ...(readLater !== null ? { readLater } : {}),
          });
        }
      }
    }
    await unreadTask;
  },

  // Warm one feed's default view (first page) into the memory cache, so opening
  // it is instant. Skips already-cached / in-flight keys; discarded if the
  // server switches. Used both by the background sweep and on hover/touch.
  prefetchView: async (feed) => {
    if (!feed?.id) return;
    if (isOffline()) return;
    const filter: Filter = isUnreadOnly(feed.id) ? 'unread' : 'all';
    const key = viewKey(feed, filter);
    if (memGet(key) || prefetchInFlight.has(key)) return;
    prefetchInFlight.add(key);
    const serverId = useAuthStore.getState().activeServerId;
    const since = localWrites.mark();
    try {
      // Une seule lecture, même triée par publication : un import massif ne
      // fait pas relire 50 + 200 + 1 000 articles par flux survolé.
      const result = await fetchArticleStream(filter, feed, PAGE_SIZE, null, false, true);
      if (result && useAuthStore.getState().activeServerId === serverId && !memGet(key)) {
        memSet(key, keptList(reconcile(result.items.map(normalizeArticle), filter, since), result.continuation, result.receptionOrder, pageBound(result)));
      }
    } catch { /* best-effort */ } finally {
      prefetchInFlight.delete(key);
    }
  },

  // Background sweep: after the initial load, prefetch the first page of the
  // unread feeds (capped, throttled, connection-gated) so clicking any of them
  // is instant. Cheap by construction — bounded work, cancelled on server
  // switch and on logout.
  warmFeedLists: async () => {
    if (isOffline() || connectionTooSlow()) return;
    const token = ++warmListsToken;
    const feeds = pickPrefetchFeeds(get().subscriptions, get().unreadCounts);
    if (!feeds.length) return;
    let i = 0;
    const worker = async () => {
      while (i < feeds.length) {
        if (token !== warmListsToken) return; // superseded (new sweep / server switch / logout)
        // The list the reader is waiting for goes first.
        if (get().loading) { await new Promise((r) => setTimeout(r, 300)); continue; }
        await get().prefetchView(feeds[i++]);
        await new Promise((r) => setTimeout(r, 150)); // gentle pacing
      }
    };
    await Promise.all([worker(), worker(), worker()]); // 3 in parallel
  },

  // Après la lecture des abonnements et des compteurs, et jamais avant 3 puis 4 s,
  // pour ne pas disputer le réseau à l'ouverture. Partie à heure fixe, elle ne
  // trouvait aucun flux à préparer quand FreshRSS répondait plus tard.
  warmAfterLoad: (loaded) => {
    const mine = ++warmAfterLoadToken;
    const { activeServerId } = useAuthStore.getState();
    const after = async (ms: number, run: () => Promise<void>) => {
      await Promise.allSettled([loaded, new Promise((r) => setTimeout(r, ms))]);
      const auth = useAuthStore.getState();
      if (mine === warmAfterLoadToken && auth.isAuthenticated && auth.activeServerId === activeServerId) await run();
    };
    void after(3000, () => get().warmFeedLists());
    void after(4000, () => get().warmOfflineCache());
    return () => { if (mine === warmAfterLoadToken) warmAfterLoadToken++; };
  },

  // Offline warming: persist the favorites + read-later lists and pre-extract
  // their content (pinned → never auto-evicted) so they're fully readable
  // offline. Also evicts cached lists older than the retention window.
  warmOfflineCache: async () => {
    // Pas hors ligne : rien ne remplacerait les listes effacées.
    if (!isOffline()) {
      listEvictOlderThan(Date.now() - retentionDays(useUiStore.getState().offlineDays) * DAY_MS).catch(() => {});
    }
    // Clés et portée relevées AVANT les attentes : une bascule pendant la
    // lecture des favoris rangeait ceux du serveur quitté sous le nouveau
    // (servis hors ligne sur le mauvais serveur), ou sous `@` après une
    // déconnexion — réécrits après l'effacement des vues du compte parti.
    const scope = offlineScope();
    const sameScope = () => offlineScope() === scope;
    try {
      const read = await storeFavoriteLists(scope);
      if (!read) return;
      const { starred, readLater } = read;
      const pinned = [...(starred?.articles ?? []), ...(readLater?.articles ?? [])];
      // Both lists read whole: whatever else THIS scope pinned is no longer
      // starred nor read-later — once no scope pins it, its extract goes back
      // under the normal retention. Not on a truncated or failed list (it
      // would unpin what it never saw).
      if (starred && readLater && starred.continuation == null && readLater.continuation == null) {
        unpinExtractsExcept(new Set(pinned.map((a) => a.id)), scope).catch(() => {});
      }
      // Extract + pin each (sequential, skip already cached) for offline reading.
      const { extractFullContent } = await import('../utils/extractContent');
      for (const a of pinned) {
        if (!sameScope()) return; // le serveur quitté n'a plus rien à préparer ici
        if (!a.url) continue;
        if (peekExtract(a.id) || (await getExtract(a.id))) {
          pinExtract(a.id, scope).catch(() => {});
          continue;
        }
        try {
          const content = await extractFullContent(a.url);
          await putExtract(a.id, content, { pinned: true, scope });
        } catch {
          // Réextraction en échec : l'extrait d'une version antérieure reste
          // celui du favori, épinglé comme l'aurait été le nouveau (M-03).
          if (await getOutdatedExtract(a.id).catch(() => undefined)) pinExtract(a.id, scope).catch(() => {});
        }
      }
    } catch { /* ignore */ }
  },

  // Full offline preparation (manual, user-triggered): sweep the feeds of the
  // chosen categories over the chosen duration (`offlineChoice.ts`) — persist
  // their lists, extract + cache content, and prefetch images up to the budget.
  // Heavy and network-intensive, hence on-demand. Progress is exposed via
  // `offlinePrep`.
  prepareOffline: async ({ userInitiated = false } = {}) => {
    if (get().offlinePrep?.running) return;
    if (isOffline()) return;
    // Protected storage: without it, a device short of space lets the browser
    // wipe the whole site (prepared images AND extracts) mid-preparation — seen
    // on Android. Chrome and Safari grant it silently to an installed app;
    // Firefox asks — so only from a click, never from the run at app start.
    // Not awaited: an unanswered prompt must not hold the run.
    if (userInitiated) {
      try { void navigator.storage?.persist?.().catch(() => {}); } catch { /* unsupported */ }
    }
    // Les choix se lisent une fois : changés en route, ils valent pour la
    // préparation suivante, sans que celle-ci range la moitié des flux sur
    // 7 jours et l'autre sur 30.
    const { offlineDays: days, offlineExcluded } = useUiStore.getState();
    const excluded = offlineExcluded[String(useAuthStore.getState().activeServerId ?? '')] ?? [];
    const subs = get().subscriptions;
    const feeds = subs.filter((feed) => isFeedKept(feed, excluded));
    const startedOn = Date.now();
    const cutoff = startedOn - days * DAY_MS;
    // Figée au départ : la préparation dure plusieurs minutes, et la relire en
    // route étiquetait les images suivantes du nom du serveur où l'on venait
    // de passer — puis le balayage final tournait sous ce serveur-là avec la
    // liste de l'autre, et effaçait toutes ses images préparées. Une bascule
    // (ou une déconnexion) interrompt la préparation, comme une coupure.
    const scope = offlineScope();
    // L'aller-retour compte aussi : les pages lues entre-temps sont de l'autre.
    const scopeLeft = scopeWatch();
    // « Annuler » (idée 1.9.0) : relevé entre deux flux, puis entre deux
    // articles — l'article en cours va au bout. Une annulation interrompt
    // comme une coupure (`interrupted`) : pas de retrait final des images.
    prepCancelRequested = false;
    set({ offlinePrep: { running: true, phase: 'lists', done: 0, total: feeds.length } });
    try {
      // Favoris et « À lire plus tard » restent entiers, quels que soient la
      // durée et les catégories. Leurs listes sont relues d'abord : elles datent
      // du démarrage, et un favori posé depuis n'y est pas. Les copies rangées
      // comptent aussi, dans les trois ordres : la relecture peut échouer, et
      // l'ordre avoir changé.
      const favoritesRead = storeFavoriteLists(scope).catch(() => null)
        .then(() => Promise.all(viewListKeys(scope, '').filter((key) => /^(starred|readlater)$/.test(parseViewKey(key)?.filter ?? ''))
          .map((key) => listGet(key).catch(() => undefined))))
        .then((lists) => lists.flatMap((list) => list?.articles ?? []));
      /** Ceux que leur ancienne liste disait favoris : même absents des listes ci-dessus, ils gardent tout. */
      const spared: Article[] = [];
      /** Les articles complets que le choix ne garde plus, sauf un favori, un
       *  geste en attente et l'article ouvert. */
      const free = async (rows: Article[]) => {
        const favoriteIds = new Set((await favoritesRead).map((a) => a.id));
        const waiting = new Set(actionQueue.map((action) => action.articleId));
        const now = localWrites.overlay(scope, applyQueued(rows, scope), 0);
        const favorite = (a: Article) => a.starred || a.labels?.includes(READ_LATER_LABEL) || favoriteIds.has(a.id);
        spared.push(...now.filter(favorite));
        const gone = now.filter((a) => !favorite(a) && !waiting.has(a.id) && get().selectedArticle?.id !== a.id);
        if (gone.length) await dropExtracts(gone.map((a) => a.id));
      };
      const collected: Article[] = [];
      // Une préparation qui n'a pas vu toute la liste ne décide pas de ce qui ne
      // sert plus (voir le retrait, en fin de fonction) : un flux sauté, ou pas
      // d'abonnements du tout, et ses images passaient pour « sorties des 30
      // jours » — FreshRSS en panne vidait ainsi tout le cache des préparées.
      let interrupted = subs.length === 0;
      // « Annulée » se dit seulement d'une boucle qui s'est arrêtée SUR la
      // demande : « Annuler » touché pendant le dernier article laissait la
      // préparation aller au bout, puis l'annonçait annulée.
      let stoppedOnCancel = false;
      // Arrêtée en chemin, quelle qu'en soit la raison (voir `offlinePrep.stopped`).
      let stopped = false;
      // Une catégorie écartée rend la place qu'elle avait prise.
      for (const feed of subs) {
        if (feeds.includes(feed)) continue;
        const key = preparedListKey(scope, feed.id);
        const old = await listGet(key).catch(() => undefined);
        if (scopeLeft()) break;
        if (!old?.articles.length) continue;
        await listPut(key, [], null);
        await free(old.articles);
      }
      // Phase 1 — gather recent articles per feed + persist their lists.
      let feedsRead = 0;
      let feedsFailed = 0;
      for (const feed of feeds) {
        if (scopeLeft() || isOffline()) { interrupted = stopped = true; break; }
        if (prepCancelRequested) { interrupted = stopped = stoppedOnCancel = true; break; }
        try {
          let cont: string | null = null;
          let pages = 0;
          const feedArts: Article[] = [];
          const since = localWrites.mark();
          do {
            const res = await getStreamContents(feed.id, PAGE_SIZE, cont, null, {});
            if (!res) { interrupted = true; feedsFailed++; break; }
            const arts = res.items.map(normalizeArticle);
            feedArts.push(...arts);
            cont = res.continuation;
            pages++;
            if ((arts[arts.length - 1]?.published ?? 0) < cutoff) break; // past the chosen duration
          } while (cont && pages < 8);
          const key = preparedListKey(scope, feed.id);
          // Lue avant le recalage qui suit, et non entre lui et le rangement : un
          // geste fait pendant cette attente manquerait à la nouvelle liste.
          const old = await listGet(key).catch(() => undefined);
          // Pas de liste rangée sous une autre portée que celle qui l'a lue.
          if (scopeLeft()) { interrupted = stopped = true; break; }
          const recent = localWrites.overlay(scope, applyQueued(feedArts, scope), since)
            .filter((a) => a.published >= cutoff)
            .slice(0, PREPARED_MAX);
          // Toute la liste collectée, sinon le reste, extrait et téléchargé, est
          // injoignable hors ligne. Sous sa propre clé, qu'elle remplace entière :
          // une visite ne l'y atteint pas, et ce que le serveur a purgé en sort.
          // Vide aussi, pour la même raison : une vide ne compte pas à la lecture
          // (`offlineViewList`). L'ordre est celui par défaut, seul lu ici
          // (`getStreamContents` sans `order`) : la vue inverse s'en sert retournée.
          await listPut(key, recent, null);
          collected.push(...recent);
          const dropped = old?.articles.filter((a) => droppedByChoice(a, days, startedOn, old.cachedAt)) ?? [];
          if (dropped.length) await free(dropped);
        } catch { interrupted = true; feedsFailed++; /* skip this feed */ }
        set({ offlinePrep: { running: true, phase: 'lists', done: ++feedsRead, total: feeds.length } });
      }
      // Phase 2 — extract, cache, and prefetch images.
      // Images are prefetched whether or not the extract was already cached (the
      // two used to be coupled, which silently skipped images), in priority order,
      // and stop as soon as the storage budget is reached.
      const ui = useUiStore.getState();
      const budget = imageBudget(ui.offlineImagePreset, ui.offlineImageSizes, (await getStorageEstimate())?.quota ?? 0);
      const ordered = prioritizeForOffline(collected, READ_LATER_LABEL);
      let budgetReached = budget.bytes <= 0;
      let deviceFull = false;
      let imagesFound = 0;
      let imagesStored = 0;
      let imagesBytes = 0;
      let imagesFailed = 0;
      let imagesError: string | undefined;
      // Every image the prepared cache holds once this run is over: what it
      // does not list is swept at the end.
      const keptImages = new Set<string>();

      // Le rythme se mesure sur cette phase-ci, celle qui coûte : l'estimation
      // de durée de l'onglet Hors ligne extrapole depuis `startedAt`.
      const startedAt = Date.now();
      set({ offlinePrep: { running: true, phase: 'articles', done: 0, total: ordered.length, startedAt } });
      const { extractFullContent } = await import('../utils/extractContent');
      // Par le nom que pose la classe (`ExtractorBusyError`) : la reconnaître
      // ne demande pas d'importer la classe elle-même.
      const refusedForBusy = (err: unknown) => err instanceof Error && err.name === 'ExtractorBusyError';
      let done = 0;
      // Faits, mais sans l'article complet qu'ils devaient ouvrir (idée du
      // troisième round 1.9.0) : « Hors ligne prêt (6) » s'affichait quand
      // aucun extrait n'avait été obtenu. Un ancien extrait gardé compte comme
      // obtenu (l'article s'ouvre dessus) ; un flux réglé « Non » ne manque de
      // rien.
      let missingFull = 0;
      // Ceux qui devaient s'ouvrir en article complet : le bilan disait
      // « 4 articles complets sur 6 » en comptant comme complets ceux d'un
      // flux réglé « Non » (relecture du troisième round).
      let wantFull = 0;
      const total = ordered.length;
      let publishedAt = startedAt;
      const publish = (waitingServer?: number) => {
        publishedAt = Date.now();
        set({
          offlinePrep: {
            running: true, phase: 'articles', done, total, imagesFound, imagesStored, startedAt,
            ...(waitingServer ? { waitingServer } : {}),
          },
        });
      };
      // Tous les cinq articles quand ils défilent, chacun quand ils sont lents :
      // cinq extractions de 20 s laissaient le compteur à zéro.
      const advance = () => {
        done++;
        if (done % 5 === 0 || done === total || Date.now() - publishedAt >= 1000) publish();
      };
      const offline = isOffline;

      const sweepImages = async (urls: string[], lookup = false) => {
        if (!lookup) imagesFound += urls.length;
        // Device full: nothing is downloaded any more, but the images already
        // prepared are still looked up — kept and counted in the budget — or
        // the final sweep, the only one that frees space, would drop them.
        const res = await cacheImages(urls, { scope, ...(deviceFull || lookup ? { noFetch: true } : {}) });
        imagesStored += res.stored;
        imagesFailed += res.failed;
        imagesError ??= res.error;
        // Each image weighs once in the budget, even when several articles
        // share it (a logo, an avatar): counted per article, it reached the
        // budget early, and the sweep dropped the later articles' images.
        for (const url of res.kept) {
          if (keptImages.has(url)) continue;
          keptImages.add(url);
          imagesBytes += res.sizes?.[url] ?? 0;
        }
        if (res.error?.startsWith('open:')) interrupted = true;
        // Device full: every later image would fail too, after a wasted
        // download. The run goes on, downloads and new extracts off.
        if (res.full) deviceFull = true;
        // Count the bytes actually held — stored now or kept from an earlier
        // run, or the cache would outgrow the budget over successive runs. The
        // previous guard watched the browser's storage estimate, which pads
        // opaque entries so wildly that it was unusable; proxied responses
        // give us the real size.
        if (imagesBytes >= budget.bytes) budgetReached = true;
      };

      // Les favoris hors du choix (trop vieux, catégorie écartée) gardent les
      // images déjà préparées : le retrait final les ôterait. Rien n'est
      // téléchargé pour eux, et elles comptent dans le budget, en tête comme eux.
      if (!budgetReached) {
        const seen = new Set(collected.map((a) => a.id));
        for (const a of [...await favoritesRead, ...spared]) {
          if (seen.has(a.id)) continue;
          seen.add(a.id);
          const full = (await getExtract(a.id) ?? await getOutdatedExtract(a.id))?.content ?? null;
          await sweepImages(articleImageUrls(a.content, full, budget.perArticle), true);
        }
      }

      // Refusés par l'extracteur du serveur parce que sa file était pleine
      // (`ExtractorBusyError`) : redemandés en fin de passage (voir plus bas),
      // avec les images déjà préparées pour chacun. Un tel article n'est pas
      // encore « fait » : il compte dans ce qui reste, donc l'estimation de
      // durée et la barre restent justes pendant la reprise.
      let busy: Array<{ article: Article; seen: Set<string>; fallback: boolean }> = [];
      // Deux notions à ne pas confondre : `interrupted` dit que la préparation
      // n'a pas tout vu (elle ne retire alors aucune image), `halted` qu'elle
      // a été ARRÊTÉE ici (coupure, changement de serveur, « Annuler »). Un
      // flux en échec à la lecture des listes pose le premier, pas le second :
      // il empêchait aussi la reprise des refusés pour occupation.
      let halted = false;
      for (const a of ordered) {
        if (offline()) { interrupted = halted = true; break; }
        if (scopeLeft()) { interrupted = halted = true; break; }
        if (prepCancelRequested) { interrupted = halted = true; stoppedOnCancel = true; break; }

        let extracted: string | null = peekExtract(a.id)?.content ?? null;
        let refusedBusy = false;
        let lacksFull = false;
        const wantsFull = !!a.url && effectiveAutoExtract(ui.autoExtractDefault, ui.feedSettings, a.sourceId);
        if (a.url && !extracted) {
          const stored = await getExtract(a.id);
          extracted = stored?.content ?? null;
          // Device full: a new extract could not be kept — read what is
          // already stored, fetch nothing.
          // Et seulement là où l'article s'ouvrirait en article complet : un
          // flux réglé « Non » (ou au défaut, global éteint) n'est pas extrait
          // (L-05). La préparation ne lisait jamais le réglage, et un tel
          // article s'ouvrait ensuite en article complet, depuis le cache.
          if (!extracted && !deviceFull && wantsFull) {
            try {
              const content = await extractFullContent(a.url);
              await putExtract(a.id, content);
              extracted = content.content;
            } catch (err) { refusedBusy = refusedForBusy(err); /* keep the RSS content */ }
          }
          // Un extrait d'une version antérieure, que la réextraction n'a pas
          // remplacé, reste celui que l'article ouvre (hors ligne, et en ligne
          // en repli) : ses images sont préparées et gardées, sinon le
          // balayage final les retire (M-03). Pas pour un flux réglé
          // « Article complet : Non » (relecture R2-6) : il s'ouvre sur le
          // contenu du flux, et les images de l'ancien extrait prenaient la
          // place de celles qu'on lira.
          if (!extracted && wantsFull) extracted = (await getOutdatedExtract(a.id))?.content ?? null;
          lacksFull = wantsFull && !extracted;
        }

        let urls: string[] = [];
        if (!budgetReached) {
          urls = articleImageUrls(a.content, extracted, budget.perArticle);
          await sweepImages(urls);
        }

        if (refusedBusy) { busy.push({ article: a, seen: new Set(urls), fallback: !!extracted }); continue; }
        if (lacksFull) missingFull++;
        if (wantsFull) wantFull++;
        advance();
      }

      // Reprise des refusés pour occupation (limites restantes du second
      // round) : la file du serveur se libère en quelques secondes, et sans
      // reprise l'article restait sans article complet jusqu'à la préparation
      // suivante. Après une attente courte et croissante, deux fois au plus
      // (`PREP_BUSY_RETRY_DELAYS_MS`). « Annuler », une coupure ou un
      // changement de serveur interrompent l'attente dans le quart de seconde
      // (`waitUnless`) ; les images de l'extrait obtenu entrent dans le même
      // budget, sans compter deux fois celles déjà préparées pour l'article.
      for (let round = 0; round < PREP_BUSY_RETRY_DELAYS_MS.length && busy.length && !halted; round++) {
        // Pendant l'attente, l'onglet dit qu'il attend le serveur (idée du
        // troisième round 1.9.0) : jusqu'à 15 s sans un mot, la préparation
        // semblait figée. Retiré dès la reprise, au premier `publish()`.
        publish(busy.length);
        const waited = await waitUnless(PREP_BUSY_RETRY_DELAYS_MS[round], () => prepCancelRequested || scopeLeft() || offline());
        publish();
        if (!waited) {
          interrupted = halted = true;
          if (prepCancelRequested) stoppedOnCancel = true;
          break;
        }
        const lastRound = round === PREP_BUSY_RETRY_DELAYS_MS.length - 1;
        const again: typeof busy = [];
        for (const entry of busy) {
          if (offline()) { interrupted = halted = true; break; }
          if (scopeLeft()) { interrupted = halted = true; break; }
          if (prepCancelRequested) { interrupted = halted = true; stoppedOnCancel = true; break; }
          const { article: a, seen } = entry;
          let obtained = entry.fallback;
          if (!deviceFull && a.url) {
            try {
              const content = await extractFullContent(a.url);
              await putExtract(a.id, content);
              obtained = true;
              if (!budgetReached) {
                // Le plafond par article vaut pour les deux passages réunis.
                const fresh = articleImageUrls(a.content, content.content, budget.perArticle).filter((u) => !seen.has(u));
                await sweepImages(fresh.slice(0, Math.max(0, budget.perArticle - seen.size)));
              }
            } catch (err) {
              if (!lastRound && refusedForBusy(err)) { again.push(entry); continue; }
            }
          }
          if (!obtained) missingFull++;
          wantFull++;
          advance();
        }
        busy = again;
      }
      // Nothing else evicts prepared images. Only a run that saw the whole list
      // may decide what is no longer wanted: not one cut short by the network or
      // by an unopenable cache, and not one with images turned off (that keeps
      // what was prepared rather than wiping it).
      if (!interrupted && !scopeLeft() && budget.bytes > 0) await pruneImages(keptImages, undefined, scope);
      set({
        offlinePrep: {
          running: false, phase: 'done', done, total: ordered.length, missingFull, wantFull,
          imagesFound, imagesStored, imagesFailed,
          budgetStopped: budgetReached && budget.bytes > 0, deviceFull, imagesError,
          ...(stoppedOnCancel ? { cancelled: true } : {}),
          ...(stopped || halted ? { stopped: true }
            : !subs.length || (feedsFailed && feedsFailed === feeds.length) ? { failed: 'feeds' as const }
            : feedsFailed ? { feedsFailed } : {}),
        },
      });
    } finally {
      // Une erreur imprévue (import dynamique introuvable après un déploiement,
      // IndexedDB) laissait « Préparer » en cours jusqu'au rechargement.
      const prep = get().offlinePrep;
      // Interrompue pendant les listes, `done` compte des flux, pas des articles.
      if (prep?.running) set({ offlinePrep: { ...prep, ...(prep.phase === 'lists' ? { done: 0, total: 0 } : {}), running: false, phase: 'done', failed: 'error' } });
      prepCancelRequested = false;
    }
  },

  cancelOfflinePrep: () => {
    if (get().offlinePrep?.running) prepCancelRequested = true;
  },

  loadArticles: async () => {
    // Pendant une recherche, la liste affichée est celle des résultats :
    // « recharger la liste » (Rafraîchir, la pastille des nouveaux, un retour
    // en arrière), c'est la compléter par les articles arrivés depuis le
    // balayage. Ce chemin posait `loading`/`revalidating` puis renonçait sur
    // `sameView()` sans les relever : squelette et spinner restaient à vrai.
    if (get().searchQuery) return topUpSearch();
    // Une vue qui repart de zéro n'est pas une arrivée ; elle n'écrit rien
    // non plus : `writeEpoch` ne bouge pas (voir sa déclaration).
    countsEpoch++;
    if (get().randomView) return drawRandomList();
    const { selectedFeed, filter } = get();
    const key = viewKey(selectedFeed, filter);
    const since = localWrites.mark();
    // `viewKey` ne voit que le flux et le filtre : une recherche démarrée
    // pendant l'aller-retour ci-dessous (ex. le bouton « chercher dans tous
    // les flux » de l'état vide, qui enchaîne `selectView` puis `search`
    // sans attendre le premier) restait invisible à cette garde, et le flux
    // nu écrasait les résultats de la recherche à sa place (I1, revue
    // finale). `runScan`/`loadMore` se gardent déjà sur `viewIdentity`
    // (flux + filtre + requête) ; ce chemin-ci renonce plus simplement dès
    // qu'une recherche est en cours, avant sa propre écriture.
    const sameView = () => viewKey(get().selectedFeed, get().filter) === key && !get().searchQuery && !get().randomView;
    const cached = memGet(key);
    // Memory cache already painted (set by the select action) → no spinner.
    // `revalidating` covers the gap this leaves: the request below (2.) stays
    // in flight until it resolves, whether or not `cached` was set.
    // La liste repart du serveur : ce qui était signalé comme nouveau y sera.
    // La liste gardée montrée à la demande du lecteur reste à l'écran d'ici là ;
    // ce chargement-ci, demandé depuis, a le droit de la remplacer.
    const savedList = get().savedList && savedFor?.key === key ? 'waiting' : null;
    const load = ++loadSeq;
    if (boundAsk?.key !== key) dropBoundAsk();
    if (savedList) savedFor = { key, load: 0 };
    set({ loading: !cached && !savedList, revalidating: true, newInView: 0, listFailed: false, serverSlow: null, savedList, listReceptionOrder: savedList ? get().listReceptionOrder : receptionFlag(get(), cached) });
    if (get().loading) watchSlowAnswer();
    // Rouvrir ou recharger compte pour un nouvel affichage : la borne de la copie
    // en mémoire tairait, « plus anciens d'abord », ce qui est arrivé depuis elle.
    if (viewOrder(selectedFeed) === 'oldest' && get().continuation !== null) set({ listBound: null });

    // 1. Server cache (SWR) — only when memory had nothing, for an instant-ish
    //    first paint (first visit this session / cross-device). Non-blocking.
    if (!cached) {
      fetchArticleStream(filter, selectedFeed, PAGE_SIZE, null, true)
        .then((c) => {
          if (!c || !sameView() || !get().loading) return;
          const articles = reconcile(c.items.map(normalizeArticle), filter, since);
          memSet(key, keptList(articles, c.continuation, c.receptionOrder, pageBound(c)));
          set({ articles, continuation: c.continuation, loading: false, listBound: pageBound(c), listReceptionOrder: receptionFlag(get(), c) });
        })
        .catch(() => {});
    }

    // 2. Live request — authoritative; updates the view + memory cache.
    try {
      const result = await fetchArticleStream(filter, selectedFeed, PAGE_SIZE, null);
      await ensureQueue();
      if (!sameView()) {
        // Une recherche a pris la vue pendant le vol (même flux, même
        // filtre) : personne d'autre ne relèvera les drapeaux posés plus
        // haut. Un vrai changement de vue, lui, a son propre chargement qui
        // les possède désormais.
        // Un tirage, lui aussi, possède ses drapeaux.
        if (viewKey(get().selectedFeed, get().filter) === key && !get().randomView) set({ loading: false, revalidating: false });
        return;
      }
      if (!result) { set({ loading: false, revalidating: false }); return; }
      const articles = reconcile(result.items.map(normalizeArticle), filter, since);
      if (get().savedList && savedFor && load <= savedFor.load) {
        answerBehindSavedList(key, keptList(articles, result.continuation, result.receptionOrder, pageBound(result)));
        learnBound();
        return;
      }
      // La vue s'ouvre, ou se recharge à la demande : une page qui ne dit pas sa
      // borne la rend inconnue, et la question se repose.
      const newest = pageBound(result);
      const bound = newest === null ? null : higherBound(get().listBound, newest);
      dropBoundAsk();
      memSet(key, keptList(articles, result.continuation, result.receptionOrder, bound));
      listPut(key, articles, result.continuation, undefined, result.receptionOrder, bound).catch(() => {}); // persist for offline
      warmExtracts(articles, viewIdentity(get())); // background: extract the whole page for offline
      set((state) => {
        const newErrors = { ...state.feedErrors };
        if (selectedFeed) delete newErrors[selectedFeed.id];
        // Reconcile the sidebar count: a specific feed that's fully loaded (no
        // more pages) with every article read has 0 unread — trust that over a
        // lagging server count that would otherwise show a phantom "1 unread".
        // Starred (and read later) show part of the feed: they can prove an
        // unread article is left, never that none is.
        let unreadCounts = state.unreadCounts;
        if (selectedFeed && result.continuation == null) {
          if (!articles.every((a) => a.read)) {
            setZeroFloor(selectedFeed.id, false); // fully loaded but some unread → drop the floor
          } else if (filter === 'all' || filter === 'unread') {
            setZeroFloor(selectedFeed.id, true); // hold it at 0 through the server-count lag
            if ((unreadCounts[selectedFeed.id] || 0) !== 0) {
              unreadCounts = { ...unreadCounts, [selectedFeed.id]: 0 };
            }
          }
        }
        return {
          articles, continuation: result.continuation, loading: false, revalidating: false, feedErrors: newErrors, unreadCounts, serverRefused: false, savedList: null,
          listBound: bound, listReceptionOrder: receptionFlag(state, result),
        };
      });
      learnBound();
    } catch (err) {
      if (!sameView()) return;
      // FreshRSS a refusé (401 de lui, ni de FriRSS ni d'un portail) : le mot de
      // passe d'API a sans doute changé (campagne 1.11.2, m3).
      const refused = isFreshrssRefusal(err);
      // La liste gardée est déjà à l'écran : elle y reste, telle quelle.
      if (get().savedList) {
        if (refused && !get().serverRefused) void pushI18nToast('emptyState.serverRefusedHint', { tone: 'error' });
        set({ serverRefused: refused, ...(savedFor && load > savedFor.load ? { revalidating: false } : {}) });
        return readFailure(err);
      }
      // Offline fallback: serve the persisted list so reading still works.
      const served = await offlineList(viewAddress(selectedFeed, filter));
      // Demandée entre-temps (`showSavedList`) : la même est déjà là.
      if (!sameView() || get().savedList) return;
      if (served) {
        memSet(key, keptList(served.articles, served.continuation, served.receptionOrder, served.bound));
        if (served.rebuilt) rebuiltViews.add(key);
        // La liste gardée masquerait le refus : il se dit une fois.
        if (refused && !get().serverRefused) void pushI18nToast('emptyState.serverRefusedHint', { tone: 'error' });
        set({
          articles: served.articles, continuation: served.continuation, loading: false, revalidating: false, serverRefused: refused,
          listBound: served.bound ?? null,
          listReceptionOrder: receptionFlag(get(), served),
        });
        return readFailure(err);
      }
      console.error('[FriRSS] loadArticles error:', err);
      set((state) => ({
        loading: false,
        revalidating: false,
        listFailed: true,
        serverRefused: refused,
        feedErrors: selectedFeed
          ? { ...state.feedErrors, [selectedFeed.id]: Date.now() }
          : state.feedErrors,
      }));
      return readFailure(err);
    }
  },

  showSavedList: async () => {
    if (!get().loading || get().searchQuery) return;
    // Un tirage n'a pas de liste gardée : comme quand il échoue sans réponse,
    // la vue normale prend le relais. Le réglage reste.
    if (get().randomView) showRandomView(false);
    if (!get().loading) return; // la vue normale était en mémoire : déjà à l'écran
    const { selectedFeed, filter } = get();
    const key = viewKey(selectedFeed, filter);
    const load = loadSeq;
    const served = await offlineList(viewAddress(selectedFeed, filter)).catch(() => null);
    // Entre-temps, la réponse est arrivée ou la vue a changé : plus rien à montrer.
    const s = get();
    if (load !== loadSeq || !s.loading || s.searchQuery || s.randomView) return;
    if (viewKey(s.selectedFeed, s.filter) !== key) return;
    if (!served?.articles.length) { set({ serverSlow: 'none' }); return; }
    // Pas dans le cache mémoire : un retour sur la vue la peindrait comme une
    // liste confirmée par le serveur.
    if (served.rebuilt) rebuiltViews.add(key);
    savedFor = { key, load };
    set({
      articles: served.articles, continuation: served.continuation, loading: false, revalidating: false,
      serverSlow: null, savedList: 'waiting', listBound: served.bound ?? null, listReceptionOrder: receptionFlag(s, served),
    });
    // La barre latérale avec : ses compteurs et ses étiquettes attendaient eux
    // aussi la réponse.
    void restoreKeptCounts(set).catch(() => {});
    void showKeptLabels();
  },

  setRandomView: (on) => {
    if (on === get().randomView) return;
    if (on && (!canRandomView(get().filter) || get().searchQuery)) return;
    // Le bouton est le réglage : choisi, il reste choisi pour cette vue. Sans réseau,
    // le choix est retenu et la liste ne bouge pas : il servira à la prochaine visite.
    useUiStore.getState().setViewRandom(useAuthStore.getState().activeServerId, get().selectedFeed?.id ?? '', on);
    if (on && !opensRandom(get().selectedFeed)) return;
    showRandomView(on);
  },

  openHome: () => {
    set({ randomView: viewOpensRandom(get()) });
    void get().loadArticles();
  },

  syncRandomView: (before) => {
    const { selectedFeed, subscriptions, searchQuery } = get();
    // Sans abonnements, la vue n'est peut-être pas encore restaurée : pas de tirage pour
    // rien, le choix s'applique à sa prochaine ouverture.
    if (!useAuthStore.getState().isAuthenticated || !subscriptions.length || searchQuery) return;
    const key = randomViewKey(useAuthStore.getState().activeServerId, selectedFeed?.id ?? '');
    // Seul un choix changé compte : le repli d'un serveur muet ne se rejoue pas ici.
    if (!before[key] === !useUiStore.getState().randomViews[key]) return;
    const want = viewOpensRandom(get());
    if (want !== get().randomView) showRandomView(want);
  },

  loadMore: async (opts) => {
    // Une recherche est déjà entièrement en mémoire : paginer, c'est montrer
    // la tranche suivante. Plus aucun appel réseau — c'est ce chemin qui
    // appendait autrefois le flux nu sous une boîte de recherche remplie.
    // `continuation` n'a plus aucun sens ici : la garde plus bas ne la
    // consulte donc jamais pour une recherche.
    if (get().searchQuery) { get().showMoreSearchResults(); return; }

    const { continuation, selectedFeed, filter, loadingMore, revalidating } = get();
    if (!canLoadMore({ hasContinuation: !!continuation, loadingMore, revalidating })) return;
    // La vue POUR LAQUELLE cette page est demandée, retenue avant la requête.
    // Sans elle, une page arrivée après un changement de flux abîmait deux
    // choses d'un coup : `state.articles` étant la NOUVELLE liste, la page de
    // l'ancienne vue lui était appendue ; et cette liste mélangée était écrite
    // dans les caches sous la clé de l'ANCIENNE vue, donc la corruption
    // survivait au rechargement. `viewIdentity` couvre le flux, le filtre et
    // la recherche — les trois choses qui changent la liste à l'écran.
    const view = viewIdentity(get());
    const generation = listGeneration;
    // `loadingMore` n'est rendu que par la DERNIÈRE demande (R3T3-2, troisième
    // round 1.9.0) : après une bascule de serveur (`resetAndReload` le remet à
    // faux), la nouvelle vue lance sa propre suite, et le règlement tardif de
    // l'ancienne le faisait retomber sous elle. Une bascule de flux ne le remet
    // pas : là, l'ancienne demande est la dernière, et c'est elle qui rend la main.
    const ticket = ++loadMoreTicket;
    const release = () => { if (ticket === loadMoreTicket) set({ loadingMore: false }); };
    // La suite de la page en vol : celle d'entrée, puis celle de chaque page
    // de doublons traversée (plus bas).
    let asked: string | null = continuation;
    const stale = () => viewIdentity(get()) !== view || generation !== listGeneration || get().randomView || get().continuation !== asked;
    set({ loadingMore: true });
    dropBoundAsk(); // la suite passe devant ; redemandée après elle
    const key = viewKey(selectedFeed, filter);
    const order = viewOrder(selectedFeed);
    // Bornes de la traversée d'une queue déjà chargée (RO-03) : jamais plus de
    // pages de doublons que la liste n'en contient, jamais deux fois la même suite.
    // Les favoris d'un flux sont filtrés côté client (`fetchArticleStream`) :
    // les pages du serveur couvrent tout le flux, la liste n'en garde que les
    // favoris, et sa taille ne dit rien du nombre de pages servies — 40 favoris
    // bornaient à 2 pages une queue qui en comptait 8, et la liste se disait
    // finie avant un favori arrivé depuis (RZ-02). Là, seul un plafond fixe
    // garde d'un serveur qui ne finirait pas, et il garde la suite.
    const clientFiltered = filter === 'starred' && !!selectedFeed;
    const hopLimit = clientFiltered
      ? CLIENT_FILTERED_HOP_LIMIT
      : duplicatePageLimit(get().articles.length, PAGE_SIZE);
    const seen = new Set<string | null>([asked]);
    let hops = 0;
    let probed = false;
    // La liste se redit finie : arrêtée sur une suite que plus aucun geste ne
    // demanderait (le lecteur est en bas, la liste n'a pas grandi), elle
    // promettait une suite et restait figée.
    // L'état de réception de la liste : une page qui renonce au tri le rend
    // vrai pour toute la liste, dont le haut seul est trié.
    let reception = order === 'published' && get().listReceptionOrder;
    // Le compte du bandeau quand la page en vol a été demandée (`arrivalsLeftAfterPage`).
    let countedBefore = get().newInView;
    // `nothingBeyond` : FreshRSS vient de dire que rien ne suit la queue. Les
    // autres fins (plafond de pages en doublon) ne le savent pas : le bandeau
    // garde alors son compte, et son clic ira chercher ce qui suit.
    // Une page qui prolonge la liste gardée (`savedList`) ne se range pas en
    // mémoire, ni par-dessus la page que le serveur a rendue depuis.
    const keep = (rows: Article[], next: string | null) => {
      const { savedList: saved, listBound: bound } = get();
      if (!saved) memSet(key, keptList(rows, next, reception, bound));
      if (!saved || !memGet(key)) listPut(key, rows, next, undefined, reception, bound).catch(() => {});
    };
    const finish = (nothingBeyond = false) => set((state) => {
      keep(state.articles, null);
      return {
        continuation: null, loadingMore: false,
        newInView: arrivalsLeftAfterPage({ order, listEnded: nothingBeyond, now: state.newInView, countedBefore }),
      };
    });

    try {
      for (;;) {
        const since = localWrites.mark();
        countedBefore = get().newInView;
        const result = await fetchNextPage(filter, selectedFeed, asked);
        // La vue a changé pendant l'aller-retour : cette page n'appartient plus
        // à rien de ce qui est affiché. On la jette entièrement — pas d'ajout,
        // pas d'écriture de cache, pas de `continuation` — et on rend la main.
        // Ni sur un tirage, qu'on y soit entré par le bouton, une visite ou la fin
        // d'une recherche : ajoutée, la page rangerait le mélange sous la clé de la vue.
        // Ni quand la suite a changé pendant le vol : une relecture (retour
        // d'onglet) a remplacé toute la liste par une nouvelle première page avec
        // sa propre suite. Cette page-ci prolongeait l'ancienne : ajoutée sous la
        // nouvelle, elle laissait un trou où des non-lus devenaient inatteignables,
        // et ce trou partait au cache. Une queue recousue garde sa suite : la
        // page reste valable.
        if (stale()) { release(); return; }
        if (!result) { set({ loadingMore: false }); return; }

        const page = reconcile(readByRange(result.items.map(normalizeArticle), view, since), filter, since);
        const next = result.continuation;
        // Sans doublon : la relecture a pu rendre en tête des articles que
        // cette page apporte aussi (L-01).
        const articles = appendPage(get().articles, page);
        // Une page entière d'articles déjà là, avec une suite : la liste n'a pas
        // grandi, donc aucun `scroll` ne redemandera la suivante, et le lecteur
        // resterait en bas devant rien (D-01 : la suite d'une relecture repasse
        // par la queue déjà chargée). Une page vide (favoris filtrés côté client)
        // n'en est pas une : elle garde son message, plus bas. `loadingMore`
        // reste levé le temps de décider, pour qu'aucun défilement ne relance la
        // même suite en parallèle.
        const duplicate = page.length > 0 && articles.length === get().articles.length && next !== null;
        reception = order === 'published' && (reception || !!result.receptionOrder);
        // Du plus ancien au plus récent, la suite peut porter des arrivées : elles
        // sont à l'écran, « Tout lu » va jusqu'à elles.
        if (order === 'oldest') set({ listBound: boundWithRows(get().listBound, page, next === null) });
        keep(articles, next); // persist extended list
        set((state) => ({
          articles, continuation: next, loadingMore: duplicate, ...(reception ? { listReceptionOrder: true } : {}),
          newInView: arrivalsLeftAfterPage({ order, listEnded: next === null, now: state.newInView, countedBefore }),
        }));
        asked = next;
        // Même vue qu'à l'ouverture : ces articles s'ajoutent au travail en
        // cours au lieu de l'annuler (voir `src/lib/warmSchedule.ts`).
        if (!duplicate) warmExtracts(get().articles, viewIdentity(get())); // background: extract newly loaded pages for offline

        if (duplicate) {
          // Du plus ancien au plus récent, ce qui suit la queue est plus RÉCENT
          // que son dernier article : une référence d'identifiant dit s'il y a
          // quoi que ce soit au-delà. Rien : la liste se redit finie, sans
          // relire toute la queue page par page à chaque retour d'onglet (RO-03).
          // Rien pour `published` : sa relecture ne recoud jamais de queue, et ses
          // pages ne repassent pas par des articles déjà chargés.
          if (order === 'oldest' && !probed) {
            probed = true;
            const beyond = await viewHasBeyond(filter, selectedFeed, get().articles);
            if (stale()) { release(); return; }
            if (!beyond) { finish(true); return; }
          }
          // Le rattrapage d'un ✓ s'arrête à sa page (`listTopUp.ts`) : la suite
          // reste, le prochain défilement la reprendra.
          if (opts?.once) { release(); return; }
          if (seen.has(asked)) { finish(); return; }
          // Une vue filtrée côté client ne sait pas où finit sa queue : au
          // plafond, la suite reste pour le geste suivant plutôt que de rendre
          // inatteignable ce qui la suit.
          if (hops >= hopLimit) { if (clientFiltered) release(); else finish(); return; }
          hops++;
          seen.add(asked);
          continue;
        }

        // « Plus anciens d'abord », liste finie, et des arrivées comptées pendant
        // la lecture : le relevé des compteurs traîne derrière le serveur, et
        // l'article peut déjà être dans la page reçue. FreshRSS dit si quelque
        // chose suit la queue ; sinon, le bandeau annonçait un article déjà à
        // l'écran (relecture 1.11.5). Une seule requête, dans ce cas seulement.
        if (order === 'oldest' && next === null && get().newInView > 0) {
          const counted = get().newInView;
          const beyond = await viewHasBeyond(filter, selectedFeed, get().articles);
          if (stale()) return;
          if (!beyond) set((state) => ({ newInView: Math.max(0, state.newInView - counted) }));
        }

        // Le clic a-t-il changé quoi que ce soit à l'écran ? Les favoris d'un
        // flux sont filtrés CÔTÉ CLIENT (voir `fetchArticleStream` ci-dessus) :
        // une page peut légitimement ne rendre AUCUNE ligne. Sans un mot pour
        // le dire, des clics répétés repeignent le même écran vide et le
        // bouton a l'air cassé.
        if (shouldReportInvisibleProgress({ itemsAdded: result.items.length, hasMore: next != null })) {
          await pushI18nToast('toast.loadMoreEmpty');
        }
        return;
      }
    } catch {
      // Même garde que la réussite (R3T3-2) : l'échec d'une page d'une vue
      // quittée ne dit rien sur la vue affichée, saine — « Erreur de
      // chargement » s'y affichait après une bascule de flux ou de serveur.
      if (stale()) { release(); return; }
      set({ loadingMore: false });
      // Le `catch` se contentait de remettre `loadingMore` à faux : sur un
      // échec réseau/serveur, le bouton reprenait son état de départ sans un
      // mot nulle part. Réutilise le mécanisme de toast existant et un
      // message d'erreur déjà traduit plutôt que d'en inventer un nouveau.
      await pushI18nToast('sidebar.loadError', { tone: 'error' });
    } finally {
      learnBound();
    }
  },

  toggleRead: async (article, opts) => {
    const newRead = !article.read;
    const g = gesture(article, 'read', newRead); // portée du geste, pas celle de l'échec — voir `Gesture`
    // Une seule page de rattrapage, décidée au moment du retrait et exécutée
    // APRÈS le `try` : un geste ⇒ au plus une requête, sans effet React pour
    // la relancer (voir `src/lib/listTopUp.ts` pour les deux emballements que
    // cette forme interdit).
    let topUp = false;
    // Le retrait de la LIGNE est optimiste, comme le drapeau `read` : attendre
    // la confirmation faisait payer à l'utilisateur l'aller-retour vers
    // FreshRSS — instantané quand il répond vite, plusieurs secondes sinon.
    // Ce qu'il en coûte est assumé plus bas : le rollback doit savoir remettre
    // une ligne déjà partie — sa place est recalculée par `planRowRestore()`,
    // qui s'abstient si la vue a changé ou si l'article est déjà revenu.
    const leaving = shouldLeaveList({
      becameRead: newRead,
      filter: get().filter,
      implicit: opts?.implicit ?? false,
      selected: get().selectedArticle?.id === article.id,
    });
    // Ce que le rollback retient du retrait : la ligne elle-même, la VUE d'où
    // elle vient, et le voisin qu'elle avait au-dessus. Pas son index — entre
    // le retrait et un refus, la liste peut avoir changé de flux, avoir été
    // remplacée par un rafraîchissement, ou avoir perdu d'autres lignes ; un
    // index ne survit à aucun des trois (`src/lib/rollbackRow.ts`).
    const removedIndex = leaving ? get().articles.findIndex((a) => a.id === article.id) : -1;
    const removedRow = removedIndex >= 0 ? get().articles[removedIndex] : null;
    const removedPreviousId = removedIndex > 0 ? get().articles[removedIndex - 1].id : null;
    const removedView = viewIdentity(get());
    // Optimistic update — instant UI feedback
    noteWrite(article.id, 'read', newRead);
    if (!newRead) {
      for (const since of unreadSinceMarkAll.keys()) since.set(article.id, article);
      // Un non-lu de plus : tenus à zéro, les compteurs où il entre le cacheraient.
      const { selectedFeed: shown, subscriptions } = get();
      const categories = subscriptions.find((s) => s.id === article.sourceId)?.categories ?? [];
      for (const id of [article.sourceId, shown?.id, ...(article.labels ?? []), ...categories.map((c) => c.id)]) if (id) liftZeroFloors(id);
    }
    set((state) => {
      const updated = state.articles.map((a) =>
        a.id === article.id ? { ...a, read: newRead } : a
      );
      return {
        articles: leaving ? updated.filter((a) => a.id !== article.id) : updated,
        selectedArticle:
          state.selectedArticle?.id === article.id
            ? { ...state.selectedArticle, read: newRead }
            : state.selectedArticle,
        unreadCounts: updateCount(state.unreadCounts, article, newRead ? -1 : 1),
        specialUnread: afterReadChange(state.specialUnread, article, newRead ? -1 : 1),
      };
    });
    bumpCountsEpoch(); // écriture locale — voir la garde en tête de fichier
    memMarkRead(article.id, newRead);
    persistCurrentView(get);
    // Le corpus gardé suit l'optimisme : sans ce relais, une recherche future
    // réutiliserait le corpus et ressortirait l'ancien état de lecture.
    patchSearchCorpus(article.id, { read: newRead });
    try {
      // Important 1 (deuxième re-revue) : posé AVANT l'appel réseau, levé
      // dans le `finally` qui suit — que l'appel réussisse ou échoue. Un
      // relevé qui capture ce drapeau avant son propre aller-retour sait
      // qu'une écriture est en vol, même si l'epoch (posé plus haut) ne
      // bouge plus d'ici là. Voir la garde en tête de fichier.
      readWritesInFlight++;
      try {
        await inOrder(g, article.id, 'read', () => (newRead ? markAsRead(article.id) : markAsUnread(article.id)));
      } finally {
        readWritesInFlight--;
        bumpCountsEpoch(); // règlement (succès ou échec)
        redoSpecialWhenSettled(); // premier relevé écarté par cette écriture
      }
      await settleAction(set, g, article, 'read', newRead).catch(() => {});
      // La purge du cache MÉMOIRE des autres vues attend la confirmation : un
      // refus n'y a alors rien à défaire, la ligne y étant toujours. (La vue
      // affichée, mémoire et disque, est déjà réécrite d'avance par le
      // `persistCurrentView` ci-dessus.) Le chemin HORS LIGNE, qui garde la
      // ligne retirée, doit donc purger de son côté — voir le `catch`.
      if (leaving) {
        memRemoveFromViews(article.id, 'unread');
        persistCurrentView(get);
        // Ce qui reste peut désormais tenir tout entier dans la fenêtre : plus
        // rien ne défile, aucun `scroll` n'est émis, et la pagination
        // s'arrêterait là avec une `continuation` pourtant non nulle. Le
        // critère est bien le débordement, mesuré par la liste elle-même
        // (`src/lib/listOverflow.ts`) — un nombre de lignes restantes ne veut
        // rien dire d'un écran à l'autre.
        const s = get();
        topUp = shouldTopUpAfterRemoval({
          listCanScroll: listCanScroll(),
          hasContinuation: s.continuation != null,
          loadingMore: s.loadingMore,
          searching: !!s.searchQuery,
        });
      }
    } catch (err) {
      // No network: keep the optimistic state and replay it later. Only a
      // server refusal is rolled back.
      if (isNetworkFailure(err)) {
        // La ligne RESTE retirée : l'état optimiste est celui qu'`enqueueAction`
        // rejouera. La remettre contredirait la file d'attente. Le cache
        // mémoire doit donc suivre, sans quoi quitter la vue et y revenir la
        // repeint — marquée LUE, sous « Non lus », sans spinner et sans limite
        // de temps. C'est le symptôme exact de l'issue #10, par le seul chemin
        // qui ne purgeait pas.
        if (leaving) memRemoveFromViews(article.id, 'unread');
        await enqueueAction(set, g, article, 'read', newRead, err);
        // La ligne reste partie alors que RIEN n'a été écrit. Hors ligne, le
        // bandeau global suffit ; en ligne — un 5xx de FreshRSS, une requête
        // restée sans réponse — plus rien ne le signalait. Un geste dont le
        // serveur a été quitté pendant l'attente (R3-01) n'a pas échoué : il
        // attend le sien, et le message s'afficherait sur un autre. Retenu sur
        // la liste gardée : silence, comme hors ligne, l'avis du haut le dit.
        if (!(err instanceof WriteContextMoved || err instanceof HeldBack)) await notifyWriteFailure(err);
        return;
      }
      // Rollback sur refus du serveur : tout est rendu, la ligne comprise —
      // mais seulement si la liste à l'écran est encore la sienne et qu'elle
      // n'y est pas déjà revenue. `planRowRestore` tranche, et recalcule la
      // place sur la liste TELLE QU'ELLE EST.
      // Un balayage va du plus récent au plus ancien, quel que soit l'ordre de la vue ;
      // une recherche hors ligne, elle, filtre la liste gardée, dans son ordre.
      const scanned = !!get().searchQuery && get().searchScan.error !== 'offline';
      const plan = removedRow
        ? planRowRestore({
            row: removedRow,
            articles: get().articles,
            viewAtRemoval: removedView,
            viewNow: viewIdentity(get()),
            previousId: removedPreviousId,
            oldestFirst: !scanned && viewOrder(get().selectedFeed) === 'oldest',
            byReception: !get().randomView
              && (scanned || get().listReceptionOrder || viewOrder(get().selectedFeed) !== 'published'),
          })
        : null;
      dropGesture(g);
      localWrites.rollback(g.scope, article.id, 'read', !newRead);
      // Refusé par un serveur quitté : l'écran, ses compteurs et ses caches sont ceux
      // du suivant, où le même numéro désigne un autre article. Le registre suffit.
      if (offlineScope() !== g.scope) return;
      set((state) => {
        const articles = plan?.insert
          ? [...state.articles.slice(0, plan.index), removedRow!, ...state.articles.slice(plan.index)]
          : state.articles.map((a) => (a.id === article.id ? { ...a, read: !newRead } : a));
        return {
          articles,
          selectedArticle:
            state.selectedArticle?.id === article.id
              ? { ...state.selectedArticle, read: !newRead }
              : state.selectedArticle,
          unreadCounts: updateCount(state.unreadCounts, article, newRead ? 1 : -1),
          specialUnread: afterReadChange(state.specialUnread, article, newRead ? 1 : -1),
        };
      });
      bumpCountsEpoch(); // écriture locale (rollback) — voir la garde en tête de fichier
      memMarkRead(article.id, !newRead);
      persistCurrentView(get);
      // Le corpus doit revenir avec la ligne : un refus laissé tel quel y
      // garderait l'état optimiste, jamais écrit côté FreshRSS.
      patchSearchCorpus(article.id, { read: !newRead });
      // Le rollback rend la ligne et le compteur, mais une ligne qui
      // réapparaît toute seule est incompréhensible : il faut la commenter —
      // pas sur un autre serveur, si celui-ci a été quitté entre-temps.
      if (offlineScope() === g.scope) await notifyWriteFailure(err);
    }
    // Hors du `try` : une page de rattrapage en échec ne doit jamais être
    // confondue avec un marquage refusé, et ne déclenche RIEN d'autre.
    // `loadMore` avale ses propres erreurs — un échec s'arrête ici. `once` :
    // une page de doublons (suite d'une relecture qui repasse par la queue)
    // n'en enchaîne pas d'autres sous ce geste (RO-03).
    if (topUp) await get().loadMore({ once: true });
  },

  toggleStar: async (article) => {
    const newStarred = !article.starred;
    // Retirer le favori depuis la vue Favoris NE SORT PAS l'article de la
    // liste ; la vue se réconcilie au rechargement.
    //
    // Depuis 2026-09-01, `toggleRead` retire la ligne sous le filtre non-lus
    // (issue #10) : l'alignement invoqué ici ne tient donc plus, et c'est
    // assumé. La règle n'est pas « tous les sites d'écriture se ressemblent »
    // mais « une mise à l'écart explicite retire, sous le filtre qu'elle
    // concerne ». Personne n'a demandé ce comportement pour les favoris, et
    // l'y étendre coûterait le même soin : retrait après confirmation
    // seulement, sans quoi le rollback ci-dessous — un simple `.map()` —
    // laisserait l'article hors de l'écran tout en le gardant favori.
    //
    // Ce retrait venait du commit initial, sans décision consignée, et il
    // coûtait cher : le rollback ne pouvait pas remettre une ligne déjà
    // retirée, donc un refus du serveur faisait disparaître l'article de
    // l'écran alors qu'il restait en favori côté FreshRSS — avec un compteur
    // correctement restauré annonçant « 1 favori » au-dessus d'une liste vide.
    // Optimistic update — instant UI feedback
    noteWrite(article.id, 'starred', newStarred);
    set((state) => ({
      articles: state.articles.map((a) =>
        a.id === article.id ? { ...a, starred: newStarred } : a
      ),
      selectedArticle:
        state.selectedArticle?.id === article.id
          ? { ...state.selectedArticle, starred: newStarred }
          : state.selectedArticle,
      starredCount: Math.max(0, state.starredCount + (newStarred ? 1 : -1)),
      specialUnread: afterMembershipChange(state.specialUnread, article, 'starred', newStarred),
    }));
    specialEpoch++; // écriture locale — voir la garde de `loadSpecialCounts`
    persistCurrentView(get);
    // Le corpus gardé suit l'optimisme, comme sur `toggleRead`.
    patchSearchCorpus(article.id, { starred: newStarred });
    const g = gesture(article, 'star', newStarred);
    try {
      specialWritesInFlight++;
      try {
        await inOrder(g, article.id, 'star', () => (newStarred ? markAsStarred(article.id) : removeStarred(article.id)));
      } finally {
        specialWritesInFlight--;
        specialEpoch++; // règlement (succès ou échec)
        redoSpecialWhenSettled(); // premier relevé écarté par cette écriture
      }
      await settleAction(set, g, article, 'star', newStarred).catch(() => {});
    } catch (err) {
      // No network: keep the optimistic state and replay it later. Only a
      // server refusal is rolled back.
      if (isNetworkFailure(err)) {
        await enqueueAction(set, g, article, 'star', newStarred, err);
        return;
      }
      // Rollback on failure — un simple `.map()` suffit désormais : plus rien
      // n'est retiré de la liste, il n'y a donc jamais de ligne à réinsérer.
      dropGesture(g);
      localWrites.rollback(g.scope, article.id, 'starred', !newStarred);
      // Refusé par un serveur quitté : l'écran, ses compteurs et ses caches sont ceux
      // du suivant, où le même numéro désigne un autre article. Le registre suffit.
      if (offlineScope() !== g.scope) return;
      set((state) => ({
        articles: state.articles.map((a) =>
          a.id === article.id ? { ...a, starred: !newStarred } : a
        ),
        selectedArticle:
          state.selectedArticle?.id === article.id
            ? { ...state.selectedArticle, starred: !newStarred }
            : state.selectedArticle,
        starredCount: Math.max(0, state.starredCount + (newStarred ? -1 : 1)),
        specialUnread: afterMembershipChange(state.specialUnread, article, 'starred', !newStarred),
      }));
      persistCurrentView(get);
      // Rollback : le corpus revient avec la ligne.
      patchSearchCorpus(article.id, { starred: !newStarred });
      await notifyUndone(err, g.scope);
    }
  },

  // Search — balaye le périmètre courant page par page (`runScan`, plus bas
  // dans ce fichier) et filtre au passage. Voir
  // docs/superpowers/specs/2026-09-23-client-side-search-design.md.
  search: async (query: string) => {
    const trimmed = query.trim();
    if (!trimmed) {
      scanToken++; // périme un balayage en vol
      noteLeftResults(get());
      set({ randomView: viewOpensRandom(get()), searchQuery: '', searchResults: [], searchVisible: PAGE_SIZE, searchScan: { ...IDLE_SCAN } });
      await get().loadArticles();
      return;
    }
    const { selectedFeed, filter } = get();
    const streamId = resolveSearchStreamId(selectedFeed, filter, get().subscriptions);
    const serverId = String(useAuthStore.getState().activeServerId ?? '');
    scanTerms = parseQuery(trimmed);
    const token = ++scanToken;

    // Une recherche repart d'une liste neuve : la pastille de la vue qu'elle
    // recouvre ne doit pas flotter au-dessus des résultats. `continuation`
    // appartenait à la vue nue qu'on quitte ; la laisser pendrait la
    // pagination locale des résultats à celle, périmée, du flux brut.
    // `listFailed: false` : l'échec de la vue nue ne dit rien de la recherche,
    // et son « Réessayer » ne recharge pas la vue pendant qu'une recherche est ouverte.
    set({ randomView: false, searchQuery: trimmed, newInView: 0, searchVisible: PAGE_SIZE, loading: false, continuation: null, listFailed: false, serverRefused: false, savedList: null, listReceptionOrder: false });

    // Hors ligne : aucun balayage possible. On filtre ce qu'on détient — la
    // liste en mémoire et la liste rangée pour cette vue — et la barre d'état
    // dit ce qui a été fouillé. Prétendre avoir tout vu serait pire que ne rien
    // chercher.
    if (isOffline()) {
      await scanOffline(set, get, selectedFeed, filter);
      return;
    }

    if (corpusIsUsable(searchCorpus, streamId, serverId, Date.now())) {
      const hits = corpusMatches(searchCorpus as Corpus, scanTerms);
      set({
        searchResults: hits,
        articles: hits.slice(0, PAGE_SIZE),
        searchScan: { running: false, scanned: (searchCorpus as Corpus).entries.length, done: true, stopped: false, error: null },
      });
      return;
    }

    searchCorpus = createCorpus(streamId, serverId, Date.now());
    set({
      searchResults: [],
      articles: [],
      searchScan: { running: true, scanned: 0, done: false, stopped: false, error: null },
    });
    await runScan(token, streamId, viewIdentity(get()));
  },

  stopSearch: () => {
    // Rien ne tourne : ne pas produire l'état contradictoire
    // { done: true, stopped: true }, que la barre d'état devrait ensuite
    // départager.
    if (!get().searchScan.running) return;
    scanToken++;
    set((s) => ({ searchScan: { ...s.searchScan, running: false, stopped: true } }));
  },

  retrySearch: async () => {
    const { selectedFeed, filter } = get();
    // I3 (revue finale) : hors ligne, reprendre le chemin réseau échoue à
    // coup sûr et réécrit la panne en « connexion perdue pendant le
    // balayage » — faux, la cause est l'absence de réseau, pas une coupure
    // en vol. Emprunter le même chemin que `search()`.
    if (isOffline()) {
      await scanOffline(set, get, selectedFeed, filter);
      return;
    }
    const streamId = resolveSearchStreamId(selectedFeed, filter, get().subscriptions);
    const serverId = String(useAuthStore.getState().activeServerId ?? '');
    // Le corpus gardé peut appartenir à un autre périmètre que celui d'à
    // présent (flux ou serveur changés pendant la panne) : sa continuation ne
    // veut alors plus rien dire pour le flux courant. Repartir d'une
    // recherche neuve plutôt que de mélanger deux flux sous une même étiquette.
    if (!searchCorpus || searchCorpus.streamId !== streamId || searchCorpus.serverId !== serverId) {
      return get().search(get().searchQuery);
    }
    const token = ++scanToken;
    set((s) => ({ searchScan: { ...s.searchScan, running: true, stopped: false, error: null } }));
    await runScan(token, streamId, viewIdentity(get()));
  },

  showMoreSearchResults: () => set((s) => {
    // Ne jamais reculer : si `searchResults` est momentanément plus court que
    // `searchVisible`, `Math.min` seul ferait chuter la tranche affichée — et
    // avec elle, tout ce qui avait déjà été montré.
    const visible = Math.max(s.searchVisible, Math.min(s.searchVisible + PAGE_SIZE, s.searchResults.length));
    // La tranche suivante s'AJOUTE aux lignes affichées au lieu de les
    // recopier depuis `searchResults` : une ligne sortie de la liste (✓ sous
    // le filtre Non lus) ne revient pas, et rien de ce qui est à l'écran
    // n'est réécrit.
    return {
      searchVisible: visible,
      articles: [...s.articles, ...s.searchResults.slice(s.searchVisible, visible)],
    };
  }),

  clearSearch: () => {
    // Referme la recherche comme le ferait une requête blanche : périme un
    // balayage en vol et vide les résultats, sinon une page qui arrive après
    // coup continuerait d'écrire dans `articles`.
    // Fermer une boîte vide ne recharge ni un tirage, ni une liste normale dont le
    // réglage est allumé : celle-ci deviendrait un tirage sans geste.
    if (!get().searchQuery && (get().randomView || viewOpensRandom(get()))) return;
    scanToken++;
    noteLeftResults(get());
    set({ randomView: viewOpensRandom(get()), searchQuery: '', searchResults: [], searchVisible: PAGE_SIZE, searchScan: { ...IDLE_SCAN } });
    get().loadArticles();
  },

  /**
   * Lancer le relevé des non-lus SANS marquer quoi que ce soit.
   *
   * Appelée à l'ouverture de la boîte de confirmation : le relevé coûte une
   * requête par millier d'articles, et ce temps se dépense pendant que la
   * question est lue plutôt qu'après la validation. Si l'utilisateur annule,
   * le relevé est simplement abandonné — il n'a rien écrit.
   */
  prepareMarkAllUndo: () => {
    const plan = planMarkAll();
    markAllAsked = plan;
    set({ markAllCount: null, markAllOlder: null, markAllUnsure: null });
    void plan.reading.then(({ count, ids, failed }) => {
      if (markAllAsked !== plan) return;
      set({
        markAllUnsure: failed ? 'failed' : count === null ? 'capped' : null,
        markAllCount: count,
        markAllOlder: count === null ? null
          : Object.fromEntries(OLDER_DAYS.map((d) => [d, countUpTo(ids ?? [], olderThanBound(plan.at, d))])),
      });
    });
  },

  // La question annulée, son relevé l'est aussi : gardé, il servait au « Tout
  // lu » suivant du même flux (confirmation désactivée entre-temps), et le
  // retour en arrière rendait non lus des articles lus à la main depuis.
  cancelMarkAllUndo: () => { markAllAsked = null; set({ markAllCount: null, markAllOlder: null, markAllUnsure: null }); },

  // Mark all as read
  markAllAsRead: async (days = 0) => {
    // L'écran montre un tirage, l'écriture viderait la vue entière.
    if (get().randomView) return;
    // Favoris, À lire plus tard : l'écriture ignore le filtre et viderait toute
    // la liste de lecture. Le bouton n'y est pas rendu ; l'action s'y refuse
    // aussi, comme `markReadRelative`.
    if (!canMarkAllRead(get().filter)) { markAllAsked = null; return; }
    // Hors ligne, « Tout lu » ne passe pas par la file (documenté) : il le
    // dit, au lieu de ne rien faire en silence (L-23).
    if (isOffline()) {
      await pushI18nToast('toast.markAllOffline', { tone: 'error' });
      return;
    }
    // Sans attente sinon : la vue visée se retient à l'instant du geste.
    if (get().savedList) return refuseOnSavedList(get);
    const { selectedFeed, subscriptions } = get();
    // Home: the main stream, which FreshRSS bounds by feed visibility too —
    // a feed kept in its category is not marked read from "All feeds".
    const streamId = selectedFeed
      ? selectedFeed.id
      : homeStreamId(subscriptions);
    // Relevé AVANT l'appel : `mark-all-as-read` ne rend pas ce qu'il a touché,
    // et seuls les articles non lus à cet instant doivent pouvoir redevenir
    // non lus. Un échec ou un plafond atteint ne retient pas l'action — ils
    // retirent seulement la proposition de défaire (issue #17).
    // Préparé sur ce serveur : `feed/12` existe aussi sur l'autre.
    const plan = markAllAsked?.streamId === streamId && markAllAsked.scope === offlineScope() ? markAllAsked : planMarkAll();
    markAllAsked = null;
    // Même garde que les marquages de plage : les identifiants de flux se
    // recouvrent d'un FreshRSS à l'autre, donc un changement de serveur (ou une
    // déconnexion) pendant le relevé aurait vidé `feed/12` sur un AUTRE
    // serveur, puis mis son compteur à zéro dans sa vue.
    const serveurDemande = String(useAuthStore.getState().activeServerId ?? '');
    const sessionDemandee = !!useAuthStore.getState().backendToken;
    const scopeDemandee = offlineScope();
    // Un « Annuler » cliqué à partir d'ici est le dernier geste : il attend ce
    // marquage, qui ne le couvre pas.
    const annulationsAvant = pendingUndo.keys(scopeDemandee);
    const clic = gestureTime();
    // Déjà lus ici, seul l'envoi a échoué : « Annuler » n'a pas à les rendre.
    const dejaLus = new Set(actionQueue.filter((a) => a.scope === scopeDemandee && a.type === 'read' && a.value).map((a) => entryIdUsec(a.articleId) ?? a.articleId));
    const memeContexte = () => {
      const auth = useAuthStore.getState();
      return String(auth.activeServerId ?? '') === serveurDemande && !(sessionDemandee && !auth.backendToken);
    };
    // Et la VUE : ouvrir un autre flux du même serveur pendant le relevé ne
    // change rien au marquage demandé, mais la suite écrivait dans la vue
    // devenue active — liste vidée, article ouvert affiché lu sans l'être,
    // recherche refermée. Hors de la vue demandée, seuls ses compteurs et son
    // cache suivent.
    const filtreDemande = get().filter;
    const rechercheDemandee = get().searchQuery;
    const memeVue = () => {
      const st = get();
      return st.selectedFeed?.id === selectedFeed?.id && st.filter === filtreDemande && st.searchQuery === rechercheDemandee;
    };
    // Sans confirmation, le relevé se fait ICI, devant l'utilisateur : une
    // requête par millier d'articles, pendant lesquelles il ne se passait
    // rien à l'écran — « j'ai l'impression qu'il ne se passe parfois rien »
    // (2026-09-30). Le total n'est pas connu à cet instant : la barre dit
    // qu'on travaille, sans chiffrer ce qu'elle ignore.
    beginBulk();
    const marquageFini = bulkMarkStarted(scopeDemandee);
    const remisDepuis = new Map<string, Article>();
    const sources = markedSources(selectedFeed, subscriptions);
    // L'accueil marqué avant que les abonnements soient lus : tout y est.
    // Un article porte aussi le nom de sa catégorie parmi ses étiquettes, même d'un flux
    // « visible seulement dans son propre flux », qu'elle ne marque pas.
    const categorie = !!selectedFeed && subscriptions.some((f) => f.categories?.some((c) => c.id === selectedFeed.id));
    const dansLeFlux = (a: Article) => (!selectedFeed && !subscriptions.length) || sources.has(a.sourceId)
      || (!!selectedFeed && !categorie && (selectedFeed.id === STARRED_STREAM ? a.starred : (a.labels ?? []).includes(selectedFeed.id)));
    // « Tout lu » par-dessus un autre : pour ce qu'il couvre, lui seul est le dernier
    // geste, même si l'autre a fini son relevé et attend encore FreshRSS. « Plus
    // vieux que… » ne dit qu'après son relevé ce qu'il couvre : il n'y touche pas.
    if (!days) for (const [since, scope] of unreadSinceMarkAll) if (scope === scopeDemandee) for (const [id, a] of since) if (dansLeFlux(a)) since.delete(id);
    unreadSinceMarkAll.set(remisDepuis, scopeDemandee);
    try {
      const { bound, ids: avant, count, later, failed } = days ? olderOnly(await plan.reading, plan.at, days) : await plan.reading;
      // Ceux-là sont partis avant la borne, qui va les reprendre : à refaire. Un « non
      // lu » donné à partir d'ici attend derrière elle : l'écran doit seulement le garder.
      const avantLaBorne = new Set(remisDepuis.keys());
      if (!memeContexte()) return;
      // FreshRSS n'a pas dit ce qu'il a de non lu, et l'écran ne permet pas de le
      // savoir (borne inconnue, ou liste vide) : rien ne part, et c'est dit. Pareil
      // pour « plus vieux que… » : ni nombre annoncé, ni retour en arrière.
      if (failed && (days || bound === null || bound === '0')) {
        await pushI18nToast('toast.markAllUnknown', { tone: 'error' });
        return;
      }
      /** Arrivé après la borne : jamais vu, il reste non lu partout. */
      const epargne = (id: string) => bound !== null && isOlderEntry(bound, id);
      // Rien n'était là : aucun envoi. Une borne nulle vaudrait « maintenant »
      // pour FreshRSS, et prendrait les arrivées.
      const rien = bound === '0' || (count === 0 && (bound === null || days > 0));
      let parti: boolean;
      try {
        // Après les écritures « lu » en vol de la portée, et devant celles qui
        // suivent (limites restantes du second round) : un « non lu » encore
        // en vol arrivait sinon après la borne, et l'article restait non lu
        // chez FreshRSS, lu à l'écran. Le contexte est revu après l'attente.
        parti = await boundInOrder(scopeDemandee, async () => {
          if (!memeContexte()) return false;
          if (!rien) await (bound === null ? markAllAsRead(streamId) : markAllAsRead(streamId, bound));
          // Ici, avant les gestes qui attendent derrière : un vieux « non lu » en
          // train de repartir de la file serait envoyé après le marquage.
          const ici = new Set(get().articles.filter(dansLeFlux).map((a) => a.id));
          await dropOutdatedReads(scopeDemandee, false, clic, (a) => !epargne(a.articleId)
            && ((!selectedFeed && !subscriptions.length) || sources.has(a.sourceId ?? '') || ici.has(a.articleId))).catch(() => {});
          return true;
        });
      } catch (err) {
        // Échec du marquage lui-même (502, réseau coupé en route) : jusqu'ici
        // avalé sans un mot, et le bouton semblait ne rien faire (L-23). La
        // phrase ne devine pas la cause ; hors ligne, elle le dit.
        if (memeContexte()) {
          const offline = isOffline();
          await pushI18nToast(offline ? 'toast.markAllOffline' : 'toast.markAllFailed', { tone: 'error' });
        }
        // Le reste de la fonction suppose l'accord du serveur : on sort.
        // Une erreur APRÈS l'accord reste muette — le marquage a eu lieu, un
        // message d'échec mentirait.
        throw err;
      }
      if (!parti || !memeContexte()) return;
      // Sous le filtre Non lus, la vue se vide : le ✓ retire déjà sa ligne
      // sous ce filtre (issue #10), et des lignes lues qui restent à l'écran
      // laissaient croire que rien ne s'était passé jusqu'au prochain
      // tirer-pour-rafraîchir (discussion #19). Le cache mémoire et la liste
      // hors-ligne de la vue suivent, sans quoi un retour sur la vue
      // repeindrait les lignes lues. Le retour en arrière recharge la liste.
      // Pendant une recherche, c'est la vue NUE qui a été marquée (le
      // périmètre ci-dessus ignore la requête) : la recherche se referme plus
      // bas et la vue nue est rechargée, vidée elle aussi sous Non lus.
      const filter = filtreDemande;
      const searching = !!rechercheDemandee;
      const emptied = filter === 'unread' && !days;
      const vueActive = memeVue();
      // Sur la vue quittée aussi : le geste vaut où qu'on soit depuis.
      // Seulement ce que ce marquage a pris : un autre flux, ou une arrivée, n'a rien perdu.
      // D'abord ceux de la liste ; les autres, elle a pu être remplacée depuis (ordre, tirage).
      const affiches = vueActive ? get().articles : [];
      const dernierGeste = putBackUnread(scopeDemandee, [...remisDepuis.values()]);
      const remis = [
        ...affiches.filter((a) => remisDepuis.has(a.id)),
        ...[...remisDepuis.values()].filter((a) => dansLeFlux(a) && !affiches.some((b) => b.id === a.id)),
      ].filter((a) => dernierGeste.has(a.id) && !epargne(a.id));
      const aRefaire = remis.filter((a) => avantLaBorne.has(a.id));
      const derriere = new Set(remis.filter((a) => !avantLaBorne.has(a.id)).map((a) => a.id));
      // Sous Non lus la vue se vide, sauf des arrivées déjà à l'écran (entrées
      // pendant que la question était posée).
      const restent = vueActive && emptied && !searching ? get().articles.filter((a) => epargne(a.id)) : [];
      // Une page en vol partait du même flux, sans ce marquage : ses lignes, jamais
      // affichées, sont inconnues du registre, et sous Non lus la liste vidée les
      // aurait reçues, puis rangées.
      if (vueActive) listGeneration++;
      if (emptied) {
        const key = viewKey(selectedFeed, filter);
        memCache.delete(key);
        rebuiltViews.delete(key);
        listPut(key, restent, null, undefined, false, vueActive ? higherBound(get().listBound, bound) : bound).catch(() => {});
      } else if (!vueActive && !days) {
        // La liste lue de cette vue n'est plus à l'écran : un retour sur elle
        // la relira du serveur plutôt que de repeindre des lignes non lues.
        memCache.delete(viewKey(selectedFeed, filter));
      }
      // Les autres vues du flux, et celles de l'accueil : sans cela, basculer
      // de Non lus à Tous repeignait les lignes non lues jusqu'à la réponse.
      coverUndo(scopeDemandee, selectedFeed?.id ?? '', streamId, sources, (id) => !epargne(id), annulationsAvant);
      markStreamReadInViews(selectedFeed?.id ?? '', sources, emptied ? viewKey(selectedFeed, filter) : null, bound);
      // Une étiquette traverse les flux : ses lignes connues, dans les listes des leurs.
      const porteurs = get().articles.filter((a) => !sources.has(a.sourceId) && dansLeFlux(a));
      if (porteurs.length) {
        const connus = new Set(porteurs.filter((a) => !epargne(a.id) && !derriere.has(a.id)).map((a) => a.id));
        reportRangeRead(scopeDemandee, new Set(porteurs.map((a) => a.sourceId)), (a) => connus.has(a.id) || (dansLeFlux(a) && !epargne(a.id) && !derriere.has(a.id)));
      }
      // Ce que le marquage a pris dans la liste affichée : toute la vue marquée, ou,
      // si une autre a été ouverte pendant l'envoi, ses lignes de ces flux.
      const pris = (a: Article) => !epargne(a.id) && !derriere.has(a.id) && (memeVue() || dansLeFlux(a));
      // Une lecture encore en vol rapporte ces lignes comme non lues.
      for (const a of get().articles) if (pris(a)) noteConfirmed(offlineScope(), a.id, 'read', true);
      // Les compteurs ne gardent que les arrivées : celles que le relevé a vues
      // après la borne, ou celles que les compteurs ont vues depuis le geste. Le
      // relevé ne dit pas de quel flux elles sont : dans une catégorie ou à
      // l'accueil, seul leur total est sûr, et les compteurs de FreshRSS,
      // demandés juste après, disent à qui elles sont.
      // Ceux qui attendent derrière la borne restent comptés, même lus puis remis en
      // non lus : leur compte n'a pas bougé, et se serait lu « rien de nouveau ».
      const nombreDans = (rows: readonly Article[], id: string) => rows.filter((a) => id === selectedFeed?.id || a.sourceId === id).length;
      const gardes = (id: string) => nombreDans(remis.filter((a) => derriere.has(a.id)), id);
      const arrives = (counts: Record<string, number>, id: string) =>
        Math.max(0, (counts[id] ?? 0) - (plan.counts[id] ?? 0) - nombreDans(remis, id));
      const depuis = (counts: Record<string, number>, id: string) => arrives(counts, id) + gardes(id);
      // Une catégorie : ses flux aussi, ceux qu'elle montre. Seule sa clé
      // passait à zéro ; ses flux gardaient leur compteur jusqu'au relevé
      // suivant, et le saut au suivant (issue #35) repartait vers une
      // catégorie déjà lue. Une étiquette ne porte aucun flux : rien ne bouge.
      // Home: only the feeds the home view shows. FreshRSS left a category-only
      // feed untouched, and zeroing its badge here claimed otherwise until
      // the next poll. Derived keys (labels, totals) are not zeroed either;
      // the poll reconciles them within the minute.
      const couverts = selectedFeed ? categoryStreamFeedIds(subscriptions, selectedFeed.id) : mainStreamFeedIds(subscriptions);
      const countsLeft = (counts: Record<string, number>) => {
        // « Plus vieux que… » laisse des non-lus partout, et le relevé ne dit pas
        // dans quels flux : hors d'un flux seul, les compteurs de FreshRSS,
        // relus juste après, le disent.
        if (days && (failed || count === null || !selectedFeed || couverts.length > 1)) return counts;
        const newCounts = { ...counts };
        for (const id of couverts) newCounts[id] = Math.min(counts[id] ?? 0, depuis(counts, id));
        // Le reste des arrivées se place où il y a de quoi, jamais deux fois : le
        // total est juste même si les compteurs ne répondent pas.
        let reste = later - [...couverts].reduce((n, id) => n + newCounts[id] - gardes(id), 0);
        for (const id of couverts) {
          const ajout = Math.min((counts[id] ?? 0) - newCounts[id], Math.max(0, reste));
          newCounts[id] += ajout;
          reste -= ajout;
        }
        // Ce qui n'a pas été marqué reste compté, arrivées comprises : oubliées ici,
        // le relevé suivant les annonçait une seconde fois.
        const laisses = (id: string) => (days && count !== null ? Math.max(0, (counts[id] ?? 0) - count - nombreDans(remis, id)) + gardes(id) : depuis(counts, id));
        if (selectedFeed) newCounts[selectedFeed.id] = Math.max(later + gardes(selectedFeed.id), laisses(selectedFeed.id));
        return newCounts;
      };
      const arrivees = later > 0 || failed
        || [...couverts, ...(selectedFeed ? [selectedFeed.id] : [])].some((id) => arrives(get().unreadCounts, id) > 0);
      // Le plancher à zéro d'un flux lu en entier cacherait ses arrivées.
      if (later && selectedFeed) setZeroFloor(selectedFeed.id, false);
      void keptUnread.patch(scopeDemandee, countsLeft); // et la copie du hors ligne
      set((state) => {
        const newCounts = countsLeft(state.unreadCounts);
        if (!vueActive) return {
          unreadCounts: newCounts,
          articles: state.articles.map((a) => (!a.read && pris(a) ? { ...a, read: true } : a)),
        };
        const lignes = emptied ? [...restent, ...remis]
          : days && filter === 'unread' ? state.articles.filter((a) => epargne(a.id) || remis.some((b) => b.id === a.id))
            : state.articles;
        const updated = lignes.map((a) => (epargne(a.id) ? a : { ...a, read: !derriere.has(a.id) }));
        // Du plus récent au plus ancien, sous Non lus : la dernière ligne marquée,
        // toute la suite l'est. Gardée, elle promettait une page vide.
        const derniere = state.articles.at(-1);
        const suiteLue = !!days && filter === 'unread' && !searching && viewOrder(selectedFeed) === 'newest'
          && !!derniere && !epargne(derniere.id);
        return {
          articles: updated,
          continuation: emptied || suiteLue ? null : state.continuation,
          unreadCounts: newCounts,
          // Le geste a pu l'apprendre : un second clic épargne les arrivées.
          // Pas la borne d'un « plus vieux que… » : le « Tout lu » suivant s'y arrêterait.
          listBound: days ? state.listBound : higherBound(state.listBound, bound),
          selectedArticle: state.selectedArticle && !epargne(state.selectedArticle.id) && !derriere.has(state.selectedArticle.id)
            ? { ...state.selectedArticle, read: true }
            : state.selectedArticle,
        };
      });
      bumpCountsEpoch(); // écriture locale — voir la garde en tête de fichier
      // La liste gardée sous Non lus a été vidée plus haut : ces lignes y reviennent.
      if (vueActive ? !searching && derriere.size : get().articles.some(pris)) persistCurrentView(get);
      // Les favoris touchés sont inconnus d'ici : le relevé, parti APRÈS
      // l'accord du serveur et l'epoch posé, lit l'état juste.
      void loadSpecialUnread(set);
      // Un « tout lu » touche trop d'articles pour être répercuté un par un ; le
      // corpus gardé deviendrait faux en bloc. Hors de la vue demandée, le
      // corpus et la recherche sont ceux de la nouvelle vue : on n'y touche pas
      // (le corps de la recherche tourne peut-être encore).
      if (vueActive) dropSearchCorpus();
      // Même fermeture que sur un changement de vue (C1, revue finale) :
      // sans elle, un balayage en cours voyait son corpus disparaître sous
      // lui (`stale()` dans `runScan` rend la main sans rien écrire) et
      // `searchScan.running` restait bloqué à vrai pour toujours.
      if (vueActive) closeSearch(set);
      if (vueActive && searching) {
        // La liste montrait encore les résultats, sous l'en-tête de la vue
        // nue, et `continuation` restait à `null` (la recherche l'avait
        // effacée) : plus de pagination. La vue nue repart de son cache
        // mémoire — lu, puisqu'on vient de tout marquer — puis du serveur.
        const cached = memGet(viewKey(selectedFeed, filter));
        set({
          articles: cached ? cached.articles.map((a) => (epargne(a.id) ? a : { ...a, read: true })) : [],
          continuation: cached?.continuation ?? null,
          listBound: cached?.bound ?? null,
          listReceptionOrder: receptionFlag(get(), cached),
        });
        void get().loadArticles();
      }
      // Remis en non lus depuis le clic : le geste est refait, derrière celui-ci.
      for (const a of aRefaire) void get().toggleRead({ ...a, read: true });
      if (days) {
        // Ce qui reste n'est pas une arrivée : aucun bandeau, seulement les compteurs.
        void get().syncCounts();
        // La liste a pu perdre son début (« Plus anciens d'abord ») : relue du serveur.
        if (vueActive && !searching && !rien && filter === 'unread' && viewOrder(selectedFeed) !== 'newest') void get().loadArticles();
      } else if (arrivees) void tellArrivals(viewIdentity(get()), later);
      // Le bandeau vit ICI et non dans la barre d'outils : c'est le store qui
      // sait combien d'articles étaient non lus (le relevé) et si le retour en
      // arrière est possible.
      const { default: i18n } = await import('../i18n');
      // Il n'y avait que des arrivées : le dire, au lieu d'annoncer un marquage
      // qui n'a rien changé, et rester là où elles sont.
      if (days && rien) {
        useUiStore.getState().pushToast(i18n.t('toast.markAllNoneOlder'));
        return;
      }
      if ((count === 0 || rien) && later) {
        useUiStore.getState().pushToast(i18n.t('toast.markAllOnlyNew'));
        return;
      }
      // L'identifiant est capturé pour que l'annulation écrive DANS ce
      // bandeau-là plutôt que d'en empiler un autre.
      let toastId = 0;
      const aRendre = avant?.filter((id) => !dejaLus.has(id));
      toastId = useUiStore.getState().pushToast(
        avant ? i18n.t('toast.markedRead', { count: avant.length }) : i18n.t(rien ? 'toast.markAllNothing' : 'toast.markedReadAll'),
                // `run` REND la promesse (la signature du toast l'autorise) : sans
        // cela, rien — ni un test, ni un appelant — ne peut attendre la fin de
        // la remise en non lus, qui se fait par lots successifs.
        aRendre?.length ? { action: { label: i18n.t('toast.undo'), run: () => (memeContexte() ? restoreUnread(aRendre, toastId, selectedFeed?.id ?? '') : undoElsewhere(scopeDemandee, aRendre, toastId, selectedFeed?.id ?? '')) }, keep: true } : undefined,
      );
      // Issue #35 : vider un flux et passer au suivant, en une seule action.
      // Seulement si l'utilisateur est resté sur la vue vidée ; le bandeau
      // « Annuler » reste valable (il défait par identifiants, pas par vue).
      if (vueActive && !days && useUiStore.getState().markAllJumpNext) get().selectNextUnreadFeed({ afterMarkAll: true });
    } catch { /* ignore */ } finally {
      unreadSinceMarkAll.delete(remisDepuis);
      endBulk();
      marquageFini();
    }
  },

  /**
   * Issue #15 : marquer lus tous les articles plus anciens (ou plus récents)
   * que l'article cliqué, JAMAIS lui-même.
   *
   * Le périmètre suit la vue exactement comme la recherche
   * (`resolveSearchStreamId`), et l'action se refuse depuis Favoris ou À lire
   * plus tard (C1, revue finale) : ce ne sont pas des flux qu'on vide, ce
   * sont des sélections transversales — `canMarkAllRead`
   * (`src/lib/markAllRead.ts`) le sait déjà pour le bouton « Tout lu ». Le
   * menu d'un article reste identique dans ces vues ; l'action s'y tait
   * plutôt que de marquer la mauvaise chose.
   *
   * La borne envoyée au serveur — et le critère qui décide localement quelles
   * lignes marquer — est l'identifiant d'entrée de l'article cliqué
   * (`src/lib/entryId.ts`), JAMAIS sa date de publication (C2) : FreshRSS
   * compare `ts` à l'`id` d'insertion de l'entrée, pas à `published`.
   *
   * Sauf dans une vue triée par date de publication (même quand sa liste a
   * renoncé au tri, en tout ou en partie) : là,
   * ce qui est au-dessus ou en dessous à l'écran n'est plus ce qui est arrivé
   * après ou avant. La plage suit alors l'écran (`publishedRange`) : les
   * lignes et les retenus par identifiant, puis, pour « en dessous », une
   * borne sur l'article chargé le plus anciennement arrivé — tout ce qui reste
   * à charger est arrivé avant lui et se trie en dessous.
   *
   * Deux pièges corrigés après coup (revue de 85ac88f), tous deux dans le
   * retour en arrière :
   * - **C1** : `touchedIds` porte `Article.id` (forme greader hexadécimale),
   *   alors que `itemIdsNewerThanEntry` (« au-dessus ») rend le décimal nu de
   *   `stream/items/ids`. Comparer les deux littéralement laisse
   *   l'intersection toujours vide — un lot pourtant accepté par le serveur
   *   repasserait non lu. Les deux côtés passent donc par `entryIdUsec`
   *   avant toute comparaison.
   * - **C2** : le prédicat de plage ne regarde que l'ordre d'insertion,
   *   jamais `read` — une ligne déjà lue AVANT l'action ne doit jamais
   *   pouvoir redevenir non lue si le serveur refuse : ce refus ne parle que
   *   de ce que CETTE action a changé. `touchedIds` exclut donc dès le
   *   départ ce qui était déjà lu, et le corpus de recherche suit la même
   *   règle (I3) via `corpusModifie`.
   */
  markReadRelative: (article: Article, direction: 'above' | 'below') => {
    const { selectedFeed, filter, randomView } = get();
    // Dans un tirage, « au-dessus » et « en dessous » ne veulent plus rien dire.
    if (!canMarkAllRead(filter) || randomView) return Promise.resolve();
    if (get().savedList) return refuseOnSavedList(get);
    const streamId = resolveSearchStreamId(selectedFeed, filter, get().subscriptions);

    // Le rollback compare des identifiants confirmés par le serveur à
    // `touchedIds` : ces deux ensembles doivent vivre dans le MÊME espace
    // (C1) — `touchedIds` porte la forme greader d'`Article.id`,
    // `itemIdsNewerThanEntry` (« au-dessus ») le décimal nu de
    // `stream/items/ids`, comme les retenus d'une liste triée par
    // publication. `entryIdUsec` ramène les deux au même décimal.
    const versEspaceCommun = (id: string) => entryIdUsec(id) ?? id;
    const feedId = selectedFeed?.id ?? '';
    const annulationsAvant = pendingUndo.keys(offlineScope()); // comme pour « Tout lu »
    const clic = gestureTime();

    // Liste triée par publication : ce que l'écran montre au-dessus ou en
    // dessous n'est plus ce qui est arrivé après ou avant (`publishedRange`).
    // La plage se lit sur la liste du clic, avec ses retenus. Une recherche ou
    // un tirage gardent le chemin par identifiant d'entrée.
    // Toute la vue `published` passe par là, même quand sa liste est en ordre
    // de réception (`listReceptionOrder`) : après un renoncement en cours de
    // défilement, le haut reste trié et le bas porte d'anciens retenus arrivés
    // APRÈS des lignes du haut — le chemin par identifiant marquait alors des
    // lignes affichées au-dessus. `publishedRange` y est exact aussi : une
    // suite sans préfixe n'a aucun retenu, et la borne tombe sur la plus
    // ancienne arrivée chargée, sous toutes les lignes affichées.
    const { articles: affichees, continuation, searchQuery } = get();
    const parPublication = viewOrder(selectedFeed) === 'published' && !searchQuery;
    const plagePubliee = parPublication ? publishedRange(affichees, continuation, article.id, direction) : null;
    // La ligne cliquée n'est plus dans la liste : rien ne dit ce qui est au-dessus.
    if (parPublication && !plagePubliee) return Promise.resolve();
    const publiee = plagePubliee && (() => {
      // Seules les lignes encore non lues partent (C2) ; les retenus, dont on ne
      // connaît que l'identifiant, partent tous.
      const dejaLues = new Set(affichees.filter((a) => a.read).map((a) => a.id));
      const ids = plagePubliee.ids.filter((id) => !dejaLues.has(id));
      const membres = new Set(ids.map(versEspaceCommun));
      // `publishedRange` ne pose la borne que sur des arrivées lisibles ; le
      // critère local ne la suit que si elle part vraiment.
      const { olderThanId } = plagePubliee;
      const ts = olderThanId ? exclusiveOlderThanEntryId(olderThanId) : null;
      return {
        ids,
        ts,
        // Lignes déjà lues comprises : un « Annuler » interrompu peut les attendre.
        toutes: new Set(plagePubliee.ids.map(versEspaceCommun)),
        dans: (id: string) =>
          membres.has(versEspaceCommun(id)) || (ts !== null && isOlderEntry(id, olderThanId as string)),
      };
    })();

    const bound: EntryRange = publiee ? publiee.dans : { direction, articleId: article.id };
    const touche = (a: Article) => (publiee
      ? publiee.dans(a.id)
      : direction === 'below'
        ? isOlderEntry(a.id, article.id)
        : isOlderEntry(article.id, a.id));

    // Borne serveur, côté « en dessous » seulement — « au-dessus » n'en envoie
    // aucune (`itemIdsNewerThanEntry` s'arrête d'elle-même à l'article
    // cliqué). Un identifiant illisible ne rend aucune borne fiable pour
    // « en dessous » : l'action ne part pas, rien n'est touché — ni le
    // réseau, ni l'écran. « Au-dessus » n'a pas cette garde : un identifiant
    // illisible n'empêche pas l'appel réseau, seul le marquage local ne
    // touche rien (`isOlderEntry` range tout identifiant illisible comme
    // « pas plus ancien »). Une liste triée par publication a sa propre borne.
    const ts = direction === 'below' && !publiee ? exclusiveOlderThanEntryId(article.id) : null;
    if (direction === 'below' && !publiee && ts === null) return Promise.resolve();

    // La vue où l'utilisateur a cliqué. L'exécution peut attendre la fin d'un
    // marquage précédent : si la vue a changé entre-temps, `articles` n'est
    // plus l'écran sur lequel il a demandé — le serveur reçoit quand même
    // l'ordre (le périmètre, lui, est figé ci-dessus), mais aucune ligne
    // affichée n'est touchée.
    const vueDemandee = viewIdentity(get());
    // Le serveur et la session du clic. Le périmètre est figé, mais la requête
    // part vers le serveur ACTIF au moment de l'envoi (`api/client.ts`) : après
    // un changement de serveur ou une déconnexion pendant l'attente, elle
    // écrirait sur un autre FreshRSS — où un `feed/<id>` numérique peut
    // désigner un autre flux — sans retour en arrière possible. Même garde que
    // `syncCounts`.
    const serveurDemande = String(useAuthStore.getState().activeServerId ?? '');
    const sessionDemandee = !!useAuthStore.getState().backendToken;
    const scope = offlineScope();
    const memeContexte = () => {
      const auth = useAuthStore.getState();
      return String(auth.activeServerId ?? '') === serveurDemande && !(sessionDemandee && !auth.backendToken);
    };
    // Visible dès la demande, y compris pour un marquage qui attend son tour.
    beginBulk();
    // Remis en non lus depuis le clic : le dernier geste gagne. Le relevé d'« au-
    // dessus » les nommait encore, et son lot, parti après, les remarquait lus.
    const remis = new Map<string, Article>();
    unreadSinceMarkAll.set(remis, scope);
    const plage: RangeMark = {
      view: vueDemandee, doneAt: null, taken: new Set(),
      covers: (a) => touche(a) && !remis.has(a.id),
    };

    const executer = async () => {
      // Le contexte a changé pendant l'attente : rien ne part, rien n'est touché.
      if (!memeContexte()) return;
      const { articles } = get();
      const memeVue = viewIdentity(get()) === vueDemandee;

      // Les lignes CHARGÉES que cette action fait passer lues, optimiste — le
      // serveur en connaît sans doute d'autres, non chargées, qu'aucun marquage
      // local ne peut anticiper. Seules les lignes ENCORE NON LUES entrent dans
      // la plage touchée (C2) : une ligne déjà lue avant l'action n'a rien à y
      // faire, sans quoi le rollback pourrait la repasser non lue à tort.
      const touchedRows = memeVue ? articles.filter((a) => plage.covers(a) && !a.read) : [];
      const touchedIds = plage.taken;
      for (const a of touchedRows) touchedIds.add(a.id);
      rangeMarks.add(plage);
      const touchedSources = new Set(touchedRows.map((a) => a.sourceId));

      // I3/C2 pour le corpus : quelles entrées, dans la plage, CETTE action
      // fait-elle passer de non lue à lue ? Capturé ICI, avant tout patch
      // optimiste — celui qui suit écrit `read: true` sur tout ce qu'il touche
      // et effacerait la distinction entre « déjà lu » et « lu par cette
      // action ».
      //
      // C'est ce jeu d'identifiants — et non la référence du corpus — qui dit au
      // retour en arrière ce qu'il a le droit de défaire. Une référence ne
      // tenait pas : `topUpSearch` (Rafraîchir pendant une recherche) et chaque
      // patch réaffectent `searchCorpus`, et le retour en arrière renonçait
      // alors, laissant les lignes lues dans le corpus jusqu'à cinq minutes.
      // Par identifiant, il défait ses lignes sur le corpus qui est là au
      // retour, quel qu'il soit, et ne touche à rien d'autre.
      //
      // Le corpus n'est le sien que s'il a le même périmètre et le même
      // serveur : pendant l'attente, la vue a pu changer et une autre
      // recherche poser son corpus, dont une plage d'identifiants d'entrée ne
      // dit rien.
      const corpusConcerne = () =>
        !!searchCorpus && searchCorpus.streamId === streamId && searchCorpus.serverId === serveurDemande;
      const corpusModifie = new Set(
        corpusConcerne()
          ? searchCorpus!.entries
            .filter((e) => touche(e.article) && !e.article.read)
            .map((e) => e.article.id)
          : []
      );

      if (touchedIds.size) {
        for (const id of touchedIds) noteWrite(id, 'read', true);
        set((s) => ({ articles: s.articles.map((a) => (touchedIds.has(a.id) ? { ...a, read: true } : a)) }));
        bumpCountsEpoch(); // écriture locale — voir la garde en tête de fichier
      }
      // I4 (régression de 85ac88f) : inconditionnel, contrairement au bloc
      // ci-dessus — la plage dépasse ce qui est chargé localement (un balayage
      // de recherche peut être allé plus loin qu'`articles`), donc
      // `touchedIds` vide ne dit rien de ce que le corpus a à patcher. Le
      // critère est un identifiant d'entrée, donc le corpus de recherche reste
      // JUSTE : pas besoin de le jeter comme le fait « tout marquer comme lu »,
      // ce qui refermerait la recherche en cours de l'utilisateur.
      if (corpusConcerne()) patchSearchCorpusByEntry(bound, { read: true });

      // I1 (revue finale du 25/09) : la vue affichée au lancement. b91a246
      // l'avait posée pour garder un refus de repeindre l'écran d'un autre
      // flux ; 85ac88f l'a perdue en remplaçant l'instantané de LISTE
      // (`avant`) par un recalcul sur `s.articles` — ce recalcul dit
      // correctement CE QUI a été touché, mais ne dit rien de SUR QUEL ÉCRAN on
      // le réécrit. Un identifiant peut réapparaître dans une autre vue,
      // légitimement déjà lu pour des raisons qui lui sont propres : sans cette
      // garde, le rollback d'une action périmée le repasserait non lu à tort.
      // Seul le corpus avait gardé la sienne (aujourd'hui `corpusModifie`).
      const vueALancement = viewIdentity(get());

      // I1 (revue finale) : le retour en arrière ne restaure JAMAIS un
      // instantané d'avant l'appel — il recalcule sur la liste TELLE QU'ELLE
      // EST au moment du retour. Un ✓ posé ailleurs pendant le vol, ou une page
      // arrivée depuis, ne doivent pas être défaits par cette action.
      //
      // I5 (revue finale) : seuls les identifiants qui n'ont PAS été confirmés
      // par le serveur reviennent — les lots déjà acceptés restent lus.
      const confirmed = new Set<string>();
      // Le registre des écritures locales ne garde aucune de ces lignes en vol,
      // même quand le serveur ou la session a changé en route : au retour, elles
      // restaient lues à l'écran, non lues chez FreshRSS.
      const settleMarks = () => {
        for (const id of touchedIds) {
          if (confirmed.has(versEspaceCommun(id))) localWrites.touch(scope, id, 'read');
          else localWrites.rollback(scope, id, 'read', false);
        }
      };
      const rollbackUnconfirmed = () => {
        const unconfirmed = new Set([...touchedIds].filter((id) => !confirmed.has(versEspaceCommun(id))));
        // ⚠️ Pas de sortie anticipée sur `unconfirmed` : le patch d'ALLER du
        // corpus est inconditionnel (il porte sur une plage, pas sur la liste
        // chargée), donc son annulation doit l'être aussi. Sans quoi une plage
        // dont aucune ligne n'est à l'écran resterait marquée lue dans le corpus
        // après un refus, et la recherche suivante — même périmètre, aucun
        // réseau — ressortirait des articles lus que FreshRSS a en non-lus.
        // La garde de vue (I1, ci-dessus), elle, ne s'applique qu'aux LIGNES :
        // l'écran n'appartient plus à cette action si la vue a changé.
        settleMarks();
        if (unconfirmed.size && viewIdentity(get()) === vueALancement) {
          set((s) => ({
            articles: s.articles.map((a) => (unconfirmed.has(a.id) && a.read ? { ...a, read: false } : a)),
          }));
        }
        // I3 : n'annule ni ce que le serveur a confirmé, ni ce que cette action
        // n'avait pas changé (déjà lu avant elle, ou arrivé depuis) — un simple
        // critère de plage ne sait distinguer aucun des deux.
        if (corpusConcerne()) {
          patchSearchCorpusByEntry(bound, { read: false }, (id) =>
            confirmed.has(versEspaceCommun(id)) || !corpusModifie.has(id));
        }
      };

      // I2 (revue finale) : posé AVANT l'appel réseau, levé dans le `finally`
      // qui suit — comme `toggleRead`. Sans lui, un relevé de compteurs lancé
      // pendant cette écriture ne la verrait pas et fabriquerait une fausse
      // pastille « nouveaux articles » (voir la garde en tête de fichier).
      // Des identifiants, par lots : `editTag` accepte un tableau, mais un
      // millier de `i=` dans une URL ne passerait pas. Un lot refusé arrête
      // les suivants — pas la peine d'envoyer ce que le serveur vient de
      // refuser. Faux si le contexte a changé en route : rien d'autre ne part.
      const parLots = async (ids: string[]): Promise<boolean> => {
        // Le total n'est connu qu'ici : jusque-là la barre dit qu'on
        // travaille sans chiffrer ce qu'elle ignore.
        if (ids.length) set({ bulkWork: { done: 0, total: ids.length } });
        for (let i = 0; i < ids.length; i += 100) {
          // Les lots restants ne partent pas vers un autre serveur ni une
          // session fermée ; rien à défaire, l'écran n'est plus le sien.
          if (!memeContexte()) return false;
          const tranche = ids.slice(i, i + 100);
          let lot = tranche;
          // Après les écritures en vol de ses articles (relecture R2) : un
          // « non lu » touché juste avant arrivait sinon après le lot, et
          // l'article restait non lu chez FreshRSS. Le contexte est revu
          // après l'attente, qui peut avoir duré.
          const parti = await readBatchInOrder(offlineScope(), tranche, async () => {
            if (!memeContexte()) return false;
            const gardes = new Set([...remis.keys()].map(versEspaceCommun));
            lot = tranche.filter((id) => !gardes.has(versEspaceCommun(id)));
            if (lot.length) await markAsRead(lot);
            return true;
          });
          if (!parti) return false;
          lot.forEach((id) => confirmed.add(versEspaceCommun(id)));
          set({ bulkWork: { done: i + tranche.length, total: ids.length } });
        }
        return true;
      };
      // Une borne ne sait épargner personne : ceux remis non lus AVANT son envoi
      // sont rendus derrière elle. Les suivants l'attendent déjà.
      const marque = () => {
        const sources = markedSources(selectedFeed, get().subscriptions);
        const couvre = (id: string) => inEntryRange(bound, id) || !!publiee?.toutes.has(versEspaceCommun(id));
        coverUndo(scope, feedId, streamId, sources, couvre, annulationsAvant);
        void dropOutdatedReads(scope, false, clic, (a) => couvre(a.articleId) && (touchedIds.has(a.articleId) || sources.has(a.sourceId ?? ''))).catch(() => {});
      };
      const remisAvant = () => [...remis.values()].filter(touche).map((a) => a.id);
      const rendreRemis = async (ids: string[]) => {
        if (!ids.length) return;
        await readBatchInOrder(offlineScope(), ids, async () => {
          const encore = ids.filter((id) => remis.has(id));
          if (memeContexte() && encore.length) await markAsUnread(encore);
        }).catch(() => {});
      };

      readWritesInFlight++;
      try {
        try {
          if (publiee) {
            // Liste triée par publication : les lignes et les retenus de la
            // plage par identifiant, puis, pour « en dessous » quand la liste a
            // une suite, tout ce qui est arrivé avant le plus ancien chargé —
            // une borne, comme ci-dessous. Les retenus ne sont pas des lignes :
            // le serveur suffit, ils seront relus à jour en sortant de la réserve.
            if (!(await parLots(publiee.ids))) return settleMarks();
            if (publiee.ts !== null) {
              const borne = publiee.ts;
              let avant: string[] = [];
              const parti = await boundInOrder(offlineScope(), async () => {
                if (!memeContexte()) return false;
                avant = remisAvant();
                await markAllAsRead(streamId, borne);
                marque();
                return true;
              });
              if (!parti) return settleMarks();
              await rendreRemis(avant);
            } else marque();
            touchedIds.forEach((id) => confirmed.add(versEspaceCommun(id)));
          } else if (direction === 'below') {
            // Une borne, pas une liste : après TOUTES les écritures « lu » en
            // vol de la portée, et devant celles qui suivent (limites
            // restantes du second round). Le contexte est revu après
            // l'attente ; changé, rien ne part et l'écran n'est plus le sien.
            let avant: string[] = [];
            const parti = await boundInOrder(offlineScope(), async () => {
              if (!memeContexte()) return false;
              avant = remisAvant();
              await markAllAsRead(streamId, ts as string);
              marque();
              return true;
            });
            if (!parti) return settleMarks();
            await rendreRemis(avant);
            touchedIds.forEach((id) => confirmed.add(versEspaceCommun(id)));
          } else {
            const ids = await itemIdsNewerThanEntry(streamId, article.id);
            if (!(await parLots(ids))) return settleMarks();
            marque();
          }
        } finally {
          readWritesInFlight--;
          bumpCountsEpoch(); // règlement (succès ou échec) — voir la garde en tête de fichier
          redoSpecialWhenSettled(); // premier relevé écarté par cette écriture
        }
        // Le vol est terminé : comme `settleAction` pour une ligne seule, une
        // lecture partie pendant lui a pu passer au serveur avant les lots.
        for (const id of touchedIds) localWrites.touch(scope, id, 'read');
        plage.doneAt = localWrites.mark();
        if (memeContexte() && touchedIds.size) {
          reportRangeRead(offlineScope(), touchedSources, plage.covers);
          persistCurrentView(get);
        }
        // Combien d'articles le serveur a-t-il touché au-delà de ce qui est
        // chargé ? Nous n'en savons rien, et nous ne le devinons pas : le
        // relevé suivant rapporte le vrai compte. Une baisse n'est pas une
        // arrivée, la pastille n'y verra donc rien.
        await get().syncCounts();
      } catch (err) {
        // Un échec qui arrive après un changement de serveur ou de session ne
        // concerne plus l'écran ni le corpus : ni retour en arrière, ni message.
        rangeMarks.delete(plage);
        if (!memeContexte()) return settleMarks();
        rollbackUnconfirmed();
        // Un lot accepté par le serveur avant l'échec d'un lot suivant reste lu
        // côté serveur : seul un relevé fait foi, quoi qu'il soit arrivé aux
        // lots.
        await get().syncCounts();
        // I3 (revue finale) : même décision que `toggleRead` — un refus ne se
        // dit que si le serveur a répondu, le hors-ligne véritable reste muet.
        await notifyRangeFailure(err);
      }
    };

    // En file : le second marquage attend la fin du premier au lieu de le
    // croiser. Croisés, chacun patchait le corpus et l'écran pendant que
    // l'autre était en vol, puis un retour en arrière repassait non lues des
    // lignes que l'autre avait marquées — et le corpus restait optimiste.
    // `executer` ne rejette jamais : son `catch` interne peut lui-même échouer
    // (relevé de compteurs, message), et l'appelant fait `void markReadRelative(…)`
    // — un rejet y serait une promesse non gérée. La barre est levée dans
    // tous les cas.
    //
    // File vide : l'exécution part tout de suite, dans cet appel — le ✓
    // optimiste doit se voir au clic, pas un tour de boucle plus tard.
    const attente = rangeWaiting++ > 0;
    const marquageFini = bulkMarkStarted(scope);
    const sansRejet = () => executer().catch(() => {});
    const run = (attente ? rangeQueue.then(sansRejet) : sansRejet()).finally(() => {
      rangeWaiting--;
      unreadSinceMarkAll.delete(remis);
      // Une page demandée avant la fin peut encore arriver ; plus vieille que le
      // délai d'une requête, il n'y en a plus.
      if (plage.doneAt === null) rangeMarks.delete(plage);
      else setTimeout(() => rangeMarks.delete(plage), LOCAL_WRITE_TTL_MS);
      endBulk();
      marquageFini();
    });
    rangeQueue = run.then(() => {}, () => {});
    return run;
  },

  // Labels / tags — exclude categories (which are used for feeds)
  loadLabels: async (opts) => {
    const scope = offlineScope(); // la réponse d'un serveur quitté n'a rien à dire ici
    // La dernière lecture partie gagne : celle de l'ouverture du menu
    // « Étiquettes », lente, répondait après celle d'une création faite depuis
    // le menu et retirait la nouvelle étiquette de la liste.
    const mine = ++labelsReadSeq;
    if (!opts?.newCountsOnly && !opts?.noCounts) labelCountsDue = true;
    try {
      labelsReadsInFlight++;
      let tags: Tag[];
      try { tags = await getTagList(); } finally { labelsReadsInFlight--; }
      if (mine !== labelsReadSeq || offlineScope() !== scope || opts?.stale?.()) return;
      const { subscriptions } = get();
      // Collect all category IDs used by subscriptions
      const categoryIds = new Set<string>();
      subscriptions.forEach((sub) => {
        sub.categories?.forEach((c) => categoryIds.add(c.id));
      });
      // User labels = /label/ tags that are NOT categories and NOT Read Later.
      // Une catégorie VIDE n'est portée par aucun flux : seul son type
      // `folder` la trahit. Elle passait pour une étiquette, qu'on cochait
      // sans que FreshRSS n'enregistre rien (L-13).
      const labels = userLabels(tags, [...categoryIds], READ_LATER_LABEL);
      const folderIds = tags.filter((t) => t.type === 'folder' && t.id).map((t) => t.id);
      const known = get().labelCounts;
      // Relecture de fond (retour sur l'onglet, menu « Étiquettes ») : une
      // étiquette partie d'ailleurs quitte aussi les articles affichés. Un
      // renommage fait ici renomme sur ses articles lui-même : rien ne se retire
      // tant qu'il est en route, ni à sa propre relecture.
      if (opts?.newCountsOnly && !labelRenamesInFlight) dropGoneLabels(get().labels, tags);
      set({ labels, folderIds, labelUnreadServer: labelUnreadFromServer(serverCountIds, labels) });
      labelsReadFor = scope;
      keepLabels(get());
      // Article counts per label (background, only if the user shows them).
      // La relecture du retour sur l'onglet ne les redemande que pour une
      // étiquette nouvelle : sinon, une requête par étiquette à chaque retour.
      const wanted = labelCountsDue || (!opts?.noCounts && labels.some((l) => !(l.id in known)));
      labelCountsDue = false;
      if (wanted && useUiStore.getState().showLabelCounts) get().loadLabelCounts();
      // Les non-lus des étiquettes viennent de `unread-count` seul (FreshRSS
      // ≥ 1.26) : rien à relever ici, et rien n'est affiché sans eux.
      labelsReadFailed = false;
    } catch {
      // Un démarrage freiné (429 du proxy) laissait la barre sans étiquettes
      // jusqu'au retour sur l'onglet : le relevé suivant réessaie (`syncCounts`).
      if (mine === labelsReadSeq) labelsReadFailed = true;
      // Hors ligne (ou freinée) et rien d'affiché : la dernière liste gardée.
      if (offlineScope() === scope && mine === labelsReadSeq) await showKeptLabels();
    }
  },

  // Count articles per user label (lightweight IDs-only endpoint), in the
  // background with limited parallelism. Cached server-side (Redis) when on.
  loadLabelCounts: async (ids = get().labels.map((l) => l.id)) => {
    if (!ids.length) return;
    const scope = offlineScope(); // la réponse d'un serveur quitté n'a rien à dire ici
    const counts: Record<string, number> = {};
    const me = Symbol('relevé');
    const PARALLEL = 3;
    for (let i = 0; i < ids.length; i += PARALLEL) {
      await Promise.all(
        ids.slice(i, i + PARALLEL).map(async (id) => {
          labelCountAsker.set(id, me);
          try { counts[id] = await getStreamItemCount(id); } catch { /* skip this label */ }
        })
      );
      if (offlineScope() !== scope) return;
    }
    // Par-dessus les autres, et sans les nombres redemandés depuis : une étiquette
    // posée pendant un relevé complet reprenait son ancien nombre à la fin.
    const last = Object.entries(counts).filter(([id]) => labelCountAsker.get(id) === me);
    set((s) => ({ labelCounts: { ...s.labelCounts, ...Object.fromEntries(last) } }));
  },

  // Read Later
  toggleReadLater: async (article) => {
    const hasLabel = article.labels?.includes(READ_LATER_LABEL);
    const removing = hasLabel;
    // L'optimisme s'arrête à l'étiquette et au compteur : la LIGNE, elle, ne
    // part qu'après confirmation du serveur (voir plus bas). Le retrait était
    // optimiste, et le rollback n'est qu'un `.map()` : incapable de remettre
    // une ligne déjà sortie du tableau. Un refus laissait donc `articles: []`
    // au-dessus d'un `readLaterCount: 1` — un élément compté sans ligne, et
    // l'étiquette toujours en place côté FreshRSS. C'est le défaut corrigé sur
    // `toggleStar` en 1.4.4, réglé ici de la même façon que sur `toggleRead`.
    // Optimistic update — instant UI feedback
    noteWrite(article.id, labelField(READ_LATER_LABEL), !removing);
    set((state) => {
      const update = (a: Article): Article => {
        if (a.id !== article.id) return a;
        const labels = removing
          ? (a.labels || []).filter((l) => l !== READ_LATER_LABEL)
          : [...(a.labels || []), READ_LATER_LABEL];
        return { ...a, labels };
      };
      return {
        articles: state.articles.map(update),
        selectedArticle: state.selectedArticle ? update(state.selectedArticle) : null,
        readLaterCount: Math.max(0, state.readLaterCount + (removing ? -1 : 1)),
        specialUnread: afterMembershipChange(state.specialUnread, article, 'readLater', !removing),
      };
    });
    specialEpoch++; // écriture locale — voir la garde de `loadSpecialCounts`
    persistCurrentView(get);
    // Le corpus gardé suit l'optimisme, comme sur `toggleRead` — calculé sur
    // l'entrée courante, comme le rollback ci-dessous.
    patchSearchCorpus(article.id, (a) => ({ labels: withLabel(a.labels, READ_LATER_LABEL, !removing) }));
    const g = gesture(article, 'readLater', !hasLabel);
    try {
      specialWritesInFlight++;
      try {
        await inOrder(g, article.id, 'readLater', () => setArticleLabel(article.id, READ_LATER_LABEL, !hasLabel));
      } finally {
        specialWritesInFlight--;
        specialEpoch++; // règlement (succès ou échec)
        redoSpecialWhenSettled(); // premier relevé écarté par cette écriture
      }
      await settleAction(set, g, article, 'readLater', !hasLabel).catch(() => {});
      // Le retrait vient APRÈS la confirmation, jamais avant : le rollback
      // ci-dessous ne fait qu'un `.map()` et ne saurait pas remettre une ligne
      // déjà sortie de la liste.
      if (removing && get().filter === 'readlater') {
        if (get().selectedArticle?.id === article.id) leaveFocusWithArticle();
        set((state) => ({
          articles: state.articles.filter((a) => a.id !== article.id),
          selectedArticle:
            state.selectedArticle?.id === article.id ? null : state.selectedArticle,
        }));
        // Le cache mémoire des vues aussi, sans quoi quitter « À lire plus
        // tard » puis y revenir repeint la ligne retirée depuis `memGet`.
        memRemoveFromViews(article.id, 'readlater');
        persistCurrentView(get);
      }
    } catch (err) {
      // No network: keep the optimistic state and replay it later. Only a
      // server refusal is rolled back.
      if (isNetworkFailure(err)) {
        await enqueueAction(set, g, article, 'readLater', !hasLabel, err);
        return;
      }
      // Rollback on failure
      dropGesture(g);
      localWrites.rollback(g.scope, article.id, labelField(READ_LATER_LABEL), !!removing);
      // Refusé par un serveur quitté : l'écran, ses compteurs et ses caches sont ceux
      // du suivant, où le même numéro désigne un autre article. Le registre suffit.
      if (offlineScope() !== g.scope) return;
      set((state) => {
        const update = (a: Article): Article => {
          if (a.id !== article.id) return a;
          const labels = removing
            ? [...(a.labels || []), READ_LATER_LABEL]
            : (a.labels || []).filter((l) => l !== READ_LATER_LABEL);
          return { ...a, labels };
        };
        return {
          articles: state.articles.map(update),
          selectedArticle: state.selectedArticle ? update(state.selectedArticle) : null,
          readLaterCount: Math.max(0, state.readLaterCount + (removing ? 1 : -1)),
          specialUnread: afterMembershipChange(state.specialUnread, article, 'readLater', !!removing),
        };
      });
      persistCurrentView(get);
      // Rollback : le corpus revient avec la ligne — seule CETTE étiquette est
      // annulée, sur l'état courant (une autre posée entre-temps reste).
      patchSearchCorpus(article.id, (a) => ({ labels: withLabel(a.labels, READ_LATER_LABEL, !!removing) }));
      await notifyUndone(err, g.scope);
    }
  },

  toggleArticleLabel: async (article, labelId) => {
    const hasLabel = article.labels?.includes(labelId);
    // Optimistic update — instant UI feedback
    const updateLabels = (a: Article): Article => {
      if (a.id !== article.id) return a;
      const labels = hasLabel
        ? (a.labels || []).filter((l) => l !== labelId)
        : [...(a.labels || []), labelId];
      return { ...a, labels };
    };
    noteWrite(article.id, labelField(labelId), !hasLabel);
    set((state) => ({
      articles: state.articles.map(updateLabels),
      selectedArticle: state.selectedArticle
        ? updateLabels(state.selectedArticle)
        : null,
      unreadCounts: afterLabelMembershipChange(state.unreadCounts, article, labelId, !hasLabel),
    }));
    // La liste gardée aussi, comme pour les favoris : une catégorie n'est pas
    // dans le report général (`reportOnLists`).
    persistCurrentView(get);
    // Le corpus gardé suit l'optimisme, comme sur `toggleReadLater` : sans
    // ce relais, la recherche suivante ressortait l'article sans l'étiquette.
    patchSearchCorpus(article.id, (a) => ({ labels: withLabel(a.labels, labelId, !hasLabel) }));
    const g = gesture(article, 'label', !hasLabel, labelId);
    try {
      // En série par article ET par étiquette (relecture R2), comme « À lire
      // plus tard » : une autre étiquette du même article n'attend pas.
      await inOrder(g, article.id, 'label', () => setArticleLabel(article.id, labelId, !hasLabel), labelId);
      await settleAction(set, g, article, 'label', !hasLabel, labelId).catch(() => {});
      // L'étiquette est peut-être neuve ; seul son nombre a changé.
      get().loadLabels({ noCounts: true });
      if (offlineScope() === g.scope && useUiStore.getState().showLabelCounts) void get().loadLabelCounts([labelId]);
    } catch (err) {
      // No network: keep the optimistic state and replay it later. Only a
      // server refusal is rolled back.
      if (isNetworkFailure(err)) {
        await enqueueAction(set, g, article, 'label', !hasLabel, err, labelId);
        return;
      }
      console.error('[FriRSS] toggleArticleLabel failed:', err);
      // Rollback
      const rollbackLabels = (a: Article): Article => {
        if (a.id !== article.id) return a;
        const labels = hasLabel
          ? [...(a.labels || []), labelId]
          : (a.labels || []).filter((l) => l !== labelId);
        return { ...a, labels };
      };
      dropGesture(g);
      localWrites.rollback(g.scope, article.id, labelField(labelId), !!hasLabel);
      // Refusé par un serveur quitté : l'écran, ses compteurs et ses caches sont ceux
      // du suivant, où le même numéro désigne un autre article. Le registre suffit.
      if (offlineScope() !== g.scope) return;
      set((state) => ({
        articles: state.articles.map(rollbackLabels),
        selectedArticle: state.selectedArticle
          ? rollbackLabels(state.selectedArticle)
          : null,
        unreadCounts: afterLabelMembershipChange(state.unreadCounts, article, labelId, !!hasLabel),
      }));
      persistCurrentView(get);
      // Rollback : seule CETTE étiquette est annulée, sur l'état courant de
      // l'entrée — comme `rollbackLabels` sur la liste. Restaurer l'instantané
      // d'avant le clic emportait une seconde étiquette posée entre-temps.
      patchSearchCorpus(article.id, (a) => ({ labels: withLabel(a.labels, labelId, !!hasLabel) }));
      await notifyUndone(err, g.scope);
    }
  },

  // Label management (rename / delete)
  renameLabel: async (oldLabelId, newName) => {
    const name = newName.trim();
    const newLabelId = `user/-/label/${name}`;
    if (newLabelId === oldLabelId) return true;
    // Un nom déjà pris ne part pas : FreshRSS répond « OK » sans renommer —
    // ou renomme la CATÉGORIE homonyme, qu'il cherche en premier (L-14).
    if (!name || takenBy(name, nameOwners(get()), oldLabelId)) return false;
    labelRenamesInFlight++;
    const left = scopeWatch();
    const settingsFollow = followInSettings(oldLabelId, newLabelId, name);
    try {
      await renameTag(oldLabelId, newLabelId);
      structureChanged(); // une relecture en vol ne l'écrase pas (R2-4)
      // C'est fait, et ce qui suit parle du serveur affiché, qui n'est plus celui-là.
      if (left()) { settingsFollow(); return true; }
      // Le « OK » ne prouve rien : la liste relue dit si le nom a changé.
      // Une relecture impossible (liste inchangée) laisse foi à la réponse.
      const before = get().labels;
      const read = get().loadLabels();
      const mine = labelsReadSeq;
      await read;
      // Périmée en route (une autre étiquette supprimée) : elle n'a rien
      // montré, et le renommage passait pour un échec.
      if (mine !== labelsReadSeq) await get().loadLabels();
      if (left()) { settingsFollow(); return true; }
      const after = get().labels;
      if (after !== before && (!after.some((l) => l.id === newLabelId) || after.some((l) => l.id === oldLabelId))) {
        return false;
      }
      settingsFollow();
      if (serverCountIds.has(oldLabelId)) serverCountIds = new Set([...serverCountIds].map((id) => (id === oldLabelId ? newLabelId : id)));
      // Update all articles that had the old label
      set((state) => {
        const updateLabels = (a: Article): Article => {
          if (!a.labels?.includes(oldLabelId)) return a;
          return {
            ...a,
            labels: a.labels.map((l) => (l === oldLabelId ? newLabelId : l)),
          };
        };
        return {
          // Ses non-lus aussi : la ligne renommée perdait les siens jusqu'au relevé suivant.
          unreadCounts: moveKey(state.unreadCounts, oldLabelId, newLabelId),
          labelUnreadServer: labelUnreadFromServer(serverCountIds, state.labels),
          articles: state.articles.map(updateLabels),
          selectedArticle: state.selectedArticle
            ? updateLabels(state.selectedArticle)
            : null,
        };
      });
      followRenamedView(set, get, oldLabelId, newLabelId, name);
      return true;
    } catch {
      return false;
    } finally {
      labelRenamesInFlight--;
    }
  },

  deleteLabel: async (labelId) => {
    const scope = offlineScope();
    try {
      await deleteTag(labelId);
      structureChanged(); // une relecture en vol ne l'écrase pas (R2-4)
      // Serveur changé pendant l'envoi : la liste affichée n'est plus la sienne.
      if (offlineScope() !== scope) return true;
      // Une lecture de la liste partie avant la suppression la ramenait. Elle
      // est écartée, et refaite au prochain relevé : elle portait peut-être
      // autre chose (une étiquette créée ailleurs).
      if (labelsReadsInFlight > 0) { labelsReadSeq++; labelsReadFailed = true; }
      // Remove from all articles locally
      set((state) => {
        const removeLabel = (a: Article): Article => {
          if (!a.labels?.includes(labelId)) return a;
          return { ...a, labels: a.labels.filter((l) => l !== labelId) };
        };
        return {
          articles: state.articles.map(removeLabel),
          selectedArticle: state.selectedArticle
            ? removeLabel(state.selectedArticle)
            : null,
          labels: state.labels.filter((l) => l.id !== labelId),
        };
      });
      keepLabels(get());
      leaveDeletedView(get, labelId);
      return true;
    } catch {
      return false;
    }
  },

  // Feed management
  // ── Catégories de flux ────────────────────────────────────────────
  // Une catégorie n'est pas un objet stocké : elle n'existe que portée par les
  // flux. Ces trois actions rechargent donc les abonnements plutôt que de
  // rapiécer l'état local — le serveur est la seule source qui sache ce qui
  // reste après un renommage ou une suppression.
  renameCategory: async (categoryId, newName) => {
    const name = newName.trim();
    if (!isValidCategoryName(name)) return false;
    const newId = `user/-/label/${name}`;
    if (newId === categoryId) return true;
    // Nom pris par une autre catégorie (même vide) ou par une étiquette :
    // FreshRSS répondait « OK », et l'écran annonçait « Catégorie renommée »
    // sans que rien ne change (L-14).
    if (takenBy(name, nameOwners(get()), categoryId)) return false;
    const left = scopeWatch();
    const settingsFollow = followInSettings(categoryId, newId, name, { category: true });
    try {
      await renameTag(categoryId, newId);
      structureChanged(); // une relecture en vol ne l'écrase pas (R2-4)
      // C'est fait, et la liste relue serait celle du serveur affiché : elle ne
      // porte pas ce nom, et le renommage passait pour un échec.
      if (left()) { settingsFollow(); return true; }
      const before = get().subscriptions;
      const failed = await get().loadSubscriptions();
      if (left()) { settingsFollow(); return true; }
      const subs = get().subscriptions;
      const carried = (id: string) => subs.some((s) => s.categories?.some((c) => c.id === id));
      if (failed) {
        // Pas relue : la liste gardée, d'avant le renommage, passait pour la
        // preuve d'un échec. FreshRSS a dit oui, elle prend le nouveau nom.
        const renamed = subs.map((s) => (s.categories?.some((c) => c.id === categoryId)
          ? { ...s, categories: s.categories.map((c) => (c.id === categoryId ? { ...c, id: newId, label: name } : c)) } : s));
        set({ subscriptions: renamed, categoryIds: categoryIdsOf(renamed) });
        subsPut(storedKey('subscriptions'), renamed).catch(() => {});
      // Même contrôle que pour une étiquette : seule la liste relue fait foi.
      } else if (subs !== before && (!carried(newId) || carried(categoryId))) return false;
      settingsFollow();
      followRenamedView(set, get, categoryId, newId, name);
      return true;
    } catch {
      return false;
    }
  },

  deleteCategory: async (categoryId) => {
    const left = scopeWatch();
    const serverId = useAuthStore.getState().activeServerId;
    try {
      await deleteTag(categoryId);
      // Une future catégorie du même nom se télécharge, comme toute nouvelle.
      useUiStore.getState().setOfflineCategory(serverId, categoryId, true);
      structureChanged(); // une relecture en vol ne l'écrase pas (R2-4)
      if (left()) return true;
      // Les flux ne sont PAS supprimés : ils se retrouvent sans catégorie.
      await get().loadSubscriptions();
      // Une catégorie du même nom ouverte sur l'autre serveur reste ouverte.
      if (left()) return true;
      leaveDeletedView(get, categoryId);
      return true;
    } catch {
      return false;
    }
  },

  moveFeedToCategory: async (feedId, categoryName) => {
    const name = categoryName.trim();
    if (!isValidCategoryName(name)) return false;
    // Au nom d'une étiquette : FreshRSS créerait une catégorie homonyme, et
    // l'étiquette, devenue indiscernable pour l'API, quitterait la liste (L-14).
    if (takenBy(name, nameOwners(get())) === 'label') return false;
    try {
      // `editFeed` envoie `a=` (ajouter à la catégorie). FreshRSS n'accorde
      // qu'une catégorie par flux, donc cela vaut déplacement — mais on
      // recharge derrière plutôt que de le supposer : si le serveur en décidait
      // autrement, l'interface montrerait la réalité et non une promesse.
      await editFeed(feedId, undefined, `user/-/label/${name}`, name);
      structureChanged(); // une relecture en vol ne l'écrase pas (R2-4)
      await get().loadSubscriptions();
      return true;
    } catch {
      return false;
    }
  },

  renameFeed: async (feedId, newTitle) => {
    // Relevée AVANT l'appel : après une bascule pendant l'attente, `feed/12`
    // désigne un autre flux, que la suite renommait sur le serveur suivant.
    const scope = offlineScope();
    try {
      await editFeed(feedId, newTitle);
      structureChanged(); // une relecture en vol ne l'écrase pas (R2-4)
      if (offlineScope() !== scope) return true;
      // Les cartes déjà chargées portent le nom de source de leur lecture :
      // elles gardaient l'ancien jusqu'au rechargement (troisième round 1.9.0).
      const rename = (a: Article): Article => (a.sourceId === feedId && a.source !== newTitle ? { ...a, source: newTitle } : a);
      const renameRows = (rows: Article[]): Article[] => (rows.some((a) => rename(a) !== a) ? rows.map(rename) : rows);
      set((state) => ({
        subscriptions: state.subscriptions.map((s) =>
          s.id === feedId ? { ...s, title: newTitle } : s
        ),
        selectedFeed:
          state.selectedFeed?.id === feedId
            ? { ...state.selectedFeed, title: newTitle }
            : state.selectedFeed,
        articles: renameRows(state.articles),
        searchResults: renameRows(state.searchResults),
        selectedArticle: state.selectedArticle ? rename(state.selectedArticle) : null,
      }));
      // Les vues en mémoire, que le retour sur une vue peint avant sa
      // relecture, et les listes gardées hors ligne du flux et de l'accueil
      // (les mêmes qu'un geste atteint, `feedListKeys`).
      for (const [key, view] of memCache) {
        if (!key.startsWith(`${scope}|`)) continue;
        const articles = renameRows(view.articles);
        if (articles !== view.articles) memPatch(key, view, articles);
      }
      void listsPatch(feedListKeys(scope, [feedId]), renameRows);
      return true;
    } catch {
      return false;
    }
  },

  addFeed: async (feedUrl, title, categoryId, categoryLabel) => {
    // Mêmes règles que Préférences (R3T1-3) : « / » et nom d'étiquette
    // refusés sans rien envoyer ; une catégorie existante du même nom à la
    // casse près est réutilisée sous son nom exact, au lieu d'en créer une
    // seconde à côté. Ces règles ne valent que pour une catégorie NOUVELLE :
    // une catégorie existante, choisie dans la liste, part telle quelle sous
    // son id — « Actu/Suisse » créée dans FreshRSS ne recevait plus aucun
    // flux, et « tech » choisie à côté de « Tech » partait dans « Tech ».
    const owners = nameOwners(get());
    if (categoryLabel?.trim() && !(categoryId && owners.categories.includes(categoryId))) {
      const choice = newCategoryChoice(categoryLabel, owners);
      if (!choice.id) { set({ addFeedError: 'failed' }); return false; }
      categoryId = choice.id;
      categoryLabel = choice.label;
    }
    try {
      await subscribeFeed(feedUrl, title, categoryId, categoryLabel);
      structureChanged(); // une relecture en vol ne l'écrase pas (R2-4)
      set({ addFeedError: null });
      await get().loadSubscriptions();
      return true;
    } catch (err) {
      set({ addFeedError: addFeedFailure(err) });
      return false;
    }
  },
  addFeedError: null,

  reloadAfterImport: () => {
    structureChanged(); // une relecture en vol ne l'écrase pas (R2-4)
    return get().loadSubscriptions();
  },

  removeFeed: async (feedId) => {
    // Relevés AVANT l'appel : après une bascule de serveur pendant l'attente,
    // `feed/12` désigne un autre flux, que le reste retirait de la barre
    // latérale du nouveau serveur et de son instantané.
    const scope = offlineScope();
    const subsKey = storedKey('subscriptions');
    const subsBefore = get().subscriptions;
    try {
      await unsubscribeFeed(feedId);
      structureChanged(); // une relecture en vol ne l'écrase pas (R2-4)
      // Le désabonnement a bien eu lieu sur l'ancien serveur : l'état affiché
      // (celui du nouveau) n'est pas touché, mais ce qui est gardé hors ligne
      // pour l'ANCIEN l'est, sous sa portée et sa clé — sans quoi, de retour
      // hors ligne sur lui, l'accueil réaffichait le flux.
      if (offlineScope() !== scope) {
        subsPut(subsKey, subsBefore.filter((s) => s.id !== feedId)).catch(() => {});
        listsWithoutSource(`${scope}|`, feedId).catch(() => {});
        return true;
      }
      const wasOpen = get().selectedFeed?.id === feedId;
      // La suite pointait peut-être sur un article du flux retiré : FreshRSS
      // jetterait alors un article jamais montré (`continuationAfterRemoval`).
      const before = get();
      const next = wasOpen ? { continuation: before.continuation } : continuationAfterRemoval({
        continuation: before.continuation,
        kept: before.articles.filter((a) => a.sourceId !== feedId),
        removed: before.articles.filter((a) => a.sourceId === feedId),
        ascending: viewOrder(before.selectedFeed) === 'oldest',
        inStream: (a) => (before.filter === 'unread' ? !a.read
          : before.filter === 'readlater' ? !!a.labels?.includes(READ_LATER_LABEL)
          : before.filter === 'starred' && !before.selectedFeed ? a.starred
          : true),
      });
      useUiStore.getState().setViewRandom(useAuthStore.getState().activeServerId, feedId, false);
      if (get().selectedArticle?.sourceId === feedId) leaveFocusWithArticle();
      // Le flux part de partout, pas seulement de la barre latérale : ses
      // articles restaient affichés sous « Tous les flux », avec son compteur,
      // dans le cache mémoire et dans l'instantané gardé pour le hors ligne.
      set((state) => {
        const unreadCounts = { ...state.unreadCounts };
        delete unreadCounts[feedId];
        return {
          subscriptions: state.subscriptions.filter((s) => s.id !== feedId),
          selectedFeed: wasOpen ? null : state.selectedFeed,
          randomView: wasOpen ? !state.searchQuery && canRandomView(state.filter) && opensRandom(null) : state.randomView,
          selectedArticle: state.selectedArticle?.sourceId === feedId ? null : state.selectedArticle,
          articles: state.articles.filter((a) => a.sourceId !== feedId),
          ...('continuation' in next && !state.searchQuery && !state.randomView ? { continuation: next.continuation } : {}),
          unreadCounts,
        };
      });
      memCache.clear();
      subsPut(subsKey, get().subscriptions).catch(() => {});
      // Les listes gardées pour le hors ligne aussi : sans quoi l'accueil,
      // rechargé hors ligne, réaffichait les articles du flux retiré.
      listsWithoutSource(`${scope}|`, feedId).catch(() => {});
      // FreshRSS supprime les articles du flux : les totaux gris des étiquettes
      // les comptaient encore, jusqu'au rechargement (ils ne se relèvent qu'avec
      // la liste complète des étiquettes, jamais au relevé périodique).
      if (useUiStore.getState().showLabelCounts) void get().loadLabelCounts();
      // Pareil pour les non-lus d'étiquette et les nombres de Favoris et d'« À
      // lire plus tard », faux jusqu'au relevé suivant (une minute au plus).
      // Seulement s'ils sont affichés : rien de plus n'est demandé sinon.
      const { showLabelUnread, showSpecialTotals, showSpecialUnread } = useUiStore.getState();
      if ((showLabelUnread && get().labelUnreadServer) || showSpecialTotals || showSpecialUnread) void get().syncCounts();
      if (wasOpen || ('reload' in next && !get().searchQuery && !get().randomView)) void get().loadArticles();
      return true;
    } catch {
      return false;
    }
  },

  // Navigate articles
  selectNextArticle: () => {
    const { articles, selectedArticle } = get();
    if (!articles.length) return;
    const idx = selectedArticle
      ? articles.findIndex((a) => a.id === selectedArticle.id)
      : -1;
    const next = articles[idx + 1];
    if (next) get().selectArticle(next);
  },

  selectPrevArticle: () => {
    const { articles, selectedArticle } = get();
    if (!articles.length) return;
    const idx = selectedArticle
      ? articles.findIndex((a) => a.id === selectedArticle.id)
      : articles.length;
    const prev = articles[idx - 1];
    if (prev) get().selectArticle(prev);
  },

  // Lightweight sync — just refresh counters from server (no article reload)
  // Used for background polling & cross-device sync
  syncCounts: async (opts) => {
    // Une reprise est en vol ici : elle rend les compteurs elle-même à la fin.
    // Un relevé lu maintenant compterait une partie seulement de ses envois.
    if (resumingFor === scopeGeneration) return;
    // Avant la garde ci-dessous : ce marquage-ci n'a rien à faire taire.
    const late = opts?.examine !== false && muteRule() ? await muteArrivals() : null;
    // Pris AVANT l'attente réseau : comparés à leur valeur après, ils disent
    // si l'app a écrit `unreadCounts` (ou changé de serveur) pendant le vol —
    // voir la garde en tête de fichier.
    // Important 1 (deuxième re-revue) : un ✓/non-lu déjà en vol AU DÉMARRAGE
    // de ce relevé a déjà bougé `unreadCounts` et déjà bumpé l'epoch — cette
    // comparaison avant/après n'y verra donc AUCUN écart si l'écriture ne se
    // règle pas pendant l'attente ci-dessous. Seul `writeWasInFlight`, lu
    // ici, le sait encore.
    const reading = beginCountsReading();
    try {
      const counts = await getUnreadCounts();
      // Ce relevé appartient au serveur sur lequel il a démarré : un autre est
      // actif entre-temps, ses compteurs décriraient un monde différent.
      // Fix 3 (revue finale) — rien n'est touché, pas même `unreadCounts`. Les
      // deux drapeaux module-level sont vidés ici : ils décrivaient un état
      // (planchers zéro expirés, file changée) qui appartient lui aussi au
      // serveur qu'on vient de quitter — `resetAndReload` les videra encore
      // à l'arrivée sur le nouveau, mais rien ne doit rester d'ici là.
      if (String(useAuthStore.getState().activeServerId) !== String(reading.serverId)) {
        zeroFloorJustExpired.clear();
        skipNextArrivals = false;
        return;
      }
      if (resumingFor === scopeGeneration) return; // partie pendant l'attente
      // Le serveur répond de nouveau : la liste gardée peut céder la place.
      if (get().savedList === 'waiting') set({ savedList: 'answered' });
      // Lus pendant que l'examen des mots masqués marquait : ils passeraient pour
      // l'écho d'un geste d'ici, et les vraies arrivées, avalées avec, ne seraient
      // plus jamais annoncées. L'examen les relit lui-même dès qu'il a marqué ;
      // refusé, rien ne le ferait : relus ici, sans relancer un examen en boucle.
      if (late?.writing && (reading.epoch !== countsEpoch || reading.writeWasInFlight) && Object.keys(get().unreadCounts).length) {
        const scope = offlineScope();
        void late.pass.then((marked) => { if (!marked.length && offlineScope() === scope) void get().syncCounts({ ...opts, examine: false }); });
        return;
      }
      const countMap: Record<string, number> = {};
      counts.forEach((c) => { countMap[c.id] = c.count; });
      set({ newestItems: newestItemTimes(counts) });
      serverCountIds = new Set(Object.keys(countMap));
      const next = applyZeroFloor(countMap);
      // Pastille « nouveaux articles » (discussion #14) : seules les HAUSSES des
      // flux de la vue affichée comptent. Une action locale a déjà mis le
      // compteur à jour, elle ne produit donc aucune hausse ici. Sans compteur
      // connu (premier relevé), rien n'est compté : tout le stock passerait
      // pour une arrivée.
      const { selectedFeed, filter, searchQuery, subscriptions, unreadCounts, refreshPhase } = get();
      const feedIds = viewFeedIds(
        { feedId: selectedFeed?.id ?? null, filter, searching: !!searchQuery },
        subscriptions,
      );
      // Fix 2 (revue finale, corrigée aux contrôles du 2026-09-17) : ce
      // relevé ne compte AUCUNE arrivée si quelque chose a pu le fausser —
      // une écriture locale pendant son vol (`countsEpoch` a changé), une
      // écriture ✓/non-lu déjà en vol à son démarrage (`writeWasInFlight`,
      // Important 1 — l'epoch seul ne le voit pas si l'écriture ne se règle
      // pas pendant l'attente), un rejeu hors-ligne en cours, un
      // rafraîchissement manuel (qui a son propre bandeau et se termine par
      // `loadArticles`), ou une action mise en file/abandonnée depuis le
      // relevé précédent (`skipNextArrivals`, consommée ici). Ces gardes
      // vivent dans `arrivalsInView`, partagé avec `loadSubscriptions`.
      //
      // `pendingActions > 0` a été RETIRÉ : une action peut rester en file
      // longtemps (un 5xx n'est renvoyé qu'au montage de l'app, sur `online` ou
      // au changement de portée) et aurait masqué la pastille pour toute la
      // session — bien après que ce relevé ait déjà écrasé le compte local par
      // celui du serveur. Seul LE relevé qui suit la mise en file doit
      // l'ignorer ; `skipNextArrivals` (posé par `enqueueAction`) le fait déjà
      // et se consomme en un seul coup.
      const arrived = arrivalsInView(reading, unreadCounts, next, feedIds, refreshPhase);
      noteAnnounced(late, arrived);
      set((s) => ({ newInView: s.randomView ? 0 : s.newInView + arrived }));
      const show = () => {
        set((s) => ({ unreadCounts: next, labelUnreadServer: labelUnreadFromServer(serverCountIds, s.labels) }));
        // Also refresh starred & read-later counts
        get().loadSpecialCounts();
      };
      keepCounts(next);
      const scope = offlineScope();
      const at = { generation: scopeGeneration, epoch: countsEpoch, readings: keptUnread.readings(scope), deliveries };
      const resumed = opts?.resume === false ? null : resumeReplay();
      // Ce relevé ignore les actions qui repartent : affiché tout de suite, il
      // faisait remonter le compteur, puis redescendre une fois celles-ci
      // reçues. Il attend donc la fin de la reprise — pas l'appelant : la liste
      // d'un retour d'onglet n'a rien à y gagner. Sans compteur à l'écran, il
      // n'y a rien à protéger.
      if (!resumed || !Object.keys(unreadCounts).length) show();
      void resumed?.then(() => {
        if (at.generation !== scopeGeneration) return;
        if (at.deliveries !== deliveries) {
          // Un seul relevé de plus, qui ne reprend rien. Les arrivées ont déjà été
          // comptées plus haut, et la liste a pu être relue depuis.
          skipNextArrivals = true;
          return get().syncCounts({ resume: false });
        }
        if (at.readings !== keptUnread.readings(scope)) return; // un plus récent est à l'écran
        // Un geste entre-temps : ce relevé l'ignore, le suivant le comptera.
        if (at.epoch !== countsEpoch) { skipNextArrivals = true; return; }
        show();
      });
      // La dernière lecture des étiquettes a échoué (429 au démarrage, réseau
      // coupé) : le serveur répond de nouveau, on la refait. Pas à chaque
      // relevé : une requête de plus par minute pour rien.
      if (labelsReadFailed) void get().loadLabels({ newCountsOnly: true });
      // FreshRSS accepte de nouveau : mot de passe réparé dans un autre onglet,
      // sur un autre appareil ou chez FreshRSS. L'écran de refus restait.
      if (opts?.recover && get().serverRefused) void reloadRefusedView();
      // Première ouverture ratée (réseau, 502, 429) : la barre latérale restait
      // vide jusqu'au retour sur l'onglet.
      else if (opts?.recover && subsReadFailed && !get().subscriptions.length) void get().loadSubscriptions();
    } catch { /* ignore */ }
  },

  findMuted: async () => {
    const scope = offlineScope();
    const rule = muteRule();
    const found = new Map<string, Article>();
    for (let from: string | null = null; rule;) {
      const page: GReaderStream = await fetchStreamPage(READING_LIST_STREAM, SCAN_PAGE, from, READ_TAG);
      if (offlineScope() !== scope) return null;
      for (const a of page.items.map(normalizeArticle)) if (rule(a)) found.set(a.id, a);
      from = page.continuation;
      if (!from) break;
    }
    return [...found.values()];
  },

  markMuted: async (articles) => {
    const scope = offlineScope();
    try {
      await markMutedRead(articles, () => offlineScope() === scope);
    } finally {
      if (offlineScope() === scope) await get().syncCounts();
    }
    // Comme un ✓ : ce qui reste peut ne plus remplir l'écran, et rien ne demanderait la suite.
    const s = get();
    if (offlineScope() === scope && shouldTopUpAfterRemoval({
      listCanScroll: listCanScroll(), hasContinuation: s.continuation != null, loadingMore: s.loadingMore, searching: !!s.searchQuery,
    })) await s.loadMore({ once: true });
  },

  retryFailedList: async () => {
    if (get().listFailed) await reloadRefusedView();
  },

  reloadAfterRepair: async (serverId) => {
    if (String(useAuthStore.getState().activeServerId) !== String(serverId)) return;
    const { serverRefused, listFailed } = get();
    // Liste lue normalement : elle ne bouge pas, la barre latérale seule se relit.
    await (serverRefused || listFailed ? reloadRefusedView() : get().loadSubscriptions());
  },

  // Full sync — refresh counters + reload current article list
  // Used when tab regains visibility (cross-device scenario)
  silentRefresh: async (byUser = false) => {
    // Pas pendant un relevé : son sondage passe ici toutes les 3 s, et il
    // relit tout lui-même à la fin (`loadSubscriptions`).
    // La liste n'attend que les compteurs (relecture R2-5) : abonnements puis
    // étiquettes, deux requêtes en série, la retardaient d'autant à chaque
    // retour sur l'onglet. La structure se relit en parallèle, et
    // `silentRefresh` ne rend la main qu'une fois les deux terminées.
    const structure = get().refreshPhase === 'running' ? null : rereadStructure();
    const jeton = useAuthStore.getState().backendToken;
    try {
      await get().syncCounts();
      // Une session fermée ailleurs se découvre souvent ici : le relevé reçoit
      // le 401 et déconnecte. Sans serveur ni session, la relecture de la liste
      // partait vers l'origine, hors du proxy (404), comme la préchauffe.
      if (useAuthStore.getState().backendToken !== jeton) return;
      // Une recherche affiche sa propre liste (`searchResults` filtrés par le
      // balayage), sous un en-tête qui l'annonce toujours — `viewKey` l'ignore
      // (flux + filtre seulement). Un retour d'onglet ou un tirer-pour-
      // rafraîchir mobile déclenchent ce chemin PENDANT une recherche déjà
      // terminée aussi bien qu'au démarrage : le flux nu remplaçait alors les
      // résultats sous l'en-tête « Recherche : … » (I1, revue finale). Ce
      // chemin complète donc la recherche par le haut au lieu de recharger la
      // vue nue — il renonçait sans rien faire, et le tirer-pour-rafraîchir
      // tournait à vide. Revérifié après l'attente réseau : une recherche a pu
      // démarrer pendant le vol.
      if (get().searchQuery) {
        await topUpSearch();
        return;
      }
      // Un tirage ne se relit pas : la liste changerait sous les yeux, sans geste.
      if (get().randomView) return;
      // Silently reload current article list (no loading spinner)
      const { selectedFeed, filter } = get();
      // La vue affichée au moment de la requête — comme `loadArticles` avec
      // `sameView()`. Sans ce garde-fou (M2, revue finale), un résultat qui
      // arrive après un changement de vue écrirait `articles` et remettrait
      // `newInView` à zéro pour une vue qui n'est plus à l'écran.
      const key = viewKey(selectedFeed, filter);
      const since = localWrites.mark();
      // Une relecture, comme celle de `loadArticles` : `revalidating` refuse la
      // suite pendant le vol et, à sa retombée, la liste rejoue une fois la
      // décision du bas (`ArticleList`). Sans lui, une page de suite en vol
      // pendant un retour d'onglet était jetée (la relecture remplace la suite)
      // et rien ne la redemandait : liste figée en bas (M-02). Le drapeau n'est
      // pris que s'il est libre — un `loadArticles` déjà en vol le relèvera lui-
      // même — et n'est rendu que sur la même vue : une autre vue a son propre
      // chargement, qui le possède désormais.
      const owns = !get().revalidating;
      if (owns) set({ revalidating: true });
      try {
        const result = await fetchArticleStream(filter, selectedFeed, PAGE_SIZE, null);
        if (!result) return;
        if (viewKey(get().selectedFeed, get().filter) !== key || get().searchQuery || get().randomView) return;
        const newArticles = reconcile(result.items.map(normalizeArticle), filter, since);
        if (get().savedList) {
          answerBehindSavedList(key, keptList(newArticles, result.continuation, result.receptionOrder, pageBound(result)));
          return;
        }
        rebuiltViews.delete(key); // une vraie réponse : la liste affichée n'est plus construite
        // Une liste triée par publication n'est pas dans l'ordre des
        // identifiants : `mergeRefreshedPage` ne peut pas la recoudre. Tout en
        // haut et sans article ouvert, la page relue la remplace ; sinon aucune
        // ligne ne bouge et rien n'entre (la pastille garde son compte), seules
        // partent celles qui ont quitté la vue. Une page relue en ordre de
        // réception (la vue a renoncé au tri) se fusionne comme d'ordinaire.
        if (viewOrder(selectedFeed) === 'published' && !result.receptionOrder) {
          set((state) => {
            if (listAtTop && !state.selectedArticle) {
              return {
                articles: newArticles, continuation: result.continuation, newInView: 0,
                listBound: higherBound(state.listBound, pageBound(result)),
                listFailed: false, serverRefused: false, listReceptionOrder: receptionFlag(state, result),
              };
            }
            const held = decodePublishedCursor(result.continuation)?.held ?? [];
            // Sans suite, la page relue couvre tout le flux (`coversAll`).
            let articles = dropGoneRows(state.articles, newArticles, held, result.continuation === null);
            const selectedId = state.selectedArticle?.id;
            const fresh = selectedId ? articles.find((a) => a.id === selectedId) : undefined;
            const updatedSelected = state.selectedArticle && (fresh ?? state.selectedArticle);
            if (updatedSelected && !fresh) {
              articles = keepOpenRow(state.articles, articles, goneRead(updatedSelected, since, filter));
            }
            return { articles, selectedArticle: updatedSelected, listFailed: false, serverRefused: false };
          });
          return;
        }
        if (byUser) dropBoundAsk(); // partie avant ce geste, elle dirait trop peu
        // Merge: keep selectedArticle in sync if it still exists
        set((state) => {
          const selectedId = state.selectedArticle?.id;
          const updatedSelected = selectedId
            ? newArticles.find((a) => a.id === selectedId) || state.selectedArticle
            : null;

          // Don't let the article you're currently reading vanish from under you:
          // in unread-only mode a background refresh drops it (it's now read), so
          // re-insert it. It falls away on the next refresh once you've moved to
          // another article. Sa place vient de ses voisins, pas de son ancien
          // rang : les lignes lues au-dessus de lui partent avec la relecture, et
          // l'ancien index le posait si bas que ↓ sautait les non-lus qui le
          // suivaient (L-02, `keepOpenRow`).
          // Les pages chargées au défilement restent (#30) : seule la première
          // est relue, la queue est recousue dessous (`mergeRefreshedPage`).
          const order = viewOrder(selectedFeed);
          // `published` n'arrive ici qu'avec une page en ordre de réception :
          // elle se recoud comme `newest`.
          const merged = mergeRefreshedPage(state.articles, state.continuation, newArticles, result.continuation, order === 'oldest' ? 'oldest' : 'newest');
          let articles = merged.articles;
          if (updatedSelected && !articles.some((a) => a.id === updatedSelected.id)) {
            const unsaid = beyondPage(updatedSelected, newArticles, result.continuation, order === 'oldest' ? 'oldest' : 'newest');
            articles = keepOpenRow(state.articles, articles, unsaid ? updatedSelected : goneRead(updatedSelected, since, filter));
          }

          return {
            articles,
            continuation: merged.continuation,
            selectedArticle: updatedSelected,
            // La liste vient d'être rechargée : plus rien de nouveau à signaler.
            newInView: 0,
            listBound: order !== 'oldest' ? higherBound(state.listBound, pageBound(result))
              : byUser && pageBound(result) === null ? null
              : boundWithRows(state.listBound, newArticles, result.continuation === null),
            // … et plus d'échec à afficher, même si elle revient vide.
            listFailed: false,
            serverRefused: false,
            listReceptionOrder: receptionFlag(state, result),
          };
        });
      } catch { /* ignore */ } finally {
        if (owns && viewKey(get().selectedFeed, get().filter) === key && !get().randomView) set({ revalidating: false });
        learnBound();
      }
    } finally {
      await structure;
    }
  },

  loadNewArticles: async () => {
    set({ newInView: 0 });
    // La liste à jour attendait derrière la liste gardée : elle se montre tout de
    // suite, puis se relit comme une vue rouverte.
    const { savedList, selectedFeed, filter } = get();
    const c = savedList && memGet(viewKey(selectedFeed, filter));
    if (c) set({ articles: c.articles, continuation: c.continuation, listBound: c.bound ?? null, savedList: null, listReceptionOrder: receptionFlag(get(), c) });
    await get().loadArticles();
  },

  appendNewArticles: async () => {
    const { articles, continuation, selectedFeed, filter, newInView } = get();
    if (get().searchQuery || get().randomView || continuation !== null || viewOrder(selectedFeed) !== 'oldest') return null;
    if (get().savedList) { await get().loadNewArticles(); return null; }
    // Le dernier article affiché borne la lecture, par l'ordre de FreshRSS
    // (l'id d'entrée). Sans lui (liste vide, id illisible), la vue se relit.
    const usecs = articles.map((a) => entryIdUsec(a.id));
    if (!usecs.length || usecs.includes(null)) { await get().loadNewArticles(); return null; }
    const tail = usecs.reduce((max, u) => (BigInt(u!) > max ? BigInt(u!) : max), 0n);
    const view = viewIdentity(get());
    const generation = listGeneration;
    const stale = () => viewIdentity(get()) !== view || generation !== listGeneration || get().randomView || get().continuation !== null;
    const since = localWrites.mark();
    set({ newInView: 0 });
    try {
      // Par identifiants, et non par une suite : une liste finie n'en a plus, et
      // FreshRSS jette le premier article qui suit une suite refabriquée.
      const ids = await getStreamIdsSince(resolveSearchStreamId(selectedFeed, filter, get().subscriptions), {
        excludeRead: filter === 'unread', cutoffUsec: tail + 1n, max: Infinity,
      });
      if (stale()) return null;
      if (!ids.length) return null;
      // Du plus ancien au plus récent ; au-delà d'un lot, le reste garde son
      // bandeau, qui l'ajoutera au clic suivant.
      const wanted = [...ids].reverse().slice(0, APPEND_NEW_MAX);
      const items = await getItemsByIds(wanted);
      if (stale()) return null;
      const rank = new Map(wanted.map((id, i) => [entryIdUsec(id), i]));
      const at = (a: Article) => rank.get(entryIdUsec(a.id)) ?? wanted.length;
      const page = reconcile(items.map(normalizeArticle), filter, since).sort((a, b) => at(a) - at(b));
      const before = new Set(get().articles.map((a) => a.id));
      const next = appendPage(get().articles, page);
      const key = viewKey(selectedFeed, filter);
      const bound = higherBound(get().listBound, newestEntryId(wanted));
      memSet(key, keptList(next, null, false, bound));
      listPut(key, next, null, undefined, false, bound).catch(() => {});
      set((s) => ({ articles: next, listBound: bound, newInView: s.newInView + ids.length - wanted.length }));
      warmExtracts(next, viewIdentity(get()));
      return next.find((a) => !before.has(a.id))?.id ?? null;
    } catch {
      if (stale()) return null;
      // Rien n'est entré : le compte revient, le bandeau reste à portée.
      set((s) => ({ newInView: s.newInView + newInView }));
      await pushI18nToast('sidebar.loadError', { tone: 'error' });
      return null;
    }
  },

  reloadForSort: () => {
    // Le critère de tri vient de changer (Préférences, ou réglage arrivé d'un
    // autre appareil) : la vue affichée est désormais une autre liste. Un
    // tirage ne dépend pas du tri ; une recherche se complète par le haut.
    if (get().randomView) return;
    if (get().searchQuery) { void get().loadArticles(); return; }
    // Comme `showRandomView` : l'ancienne liste et sa suite ne restent pas à
    // l'écran le temps du chargement. S'il échoue (hors connexion), elles y
    // restaient sans la ligne « Ordre de réception » ; la suite `pub1:` partait
    // telle quelle vers FreshRSS au défilement, et `persistCurrentView` rangeait
    // la liste sous la clé de l'autre critère. Une liste gardée sous le nouveau
    // critère se peint tout de suite ; sinon la liste repart vide. Une page en
    // vol de l'ancienne liste est jetée (`listGeneration`).
    listGeneration++;
    const c = memGet(viewKey(get().selectedFeed, get().filter));
    set({
      articles: c?.articles || [], continuation: c?.continuation || null, listBound: c?.bound ?? null, loading: !c, savedList: null,
      listReceptionOrder: receptionFlag(get(), c),
    });
    void get().loadArticles();
  },

  dismissNewArticles: () => {
    set({ newInView: 0 });
  },

  setHasRefreshToken: (v: boolean) => set({ hasRefreshToken: v }),

  refresh: async () => {
    if (get().refreshPhase === 'running') return;
    set({ refreshPhase: 'idle' });

    // Snapshot per-feed unread counts before the reload, so we can report how
    // many new articles arrived and in which feeds (see RefreshBanner + pulse).
    const before = { ...get().unreadCounts };

    const serverId = useAuthStore.getState().activeServerId;
    const wantsReal = shouldTriggerRealRefresh(get().hasRefreshToken, serverId);

    // Relire, puis dire ce qui a été lu, et rien de plus. `phase` : ce que la
    // vraie relève a conclu ; `polled` : ce que son sondage avait compté.
    const scope = offlineScope();
    const alreadyRefused = get().serverRefused;
    const reloadAndTell = async (phase: RefreshPhase, polled: RefreshDelta = { totalNew: 0, newByFeed: {} }) => {
      const counts = await get().loadSubscriptions({ countArrivals: false });
      const list = await get().loadArticles();
      if (offlineScope() !== scope) return; // autre serveur, session fermée : rien à en dire ici
      if (counts === 'refused' || list === 'refused') {
        // Le refus seul. `loadArticles` ne le dit qu'une fois au-dessus d'une
        // liste gardée : redit à chaque appui, qui resterait sinon sans réponse.
        set({ refreshPhase: 'idle', refreshResult: null });
        const said = (get().listFailed && get().serverRefused) || (list === 'refused' && !alreadyRefused);
        if (!said) await pushI18nToast('emptyState.serverRefusedHint', { tone: 'error' }, true);
        return;
      }
      // Ces deux phases se liraient « À jour » : rien n'a été lu, ou pas tout.
      const told = phase === 'idle' && counts && list ? 'failed'
        : (phase === 'idle' || phase === 'done') && (counts || list) ? 'timeout' : phase;
      set({ refreshPhase: told, refreshResult: counts ? polled : computeRefreshDelta(before, get().unreadCounts) });
    };

    if (!wantsReal) {
      // Read-only sync: exactly the pre-existing behaviour.
      await reloadAndTell('idle');
      return;
    }

    // startActualize returns null for a 409 and ONLY for a 409. A 500, an
    // expired JWT or a dropped connection must not be read as "no token
    // configured": clearing the flag there would silently disable the feature
    // for the rest of the session and put the "enable refreshing" hint in front
    // of someone who configured it long ago.
    let job: ActualizeJob | null = null;
    let noToken = false;
    try {
      job = await startActualize(Number(serverId));
      noToken = job === null;
    } catch {
      job = null; // transient failure — this attempt degrades, the flag stands
    }
    // Serveur changé pendant la demande : sa réponse rallumait « en cours » sur le
    // suivant, où plus rien ne l'éteignait.
    if (offlineScope() !== scope) return;

    if (!job) {
      if (noToken) set({ hasRefreshToken: false });
      // Fall back to a plain sync rather than leaving the user with nothing.
      await reloadAndTell('idle');
      return;
    }

    const startedAt = Date.now();
    set({ refreshPhase: 'running' });

    // A refresh belongs to the server it was started on. If the user switches
    // servers mid-flight, `before` (old server) and the live counters (new
    // server) describe different worlds, so any delta computed from them is
    // fiction. Abandon instead: resetAndReload() owns the state from then on.
    const stillActive = () =>
      String(useAuthStore.getState().activeServerId) === String(serverId);

    let phase: RefreshPhase = 'running';
    while (phase === 'running') {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      if (!stillActive()) return;
      // Counters AND list: silentRefresh does both, which is what actually
      // makes new articles appear as they land (and it already handles not
      // yanking the article being read out from under the reader). But
      // silentRefresh always fetches page 1 and replaces `articles` wholesale
      // — fine once, corrosive every 3s for up to 10 minutes if the user has
      // paged deeper via loadMore(): their scroll position keeps getting
      // yanked back to a 50-item list. Only run it while they're still on
      // page 1; otherwise just keep the counters (and thus the pulse/banner)
      // live and leave their list alone.
      if (get().articles.length <= PAGE_SIZE) {
        await get().silentRefresh();
      } else {
        await get().syncCounts();
      }
      if (!stillActive()) return;
      // `{job:null}` (la tâche n'existe plus : FriRSS a redémarré, R3T3-1) et
      // une demande en échec (passagère) ne disent pas la même chose : le
      // premier conclut, la seconde laisse sonder. Confondus, la relève
      // restait « en cours » jusqu'au plafond de dix minutes.
      const status = await getActualizeStatus(Number(serverId)).then(
        (job): ActualizeJob | null => job,
        () => undefined,
      );
      if (!stillActive()) return;
      phase = nextPhase(status === null ? null : status?.status, startedAt, Date.now(), !!status?.continuing);
      set({
        // « Finie » attend la relecture ci-dessous : elle se lit « À jour ».
        refreshPhase: phase === 'done' ? 'running' : phase,
        refreshResult: computeRefreshDelta(before, get().unreadCounts),
      });
    }

    // Final load once the job resolved, so the visible list matches the counters.
    await reloadAndTell(phase, get().refreshResult ?? undefined);
  },

  replayQueue: async (opts) => {
    if (replayInFlight) return replayInFlight;
    const run = (async () => {
    // Hors ligne, rien ne part, mais la file est LUE : c'est ce qui fait
    // annoncer ses actions en attente à une app relancée sans réseau (L-22).
    if (isOffline()) {
      await loadQueue().catch(() => {});
      return;
    }
    // Sans session (écran de connexion, session expirée), rien ne part : un
    // 401 jetait toute la file, sans qu'aucune action ait été tentée.
    const auth = useAuthStore.getState();
    if (!auth.backendToken || !auth.activeServerId) return;
    // Relevés AVANT toute attente, portée comprise : le contrôle compare
    // l'état d'entrée, pas celui d'après le chargement de la file. Relevée
    // après, la portée d'une session fermée pendant ce chargement valait
    // « @ », et les actions d'avant 1.8.0 y étaient adoptées pour toujours.
    const jeton = auth.backendToken;
    const serveur = String(auth.activeServerId);
    const generation = scopeGeneration;
    const scope = offlineScope();
    await loadQueue();
    // Revérifié avant CHAQUE action, comme `restoreUnread` : le rejeu peut
    // porter des dizaines d'écritures, et un changement de serveur en route
    // envoyait les suivantes au nouveau (le client lit le serveur actif au
    // moment de la requête), qui les acceptait sans effet — sorties de la
    // file, perdues pour le premier. Après une déconnexion, elles partaient
    // brutes, hors du proxy, recevaient un 404 et étaient jetées. La
    // génération ferme l'aller-retour 1 → 2 → 1 pendant un envoi : les deux
    // bouts voient le serveur 1, mais l'écriture, construite après l'attente
    // du jeton d'écriture, est partie au 2.
    const memeContexte = () => {
      const now = useAuthStore.getState();
      return now.backendToken === jeton && String(now.activeServerId ?? '') === serveur
        && offlineScope() === scope && scopeGeneration === generation;
    };
    // Plus la session d'entrée : le rejeu de la portée suivante s'en charge.
    if (!memeContexte()) return;

    // Seules les actions du compte et du serveur actifs partent ; les autres
    // attendent le leur. Une ancienne action, sans portée (avant 1.8.0),
    // adopte la portée active, comme avant 1.8.0 : le cas courant est un seul
    // compte, et les numéros d'article FreshRSS sont horodatés à la
    // microseconde — une collision d'un serveur à l'autre est très
    // improbable, alors que ne plus la rejouer la perdait sans un mot.
    await adoptUnscopedActions(scope);
    // Une reprise laisse celles qui ont reçu une erreur (5xx) : un essai par
    // minute, et une panne de trois minutes les jetait.
    const mine = replayOrder(actionQueue.filter((a) => a.scope === scope
      && !(opts?.resume && a.attempts > 0 && !a.unanswered)));
    // Rien en attente ici : un avertissement « FreshRSS refuse » ne décrit
    // plus rien (`pendingPatch`).
    if (!mine.length) { if (memeContexte()) set(pendingPatch(scope)); return; }

    const remaining: QueuedAction[] = [];
    let failed = 0;
    let stopped = false;
    let delivered = false;
    // Ce que FreshRSS a pris, à reporter sur les compteurs gardés, avec les
    // relevés déjà reçus au départ de chaque envoi (voir `keepSettled`).
    const taken: { change: CountChange; readings: number }[] = [];
    let refused = false;
    let unansweredInARow = 0;
    // Les étiquettes que FreshRSS n'a plus, lues avant d'en poser une qui
    // existait au moment du geste ; `recreated` : celles que l'envoi a refaites.
    let missing: ((labelId: string) => boolean) | null = null;
    const recreated = new Set<string>();
    // Une étiquette que la barre ne montre pas (créée hors ligne) vient d'arriver.
    let unlisted = false;
    for (const action of mine) {
      if (!stopped && !memeContexte()) stopped = true;
      // Arrêté : l'action et les suivantes restent, intactes, pour le retour
      // de leur portée (qui relance le rejeu, voir l'abonnement plus bas).
      if (stopped) { remaining.push(action); continue; }
      // Remplacée ou réglée par un geste direct depuis le début du rejeu :
      // l'envoyer écraserait ce geste.
      const current = actionQueue.find((a) => a.key === action.key);
      if (!current || current.at !== action.at) continue;
      if (action.listed) missing ??= await readMissingLabels();
      try {
        // Sous la clé du geste direct (relecture R2) : un « non lu » touché
        // pendant l'envoi rejoué de « lu » partait en parallèle, et FreshRSS
        // pouvait recevoir le « lu » en dernier. L'attente peut être celle
        // d'un geste direct plus récent : revu à son tour, l'envoi n'écrase
        // pas ce que ce geste a confirmé (`settledGestures`, posé dès son
        // règlement) ou remplacé en file.
        let outdated = false;
        let moved = false;
        const change = queuedChange(action);
        const readings = change ? readingsFor(scope, change) : 0;
        await writeSerial(serialKey(scope, action.articleId, action.type, action.labelId), async () => {
          // Le contexte est revu AVANT l'envoi (R3-02, troisième round) :
          // l'attente derrière une borne peut couvrir une bascule, et
          // l'écriture partait alors vers le serveur suivant.
          if (!memeContexte()) {
            moved = true;
            return;
          }
          const now = actionQueue.find((a) => a.key === action.key);
          if (!now || now.at !== action.at || (settledGestures.get(action.key) ?? 0) > action.at) {
            outdated = true;
            return;
          }
          // Elle part : un geste contraire fait hors ligne pendant l'envoi ne
          // l'annule plus en silence, FreshRSS peut la recevoir (`mergeAction`).
          if (now.unsent) actionQueue = actionQueue.map((a) => (a === now ? { ...a, unsent: undefined } : a));
          if (action.type === 'read') {
            await (action.value ? markAsRead(action.articleId) : markAsUnread(action.articleId));
          } else if (action.type === 'star') {
            await (action.value ? markAsStarred(action.articleId) : removeStarred(action.articleId));
          } else if (action.type === 'readLater') {
            await setArticleLabel(action.articleId, READ_LATER_LABEL, action.value);
          } else if (action.type === 'label' && action.labelId) {
            await setArticleLabel(action.articleId, action.labelId, action.value);
          }
        });
        if (!moved && !outdated) unansweredInARow = 0;
        // Rien n'est parti : l'action et les suivantes restent, intactes,
        // pour le retour de leur portée.
        if (moved) { stopped = true; remaining.push(action); continue; }
        if (outdated) continue;
        // La bascule a eu lieu PENDANT l'envoi : rien ne dit quel serveur
        // l'a reçue. Gardée — renvoyer le même état est sans danger.
        if (!memeContexte()) { stopped = true; remaining.push({ ...action, unsent: undefined }); }
        else {
          delivered = true;
          deliveries++;
          if (action.listed && action.labelId && missing?.(action.labelId)) recreated.add(action.labelId);
          if (action.type === 'label' && action.value && !get().labels.some((l) => l.id === action.labelId)) unlisted = true;
          if (change) taken.push({ change, readings });
          // La file se videra en fin de rejeu, et une lecture partie avant cet envoi
          // n'en saura rien : le registre prend le relais d'`applyQueued`.
          // Sauf si un geste contraire attend déjà derrière lui : c'est lui le dernier.
          if (!outrunHere(action.key, action.at)) noteConfirmed(scope, action.articleId, writeFieldOf(action.type, action.labelId), action.value);
          if (action.type === 'read' && action.value) pendingUndo.withdraw(scope, [action.articleId], pendingUndo.keys(scope, action.at));
          // Le rejeu règle lui aussi les gestes plus anciens encore en vol :
          // sans cela, un « lu » resté bloqué tombait en délai dépassé après
          // l'envoi du « non lu » suivant, entrait en file, et le rejeu
          // d'après écrasait la dernière intention.
          if ((settledGestures.get(action.key) ?? 0) < action.at) settledGestures.set(action.key, action.at);
        }
      } catch (err) {
        // Le contexte a changé pendant l'envoi (déconnexion, autre serveur),
        // ou notre propre session est refusée : ni l'un ni l'autre n'est la
        // faute de l'action. Elle et les suivantes restent.
        if (!memeContexte() || isBackendAuthFailure(err)) {
          stopped = true;
          remaining.push(action);
          continue;
        }
        // Un 401 relayé de FreshRSS (mot de passe d'API changé, jeton
        // périmé côté FriRSS) ne déconnecte pas FriRSS, et chaque action
        // suivante recevrait le même : traité comme un refus, il jetait
        // TOUTE la file en un rejeu. On s'arrête, on garde tout sans compter
        // de tentative, et le bandeau le dit (`replayRefusedByServer`).
        if ((err as { response?: { status?: number } })?.response?.status === 401) {
          stopped = true;
          // Le 401 d'un portail placé devant FriRSS arrête aussi, sans accuser FreshRSS.
          refused = isFreshrssRefusal(err);
          remaining.push(action);
          continue;
        }
        // Aucune réponse (réseau, portail qui renvoie vers un autre hôte, serveur
        // muet, proxy inverse sans FriRSS derrière), ou trop de demandes (429) :
        // rien ne dit que l'action y soit pour quelque chose. Gardée sans
        // compter d'essai, elle passera après les autres, au prochain relevé qui
        // aboutit (`resumeReplay`) au plus tard. Trois de suite : personne ne
        // répond, inutile d'envoyer les suivantes dans le vide. Dès la première si
        // c'est la page de connexion d'un portail : toutes la recevraient.
        if (hadNoAnswer(err)) {
          remaining.push({ ...action, unanswered: (action.unanswered ?? 0) + 1, unsent: undefined });
          if (++unansweredInARow >= MAX_UNANSWERED_IN_A_ROW || err instanceof PortalPageError) stopped = true;
          continue;
        }
        unansweredInARow = 0;
        const attempts = action.attempts + 1;
        // A refusal will never succeed; only keep what is worth retrying.
        if (isNetworkFailure(err) && shouldRetry(attempts)) remaining.push({ ...action, attempts, unanswered: undefined, unsent: undefined });
        else {
          failed++;
          // Le geste était sur les listes gardées, et le serveur ne l'aura pas.
          // Pas s'il a été remplacé entre-temps : les listes portent le suivant.
          if (actionQueue.find((a) => a.key === action.key)?.at === action.at) {
            reportOnLists(scope, action.sourceId, action.articleId, writeFieldOf(action.type, action.labelId), action.before ?? !action.value);
          }
        }
      }
    }

    // Une action abandonnée — refusée par le serveur OU rejetée après trop
    // d'échecs, les deux tombent dans `failed` ci-dessus — laisse un ✓ local
    // sans correspondant côté serveur : le prochain relevé de compteurs le
    // lirait comme une arrivée qui ne s'efface jamais.
    if (failed > 0) skipNextArrivals = true;
    // Fusion avec la file ACTUELLE : une action mise en file pendant le rejeu
    // (réseau instable) était écrasée par `remaining`. Une action rejouée
    // sort de la file (ou y reste pour un nouvel essai) seulement si elle n'a
    // pas été remplacée entre-temps par un geste plus récent sur le même
    // article.
    const replayed = new Map(mine.map((a) => [a.key, a]));
    const retry = new Map(remaining.map((a) => [a.key, a]));
    actionQueue = actionQueue.flatMap((a) => {
      const sent = replayed.get(a.key);
      if (!sent || sent.at !== a.at) return [a];
      const again = retry.get(a.key);
      return again ? [again] : [];
    });
    await saveQueue();
    // Après la file, pas avant : l'app fermée entre les deux relirait sinon des
    // actions déjà comptées.
    for (const { change, readings } of taken) {
      if (readingsFor(scope, change) === readings) void keptFor(change).patch(scope, (counts) => countsAfterGesture(counts, change));
    }
    set({
      ...pendingPatch(),
      // Une reprise n'efface pas l'abandon déjà annoncé : personne ne l'a demandée.
      failedActions: failed + (opts?.resume ? get().failedActions : 0),
      // Refusé : l'avertissement reste jusqu'à un rejeu qui fait passer une
      // action, ou jusqu'à ce que la portée n'ait plus rien en attente. Posé
      // seulement si la session d'entrée est encore là : après une bascule
      // pendant l'écriture ci-dessus, le refus du serveur quitté s'affichait
      // sur le suivant, dont le rejeu n'avait rien à dire.
      ...(refused
        ? (memeContexte() ? { replayRefusedByServer: true } : {})
        : delivered ? { replayRefusedByServer: false } : {}),
    });
    if (recreated.size && memeContexte()) void tellRecreatedLabels(recreated);
    else if (unlisted && memeContexte()) void get().loadLabels({ newCountsOnly: true });
    })();
    replayInFlight = run;
    try {
      await run;
    } finally {
      replayInFlight = null;
    }
    // Après la file : un « lu » fait hors ligne retire son article du reste à rendre.
    const auth = useAuthStore.getState();
    if (auth.backendToken && auth.activeServerId && !isOffline()
      && (!opts?.resume || undoDue(offlineScope()))) await resumeUndo();
  },

  clearRefreshResult: () => set({ refreshResult: null }),

  // Full reset + reload — used when switching the active FreshRSS server
  resetAndReload: () => {
    warmListsToken++; // cancel any in-flight prefetch sweep for the old server
    dropBoundAsk();
    memClear(); // memory cache is per-server (feed ids/global keys differ)
    set({ randomView: false });
    // Pastille « nouveaux articles » : les deux drapeaux module-level de
    // `syncCounts` décrivent un état (plancher zéro expiré, écriture/file en
    // cours) qui appartenait au serveur qu'on quitte. `syncCounts` les vide
    // déjà s'il constate le changement en plein vol (Fix 3) ; ici pour le cas
    // où aucun relevé n'était en vol au moment du changement.
    zeroFloorJustExpired.clear();
    skipNextArrivals = false;
    specialUnreadKnown = false; // remis au 0 d'attente plus bas
    unreadShownFor = null; // les compteurs repartent vides, à relire
    totalsShownFor = null;
    labelsReadFor = null;
    specialRedo = null;
    // Le corpus balayé décrit un autre monde une fois le serveur changé —
    // même garde que ci-dessus, pour la recherche.
    dropSearchCorpus();
    leaveFocusWithArticle();
    set({
      subscriptions: [],
      unreadCounts: {},
      articles: [],
      continuation: null,
      listBound: null,
      selectedFeed: null,
      selectedArticle: null,
      // L'accueil du nouveau serveur s'ouvre comme au démarrage : filtré si la
      // préférence le dit (portée « Tous les flux » comprise), rangé sous
      // l'entrée « Tous les flux ». Un `'all'` fixe éteignait le filtre à
      // chaque bascule, et la position retenue sous la vue non lus n'était
      // plus demandée au retour.
      filter: isUnreadOnly('') ? 'unread' : 'all',
      homeEntry: 'all',
      loading: true,
      loadingMore: false,
      revalidating: false,
      searchQuery: '',
      searchResults: [],
      searchVisible: PAGE_SIZE,
      searchScan: { ...IDLE_SCAN },
      labels: [],
      labelCounts: {},
      labelUnreadServer: null,
      categoryIds: [],
      folderIds: [],
      starredCount: 0,
      readLaterCount: 0,
      specialUnread: { starred: 0, readLater: 0 },
      feedErrors: {},
      newestItems: {},
      listFailed: false,
      // Le refus venait du serveur quitté.
      serverRefused: false,
      savedList: null,
      // A refresh in flight belongs to the server we are leaving; its loop
      // abandons itself. Clear its state here so the banner doesn't stay
      // pinned on the new server and the re-entrancy guard doesn't wedge the
      // Refresh button shut.
      refreshPhase: 'idle',
      refreshResult: null,
    });
    get().warmAfterLoad(get().loadSubscriptions());
    // Le nouveau serveur a ses propres choix.
    set({ randomView: viewOpensRandom(get()) });
    get().loadArticles();
  },
}));

// Le critère de tri change aussi l'état « ordre de réception » d'une vue dont
// la liste, elle, ne change pas : « Plus anciens d'abord » reste en ordre de
// réception, et sa ligne d'en-tête doit apparaître ou partir quand le réglage
// arrive d'un autre appareil, sans rechargement (`prefsSync` ne recharge que
// si l'ordre de la liste change). Une vue dont la liste change est ensuite
// remise à jour par `reloadForSort`.
useUiStore.subscribe((now, before) => {
  if (now.articleSort === before.articleSort) return;
  const s = useFeedStore.getState();
  const listReceptionOrder = receptionFlag(s, memGet(viewKey(s.selectedFeed, s.filter)));
  if (listReceptionOrder !== s.listReceptionOrder) useFeedStore.setState({ listReceptionOrder });
});

/**
 * La file des marquages de plage (« lu au-dessus / en dessous »).
 *
 * Chaînée plutôt que verrouillée : chaque demande se range derrière la
 * précédente et son exécution part dès que celle-ci est réglée, réussie ou
 * non. Voir `markReadRelative`.
 */
let rangeQueue: Promise<void> = Promise.resolve();
/** Marquages de plage demandés et pas encore réglés : zéro = la file est vide, on part sans attendre. */
let rangeWaiting = 0;

/**
 * Combien d'écritures de masse sont demandées ou en cours (marquages de
 * plage, « tout lu »). `bulkWork` est UN seul champ que toutes se partagent :
 * sans compte, la première à finir éteignait la barre de celles qui
 * tournaient encore.
 */
let bulkPending = 0;

/** Le champ `bulkWork` tel qu'il doit être quand rien ne le précise : allumé tant qu'une écriture est attendue. */
function refreshBulkDisplay(): void {
  useFeedStore.setState({ bulkWork: bulkPending > 0 ? { done: 0, total: null } : null });
}

/** Une écriture de masse est demandée : la barre s'allume tout de suite, indéterminée. */
function beginBulk(): void {
  bulkPending++;
  // Ne pas écraser l'avancement chiffré d'une écriture déjà en cours.
  if (!useFeedStore.getState().bulkWork) refreshBulkDisplay();
}

/**
 * Les « Tout lu » et marquages de plage demandés et pas encore finis, relevé des
 * non-lus compris, et leur portée. Un « Annuler » cliqué pendant ce temps part derrière
 * ceux de son serveur : envoyé tout de suite, il était recouvert par leur écriture, et
 * se disait pourtant réussi. Un autre serveur, muet, ne le retient pas.
 */
const bulkMarks = new Map<Promise<void>, string>();
function bulkMarkStarted(scope: string): () => void {
  let end = () => {};
  const mark = new Promise<void>((resolve) => { end = resolve; });
  bulkMarks.set(mark, scope);
  return () => { bulkMarks.delete(mark); end(); };
}

/** Elle est réglée. La barre ne s'éteint que s'il n'en reste aucune ; sinon elle repart indéterminée. */
function endBulk(): void {
  bulkPending = Math.max(0, bulkPending - 1);
  refreshBulkDisplay();
}

/**
 * Combien d'identifiants par écriture de retour en arrière.
 *
 * 100, la taille qu'emploie déjà le marquage de plage sans jamais avoir posé
 * de problème. Un premier essai à 500 a été retiré : mesuré sur l'instance de
 * dev le 2026-09-30, un lot de 500 a expiré au bout de 30 s
 * (`POST /api/proxy 504`) et a bloqué FreshRSS pendant ce temps — la lecture
 * suivante a expiré aussi. Ce n'est pas la taille de la requête qui coince
 * (dix kilo-octets), c'est le travail demandé à la base d'un coup.
 */
const UNDO_BATCH = 100;

/**
 * Un ensemble par marquage de masse pas encore fini, et sa portée : les articles remis
 * en non lus depuis son clic. Partis avant lui (son relevé prend une requête par millier d'articles),
 * ils finissaient lus alors que ce geste-là est le dernier.
 */
const unreadSinceMarkAll = new Map<Map<string, Article>, string>();

/** Les non-lus du flux avant un « Tout lu », partagés par la borne. */
interface UnreadReading {
  /** Jusqu'où marquer ; `null` : aucun identifiant lisible, ou relevé en échec sans liste. */
  bound: string | null;
  /** Ceux qui seront marqués, à rendre si on annule ; `null` quand rien ne peut être promis. */
  ids: string[] | null;
  /** Combien seront marqués, `null` si le relevé n'est pas allé au bout. */
  count: number | null;
  /** Combien sont arrivés après la borne : ils restent non lus. */
  later: number;
  failed: boolean;
}

/**
 * Un « Tout lu » tel qu'il a été demandé : la borne, les compteurs et le relevé
 * datent du geste (le clic, ou l'ouverture de la question), pas de la
 * validation. Un article arrivé pendant qu'on lit la question est épargné.
 *
 * Il porte SON périmètre : annuler la boîte, changer de flux puis marquer
 * ailleurs consommerait sinon le relevé de la vue précédente, et le retour en
 * arrière rendrait non lus des articles qu'on n'a pas marqués.
 */
interface MarkAllPlan { scope: string; streamId: string; at: number; counts: Record<string, number>; reading: Promise<UnreadReading> }

/** Le « Tout lu » dont la question est à l'écran, s'il y en a un. */
let markAllAsked: MarkAllPlan | null = null;

function planMarkAll(): MarkAllPlan {
  const s = useFeedStore.getState();
  const streamId = s.selectedFeed ? s.selectedFeed.id : homeStreamId(s.subscriptions);
  const rows = viewRows(s);
  const top = newestRow(rows);
  // Du plus récent au plus ancien, la première ligne est la borne. Dans un autre
  // ordre les lignes ne la disent pas : elle se demande. Pareil juste après un
  // changement d'ordre, tant que les lignes à l'écran sont celles de l'ancien.
  const topFirst = viewOrder(s.selectedFeed) === 'newest' && !!rows.length && entryIdUsec(rows[0].id) === top;
  const bound = s.listBound ?? (topFirst ? top : null);
  let asked: Promise<string | null> | null = null;
  if (bound === null && boundAsk?.asked && boundAsk.key === viewKey(s.selectedFeed, s.filter)) {
    boundAsk.held = true;
    asked = boundAsk.asked;
  }
  return { scope: offlineScope(), streamId, at: Date.now(), counts: s.unreadCounts, reading: readUnread(streamId, bound, top, asked) };
}

/**
 * Le même relevé, réduit à ce qui a plus de `days` jours au moment du geste.
 * Jamais au-delà de la borne de la liste : une horloge en avance n'y change rien.
 */
function olderOnly(read: UnreadReading, at: number, days: number): UnreadReading {
  const cut = olderThanBound(at, days);
  const bound = read.bound === null || isOlderEntry(cut, read.bound) ? cut : read.bound;
  if (!read.ids) return { ...read, bound };
  const ids = read.ids.filter((id) => !isOlderEntry(bound, id));
  return { ...read, bound, ids: ids.length ? ids : null, count: ids.length, later: read.later + read.ids.length - ids.length };
}

/**
 * Relève les non-lus du flux. Borne inconnue (`bound` nul) : la demande en vol
 * (`asked`), sinon ce que FreshRSS a de plus récent à cet instant, redemandé une
 * fois si le relevé échoue. Tout l'ancien est couvert ; une arrivée d'entre
 * l'affichage et le geste l'est alors aussi (décision du mainteneur). Sans
 * aucune réponse, elle reste nulle et rien n'est marqué.
 */
async function readUnread(streamId: string, shown: string | null, top: string | null, asked: Promise<string | null> | null): Promise<UnreadReading> {
  const read = await getUnreadItemIds(streamId).catch(() => null);
  let bound = shown ?? await asked;
  if (bound === null && read) bound = newestEntryId(read.ids);
  if (bound === null && !read) bound = await newestItemId(streamId, 'user/-/state/com.google/read').then((id) => id ?? '0', () => null);
  // Les lignes déjà montrées en défilant en font partie.
  if (shown === null && bound !== null) bound = higherBound(bound, top);
  if (!read) return { bound, ids: null, count: null, later: 0, failed: true };
  const { ids, complete } = read;
  const within = bound === null ? ids : ids.filter((id) => !isOlderEntry(bound, id));
  return {
    bound,
    ids: complete && within.length ? within : null,
    count: complete ? within.length : null,
    later: ids.length - within.length,
    failed: false,
  };
}

/**
 * Après un « Tout lu » qui a épargné des arrivées : les compteurs de FreshRSS
 * tout de suite, sans attendre le relevé de la minute, puis le bandeau
 * « nouveaux articles ». Tout le reste de la vue est lu : ce que son compteur
 * porte encore, et que la liste ne montre pas, ce sont elles.
 */
async function tellArrivals(view: string, later: number): Promise<void> {
  const announce = (count: (feedIds: string[]) => number) => {
    const s = useFeedStore.getState();
    // Une relecture en vol va les montrer : les annoncer ferait doublon.
    if (viewIdentity(s) !== view || s.loading || s.revalidating || s.randomView) return;
    const feedIds = viewFeedIds({ feedId: s.selectedFeed?.id ?? null, filter: s.filter, searching: !!s.searchQuery }, s.subscriptions);
    if (!feedIds) return;
    const visible = s.articles.filter((a) => !a.read).length;
    useFeedStore.setState({ newInView: Math.max(0, count(feedIds) - visible) });
  };
  // D'abord ce que le relevé des non-lus a vu, au cas où les compteurs ne répondent pas.
  const known = useFeedStore.getState().newInView;
  if (later > known) announce(() => later);
  const before = useFeedStore.getState().unreadCounts;
  await useFeedStore.getState().syncCounts();
  const { unreadCounts } = useFeedStore.getState();
  if (unreadCounts !== before) announce((feedIds) => feedIds.reduce((sum, id) => sum + (unreadCounts[id] ?? 0), 0));
}

/**
 * Rendre non lus les articles relevés.
 *
 * La vue est rechargée depuis le serveur plutôt que rapiécée sur place : les
 * identifiants relevés sont la forme DÉCIMALE de `stream/items/ids`, quand les
 * lignes à l'écran portent la forme hexadécimale d'`Article.id`. Les rapprocher
 * demanderait `entryIdUsec` sur chaque ligne, pour un résultat qu'une relecture
 * donne exactement.
 */
async function restoreUnread(ids: readonly string[], toastId: number, stream: string): Promise<void> {
  const scope = offlineScope();
  // Gardé dès le clic : la page peut se fermer au premier lot.
  const rest = pendingUndo.add(scope, stream, ids, gestureTime());
  // La liste à l'écran ne les a pas encore, sa limite non plus : « Tout lu » touché
  // avant qu'elle soit relue les prenait pour des arrivées, et les laissait non lus.
  const { selectedFeed, subscriptions, listBound } = useFeedStore.getState();
  const shown = markedSources(selectedFeed, subscriptions);
  const given = markedSources(stream ? { id: stream } as Subscription : null, subscriptions);
  // Une étiquette ne dit pas ses flux : seul l'accueil la recoupe à coup sûr. Ailleurs, la
  // limite relevée à tort ferait marquer lue une arrivée jamais vue.
  const overlap = [...given].some((id) => shown.has(id)) || (!given.size && !selectedFeed) || (!stream && !shown.size);
  if (listBound !== null && (!subscriptions.length || overlap)) {
    useFeedStore.setState({ listBound: higherBound(listBound, newestEntryId(ids)) });
  }
  undoing.set(rest, { scope, resumed: false });
  const marks = [...bulkMarks].filter(([, of]) => of === scope).map(([mark]) => mark);
  // Sous le verrou s'il est libre : un onglet ouvert entre-temps ne renvoie pas la même chose.
  await underUndoLock(scope, () => finishUndo(scope, rest, toastId, marks), true);
}
/**
 * « Annuler » cliqué alors qu'un autre serveur du même compte est affiché : rien ne part
 * vers celui-ci, l'annulation attend le retour sur le sien (`resumeUndo`).
 */
async function undoElsewhere(scope: string, ids: readonly string[], toastId: number, stream: string): Promise<void> {
  const auth = useAuthStore.getState();
  const ui = useUiStore.getState();
  const server = auth.servers.find((s) => scopeOf({ ...auth, activeServerId: s.id }) === scope);
  // Déconnecté, autre compte ou serveur supprimé : plus personne à qui le rendre.
  if (!auth.backendToken || !server) return ui.dismissToast(toastId);
  pendingUndo.add(scope, stream, ids, gestureTime());
  ui.updateToast(toastId, { action: undefined }); // un second clic le garderait deux fois
  const { default: i18n } = await import('../i18n');
  ui.updateToast(toastId, { message: i18n.t('toast.undoLater', { name: server.name || server.url }) });
}
async function underUndoLock(scope: string, pass: () => Promise<void>, always: boolean): Promise<void> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (locks) await locks.request(`frirss-undo:${scope}`, { ifAvailable: true }, (lock) => (lock || always ? pass() : undefined));
  else await pass();
}

/** Des articles sortent des restes de cette portée : une passe attend de savoir lesquels. */
const covering = new Map<string, Promise<void>>();
/**
 * Un marquage de masse vient de passer : ce qu'il couvre n'est plus à rendre. Un
 * reste ne dit pas de quel flux viennent ses articles ; quand il est plus large
 * que le marquage (l'accueil, puis un de ses flux), FreshRSS le dit. Sans
 * réponse, ils redeviennent non lus : le côté sans perte. `before` : les seuls
 * « Annuler » demandés avant lui.
 */
function coverUndo(scope: string, feedId: string, streamId: string, sources: ReadonlySet<string>, covers: (id: string) => boolean, before: ReadonlySet<string>): void {
  if (!pendingUndo.list(scope).some((r) => before.has(r.key))) return;
  pendingUndo.cover(scope, [feedId, ...sources], covers, before);
  let oldest: string | null = null;
  for (const r of pendingUndo.list(scope)) if (before.has(r.key)) for (const id of r.ids) if (covers(id) && (oldest === null || isOlderEntry(id, oldest))) oldest = id;
  const stop = oldest && exclusiveOlderThanEntryId(oldest);
  if (!stop) return;
  covering.set(scope, (covering.get(scope) ?? Promise.resolve()).then(async () => {
    if (offlineScope() !== scope) return;
    pendingUndo.withdraw(scope, (await itemIdsNewerThanEntry(streamId, stop, true)).filter(covers), before);
  }).catch(() => {}));
}

/**
 * Une passe qui n'a rien rendu : la suivante, lancée par un relevé, attend 1, 2,
 * 4… minutes, une heure au plus. Des compteurs qui répondent ne disent pas que
 * l'écriture passe. Le retour du réseau et un rechargement n'attendent pas.
 */
const undoPauses = new Map<string, { misses: number; until: number }>();
const undoDue = (scope: string) => Date.now() >= (undoPauses.get(scope)?.until ?? 0);
function pauseUndo(scope: string): void {
  const misses = (undoPauses.get(scope)?.misses ?? 0) + 1;
  undoPauses.set(scope, { misses, until: Date.now() + Math.min(60, 2 ** (misses - 1)) * 60_000 - 5_000 });
}

/** Les restes qu'une passe rend en ce moment. */
const undoing = new Map<UndoRest, { scope: string; resumed: boolean }>();
/**
 * Des articles qu'un « Annuler » rend ne sont pas des arrivées : un relevé tombé
 * entre deux lots les annonçait. Sauf une reprise sous Non lus : la liste n'est
 * pas relue, et ceux qui n'y ont plus leur ligne s'annoncent (`showUnread`).
 */
function undoHidesArrivals(): boolean {
  const scope = offlineScope();
  const { filter } = useFeedStore.getState();
  return [...undoing.values()].some((u) => u.scope === scope && !(u.resumed && filter === 'unread'));
}
/** Passes sans rien rendre, le serveur répondant une erreur, avant d'abandonner. */
const UNDO_MAX_TRIES = 5;
/** Lots de suite en erreur avant de laisser le serveur souffler. */
const UNDO_MAX_MISSES = 3;

/**
 * Reprend les « Annuler » interrompus de cette portée, au démarrage, au retour
 * du réseau et quand un relevé aboutit. Un seul onglet à la fois : à deux, l'un
 * renverrait « non lu » un article que l'autre vient de voir relire.
 */
async function resumeUndo(): Promise<void> {
  const scope = offlineScope();
  if (!pendingUndo.list(scope).some((r) => !undoing.has(r))) return;
  const pass = async () => {
    for (const rest of pendingUndo.list(scope)) {
      if (offlineScope() !== scope) return;
      if (!undoing.has(rest)) await finishUndo(scope, rest, null);
    }
  };
  await underUndoLock(scope, pass, false);
}

/**
 * Rend non lus les articles d'un reste. `toastId` : le bandeau cliqué ; `null`
 * pour une reprise, qui n'en montre un qu'à son premier lot rendu. `marks` : les
 * marquages de masse demandés avant le clic, à laisser finir.
 */
async function finishUndo(scope: string, rest: UndoRest, toastId: number | null, marks: Promise<void>[] = []): Promise<void> {
  undoing.set(rest, { scope, resumed: toastId === null });
  try {
    const ids = [...rest.ids];
    const total = ids.length;
    let rendus = 0;
    let refused = false;
    let failing = 0;
    const rendered = new Set<string>();
    // Vérifié avant CHAQUE lot, pas seulement au clic : un changement de
    // serveur (ou une déconnexion) en route enverrait les lots suivants au
    // nouveau, où les mêmes numéros désignent d'autres articles. Comparé à celui du
    // clic (`scope`) : il a pu changer pendant l'attente du verrou aussi.
    const jeton = useAuthStore.getState().backendToken;
    const memeContexte = () => offlineScope() === scope && useAuthStore.getState().backendToken === jeton;
    const { default: i18n } = await import('../i18n');
    const ui = useUiStore.getState();
    let toast = toastId;
    // Le bandeau qu'on vient de cliquer DEVIENT l'avancement : c'est là que le
    // regard est resté, pas en haut de la fenêtre. L'action disparaît — il n'y a
    // plus rien à décider tant que ça tourne.
    const show = (patch: { message: string; tone?: 'error'; progress?: { done: number; total: number } }) => {
      if (toast === null) toast = ui.pushToast(patch.message);
      ui.updateToast(toast, { action: undefined, tone: undefined, progress: undefined, ...patch });
    };
    const advance = () => show({ message: i18n.t('toast.undoing', { done: rendus, total }), progress: { done: rendus, total } });
    if (toast !== null) advance();
    // Dans le compteur comme toute écriture de masse : sans quoi un marquage de
    // plage qui se règle pendant la restauration éteindrait sa barre.
    beginBulk();
    useFeedStore.setState({ bulkWork: { done: 0, total } });
    try {
      if (marks.length) await Promise.all(marks);
      for (let i = 0; i < total; i += UNDO_BATCH) {
        if (!memeContexte()) break;
        const tranche = ids.slice(i, i + UNDO_BATCH);
        let lot = tranche;
        // Après les écritures « lu » en vol de ses articles (relecture R2),
        // reprise comprise : un « lu » parti juste avant arrivait sinon après
        // le lot. Le contexte est revu après l'attente.
        const parti = await readBatchInOrder(scope, tranche, async () => {
          for (let essai = 1; ; essai++) {
            // Attendu AVANT de vérifier le serveur : c'est une lecture du réseau, et un
            // serveur changé pendant elle recevait le lot du précédent.
            await covering.get(scope);
            if (!memeContexte()) return 'stop' as const;
            // Relu à l'instant de l'envoi : un article rouvert, couvert par un
            // nouveau « Tout lu » ou rendu par un autre onglet n'est plus à rendre.
            pendingUndo.list(scope);
            const due = new Set(rest.ids);
            lot = tranche.filter((id) => due.has(id));
            if (!lot.length) return 'sent' as const;
            try {
              await markAsUnread(lot);
            } catch (err) {
              // Une seule reprise, comme les écritures d'article : un 504 vient
              // d'une base occupée, pas d'une demande invalide — elle passe souvent
              // au second essai. L'échec a pu prendre 75 s : le contexte est revu.
              if (essai === 1) continue;
              if (!memeContexte() || isBackendAuthFailure(err)) return 'stop' as const;
              if (hadNoAnswer(err)) return 'silent' as const;
              const status = (err as { response?: { status?: number } }).response?.status ?? 0;
              // Un refus de FreshRSS (401 : mot de passe d'API changé) ou trop de
              // demandes ne dit rien contre ces articles : gardés aussi.
              return isNetworkFailure(err) || status === 401 || status === 429 ? 'later' as const : 'lost' as const;
            }
            // Le « Tout lu » les avait inscrits « lus » au registre, qui repeignait
            // en lu toute liste gardée, donc tout l'écran sans réseau.
            for (const id of lot.map(greaderEntryId)) { localWrites.correct(scope, id, 'read', false); rendered.add(id); }
            await dropOutdatedReads(scope, true, rest.at, (a) => rendered.has(a.articleId)).catch(() => {});
            return 'sent' as const;
          }
        });
        if (parti === 'stop' || parti === 'silent') break;
        // Ce lot attendra, ou il est perdu ; les suivants ne le sont pas :
        // s'arrêter ici laisserait la liste à moitié rendue SANS le dire, ce qui
        // est exactement ce qui est arrivé le 2026-09-30.
        if (parti === 'later') { if (++failing === UNDO_MAX_MISSES) break; continue; }
        failing = 0;
        if (parti === 'lost') { refused = true; pendingUndo.withdraw(scope, lot); continue; }
        if (!lot.length) continue;
        rendus += lot.length;
        pendingUndo.withdraw(scope, lot);
        useFeedStore.setState({ bulkWork: { done: rendus, total } });
        advance();
      }
    } finally {
      // Pas `bulkWork: null` en dur : une autre écriture de masse peut tourner encore.
      endBulk();
    }
    if (rendus) undoPauses.delete(scope);
    else if (rest.ids.length) pauseUndo(scope);
    if (failing && !rendus) {
      pendingUndo.failed(scope, rest);
      if (rest.tries >= UNDO_MAX_TRIES) { pendingUndo.drop(scope, rest); rest.ids = []; refused = true; }
    }
    const waiting = rest.ids.length > 0;
    // Une reprise qui n'a rien pu rendre se tait : elle recommencera.
    if (toast === null && !refused) return;

    if (memeContexte() && (rendus || toastId !== null)) {
      bumpCountsEpoch();
      // Les vues sœurs ont suivi le « Tout lu » (`markStreamReadInViews`) et ne savent
      // rien de ce retour : elles se relisent plutôt que de repeindre des lignes lues.
      // Le disque reste comme il est, faute de savoir quoi rendre sans relire chaque
      // liste. La vue affichée garde sa peinture : elle est relue juste en dessous, et
      // sans elle la liste passait au squelette.
      const shownKey = viewKey(useFeedStore.getState().selectedFeed, useFeedStore.getState().filter);
      for (const key of [...memCache.keys()]) {
        if (key !== shownKey && parseViewKey(key)?.scope === scope) memCache.delete(key);
      }
      // La vue est relue DANS TOUS LES CAS, même partielle : l'ancien code
      // renonçait dès le premier échec, et l'écran restait sur un état que le
      // serveur n'avait plus.
      try {
        // Une reprise, personne ne l'a demandée : relue, la liste raccourcissait
        // sous le lecteur. Ses lignes sont corrigées en place.
        if (toastId === null) showUnread(rendered);
        // L'article ouvert n'est pas dans la liste relue : il restait « lu », et la page
        // rechargée le marquait lu de nouveau.
        // Sauf rouvert depuis qu'il a été rendu : le registre et la file le disent lu.
        else useFeedStore.setState((s) => (s.selectedArticle?.read && rendered.has(s.selectedArticle.id)
          && !localWrites.overlay(scope, applyQueued([{ ...s.selectedArticle, read: false }], scope), 0)[0].read
          ? { selectedArticle: { ...s.selectedArticle, read: false } } : {}));
        liftZeroFloors(rest.stream.startsWith('feed/') ? rest.stream : '');
        await useFeedStore.getState().syncCounts();
        if (toastId !== null) await useFeedStore.getState().loadArticles();
      } catch { /* la relecture peut échouer : les articles, eux, sont rendus */ }
    }

    // Le même bandeau porte le résultat : retirer l'avancement lui rend son
    // minuteur d'effacement.
    // Serveur quitté : le reste attend son retour, pas une réponse.
    if (waiting && memeContexte()) show({ message: i18n.t('toast.undoWaiting', { count: rendus, total }), tone: 'error' });
    else if (waiting || refused) show({ message: i18n.t('toast.undoPartial', { count: rendus, total }), tone: 'error' });
    else show({ message: i18n.t('toast.undoDone', { count: rendus }) });
  } finally {
    undoing.delete(rest);
  }
}

/** Des articles rendus non lus par une reprise : l'écran suit, sans être relu. */
function showUnread(ids: ReadonlySet<string>): void {
  const unread = (a: Article) => (a.read && ids.has(a.id) ? { ...a, read: false } : a);
  useFeedStore.setState((s) => ({ articles: s.articles.map(unread), selectedArticle: s.selectedArticle && unread(s.selectedArticle) }));
  patchSearchCorpusByEntry((id) => ids.has(id), { read: false });
  persistCurrentView(useFeedStore.getState);
  // Sous Non lus, ceux qui n'ont plus leur ligne s'annoncent comme des arrivées.
  if (useFeedStore.getState().filter !== 'unread') skipNextArrivals = true;
}

/**
 * Une page de corpus : l'article, recalé sur les gestes que cette page (partie à
 * `since`) ne connaît pas, et son texte cherchable, calculé une fois. Aucune ligne
 * n'en sort : un résultat devenu lu reste à l'écran.
 */
function toCorpusEntries(items: GReaderItem[], since: number): CorpusEntry[] {
  const scope = offlineScope();
  return localWrites.overlay(scope, applyQueued(items.map(normalizeArticle), scope), since)
    .map((article) => ({ article, haystack: articleHaystack(article) }));
}

/**
 * Balaye le périmètre page par page et filtre au passage.
 *
 * Séquentiel par nature : chaque page porte la continuation de la suivante. Les
 * résultats sont poussés à chaque tranche — une recherche qui n'a rien trouvé et
 * une recherche qui n'a pas fini se ressemblent trop pour attendre la fin.
 *
 * Seule la tranche NOUVELLE est filtrée (`matchPage`) et ses correspondances
 * s'ajoutent à celles de l'état : refiltrer tout le corpus à chaque page
 * coûtait 1 000 + 2 000 + … + 10 000 tests pour un flux de 10 000 articles.
 * Accumuler sur `searchResults` plutôt que sur une copie locale garde aussi
 * ce qu'on a fait entre deux pages (une coche, une étiquette).
 *
 * `view` est l'identité de la vue (`viewIdentity`) retenue à l'entrée. Les
 * changements de vue passent par `closeSearch`, qui avance `scanToken` ; la
 * garde de vue reste en second filet, pour tout chemin qui changerait de flux
 * ou de filtre sans passer par là — une page arrivée après coup écrirait
 * sinon les articles de l'ancien flux dans la nouvelle vue. Revérifiée après
 * CHAQUE `await`, comme dans `loadMore`.
 */
async function runScan(token: number, streamId: string, view: string): Promise<void> {
  const stale = () =>
    token !== scanToken || !searchCorpus || viewIdentity(useFeedStore.getState()) !== view;
  try {
    for (;;) {
      if (stale()) return;
      const since = localWrites.mark();
      const result = await fetchStreamPage(streamId, SCAN_PAGE, searchCorpus!.continuation);
      if (stale()) return;
      const before = searchCorpus!.entries.length;
      searchCorpus = addPage(searchCorpus!, toCorpusEntries(result.items, since), result.continuation, Date.now());
      // `addPage` ajoute en queue, doublons écartés : la tranche nouvelle est
      // exactement ce qui dépasse l'ancienne longueur.
      const found = matchPage(searchCorpus.entries.slice(before), scanTerms);
      const complete = searchCorpus.complete;
      const scanned = searchCorpus.entries.length;
      useFeedStore.setState((s) => {
        // Les nouvelles lignes n'entrent à l'écran que dans la place encore
        // libre de la tranche visible ; le reste attend « Afficher plus ».
        const room = Math.max(0, s.searchVisible - s.searchResults.length);
        return {
          searchResults: found.length ? [...s.searchResults, ...found] : s.searchResults,
          articles: room && found.length ? [...s.articles, ...found.slice(0, room)] : s.articles,
          searchScan: { running: !complete, scanned, done: complete, stopped: false, error: null },
        };
      });
      if (complete) return;
    }
  } catch (err) {
    if (token !== scanToken || viewIdentity(useFeedStore.getState()) !== view) return;
    useFeedStore.setState({
      searchScan: {
        running: false,
        scanned: searchCorpus?.entries.length ?? 0,
        done: false,
        stopped: false,
        error: scanErrorKind(err),
      },
    });
  }
}

/**
 * Au-delà, le haut du flux a trop bougé pour être recousu au corpus : mieux
 * vaut ne rien ajouter qu'ajouter des articles en laissant un trou entre eux
 * et le balayage. Le corpus est alors jeté (la recherche suivante rebalaye).
 * 20 pages de `PAGE_SIZE`, soit un millier d'arrivées.
 */
const TOP_UP_MAX_PAGES = 20;

/** Cette vue s'ouvre en aléatoire. Hors ligne, elle s'ouvre normalement : un tirage demande le réseau. */
function opensRandom(feed: Subscription | null): boolean {
  if (isOffline()) return false;
  const key = randomViewKey(useAuthStore.getState().activeServerId, feed?.id ?? '');
  return useUiStore.getState().randomViews[key] === true;
}

const viewOpensRandom = (s: Pick<FeedState, 'filter' | 'selectedFeed'>) =>
  canRandomView(s.filter) && opensRandom(s.selectedFeed);

/** Le dernier tirage lancé : lui seul a le droit d'écrire la liste. */
let randomDrawToken = 0;

/**
 * Un nouveau tirage dans la vue affichée, à la place de la liste. Rien ne le range :
 * ni `memSet`, ni `listPut`, et `persistCurrentView` s'abstient dans ce mode. Pas de
 * `warmExtracts` non plus, le tirage suivant rendrait ce travail inutile.
 */
async function drawRandomList(): Promise<ReadFailure | void> {
  const before = useFeedStore.getState();
  const { selectedFeed, filter, subscriptions } = before;
  const token = ++randomDrawToken;
  const view = viewIdentity(before);
  const since = localWrites.mark();
  const stale = () => {
    const now = useFeedStore.getState();
    const gone = token !== randomDrawToken || !now.randomView || viewIdentity(now) !== view;
    // Une recherche a pris la main : personne d'autre ne relèvera ce drapeau,
    // comme dans `loadArticles`.
    if (gone && token === randomDrawToken && now.searchQuery) useFeedStore.setState({ revalidating: false });
    return gone;
  };
  useFeedStore.setState({ articles: [], continuation: null, loading: true, revalidating: true, newInView: 0, listFailed: false, serverSlow: null, savedList: null, listReceptionOrder: false });
  watchSlowAnswer();
  const { randomCount, randomWindowAmount, randomWindowUnit } = useUiStore.getState();
  try {
    // Les abonnements désignent le flux de l'accueil. Au démarrage et après un changement
    // de serveur, ils ne sont pas encore là : sans eux, le tirage lirait les flux masqués.
    const feeds = selectedFeed || subscriptions.length ? subscriptions : await getSubscriptionList();
    if (stale()) return;
    const ids = await getStreamIdsSince(resolveSearchStreamId(selectedFeed, filter, feeds), {
      excludeRead: filter === 'unread',
      cutoffUsec: randomCutoffUsec(randomWindowAmount, randomWindowUnit, Date.now()),
      max: RANDOM_MAX_IDS,
    });
    const drawn = drawIds(ids, randomCount);
    const items = await getItemsByIds(drawn);
    await ensureQueue();
    if (stale()) return;
    const articles = reconcile(inDrawOrder(items, drawn).map(normalizeArticle), filter, since);
    useFeedStore.setState((s) => ({
      articles, continuation: null, loading: false, revalidating: false, randomDraw: s.randomDraw + 1,
      serverRefused: false, // resté vrai, il ferait recharger la vue à chaque relevé
    }));
  } catch (err) {
    if (stale()) return;
    console.error('[FriRSS] drawRandomList error:', err);
    // Sans réponse du serveur, `navigator.onLine` peut rester vrai (NAS arrêté, VPN
    // coupé) : la vue normale prend le relais, avec sa liste gardée. Le réglage reste.
    // Un 500 ou un refus est une réponse : il se dit, avec « Réessayer ».
    const status = (err as { response?: { status?: number } } | null)?.response?.status;
    if (status === undefined || [502, 503, 504].includes(status)) {
      showRandomView(false);
      return 'failed';
    }
    // Le refus se dit d'après CETTE réponse : un 500 n'est pas un mot de passe refusé.
    const refused = isFreshrssRefusal(err);
    useFeedStore.setState({ loading: false, revalidating: false, listFailed: true, serverRefused: refused });
    return readFailure(err);
  }
}

/**
 * Normalize favicon URLs — FreshRSS often returns internal Docker IPs
 * (e.g. http://10.0.0.10/f.php?h=abc) instead of the public URL.
 * We extract the path+query and prepend the user's serverUrl. Partagé par le
 * chargement des abonnements et la relecture du retour sur l'onglet (M-13).
 */
function withPublicIcons(subs: Subscription[]): Subscription[] {
  const serverUrl = useAuthStore.getState().serverUrl.replace(/\/$/, '');
  return subs.map((sub) => {
    let iconUrl = sub.iconUrl;
    if (iconUrl) {
      try {
        const parsed = new URL(iconUrl, serverUrl);
        // Rewrite to use the public server URL (keeps path + query)
        iconUrl = `${serverUrl}${parsed.pathname}${parsed.search}`;
      } catch {
        // If URL parsing fails, try simple prepend for relative paths
        if (!iconUrl.startsWith('http')) {
          iconUrl = `${serverUrl}${iconUrl.startsWith('/') ? '' : '/'}${iconUrl}`;
        }
      }
    }
    return { ...sub, iconUrl };
  });
}

/** Collect category IDs (to distinguish from user labels). */
function categoryIdsOf(subs: Subscription[]): string[] {
  const catIds: string[] = [];
  subs.forEach((sub) => {
    sub.categories?.forEach((c) => {
      if (c.id && !catIds.includes(c.id)) catIds.push(c.id);
    });
  });
  return catIds;
}

/**
 * La relecture du retour sur l'onglet relit aussi les abonnements et les
 * étiquettes, une requête chacun (M-13, second round 1.9.0). Seul le démarrage
 * et « Rafraîchir » les relisaient : une étiquette renommée sur un autre
 * appareil gardait ici son ancien nom, et la reposer recréait l'ancienne.
 * Ni compteurs (le relevé voisin s'en charge) ni indicateur de chargement :
 * rien ne doit bouger sous les yeux, sauf ce qui a changé. Hors ligne ou en
 * échec, la barre latérale garde ce qu'elle montre.
 *
 * Une mutation locale de la structure terminée pendant la requête la périme
 * (`structureGeneration`, relecture R2-4) : sa réponse, lue avant, ramenait
 * le flux désabonné ou l'ancien nom de l'étiquette. Elle n'est alors pas
 * écrite — ni abonnements ni étiquettes ; le retour suivant relira.
 */
async function rereadStructure(): Promise<void> {
  const scope = offlineScope();
  const generation = structureGeneration;
  const stale = () => structureGeneration !== generation;
  try {
    const subs = await getSubscriptionList();
    if (offlineScope() !== scope || stale()) return;
    const subscriptions = withPublicIcons(subs);
    useFeedStore.setState({ subscriptions, categoryIds: categoryIdsOf(subscriptions) });
    subsPut(storedKey('subscriptions'), subscriptions).catch(() => {});
  } catch {
    return; // les étiquettes se rangent selon les catégories : sans elles, rien
  }
  await useFeedStore.getState().loadLabels({ newCountsOnly: true, stale });
}

/**
 * Dit quelles étiquettes FreshRSS n'a plus. Liste illisible, ou vide (douteuse :
 * il y met toujours les favoris) : aucune, on n'affirme rien.
 */
async function readMissingLabels(): Promise<(labelId: string) => boolean> {
  const tags = await getTagList().catch(() => []);
  const listed = new Set(tags.map((t) => t.id));
  return (labelId) => tags.length > 0 && !listed.has(labelId);
}

/**
 * Le rejeu vient de recréer des étiquettes supprimées ou renommées ailleurs :
 * l'API ne donne que des noms, rien ne relie l'ancien au nouveau. Ne pas les
 * envoyer laissait l'article sans étiquette ; les envoyer sans un mot les
 * faisait revenir toutes seules. Un message manqué ne coûte donc rien. Dit
 * seulement si la liste relue la montre : FreshRSS a pu la ranger ailleurs.
 */
async function tellRecreatedLabels(ids: ReadonlySet<string>): Promise<void> {
  const scope = offlineScope();
  await useFeedStore.getState().loadLabels({ newCountsOnly: true });
  if (offlineScope() !== scope || labelsReadFailed) return;
  const names = useFeedStore.getState().labels.filter((l) => ids.has(l.id)).map((l) => nameOf(l.id));
  if (!names.length) return;
  const [{ default: i18n }, { useThemeStore }] = await Promise.all([import('../i18n'), import('./themeStore')]);
  // Un seul message : un par étiquette, la pile chassait les premiers. Peu
  // d'étiquettes, elles sont nommées ; sinon comptées, pour rester lisible.
  const listed = names.join(', ');
  const message = names.length === 1 ? i18n.t('toast.labelRecreated', { name: names[0] })
    : names.length <= 3 && listed.length <= 80 ? i18n.t('toast.labelsRecreated', { names: listed })
      : i18n.t('toast.labelsRecreatedCount', { count: names.length });
  useUiStore.getState().pushToast(message, {
    action: { label: i18n.t('sidebar.manageLabels'), run: () => useThemeStore.getState().openPreferences('labels') },
    stack: true,
  });
}

/**
 * FreshRSS refusait, il accepte : la vue, les flux, les compteurs et les
 * étiquettes se relisent. Des lignes gardées sont à l'écran : comme au retour
 * sur l'onglet, sans déranger la lecture. Rien pendant une actualisation, qui
 * relit tout elle-même.
 */
async function reloadRefusedView(): Promise<void> {
  const { refreshPhase, articles, silentRefresh, loadSubscriptions, loadArticles } = useFeedStore.getState();
  if (refreshPhase === 'running') return;
  if (articles.length) { await silentRefresh(); return; }
  // La liste rechargée montre les arrivées : la pastille ne les annonce pas.
  await Promise.all([loadSubscriptions({ countArrivals: false }), loadArticles()]);
}

/**
 * Entre dans un tirage ou en sort, liste comprise. Une page en vol appartient à la
 * liste qui s'en va : `loadMore` la jette sur `listGeneration`.
 */
function showRandomView(on: boolean): void {
  const { selectedFeed, filter, loadArticles } = useFeedStore.getState();
  listGeneration++;
  const c = on ? undefined : memGet(viewKey(selectedFeed, filter));
  useFeedStore.setState({
    randomView: on, articles: c?.articles || [], continuation: c?.continuation || null, listBound: c?.bound ?? null, loading: !c, savedList: null,
    listReceptionOrder: receptionFlag({ selectedFeed, searchQuery: '', randomView: on }, c),
  });
  void loadArticles();
}

/**
 * Rafraîchir pendant une recherche : la compléter par le haut.
 *
 * Seules les entrées plus récentes que la plus récente du corpus sont lues
 * (`newerEntries`) — des pages de `PAGE_SIZE` depuis le haut du flux jusqu'au
 * premier article connu, en pratique une seule requête —, jamais un
 * rebalayage complet (~10 s sur un gros flux). Celles qui correspondent
 * entrent en tête des résultats et de la liste, et la tranche visible
 * s'élargit d'autant : rien de ce qui était affiché ne disparaît.
 *
 * Ne fait rien sans corpus du périmètre courant, pendant un balayage (il lit
 * déjà le flux), hors ligne ou après une recherche faite hors ligne, ou sur
 * un corpus vide et incomplet (le balayage a échoué d'emblée : il n'y a rien
 * à compléter, « Réessayer » s'en charge).
 * Une erreur réseau est muette : la recherche reste ce qu'elle était.
 */
async function topUpSearch(): Promise<ReadFailure | void> {
  const s = useFeedStore.getState();
  if (!s.searchQuery || s.searchScan.running) return;
  if (isOffline()) return 'failed';
  if (!searchCorpus) return;
  // Une recherche faite hors ligne n'est pas adossée au corpus : elle a
  // fouillé la liste en mémoire et la barre d'état le dit. La compléter
  // depuis un corpus resté en mémoire, et réécrire `scanned` à sa taille,
  // ferait mentir cette barre. Une nouvelle recherche, en ligne, rebalaye.
  if (s.searchScan.error === 'offline') return;
  const streamId = resolveSearchStreamId(s.selectedFeed, s.filter, s.subscriptions);
  const serverId = String(useAuthStore.getState().activeServerId ?? '');
  if (searchCorpus.streamId !== streamId || searchCorpus.serverId !== serverId) return;
  if (!searchCorpus.entries.length && !searchCorpus.complete) return;

  const token = scanToken;
  const view = viewIdentity(s);
  const stale = () =>
    token !== scanToken || !searchCorpus || viewIdentity(useFeedStore.getState()) !== view;
  const fresh: CorpusEntry[] = [];
  let continuation: string | null = null;
  try {
    for (let pages = 0; ; pages++) {
      if (pages === TOP_UP_MAX_PAGES) {
        // Le corpus ne se recoud plus : le jeter, sans quoi chaque Rafraîchir
        // ou retour d'onglet refaisait ces vingt requêtes pour rien. Les
        // résultats affichés restent ; la recherche suivante rebalaye.
        dropSearchCorpus();
        return;
      }
      const since = localWrites.mark();
      const result = await fetchStreamPage(streamId, PAGE_SIZE, continuation);
      if (stale()) return;
      const { fresh: newer, reachedKnown } = newerEntries(searchCorpus!, toCorpusEntries(result.items, since));
      fresh.push(...newer);
      if (reachedKnown || !result.continuation) break;
      continuation = result.continuation;
    }
  } catch (err) {
    return readFailure(err);
  }
  if (stale() || !fresh.length) return;

  const before = searchCorpus!.entries.length;
  searchCorpus = prependEntries(searchCorpus!, fresh);
  const found = matchPage(searchCorpus.entries.slice(0, searchCorpus.entries.length - before), scanTerms);
  const scanned = searchCorpus.entries.length;
  useFeedStore.setState((st) => ({
    searchResults: found.length ? [...found, ...st.searchResults] : st.searchResults,
    articles: found.length ? [...found, ...st.articles] : st.articles,
    searchVisible: st.searchVisible + found.length,
    searchScan: { ...st.searchScan, scanned },
  }));
}

/**
 * La session FriRSS se ferme (déconnexion, ou jeton refusé — les deux
 * passent par `logoutBackend`) : le corpus balayé et les résultats affichés
 * appartenaient à ce compte. Gardés en mémoire, ils resteraient lisibles par
 * le compte suivant ouvert dans le même navigateur.
 *
 * Un abonnement plutôt qu'un appel depuis `authStore` : ce module importe
 * déjà `authStore`, l'inverse fermerait un cycle d'imports.
 */
useAuthStore.subscribe((state, prev) => {
  if (!prev.backendToken || state.backendToken) return;
  // La préchauffe des flux en cours s'arrête aussi : sans serveur ni session,
  // ses lectures suivantes partaient telles quelles vers l'origine (404).
  warmListsToken++;
  dropSearchCorpus();
  closeSearch(useFeedStore.setState);
  useFeedStore.setState({ serverSlow: null, savedList: null });
  // Le compte suivant sur ce navigateur ne voit rien de celui-ci (listes et
  // barre latérale gardées pour le hors ligne ; la file d'actions, rangée par
  // compte, reste pour son retour).
  memCache.clear();
  // Les vues de CE compte seulement, tous serveurs confondus (`7@…|`) : la
  // base est commune à tous les onglets, et un onglet resté sur un ancien
  // compte effaçait, en se déconnectant, celles du compte ouvert à côté.
  keptUnread.forget(`${accountOf(prev)}@`);
  keptTotals.forget(`${accountOf(prev)}@`);
  void clearOfflineViews(`${accountOf(prev)}@`);
  void dropUnscopedActions();
});

/**
 * Les actions mises en file avant 1.8.0 ne portent pas de compte : le
 * premier rejeu sous une session les adopte (`adoptUnscopedActions`). Celles
 * qu'aucune portée n'a encore prises (hors ligne de bout en bout) partent à
 * la déconnexion : le compte suivant n'a aucune raison de les recevoir.
 */
async function dropUnscopedActions(): Promise<void> {
  await loadQueue();
  if (!actionQueue.some((a) => !a.scope)) return;
  actionQueue = actionQueue.filter((a) => a.scope);
  await saveQueue();
  useFeedStore.setState(pendingPatch());
}

/**
 * La portée change (connexion, retour SSO, changement de serveur) : le
 * compteur du bandeau suit, et les actions qui attendaient CETTE portée
 * partent. Sans ce relais, elles n'étaient rejouées qu'au prochain
 * rechargement ou retour du réseau — et écrasaient entre-temps les gestes
 * faits en ligne sur les mêmes articles. Un rejeu en cours pour l'ancienne
 * portée s'arrête de lui-même (`memeContexte`) : on l'attend, puis on relance.
 */
useAuthStore.subscribe((state, prev) => {
  const scope = scopeOf(state);
  if (scope === scopeOf(prev)) return;
  scopeGeneration++;
  // Le refus de FreshRSS appartenait à l'autre portée : le rejeu de celle-ci
  // le reposera s'il a lieu ici aussi.
  useFeedStore.setState({ replayRefusedByServer: false, randomView: false });
  if (queueLoaded) useFeedStore.setState(pendingPatch(scope));
  if (!state.backendToken || !state.activeServerId) return;
  void (replayInFlight ?? Promise.resolve())
    .catch(() => {})
    .then(() => useFeedStore.getState().replayQueue())
    .catch(() => {});
});

/**
 * La date de publication, en millisecondes. Une date absente, illisible ou que
 * `Date` ne sait pas porter (un flux daté de l'an 275 761, une époque en
 * microsecondes : FreshRSS les garde telles quelles) vaut l'heure de réception,
 * lue dans l'identifiant, comme la clé du tri par publication (`sortKeySec`).
 * Une telle date faisait planter toute l'application au rendu de la liste.
 * Sans réception lisible, l'instant présent, comme avant.
 */
function publishedMs(item: GReaderItem): number {
  const ms = Number(item.published) * 1000;
  if (item.published && isValidTime(ms)) return ms;
  const arrival = arrivalSec(item.id);
  return arrival !== null && isValidTime(arrival * 1000) ? arrival * 1000 : Date.now();
}

/**
 * Un article greader vers l'article de l'app. Titres et nom du flux : rendus
 * en ASCII (`fromFreshrssTitle`). Un article sans titre garde `title: ''` : le
 * libellé traduit se pose au rendu (`src/lib/articleTitle.ts`). Calculé ici, il
 * restait figé dans le cache mémoire et la liste hors ligne après un changement
 * de langue, et la recherche l'indexait.
 */
export function normalizeArticle(item: GReaderItem): Article {
  return {
    id: item.id,
    title: fromFreshrssTitle(item.title),
    summary: previewText(item.summary?.content),
    content: item.content?.content || item.summary?.content || '',
    author: item.author || '',
    url: item.canonical?.[0]?.href || item.alternate?.[0]?.href || '',
    source: fromFreshrssName(item.origin?.title),
    sourceId: item.origin?.streamId || '',
    published: publishedMs(item),
    read: item.categories?.some((c) =>
      c.endsWith('/state/com.google/read')
    ) ?? false,
    starred: item.categories?.some((c) =>
      c.endsWith('/state/com.google/starred')
    ) ?? false,
    labels: item.categories
      ?.filter((c) => c.includes('/label/')) || [],
    tags: item.categories
      ?.filter(
        (c) =>
          !c.includes('/state/') && !c.includes('/label/')
      ) || [],
  };
}

function updateCount(counts: Record<string, number>, article: Pick<Article, 'sourceId' | 'labels'>, delta: number): Record<string, number> {
  const feedId = article.sourceId;
  if (!feedId) return counts;
  const next = { ...counts };
  next[feedId] = Math.max(0, (next[feedId] || 0) + delta);
  const totalKey = Object.keys(next).find((k) => k.includes('/reading-list'));
  if (totalKey) next[totalKey] = Math.max(0, (next[totalKey] || 0) + delta);
  // Les étiquettes de l'article (issue #29) : la clé existe dès que le
  // serveur ou le relevé l'a donnée ; sinon elle est créée, comme un flux.
  for (const l of article.labels ?? []) next[l] = Math.max(0, (next[l] || 0) + delta);
  return next;
}

// La vue « Toutes les étiquettes » (discussion #7) réunit les étiquettes que
// montre la section Étiquettes : sans les catégories de Favoris et d'« À lire
// plus tard », qui ont leur propre place.
provideActiveServer(() => String(useAuthStore.getState().activeServerId ?? ''));
provideAllLabelsSources(() =>
  useFeedStore.getState().labels.filter((l) => !isSavedCategory(l.id)).map((l) => l.id),
);
