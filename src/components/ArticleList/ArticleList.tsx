import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode, type Ref, type MouseEvent as ReactMouseEvent, type DragEvent as ReactDragEvent } from 'react';
import { flushSync } from 'react-dom';
import { enterOpensRow } from '../../lib/rowEnter';
import { focusSidebar } from '../../lib/focusSidebar';
import { useTranslation } from 'react-i18next';
import { useFeedStore, READ_LATER_LABEL, isCategoryStreamId, noteListAtTop, viewSortsByPublication } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { useServerBarShown } from '../../hooks/useServerBarShown';
import { groupByDate, dateLocale } from '../../utils/dates';
import { markAllReadAction, canMarkAllRead, UNDO_CAP, type MarkAllDays } from '../../lib/markAllRead';
import MarkAllScope from './MarkAllScope';
import { showEndOfListMarkAll } from '../../lib/endOfList';
import { canRandomView } from '../../lib/randomDraw';
import { markSmallThumb } from '../../lib/smallThumb';
import { ALL_LABELS_STREAM } from '../../lib/allLabelsStream';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { useSearchBarBack } from '../../hooks/useAndroidBack';
import { useOpeningClick } from '../../hooks/useOpeningClick';
import { useToolbarFold } from '../../hooks/useToolbarFold';
import { useToolbarShown } from '../../hooks/useToolbarShown';
import { separatorsBefore } from '../../lib/toolbarItems';
import { useToolbarCommands, type ToolbarOffer } from '../../lib/toolbarCommands';
import { feedOverride } from '../../lib/feedOverride';
import { effectiveLayout } from '../../lib/effectiveLayout';
import { effectiveOrder, effectiveListOrder, entryDirection } from '../../lib/effectiveOrder';
import { viewUnreadCount } from '../../lib/mainStream';
import { nextUnreadView, orderSidebarCategories } from '../../lib/sidebarOrder';
import { shouldLoadMore, listBodyState, canLoadMore, searchAwareHasContinuation } from '../../lib/listPagination';
import { listOverflows, publishListCanScroll, resetListCanScroll } from '../../lib/listOverflow';
import { ROW_SLICE, mountedRows, nextRowLimit } from '../../lib/listWindow';
import { revealScrollTop, listAnchor, anchoredScrollTop, listViewKey, firstVisibleIndex, type ListAnchor } from '../../lib/listScroll';
import { extractImageFromContent } from '../../lib/articleThumbnail';
import { listThumbStyle } from '../../lib/listThumbnail';
import { openArticleAtSource } from '../../lib/openArticleAtSource';
import { safeHref } from '../../lib/safeHref';
import { isOffline } from '../../lib/network';
import { markReadOnBackgroundOpen } from '../../lib/titleLink';
import type { RowActionSettings } from '../../lib/rowActions';
import { timeAgo } from '../../lib/timeAgo';
import { exactTimesTip } from '../../lib/exactTimes';
import ViewModeSwitcher from './ViewModeSwitcher';
import SwipeableArticleRow from './SwipeableArticleRow';
import { swipeSide } from './swipeSide';
import { ArticleRowActions } from './ArticleActions';
import TitleLink from './TitleLink';
import ArticleCard from './ArticleCard';
import { ListSkeleton } from './ListSkeleton';
import FeedFavicon from '../FeedFavicon';
import BottomSheet from '../BottomSheet';
import ArticleContextMenu from './ArticleContextMenu';
import LabelPicker from '../LabelPicker';
import { OrderButton, OrderRows } from './OrderMenu';
import { useOrderChoices } from '../../hooks/useOrderChoices';
import { tipWhenCut } from './cutTip';
import NewArticlesBanner from './NewArticlesBanner';
import { newArticlesOffsetStyle, newArticlesPlacement } from '../../lib/newArticles';
import SearchScanBar from './SearchScanBar';
import SearchBar from './SearchBar';
import SaveSearchButton from './SaveSearchButton';
import ConfirmDialog from '../ConfirmDialog';
import Highlighted from './Highlighted';
import { resultSummary, NARROW_SUMMARY } from '../../lib/searchHighlight';
import { articleTitle, listTitle, spokenTitle } from '../../lib/articleTitle';
import { parseQuery } from '../../lib/searchMatch';
import { useArticleMenuGestures } from '../../hooks/useArticleMenuGestures';
import { RowPressContext, createRowPressRegistry } from '../../hooks/rowPress';
import { copyLink } from '../../lib/copyLink';
import { shareArticle } from '../../lib/shareArticle';
import { chooseListOrder, chooseSort } from '../../lib/chooseOrder';
import type { ArticleOrder, ArticleSort } from '../../lib/effectiveOrder';
import { useAuthStore } from '../../stores/authStore';
import { loadSearchHistory, rememberSearch, forgetSearch, focusAfterForget } from '../../lib/searchHistory';
import { leftThroughTop, shouldMark, markReadScope, seenAt, scrolledPast, seenAfterMove, MARK_READ_DELAY_MS, type SeenAt } from '../../lib/markReadOnScroll';
import { canMorph, withMorph } from '../../lib/viewTransition';
import { noFocusOnPointer } from '../../lib/pointerFocus';
import { prefersReducedMotion } from '../../lib/reducedMotion';
import { staggerIndexes, rememberStagger, entranceShift } from '../../lib/rowStagger';
import { groupByDateReusing, type DateGrouping } from '../../lib/dateGroupsReuse';
import type { Article, Filter } from '../../types';
import { gridCardStyle, gridClassName } from '../../lib/gridCards';

// Per-view scroll position, kept across remounts (e.g. returning from an
// article in 2-panel desktop, or any re-mount of the list).
const listScrollMem = new Map<string, number>();
// Lignes montées par vue, pour la même raison : une position de défilement ne se
// restaure que dans une liste qui a la même hauteur.
const listLimitMem = new Map<string, number>();
// L'article en haut de chaque vue, avec son décalage. Revenir à l'autre ordre
// ou tri relit la liste : en Non lus, la liste relue n'a plus les lignes lues
// du haut, et la position en pixels cachait au-dessus les non-lus qu'on avait
// sous les yeux (campagne 1.11.5-r2, anomalie 8).
const listAnchorMem = new Map<string, ListAnchor>();
// À qui est la liste affichée : son serveur, sa vue, sa recherche. Gardé hors du
// composant : la liste se remonte quand on tourne l'appareil, et elle prenait
// les résultats d'une recherche qui se ferme pour la liste de la vue.
// `closing` : la recherche s'est fermée en laissant ses résultats à l'écran.
interface ListOwner { list: Article[]; server: string; view: string; search: string; closing?: boolean }
let listOwner: ListOwner | null = null;
/**
 * Relève à qui est `list`, qui vient de changer (ou d'être remontée : la même
 * liste garde son propriétaire). Fermer une recherche laisse ses résultats à
 * l'écran jusqu'à la relecture : ceux dont une ligne change entre-temps (lue,
 * cochée) restent des résultats. Rouvrir le flux depuis la barre latérale, lui,
 * remplace les résultats d'un coup : c'est la liste de la vue.
 */
const noteListOwner = (list: Article[]): void => {
  const before = listOwner;
  const { selectedFeed, filter, searchQuery, loading, revalidating } = useFeedStore.getState();
  if (before?.list === list) {
    before.closing = !!before.search && !searchQuery;
    return;
  }
  const now: ListOwner = {
    list, server: String(useAuthStore.getState().activeServerId ?? ''), view: `${selectedFeed?.id ?? ''}:${filter}`, search: searchQuery,
  };
  if (before?.closing && !searchQuery && (loading || revalidating) && list.length > 0
    && before.server === now.server && before.view === now.view) {
    const results = new Set(before.list.map((a) => a.id));
    if (list.every((a) => results.has(a.id))) { listOwner = { ...before, list }; return; }
  }
  listOwner = now;
};
/** Sélecteur d'une ligne (ou carte) de la liste par l'id de son article. */
const rowSelector = (id: string) =>
  `[data-article-id="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id}"]`;
/** La bande de date colle en haut et recouvre les lignes : sa hauteur, 0 sans bande. */
const bandHeight = (el: HTMLElement) => el.querySelector<HTMLElement>('.date-separator')?.offsetHeight ?? 0;
/** La place d'une ligne une fois posée : sans sa translation d'entrée (`entranceShift`). */
const settledBox = (row: Element) => {
  const box = row.getBoundingClientRect();
  const shift = entranceShift(row);
  return shift ? { top: box.top - shift, bottom: box.bottom - shift, height: box.height } : box;
};

/**
 * Amène la ligne de l'article dans la liste, au plus juste (rien si elle est
 * déjà visible). Le défilement est posé sur la liste seule : `scrollIntoView`
 * ferait défiler aussi la pile mobile ou la page (L-15). La ligne est mesurée
 * posée, sans sa translation d'entrée (`settledBox`, relecture N7 m2). Rend la
 * ligne et si la liste a bougé ; `null` sans la ligne.
 */
const revealRow = (el: HTMLElement, id: string): { row: HTMLElement; moved: boolean } | null => {
  const row = el.querySelector<HTMLElement>(rowSelector(id));
  if (!row) return null;
  const view = el.getBoundingClientRect();
  const box = settledBox(row);
  const next = revealScrollTop({
    scrollTop: el.scrollTop,
    viewTop: view.top,
    viewBottom: view.top + el.clientHeight,
    rowTop: box.top,
    rowBottom: box.bottom,
    topInset: bandHeight(el),
  });
  if (next === null) return { row, moved: false };
  el.scrollTop = next;
  return { row, moved: true };
};

interface PullState {
  startY?: number;
  atTop?: boolean;
  pulling?: boolean;
  dist?: number;
}

/**
 * Séparateur de jour (« Aujourd'hui  12 »), collé en haut de la liste en
 * défilant — en liste comme en grille. Ces bandeaux sont les seuls repères de
 * progression d'un scroll infini. Ils étaient à 10 px dans le gris le plus
 * clair de la palette : plus décoratifs qu'utiles. Le compte du jour en fait
 * un vrai repère. `.date-separator` (`index.css`) porte son `top` : il descend
 * sous le bandeau « nouveaux articles » tant que celui-ci s'affiche, au lieu
 * d'être recouvert (z-index 10 sous 15).
 */
export function DateSeparator({ label, count }: { label: string | null; count: number }) {
  return (
    <div
      className="date-separator edge-px-4 py-1.5 text-[11px] font-semibold uppercase tracking-widest sticky z-10 flex items-center gap-2"
      style={{
        color: 'var(--list-summary)',
        background: 'var(--panel-header-bg)',
        borderBottom: '1px solid var(--panel-border)',
      }}
    >
      <span className="truncate">{label}</span>
      <span
        className="tabular-nums font-normal"
        style={{ color: 'var(--list-time)' }}
      >
        {count}
      </span>
    </div>
  );
}

/** `cramped` : trois colonnes choisies, deux affichées faute de place (`useArticleCramped`). */
export default function ArticleList({ cramped = false }: { cramped?: boolean }) {
  const { t } = useTranslation();
  const online = useOnlineStatus();
  const {
    articles,
    loading,
    loadingMore,
    revalidating,
    selectedArticle,
    selectedFeed,
    randomView,
    randomDraw,
    listReceptionOrder,
    filter,
    searchQuery,
    searchResults,
    searchVisible,
    searchScan,
    stopSearch,
    retrySearch,
    selectArticle,
    toggleStar,
    toggleRead,
    loadMore,
    continuation,
    search,
    clearSearch,
    markAllAsRead,
    markReadRelative,
    toggleReadLater,
    silentRefresh,
  } = useFeedStore();
  const viewMode = useUiStore((s) => s.viewMode);
  const panelLayout = useUiStore((s) => s.panelLayout);
  const sidebarVisible = useUiStore((s) => s.sidebarVisible);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const showSourceInFeed = useUiStore((s) => s.showSourceInFeed);
  const showListFavicons = useUiStore((s) => s.showListFavicons);
  const rowActions = useUiStore((s) => s.rowActions);
  const toggleShowListFavicons = useUiStore((s) => s.toggleShowListFavicons);
  const subscriptions = useFeedStore((s) => s.subscriptions);
  const unreadCounts = useFeedStore((s) => s.unreadCounts);
  const pushToast = useUiStore((s) => s.pushToast);
  const showNewArticlesPill = useUiStore((s) => s.showNewArticlesPill);
  const newInView = useFeedStore((s) => s.newInView);
  const markAllCount = useFeedStore((s) => s.markAllCount);
  const markAllOlder = useFeedStore((s) => s.markAllOlder);
  const markAllUnsure = useFeedStore((s) => s.markAllUnsure);
  const listFailed = useFeedStore((s) => s.listFailed);
  const serverRefused = useFeedStore((s) => s.serverRefused);
  const serverSlow = useFeedStore((s) => s.serverSlow);
  const savedList = useFeedStore((s) => s.savedList);
  const loadNewArticles = useFeedStore((s) => s.loadNewArticles);
  const dismissNewArticles = useFeedStore((s) => s.dismissNewArticles);
  const appendNewArticles = useFeedStore((s) => s.appendNewArticles);
  // Une recherche est en cours : le bandeau de la vue qu'elle recouvre ne doit
  // pas rester visible au-dessus des résultats (Fix 1, revue finale) —
  // `search()` a déjà remis `newInView` à zéro, mais rien ne la remet tant
  // qu'on reste DANS la recherche.
  const newArticlesBannerCount = searchQuery ? 0 : newInView;
  // La liste à jour attend derrière la liste gardée (`savedList`) : le même
  // bandeau le dit, même quand la pastille est désactivée. Sans lui, des non-lus
  // manqueraient sans un mot. Fermé, le pied de la liste garde le bouton.
  const [savedNoticeClosed, setSavedNoticeClosed] = useState(false);
  useEffect(() => { if (savedList !== 'answered') setSavedNoticeClosed(false); }, [savedList]);
  const savedNotice = savedList === 'answered' && !savedNoticeClosed;
  const newArticlesBannerShown = savedNotice || (showNewArticlesPill && newArticlesBannerCount > 0);
  const markReadOnScroll = useUiStore((s) => s.markReadOnScroll);
  const showSourceInAll = useUiStore((s) => s.showSourceInAll);
  const toggleShowSourceInFeed = useUiStore((s) => s.toggleShowSourceInFeed);
  const toggleShowSourceInAll = useUiStore((s) => s.toggleShowSourceInAll);
  const feedSettings = useUiStore((s) => s.feedSettings);
  const articleOrder = useUiStore((s) => s.articleOrder);
  const articleSort = useUiStore((s) => s.articleSort);
  const showDateSeparators = useUiStore((s) => s.showDateSeparators);
  const toggleDateSeparators = useUiStore((s) => s.toggleDateSeparators);
  const gridDateSeparators = useUiStore((s) => s.gridDateSeparators);
  const gridCardWidth = useUiStore((s) => s.gridCardWidth);
  const gridImageRatio = useUiStore((s) => s.gridImageRatio);
  const gridCardFill = useUiStore((s) => s.gridCardFill);
  const gridStyle = useMemo(
    () => gridCardStyle(gridCardWidth, gridImageRatio) as CSSProperties,
    [gridCardWidth, gridImageRatio],
  );
  const listThumbWidth = useUiStore((s) => s.listThumbWidth);
  const toggleGridDateSeparators = useUiStore((s) => s.toggleGridDateSeparators);
  const confirmMarkAllRead = useUiStore((s) => s.confirmMarkAllRead);
  const topbarVisible = useServerBarShown();
  const toggleTopbar = useUiStore((s) => s.toggleTopbar);
  const breakpoint = useBreakpoint();
  const isDesktop = breakpoint === 'desktop';
  const isMobile = breakpoint === 'mobile';
  // A feed can override the global layout (set from its sidebar context menu).
  const activeServerId = useAuthStore((s) => s.activeServerId);
  const layout = cramped ? '2' : effectiveLayout(panelLayout, feedSettings, selectedFeed?.id, activeServerId);
  // « Au-dessus / en dessous » sont des positions ; le marquage de plage
  // raisonne en entrées plus récentes / plus anciennes. L'ordre de la vue
  // fait la traduction — sans elle, la liste inversée marquerait l'autre moitié.
  // Triée par publication, la liste a les plus récents en haut (`newest`) : la
  // position passe telle quelle, et le store la lit sur l'écran (`publishedRange`).
  const order = effectiveOrder(articleOrder, feedSettings, selectedFeed?.id, activeServerId);
  const feedLayoutOverride = !!(selectedFeed && feedOverride(feedSettings, activeServerId, selectedFeed.id).layout);
  // Grid is a full-width layout: like 2-panel, the list body spans the whole
  // width and the reading pane replaces it on selection.
  const gridLayout = layout === 'grid';
  const is2Panel = layout === '2' || gridLayout || !isDesktop;
  // La liste cède-t-elle la place au volet ? (2 panneaux et grille, desktop)
  const panelLayoutReplacesList = layout === '2' || gridLayout;
  // Date grouping: the grid has its own (off-by-default) toggle; the list views
  // use the shared one.
  const dateSepActive = gridLayout ? gridDateSeparators : showDateSeparators;
  const toggleDateSep = gridLayout ? toggleGridDateSeparators : toggleDateSeparators;

  // Determine if source name should be shown. A category view aggregates many
  // feeds, so it behaves like the multi-source "all feeds" view, not a single
  // feed (where the source would be redundant).
  const isInFeed = !!selectedFeed && !isCategoryStreamId(selectedFeed.id);
  const showSource = isInFeed ? showSourceInFeed : showSourceInAll;

  // Les mots de la recherche en cours, pour que chaque ligne puisse montrer
  // POURQUOI elle est un résultat. Découpés ici, une fois par requête, plutôt
  // que dans chaque ligne : la liste monte à plusieurs centaines d'entrées.
  const searchTerms = useMemo(
    () => (searchQuery ? parseQuery(searchQuery) : undefined),
    [searchQuery],
  );

  const renderCard = (article: Article) => (
    <ListArticleCard
      key={article.id}
      article={article}
      showSource={showSource}
      rowActions={rowActions}
      searchTerms={searchTerms}
      active={selectedArticle?.id === article.id}
      age={ageOf(article)}
      handlers={rowHandlers}
    />
  );

  // Icône par flux, pour la ligne d'article. La source y était un mot en
  // majuscules de 10 px : dans une vue Tous les flux, repérer un flux
  // demandait de lire au lieu de reconnaître. Une carte plutôt qu'un
  // `find()` par ligne — la liste va jusqu'à plusieurs centaines d'entrées.
  const iconByFeedId = useMemo(() => {
    const map = new Map<string, string | undefined>();
    for (const sub of subscriptions) map.set(sub.id, sub.iconUrl);
    return map;
  }, [subscriptions]);

  // Non-lus de la vue courante, affichés à côté du titre. En scroll infini,
  // rien ne disait s'il restait dix articles ou deux cents. Seulement pour un
  // flux et pour la vue « tous les flux » : les sélections transversales
  // (favoris, à lire plus tard, étiquettes) ne sont pas des flux qu'on vide,
  // et un compte y voudrait dire autre chose.
  // Sur l'accueil, seuls les flux du flux principal comptent (visibilité
  // FreshRSS) : le même total que le badge de la barre latérale.
  const headerUnread = useMemo(
    () => viewUnreadCount({ selectedFeed, filter }, unreadCounts, subscriptions),
    [filter, selectedFeed, subscriptions, unreadCounts],
  );

  const listRef = useRef<HTMLDivElement>(null);

  // ── Ouverture d'un article, avec morphing du titre ────────────────
  // Le titre de la ligne et celui du volet portent le même
  // `view-transition-name` le temps de la transition : le navigateur anime le
  // passage de l'un à l'autre.
  //
  // Seulement là où la liste est REMPLACÉE par le volet — 2 panneaux et grille
  // sur desktop. En 3 panneaux les deux titres coexistent et se disputeraient
  // le nom ; sur mobile, `MobileStack` garde la liste montée derrière ET anime
  // déjà la navigation. Sans support navigateur, il ne se passe rien.
  const openArticle = useCallback((article: Article) => {
    const enabled = canMorph({
      listIsReplaced: isDesktop && (panelLayoutReplacesList),
      reducedMotion: prefersReducedMotion(),
    });
    let titleEl: HTMLElement | null = null;
    if (enabled && listRef.current) {
      const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(article.id) : article.id;
      titleEl = listRef.current.querySelector<HTMLElement>(`[data-article-id="${escaped}"] .article-title`);
      if (titleEl) titleEl.style.viewTransitionName = 'frirss-article-title';
    }
    // `flushSync` : le navigateur doit voir le nouveau DOM dans le même tour,
    // sinon il photographie deux fois l'ancien état.
    withMorph(() => flushSync(() => selectArticle(article)), enabled);
    // La ligne est démontée avec la liste dans ce mode ; le nettoyage ne sert
    // que si le rendu la garde pour une raison quelconque.
    if (titleEl) titleEl.style.viewTransitionName = '';
  }, [isDesktop, panelLayoutReplacesList, selectArticle]);

  // La sélection déclenchée par « ouvrir à la source » (`openArticleAtSource`,
  // `src/lib/openArticleAtSource.ts`) passe par `openArticle` plutôt que par
  // `selectArticle` directement, pour la même raison qu'un clic sur la ligne :
  // sans le morph, le passage liste → volet en 2 panneaux et en grille se
  // ferait d'un coup, alors que toute autre sélection l'anime.
  const selectArticleAtSource = useCallback((article: Article | null) => {
    if (article) openArticle(article);
  }, [openArticle]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchValue, setSearchValue] = useState('');
  // Recherches récentes du serveur actif. Rechargées à chaque ouverture du
  // champ plutôt que gardées en état : elles changent à la soumission.
  const [history, setHistory] = useState<string[]>([]);
  // La question posée, s'il y en a une : le vidage complet de la vue, ou un
  // marquage de plage venu du menu d'article. Les deux passent par la MÊME
  // boîte (demande du propriétaire, 2026-09-30) — le menu ne confirme plus
  // sur place, où un double-clic validait tout seul.
  const [ask, setAsk] = useState<
    | { kind: 'all'; days: MarkAllDays }
    | { kind: 'above' | 'below'; article: Article }
    | null
  >(null);
  const [optionsOpen, setOptionsOpen] = useState(false); // mobile view-options sheet
  // Menu contextuel d'un article (clic droit, touche Menu, appui long) — voir
  // `ArticleContextMenu`. On garde l'id et la vue, pas l'objet : le menu relit
  // l'article courant, et disparaît si l'article quitte la liste ou si la vue
  // change.
  const [articleMenu, setArticleMenu] = useState<{ articleId: string; view: string; x: number; y: number } | null>(null);
  const closeArticleMenu = useCallback(() => setArticleMenu(null), []);
  const currentView = `${selectedFeed?.id ?? ''}:${filter}`;
  const menuArticle = articleMenu && articleMenu.view === currentView
    ? articles.find((a) => a.id === articleMenu.articleId) ?? null
    : null;
  // Le menu ne doit pas juste rester masqué : s'il perd son article (marqué lu
  // et retiré de « Non lus », par exemple) ou sa vue, il se ferme pour de bon.
  useEffect(() => {
    if (articleMenu && !menuArticle) setArticleMenu(null);
  }, [articleMenu, menuArticle]);
  // La liste d'étiquettes ouverte par ce menu, au même endroit. Comme lui :
  // l'article courant, pour que les cases suivent, et elle se ferme s'il part.
  const [labelPick, setLabelPick] = useState<typeof articleMenu>(null);
  const closeLabelPick = useCallback(() => setLabelPick(null), []);
  const pickArticle = labelPick && labelPick.view === currentView
    ? articles.find((a) => a.id === labelPick.articleId) ?? null
    : null;
  useEffect(() => {
    if (labelPick && !pickArticle) setLabelPick(null);
  }, [labelPick, pickArticle]);
  // Elle s'ouvre là où était le menu : sans cette garde, le second clic d'un
  // double-clic sur « Étiquettes… » cochait celle qui arrivait dessous.
  const labelEcho = useOpeningClick(!!pickArticle);
  // Les gestes des lignes et des cartes (MIN-5, campagne 1.11.5-r3). Les
  // lignes sont mémoïsées : un marquage ne doit rendre que la sienne, et non
  // le millier monté. Leurs rappels sont donc les MÊMES d'un rendu à l'autre,
  // et lisent au moment de l'appel ce qu'ils capturaient au rendu : la vue du
  // menu, la disposition du morphing. L'article, lui, vient de la ligne, qui
  // se rend dès qu'il change (`ListArticleRow`).
  const rowLatest = useRef<RowHandlers | null>(null);
  useLayoutEffect(() => {
    rowLatest.current = {
      // Un flux réglé sur « Ouvrir directement le site ». Hors ligne ou sans
      // adresse, la page ne s'ouvrirait pas : l'article s'ouvre ici.
      open: (article) => {
        const { openSite } = feedOverride(feedSettings, activeServerId, article.sourceId);
        if (openSite && safeHref(article.url) && !isOffline()) openArticleAtSource(article, selectArticleAtSource);
        else openArticle(article);
      },
      toggleStar: (article) => { void toggleStar(article); },
      toggleRead: (article) => { void toggleRead(article); },
      toggleReadLater: (article) => { void toggleReadLater(article); },
      // Sélection explicite, pas un clic qu'on laisse remonter jusqu'à la
      // ligne : la carte arrête déjà la propagation sur son conteneur
      // d'actions, laisser le clic remonter ne sélectionnerait donc rien là et
      // sélectionnerait ailleurs.
      openSource: (article) => openArticleAtSource(article, selectArticleAtSource),
      openMenu: (article, point) => setArticleMenu({ articleId: article.id, view: currentView, ...point }),
      // Titre ouvert en arrière-plan : marqué lu, PAS sélectionné — le volet
      // garde l'article en cours (`titleLink.ts`).
      openedInBackground: (article) => markReadOnBackgroundOpen(article, toggleRead),
    };
  });
  const rowHandlers = useMemo<RowHandlers>(() => ({
    open: (article) => rowLatest.current?.open(article),
    toggleStar: (article) => rowLatest.current?.toggleStar(article),
    toggleRead: (article) => rowLatest.current?.toggleRead(article),
    toggleReadLater: (article) => rowLatest.current?.toggleReadLater(article),
    openSource: (article) => rowLatest.current?.openSource(article),
    openMenu: (article, point) => rowLatest.current?.openMenu(article, point),
    openedInBackground: (article) => rowLatest.current?.openedInBackground(article),
  }), []);
  // L'heure relative des lignes (« il y a 5 min ») se rafraîchissait au
  // passage, à chaque rendu de la liste. Mémoïsées, les lignes reçoivent leur
  // âge en minutes : elles se rendent quand il change, donc dès que leur
  // libellé peut changer (les seuils de `timeAgo` sont des minutes d'âge).
  const now = Date.now();
  const ageOf = (article: Article) => Math.floor((now - article.published) / 60_000);
  const copyArticleLink = useCallback(async (url: string) => {
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard ?? null : null;
    if (await copyLink(url, clipboard) === 'copied') pushToast(t('toast.linkCopied'));
    else pushToast(t('toast.copyFailed'), { tone: 'error' });
  }, [pushToast, t]);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Pull-to-refresh (touch)
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const pullRef = useRef<PullState>({});
  const refreshingRef = useRef(false);
  const PULL_TRIGGER = 56;

  // Scroll memory — key the saved position by the current view
  // Un tirage est une autre liste : sa position ne vaut pour aucune autre. Le
  // même flux dans l'autre ordre, ou trié par publication, aussi (C6).
  const scrollKey = listViewKey({
    serverId: activeServerId,
    feedId: selectedFeed?.id || '',
    filter,
    searchQuery: searchQuery || '',
    randomDraw: randomView ? randomDraw : null,
    order: effectiveListOrder(order, articleSort),
  });
  const scrollKeyRef = useRef(scrollKey);
  scrollKeyRef.current = scrollKey;
  // `scrollKey` ne remonte rien : le navigateur gardait la position, et le tirage
  // s'affichait par sa fin. En sortant, la position de la liste normale revient :
  // sa mémoire n'est relue qu'au montage.
  const wasRandomRef = useRef(randomView);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && randomView) el.scrollTop = 0;
    else if (el && wasRandomRef.current) el.scrollTop = listScrollMem.get(scrollKeyRef.current) ?? 0;
    wasRandomRef.current = randomView;
  }, [randomView, randomDraw]);
  // La vue dont la position a été restaurée. Tant qu'elle n'est pas la vue
  // affichée, le défilement n'écrit rien dans `listScrollMem` : la position
  // héritée de la vue précédente se serait rangée sous la nouvelle.
  const restoredKeyRef = useRef<string | null>(null);
  // Position rendue en attente de sa liste : l'article qui était en haut, la
  // liste affichée au moment de la rendre, et le `scrollTop` posé (un autre
  // veut dire que le lecteur a défilé depuis).
  // `ifHidden` : la ligne d'un article ouvert par son adresse, déjà visible,
  // n'est tenue que si la liste à jour la ferait sortir de la vue ; sinon (ou si
  // elle y manque) l'article du haut d'avant, s'il y en avait un, reprend la main.
  const pendingAnchorRef = useRef<{ key: string; anchor: ListAnchor; list: Article[]; top: number; pixels: number; ifHidden?: { fallback: ListAnchor | null } } | null>(null);
  // L'article ouvert avant l'arrivée de sa liste (lien d'article au démarrage :
  // l'article seul arrive souvent avant la page) n'avait pas de ligne à
  // montrer. Il l'est une fois, quand sa vue se restaure (N7).
  const revealOnArrivalRef = useRef<{ id: string; key: string } | null>(null);
  // Clic sur « ↑ N nouveaux articles » : la vue et la liste du clic, pour finir
  // la remontée à l'arrivée de la liste relue (plus bas, près du bandeau).
  const toTopOnArrivalRef = useRef<{ key: string; list: Article[] } | null>(null);
  // Une ligne amenée pendant une relecture : la liste à jour qui remplace la
  // copie du serveur, avec des nouveautés en haut, la garde à sa place. Seul
  // Chromium et Firefox le faisaient (ancrage du défilement) ; WebKit la
  // laissait descendre hors de vue (relecture N7 m1). Prend la place de
  // l'article du haut, déjà abandonné puisque la liste a bougé.
  // `onlyIfLeaving` : la ligne était déjà visible (relecture du lot r3, m2).
  const holdRevealedRow = useCallback((el: HTMLElement, row: HTMLElement, onlyIfLeaving = false) => {
    if (!useFeedStore.getState().revalidating) return;
    const top = el.scrollTop;
    const before = pendingAnchorRef.current?.key === scrollKeyRef.current ? pendingAnchorRef.current : null;
    pendingAnchorRef.current = {
      key: scrollKeyRef.current,
      anchor: { id: row.dataset.articleId ?? '', offset: settledBox(row).top - el.getBoundingClientRect().top },
      list: useFeedStore.getState().articles,
      top,
      pixels: onlyIfLeaving ? before?.pixels ?? top : top,
      ...(onlyIfLeaving ? { ifHidden: { fallback: before?.anchor ?? null } } : {}),
    };
  }, []);
  // Un bouton qui disparaît avec son clic laisserait le focus sur `<body>`.
  const focusList = useCallback(() => listRef.current?.focus({ preventScroll: true }), []);

  // `search()` remet `continuation` (celle du flux nu) à `null` et rien ne la
  // fait jamais redevenir non nulle pendant qu'on cherche : la lire brute
  // pendant une recherche couperait le scroll infini, le bouton « charger la
  // suite » et l'état vide dès la 51ᵉ correspondance. Pendant une recherche,
  // c'est la pagination locale (`searchVisible` face à `searchResults`) qui
  // porte la réponse — voir `searchAwareHasContinuation`.
  const hasContinuation = searchAwareHasContinuation({
    searching: !!searchQuery,
    continuation,
    searchVisible,
    searchResultsCount: searchResults.length,
  });

  // ── Tranche locale ───────────────────────────────────────────────
  // `src/lib/listWindow.ts`. Le store garde toute la liste ; seul ce qui est
  // monté se limite. La limite ne redescend pas tant qu'on reste dans la vue.
  const [rowWindow, setRowWindow] = useState({ key: scrollKey, limit: listLimitMem.get(scrollKey) ?? ROW_SLICE });
  const rowLimit = rowWindow.key === scrollKey ? rowWindow.limit : listLimitMem.get(scrollKey) ?? ROW_SLICE;
  const [listHeight, setListHeight] = useState(0);
  const raiseRowLimit = useCallback((limit: number) => {
    listLimitMem.set(scrollKeyRef.current, limit);
    setRowWindow({ key: scrollKeyRef.current, limit });
  }, []);
  const selectedIndex = useMemo(
    () => (selectedArticle ? articles.findIndex((a) => a.id === selectedArticle.id) : -1),
    [articles, selectedArticle],
  );
  const mounted = mountedRows({ limit: rowLimit, total: articles.length, selectedIndex, searching: !!searchQuery });
  const hiddenRows = articles.length - mounted;
  const shownArticles = useMemo(
    () => (mounted === articles.length ? articles : articles.slice(0, mounted)),
    [articles, mounted],
  );
  // L'article ouvert au clavier a monté les lignes jusqu'à lui : elles restent
  // quand il se referme, sinon la liste rétrécirait sous le lecteur.
  useLayoutEffect(() => {
    if (!searchQuery && mounted > rowLimit) raiseRowLimit(mounted);
  }, [mounted, rowLimit, searchQuery, raiseRowLimit]);

  // ── Apparition échelonnée ────────────────────────────────────────
  // Le décalage d'entrée se décidait sur la seule position : la ligne
  // remontée d'un cran par un retrait franchissait le seuil et rejouait
  // l'animation, en clignotant. `staggerIndexes` ne le donne qu'aux lignes
  // JAMAIS RENDUES dans la vue courante (`src/lib/rowStagger.ts`).
  //
  // Le suivi vit dans une ref, mise à jour dans un effet et jamais pendant le
  // rendu : un double rendu (StrictMode) verrait sinon toutes les lignes déjà
  // vues dès la première peinture, et plus rien ne s'animerait. La clé de vue
  // le remet à zéro — entrer dans un flux ou changer de filtre anime bien ses
  // lignes, y compris celles déjà croisées ailleurs.
  const articleIds = useMemo(() => shownArticles.map((a) => a.id), [shownArticles]);
  const seenRowsRef = useRef<{ key: string; memo: Map<string, number | null> }>({
    key: scrollKey,
    memo: new Map(),
  });
  const staggerById = useMemo(() => {
    const mem = seenRowsRef.current;
    return staggerIndexes(articleIds, mem.key === scrollKey ? mem.memo : new Map());
  }, [articleIds, scrollKey]);
  useEffect(() => {
    const mem = seenRowsRef.current;
    if (mem.key !== scrollKey) seenRowsRef.current = { key: scrollKey, memo: new Map() };
    rememberStagger(seenRowsRef.current.memo, articleIds, staggerById);
  }, [articleIds, scrollKey, staggerById]);

  // ── Mesure du débordement ────────────────────────────────────────
  // Le store décide s'il faut une page de rattrapage après un ✓, mais il n'a
  // pas de DOM : seule la liste sait si elle a encore quelque chose à faire
  // défiler. Elle publie donc ce fait dans un canal hors React
  // (`src/lib/listOverflow.ts`), que `toggleRead` LIT au moment du retrait.
  //
  // Publier n'est pas décider : rien ici n'appelle `loadMore`, ne pose d'état
  // React ni ne re-rend quoi que ce soit. C'est ce qui interdit la boucle du
  // `useAutoLoadMore` retiré le 2026-09-01 — la mesure ne se rappelle jamais
  // elle-même.
  const measureOverflow = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    publishListCanScroll(
      listOverflows({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight })
    );
  }, []);

  // Après CHAQUE rendu : c'est le rendu qui retire la ligne, donc le seul
  // moment où la liste vient peut-être de cesser de déborder.
  useEffect(() => {
    measureOverflow();
  });

  // Le conteneur peut changer de taille sans qu'aucune ligne ne bouge —
  // fenêtre agrandie, barre latérale repliée, clavier virtuel — et une liste
  // qui débordait cesse alors de déborder. `ResizeObserver` couvre les trois ;
  // le repli sur `resize` sert les environnements qui ne l'ont pas.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    // La hauteur nourrit aussi le remplissage de la tranche : une fenêtre
    // agrandie retire la barre de défilement, donc tout `scroll`. La mesure ne
    // décide toujours rien : c'est l'effet de remplissage qui décide.
    const onResize = () => { measureOverflow(); setListHeight(el.clientHeight); };
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onResize);
      ro.observe(el);
    } else {
      window.addEventListener('resize', onResize);
    }
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
      // Plus aucune liste à l'écran (onglet mobile, volet de lecture plein
      // écran) : la dernière mesure serait figée et un ✓ depuis le volet de
      // lecture demanderait une page par geste, sans que personne ne la voie.
      resetListCanScroll();
    };
  }, [measureOverflow]);

  const handleScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    if (restoredKeyRef.current === scrollKeyRef.current) {
      listScrollMem.set(scrollKeyRef.current, el.scrollTop);
      const rowEls = el.querySelectorAll<HTMLElement>('[data-article-id]');
      const viewTop = el.getBoundingClientRect().top;
      const i = firstVisibleIndex(rowEls.length, (n) => rowEls[n].getBoundingClientRect().bottom, viewTop);
      // Tout en haut, rien n'est retenu : la vue rouvre en haut et montre ce
      // qui est arrivé entre-temps (campagne 1.11.5-r3, anomalie 4).
      if (i >= 0 && el.scrollTop > 0) {
        listAnchorMem.set(scrollKeyRef.current, { id: rowEls[i].dataset.articleId ?? '', offset: settledBox(rowEls[i]).top - viewTop });
      } else listAnchorMem.delete(scrollKeyRef.current);
    }
    // Une liste triée par publication ne se remplace au retour d'onglet que tout en haut.
    noteListAtTop(el.scrollTop <= 0);
    // Les images qui finissent de charger changent `scrollHeight` sans aucun
    // rendu React : le défilement est la meilleure occasion de se remettre à
    // jour, et les hauteurs sont déjà lues juste en dessous.
    publishListCanScroll(
      listOverflows({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight })
    );
    const metrics = { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
    // Ce qui est déjà en mémoire passe avant le réseau.
    if (hiddenRows > 0) {
      if (shouldLoadMore({ hasContinuation: true, loading, loadingMore: false, ...metrics })) raiseRowLimit(nextRowLimit(mounted));
      return;
    }
    if (shouldLoadMore({ hasContinuation, loading, loadingMore, ...metrics })) {
      // La page demandée par le défilement s'affiche à son arrivée : la tranche la
      // devance, sinon le lecteur, déjà en bas, n'émettrait plus aucun `scroll`.
      if (!searchQuery) raiseRowLimit(nextRowLimit(articles.length));
      loadMore();
    }
  }, [hasContinuation, loading, loadingMore, loadMore, hiddenRows, mounted, articles.length, searchQuery, raiseRowLimit]);

  // Une tranche qui ne remplit pas la fenêtre (grille sur un grand écran) n'émet
  // aucun `scroll`. Pas de hauteur, pas de décision : sur mobile, la liste reste
  // montée derrière le volet, et tout y serait monté pour rien. S'arrête seul :
  // la limite ne fait que monter.
  useEffect(() => {
    const el = listRef.current;
    if (!el || !hiddenRows || !el.clientHeight) return;
    if (shouldLoadMore({
      hasContinuation: true,
      loading,
      loadingMore: false,
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    })) raiseRowLimit(nextRowLimit(mounted));
  }, [hiddenRows, mounted, loading, listHeight, raiseRowLimit]);

  // Restore the saved scroll position once PER VIEW, after the list has
  // content (covers remounts; on mobile the list stays mounted). Le conteneur
  // survit au changement de vue : restaurée une seule fois par montage, la
  // position du flux précédent restait, et un flux s'ouvrait à la carte 240
  // d'un autre, ou en bas de sa première page (L-09, 1.9.0). Une vue jamais
  // vue s'ouvre en haut. Une vue sans rien à restaurer (vide, en chargement,
  // en échec) oublie aussitôt la précédente : gardée, elle faisait sauter la
  // restauration au retour sur elle, et le défilement suivant y écrivait 0.
  //
  // Le serveur de la liste affichée, relevé quand la liste change. Le
  // changement de serveur rend la vue du nouveau serveur sur la liste de
  // l'ancien jusqu'à `resetAndReload` ; si une image passe entre les deux
  // (lien d'article d'un autre serveur, suppression du serveur actif), un
  // `scroll` rangeait sous le nouveau serveur la position de l'ancienne liste,
  // bornée à sa hauteur. Cette liste-là ne se restaure pas.
  //
  // Sa recherche, pour la même raison : fermer une recherche rend la vue sur
  // les résultats jusqu'à sa liste. Rendue sur eux, la position partait avec le
  // résultat que le navigateur gardait en place à l'arrivée de la liste
  // (ancrage du défilement) : 40 articles plus bas.
  useLayoutEffect(() => { noteListOwner(articles); }, [articles, searchQuery]);
  useLayoutEffect(() => {
    if (listOwner?.server !== String(useAuthStore.getState().activeServerId ?? '')
      || listOwner.search !== useFeedStore.getState().searchQuery) {
      restoredKeyRef.current = null;
      return;
    }
    // La même vue qui repart vide en chargement se restaure encore à l'arrivée
    // de sa liste. Changer de serveur rend d'abord la vue du nouveau serveur
    // sur la liste de l'ancien, puis la vide : tenue pour restaurée, elle
    // recevait le 0 de la liste vidée, et le retour sur un serveur rouvrait en
    // haut (campagne 1.11.5-r2, vérification, N4). Sur le même serveur aussi :
    // la vue affichée rouverte sans copie en mémoire (après « Tout lu » sous
    // Non lus, ou une copie évincée) repart vide, et le 0 de la liste vidée
    // s'y rangeait (`ArticleList.scroll.test.tsx`, R3C-5).
    if (restoredKeyRef.current === scrollKey && loading && articles.length === 0) restoredKeyRef.current = null;
    if (restoredKeyRef.current === scrollKey) return;
    const el = listRef.current;
    if (!el || loading || articles.length === 0) {
      restoredKeyRef.current = null;
      // Une vue qui change repart d'en haut, jusqu'à sa position restaurée.
      noteListAtTop(true);
      return;
    }
    const pixels = listScrollMem.get(scrollKey) ?? 0;
    // Un bond, pas un défilement : une ligne vue dans la liste d'avant
    // (résultats d'une recherche) et passée au-dessus n'a pas été dépassée.
    seenRef.current.clear();
    el.scrollTop = pixels;
    // L'article du haut, s'il est dans la liste affichée : c'est souvent déjà
    // la liste relue (cache mémoire vide, liste remontée après la relecture en
    // 2 colonnes), et les pixels y cachaient les non-lus du haut (relecture
    // m-3). Sur une liste inchangée, article et pixels donnent la même place.
    const anchor = listAnchorMem.get(scrollKey);
    const anchorRow = anchor ? el.querySelector<HTMLElement>(rowSelector(anchor.id)) : null;
    const view = el.getBoundingClientRect();
    const rowBox = anchorRow ? settledBox(anchorRow) : undefined;
    if (anchor && rowBox && rowBox.height > 0 && view.height > 0) {
      el.scrollTop = anchoredScrollTop({ scrollTop: el.scrollTop, viewTop: view.top, rowTop: rowBox.top, offset: anchor.offset });
    }
    noteListAtTop(el.scrollTop <= 0);
    restoredKeyRef.current = scrollKey;
    // La liste affichée n'est peut-être pas encore celle de cette vue (l'ordre
    // change avant que sa liste n'arrive) : l'article du haut sera remis à sa
    // place quand la relecture la rendra (plus bas).
    pendingAnchorRef.current = anchor ? { key: scrollKey, anchor, list: useFeedStore.getState().articles, top: el.scrollTop, pixels } : null;
    // Après la position rendue, et seulement dans la vue où l'article a été
    // ouvert. Une ligne absente (article plus loin, ou lu sous « Non lus ») ne
    // sera pas cherchée plus tard : la suite qui la monte ne fait rien sauter.
    // Amenée ou déjà visible, c'est la ligne de l'article, et non plus
    // l'article du haut, que la relecture garde à sa place (`holdRevealedRow`) :
    // une vue laissée tout en haut n'a pas d'article du haut, et les nouveautés
    // de la liste à jour poussaient hors de vue l'article pour lequel le
    // lecteur était venu (campagne 1.11.5-r3, relecture J, M1).
    const waiting = revealOnArrivalRef.current;
    revealOnArrivalRef.current = null;
    if (waiting && waiting.key === scrollKey && waiting.id === useFeedStore.getState().selectedArticle?.id) {
      const shown = revealRow(el, waiting.id);
      if (shown) holdRevealedRow(el, shown.row, !shown.moved);
    }
  }, [loading, articles, scrollKey, holdRevealedRow]);

  // La relecture d'une vue vient de finir : si la liste est en bas, la suite se
  // charge. Seul un `scroll` le décidait, et `loadMore` le refuse en silence
  // pendant `revalidating` : une position restaurée ou ramenée en bas pendant la
  // relecture laissait la liste bloquée sur sa première page (L-09). Une fois
  // par relecture, sur le passage de `revalidating` à faux, et jamais sur
  // `loadingMore` ni sur une page reçue : ni un échec ni une page sans ligne ne
  // la relancent (voir `src/lib/listTopUp.ts` pour les emballements d'un effet
  // qui observe la liste). Une vue sans contenu affiché garde son bouton.
  //
  // Une relecture qui finit pendant qu'une page suivante est en vol (retour
  // sur l'onglet au milieu d'un chargement) : la vérification attend que
  // `loadingMore` retombe. Sinon `handleScroll` la refusait, puis `loadMore`
  // jetait sa page — la relecture avait remplacé la suite — sans rien
  // relancer : liste bloquée en bas de sa première page (N-1). Toujours une
  // seule vérification par relecture : la marque est consommée avant l'appel,
  // donc la page que celui-ci demande ne la réarme pas.
  const wasRevalidatingRef = useRef(revalidating);
  const settleCheckRef = useRef(false);
  useEffect(() => {
    const settled = wasRevalidatingRef.current && !revalidating;
    wasRevalidatingRef.current = revalidating;
    if (settled) settleCheckRef.current = true;
    if (!settleCheckRef.current || loadingMore) return;
    settleCheckRef.current = false;
    if (!revalidating && !loading && restoredKeyRef.current === scrollKeyRef.current) handleScroll();
  }, [revalidating, loading, loadingMore, handleScroll]);

  // ↓/↑ (et toute sélection venue d'ailleurs : palette, balayage, volet) font
  // défiler la liste jusqu'à la ligne choisie, au plus juste. L'article ouvert
  // est toujours monté (`mountedRows`), donc trouvé ici même au-delà de la
  // tranche. Le défilement est posé sur la liste seule : `scrollIntoView`
  // ferait défiler aussi la pile mobile ou la page (L-15).
  // Sans sa ligne parce que la vue attend encore sa liste, l'article sera
  // montré à son arrivée (`revealOnArrivalRef`, plus haut).
  const selectedId = selectedArticle?.id ?? null;
  useLayoutEffect(() => {
    revealOnArrivalRef.current = null;
    // Un article choisi pendant la relecture du bandeau (bouton « suivant » du
    // volet, balayage, palette) est un geste du lecteur : la liste relue ne le
    // renvoie plus en haut, loin de sa ligne (relecture du lot r3, m1).
    toTopOnArrivalRef.current = null;
    const el = listRef.current;
    if (!el || !selectedId) return;
    const shown = revealRow(el, selectedId);
    if (!shown && restoredKeyRef.current !== scrollKeyRef.current) {
      revealOnArrivalRef.current = { id: selectedId, key: scrollKeyRef.current };
    } else if (shown?.moved && restoredKeyRef.current === scrollKeyRef.current) {
      holdRevealedRow(el, shown.row);
    }
  }, [selectedId, holdRevealedRow]);

  // « Plus anciens d'abord », liste finie (issue #44) : les nouveautés viennent
  // d'être ajoutées dessous, la liste descend à la première. D'un bond, et les
  // lignes « vues » oubliées : un défilement animé ferait sortir par le haut
  // des articles que personne n'a lus, et « Marquer lu au défilement » les
  // marquerait. Avant la peinture, donc avant l'observateur (effet suivant).
  const [jumpTo, setJumpTo] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!jumpTo || !el) return;
    const row = el.querySelector<HTMLElement>(rowSelector(jumpTo));
    if (!row) return;
    setJumpTo(null);
    seenRef.current.clear();
    el.scrollTop = anchoredScrollTop({
      scrollTop: el.scrollTop,
      viewTop: el.getBoundingClientRect().top,
      rowTop: row.getBoundingClientRect().top,
      offset: bandHeight(el),
    });
  }, [jumpTo, mounted]);
  // « ↑ N nouveaux articles » : le clic relit la liste et la remonte en
  // défilement doux. Les nouveautés arrivent pendant ce défilement ; le moteur
  // garde la ligne vue à sa place (+N lignes), et WebKit abandonne alors le
  // défilement doux : la liste restait vers 1 000 px, plus bas qu'avant le
  // clic (campagne 1.11.5-r3, anomalie 6 ; tracé au banc, aucune écriture de
  // l'app). À l'arrivée de la liste relue, elle repart donc en haut, seulement
  // dans la vue du clic et si le lecteur n'a rien fait depuis (molette, doigt,
  // clavier, clic dans la liste) : remonter d'office un lecteur qui reprend sa
  // lecture, ou une autre vue ouverte entre-temps, était le défaut du premier
  // correctif (r2 #5, retiré). Un article choisi entre-temps annule aussi
  // (effet de la sélection).
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const drop = () => { toTopOnArrivalRef.current = null; };
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const type of events) el.addEventListener(type, drop, { passive: true });
    return () => { for (const type of events) el.removeEventListener(type, drop); };
  }, []);
  useLayoutEffect(() => {
    const waiting = toTopOnArrivalRef.current;
    const el = listRef.current;
    if (!waiting || !el) return;
    if (waiting.key !== scrollKey) { toTopOnArrivalRef.current = null; return; }
    if (revalidating || loading) return;
    toTopOnArrivalRef.current = null;
    // La relecture a échoué (hors ligne) ou n'a rien rendu : rien à finir.
    if (articles === waiting.list || el.scrollTop <= 0) return;
    el.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [articles, revalidating, loading, scrollKey]);
  const showArrivalsBelow = async () => {
    const first = await appendNewArticles();
    if (!first) return;
    // La ligne doit être montée pour qu'on y descende.
    raiseRowLimit(useFeedStore.getState().articles.length);
    setJumpTo(first);
  };

  // Changer de disposition (liste ↔ grille, 2 ↔ 3 colonnes) ou de densité
  // change toutes les hauteurs : garder le décalage en pixels faisait passer de l'article 47 au
  // 80. L'article du haut est relevé AVANT le rendu de la nouvelle disposition
  // (l'abonnement au store est appelé dans `set`, le DOM est encore l'ancien),
  // puis remis au même décalage une fois la nouvelle disposition montée.
  const anchorRef = useRef<ListAnchor | null>(null);
  useEffect(() => useUiStore.subscribe((now, before) => {
    const feedId = useFeedStore.getState().selectedFeed?.id;
    const serverId = useAuthStore.getState().activeServerId;
    const layoutOf = (u: typeof now) => effectiveLayout(u.panelLayout, u.feedSettings, feedId, serverId);
    if (layoutOf(now) === layoutOf(before) && now.viewMode === before.viewMode) return;
    const el = listRef.current;
    if (!el) return;
    const rowEls = el.querySelectorAll<HTMLElement>('[data-article-id]');
    const boxes = Array.from(rowEls, (row) => {
      const b = row.getBoundingClientRect();
      return { id: row.dataset.articleId ?? '', top: b.top, bottom: b.bottom };
    });
    // Sous la bande de date qui colle en haut : la ligne qu'elle recouvre
    // entièrement n'est pas celle qu'on lit.
    anchorRef.current = listAnchor(boxes, el.getBoundingClientRect().top + bandHeight(el));
  }), []);
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    anchorRef.current = null;
    const el = listRef.current;
    if (!anchor || !el) return;
    const row = el.querySelector<HTMLElement>(rowSelector(anchor.id));
    if (!row) return;
    // Un bond, pas un défilement (« Marquer lu au défilement »).
    seenRef.current.clear();
    const box = row.getBoundingClientRect();
    el.scrollTop = anchoredScrollTop({
      scrollTop: el.scrollTop,
      viewTop: el.getBoundingClientRect().top + bandHeight(el),
      rowTop: box.top,
      // Une ligne haute à moitié sortie, devenue plus basse (Aperçu → Compact),
      // passerait tout entière au-dessus : elle se montre.
      offset: anchor.offset + box.height > 0 ? anchor.offset : 0,
    });
    // La relecture attendue rendra cette place, plus celle d'avant. En haut, rien n'est retenu.
    const pending = pendingAnchorRef.current;
    if (pending?.key !== scrollKeyRef.current) return;
    const offset = row.getBoundingClientRect().top - el.getBoundingClientRect().top;
    pendingAnchorRef.current = el.scrollTop > 0
      ? { key: pending.key, list: pending.list, anchor: { id: anchor.id, offset }, top: el.scrollTop, pixels: el.scrollTop }
      : null;
  }, [layout, viewMode]);

  // Pull-to-refresh — custom gesture (mobile/tablet). Native touchmove with
  // passive:false so we can preventDefault while pulling at the top.
  useEffect(() => {
    if (isDesktop) return;
    const el = listRef.current;
    if (!el) return;
    const st = pullRef.current;

    function onStart(e: TouchEvent) {
      st.startY = e.touches[0].clientY;
      st.atTop = el!.scrollTop <= 0;
      st.pulling = false;
      st.dist = 0;
    }
    function onMove(e: TouchEvent) {
      if (refreshingRef.current) return;
      const y = e.touches[0].clientY;
      if (!st.atTop) {
        if (el!.scrollTop <= 0) { st.atTop = true; st.startY = y; } else return;
      }
      const dy = y - (st.startY ?? 0);
      if (dy <= 0) {
        if (st.pulling) { st.pulling = false; st.dist = 0; setPull(0); }
        return;
      }
      st.pulling = true;
      e.preventDefault();
      st.dist = Math.min(90, dy * 0.5);
      setPull(st.dist);
    }
    function onEnd() {
      if (!st.pulling) return;
      st.pulling = false;
      if ((st.dist ?? 0) >= PULL_TRIGGER) {
        refreshingRef.current = true;
        setRefreshing(true);
        setPull(PULL_TRIGGER);
        // Tirer est un geste : un tirage se refait, là où `silentRefresh` le laisse.
        // Une liste triée par publication se recharge depuis le haut, comme
        // avec la pastille : la relecture discrète n'y fait rien entrer quand
        // la liste est défilée ou qu'un article est ouvert (iPad). La
        // recherche garde son propre chemin.
        const { randomView: drawing, searchQuery: searching, syncCounts, loadArticles: redraw, loadNewArticles } = useFeedStore.getState();
        // Une session fermée ailleurs se découvre au relevé (401, déconnexion) :
        // la suite partirait vers l'origine, hors du proxy (404). Même garde que
        // `silentRefresh`.
        const jeton = useAuthStore.getState().backendToken;
        const thenInSession = (next: () => Promise<unknown>) => syncCounts().then(() => {
          if (useAuthStore.getState().backendToken === jeton) return next();
        });
        const reload = drawing
          ? thenInSession(redraw)
          : !searching && (viewSortsByPublication() || useFeedStore.getState().savedList)
            ? thenInSession(loadNewArticles)
            : silentRefresh(true);
        Promise.resolve(reload).finally(() => {
          refreshingRef.current = false;
          setRefreshing(false);
          setPull(0);
        });
      } else {
        setPull(0);
      }
      st.dist = 0;
    }
    // Le système a repris le contact (notification, geste système) : aucun
    // `touchend` ne viendra. La liste revient à sa place, sans rafraîchir.
    function onCancel() {
      if (!st.pulling) return;
      st.pulling = false;
      st.dist = 0;
      setPull(0);
    }

    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd, { passive: true });
    el.addEventListener('touchcancel', onCancel, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onCancel);
    };
  }, [isDesktop, silentRefresh]);

  // Avant la première image : une liste qui se monte ailleurs que tout en haut
  // (téléphone tourné dans un article) émet son `scroll` aussitôt, et la place
  // retenue restait celle de l'autre sens.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.addEventListener('scroll', handleScroll);
    return () => el.removeEventListener('scroll', handleScroll);
  }, [handleScroll]);

  // ── Marquer lu au défilement (optionnel) ──────────────────────────
  // Éteint par défaut. Jamais pendant une recherche : on parcourt alors des
  // résultats, on ne dépile pas une file.
  //
  // `seenRef` retient les lignes qui ont été visibles au moins une fois. Sans
  // lui, le premier appel de l'observateur — qui rapporte l'état de TOUTES les
  // lignes observées — marquerait lu tout ce qui se trouve au-dessus d'une
  // position de défilement restaurée.
  //
  // L'écriture passe par `toggleRead`, l'un des cinq sites d'écriture
  // existants : ce n'est pas un sixième, et le repli en cas d'échec ainsi que
  // `persistCurrentView()` s'appliquent donc déjà.
  const observerRef = useRef<IntersectionObserver | null>(null);
  const seenRef = useRef<Map<string, SeenAt>>(new Map());
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  // La liste où « vu » et « dépassé » ont un sens : la vue (ordre et tri
  // compris), la disposition, la densité, les bandes de dates. L'observateur
  // n'était relancé que si le NOMBRE de lignes changeait : une vue de même
  // taille (50 → 50) gardait l'observateur sur les lignes démontées, et plus
  // rien n'était marqué (campagne 1.11.5, B1/C2) ; une ligne vue dans un ordre
  // était marquée en réapparaissant au-dessus dans l'autre (V7).
  const markScope = markReadScope({ view: scrollKey, layout, density: viewMode, dateBands: dateSepActive });

  useEffect(() => {
    const root = listRef.current;
    const timers = timersRef.current;
    const seen = seenRef.current;
    // Une autre liste, ou la même autrement disposée : rien de ce qui a été vu
    // avant ne compte, l'observateur repart des lignes affichées.
    seen.clear();
    const active = markReadOnScroll && !searchQuery;
    if (!active || !root || typeof IntersectionObserver === 'undefined') {
      observerRef.current?.disconnect();
      observerRef.current = null;
      timers.forEach(clearTimeout);
      timers.clear();
      return;
    }

    let live = true;
    // Les lignes à l'écran, d'après l'observateur.
    const visible = new Set<Element>();
    // Sans la translation d'entrée : une ligne vue pendant son animation
    // gardait une place 4 px trop basse, et une sortie rapportée à moins de
    // 2 px de son vrai passage n'était pas comptée (`entranceShift`).
    const placeOf = (row: Element) => seenAt(settledBox(row), root.getBoundingClientRect(), root.scrollTop);
    // Les lignes ont bougé sans défilement (lignes ajoutées ou retirées au-dessus,
    // liste réordonnée, liste plus large, une ligne plus haute ou plus basse) :
    // celles encore à l'écran sont « vues » à leur nouvelle place ; celles que
    // le mouvement a fait passer au-dessus sont oubliées, personne ne les a
    // dépassées, sauf celle qu'on finissait de dépasser quand une ligne a
    // raccourci (`seenAfterMove`). Une ligne que le défilement explique reste :
    // son rapport arrive.
    // `movedByList` : la liste a-t-elle pu déplacer cette ligne ? Faux pour un
    // changement de taille d'une ligne, et pour une ligne placée AVANT tout ce
    // que la liste a ajouté ou retiré : rien de ce qui la précède n'a changé.
    const rebase = (movedByList: (row: Element) => boolean) => {
      if (!live || !visible.size) return;
      const box = root.getBoundingClientRect();
      const scrollTop = root.scrollTop;
      for (const row of visible) {
        const id = (row as HTMLElement).dataset.articleId;
        if (!id || !root.contains(row)) { visible.delete(row); continue; }
        const next = seenAfterMove({ prev: seen.get(id), rect: settledBox(row), rootRect: box, scrollTop, rowsMoved: !movedByList(row) });
        if (next) seen.set(id, next);
        else seen.delete(id);
      }
    };
    const observer = new IntersectionObserver(
      (entries) => {
        // Un rapport mis en file avant la relance appartient à l'ancienne liste.
        if (!live) return;
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.articleId;
          if (!id) continue;

          if (entry.isIntersecting) {
            visible.add(entry.target);
            // La place relue maintenant, avec le défilement de maintenant : le
            // rapport arrive après coup, pendant que la liste défile encore.
            seen.set(id, placeOf(entry.target));
            // Revenue à l'écran : on annule, l'utilisateur est remonté.
            const pending = timers.get(id);
            if (pending) { clearTimeout(pending); timers.delete(id); }
            continue;
          }

          visible.delete(entry.target);
          const pastTop = leftThroughTop({
            rect: entry.boundingClientRect,
            rootRect: entry.rootBounds,
            attached: root.contains(entry.target),
          });
          const article = useFeedStore.getState().articles.find((a) => a.id === id);
          if (!article || !shouldMark(article, pastTop, seen)) continue;
          // Sortie par le haut, mais le défilement l'explique-t-il ?
          if (!scrolledPast(seen.get(id), root.scrollTop)) continue;
          if (timers.has(id)) continue;

          timers.set(id, setTimeout(() => {
            timers.delete(id);
            // Relire l'article : il a pu être ouvert — donc marqué lu — entre
            // la programmation et l'échéance.
            const fresh = useFeedStore.getState().articles.find((a) => a.id === id);
            // Implicite : c'est le défilement qui décide, pas l'utilisateur.
            // Sans ce drapeau, la liste s'effondrerait sous lui pendant qu'il
            // fait défiler.
            if (fresh && !fresh.read) useFeedStore.getState().toggleRead(fresh, { implicit: true });
          }, MARK_READ_DELAY_MS));
        }
      },
      { root, threshold: 0 }
    );
    observerRef.current = observer;

    // La liste change de taille (lecteur refermé sur tablette, barre latérale,
    // rotation) : les lignes changent de hauteur, sans défilement. Créé avant
    // celui des lignes : le navigateur les appelle dans cet ordre, et une liste
    // élargie oublie d'abord ce qu'elle a fait passer au-dessus.
    const resizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => rebase(() => true));
    resizes?.observe(root);
    // Une ligne change de hauteur : marquée lue, son titre passe en graisse
    // normale et peut perdre une ligne ; une image se charge, une vignette
    // échoue. Tout ce qui est dessous bouge sans défilement : sans relecture,
    // les lignes alors à l'écran gardaient leur ancienne place et n'étaient
    // plus marquées en sortant (campagne 1.11.5-r2, anomalie 1).
    const rowResizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => rebase(() => false));
    const watch = (row: Element) => { observer.observe(row); rowResizes?.observe(row); };
    const unwatch = (row: Element) => { observer.unobserve(row); rowResizes?.unobserve(row); };

    root.querySelectorAll('[data-article-id]').forEach(watch);
    // Les lignes montées ensuite (page suivante, tranche agrandie, autres
    // articles au même nombre) sont observées dès leur arrivée ; les lignes
    // retirées cessent de l'être avant que le navigateur ne les rapporte.
    const rowsIn = (node: Node): Element[] => {
      if (!(node instanceof Element)) return [];
      const inner = Array.from(node.querySelectorAll('[data-article-id]'));
      return node.hasAttribute('data-article-id') ? [node, ...inner] : inner;
    };
    // Un changement DANS une ligne (pastille de non-lu retirée, icône d'action
    // remplacée) n'est pas un changement de la liste : s'il change sa hauteur,
    // l'observateur des lignes le voit. Le traiter comme une liste changée
    // oubliait la ligne qu'on finissait de dépasser.
    const insideRow = (node: Node) => node instanceof Element && !!node.closest('[data-article-id]');
    // Une ligne qui précède le point d'un changement de la liste n'a pas été
    // déplacée par lui : la page suivante ou l'indicateur de chargement ajoutés
    // en bas ne font rien remonter. Le MutationObserver passe avant le
    // ResizeObserver : quand une ligne marquée raccourcissait dans la même
    // image, la ligne du bord, poussée au-dessus par elle, était oubliée comme
    // si la liste l'avait déplacée (relecture du lot 1.11.5-r2, m-1).
    const before = (row: Element, node: Node) => !!(row.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
    const precedes = (row: Element, record: MutationRecord) => {
      const prev = record.previousSibling;
      if (prev && prev.isConnected) return row === prev || prev.contains(row) || before(row, prev);
      return !record.target.contains(row) && before(row, record.target);
    };
    const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver((records) => {
      const changes: MutationRecord[] = [];
      for (const record of records) {
        record.removedNodes.forEach((node) => rowsIn(node).forEach((row) => { if (!root.contains(row)) unwatch(row); }));
        record.addedNodes.forEach((node) => rowsIn(node).forEach((row) => { if (root.contains(row)) watch(row); }));
        if (!insideRow(record.target)) changes.push(record);
      }
      if (changes.length) rebase((row) => !changes.every((record) => precedes(row, record)));
    });
    mutations?.observe(root, { childList: true, subtree: true });

    return () => {
      live = false;
      mutations?.disconnect();
      resizes?.disconnect();
      rowResizes?.disconnect();
      observer.disconnect();
      observerRef.current = null;
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, [markReadOnScroll, searchQuery, markScope]);

  // La liste relue arrive après la position rendue (autre ordre, autre tri,
  // retour sur une vue) : l'article qui était en haut y reprend sa place. En
  // Non lus, la liste relue n'a plus les lignes lues du haut, et la position en
  // pixels cachait au-dessus les non-lus qu'on avait sous les yeux (campagne
  // 1.11.5-r2, anomalie 8). Une seule relecture, et seulement tant que le
  // lecteur n'a pas défilé. L'article absent de la liste relue : les pixels.
  useLayoutEffect(() => {
    const pending = pendingAnchorRef.current;
    const el = listRef.current;
    if (!pending || !el) return;
    if (pending.key !== scrollKey || Math.abs(el.scrollTop - pending.top) > 1) {
      pendingAnchorRef.current = null;
      return;
    }
    if (articles !== pending.list && pending.ifHidden) {
      // La ligne déjà visible de l'article ouvert par son adresse : tenue
      // seulement si la liste à jour la ferait sortir de la vue. Restée
      // visible, les nouveautés au-dessus se voient (REG-371) ; absente (lue
      // sous Non lus), l'article du haut d'avant reprend sa place (r2 #8).
      const own = el.querySelector<HTMLElement>(rowSelector(pending.anchor.id));
      const box = own ? settledBox(own) : undefined;
      const viewTop = el.getBoundingClientRect().top;
      const stays = !!box && box.height > 0 && box.top >= viewTop && box.bottom <= viewTop + el.clientHeight;
      const anchor = !own || stays ? pending.ifHidden.fallback : pending.anchor;
      pending.ifHidden = undefined;
      if (!anchor) {
        pendingAnchorRef.current = null;
        return;
      }
      pending.anchor = anchor;
    }
    if (articles !== pending.list) {
      const row = el.querySelector<HTMLElement>(rowSelector(pending.anchor.id));
      const view = el.getBoundingClientRect();
      const rect = row ? settledBox(row) : undefined;
      // Une liste cachée (téléphone, derrière le lecteur) n'a pas de place à rendre.
      if (view.height > 0 && (!row || (rect && rect.height > 0))) {
        // L'article absent de la liste relue : les pixels gardés, même si la
        // liste d'avant (l'autre ordre) avait été placée sur l'article.
        const top = row && rect ? anchoredScrollTop({
          scrollTop: el.scrollTop,
          viewTop: view.top,
          rowTop: rect.top,
          offset: pending.anchor.offset,
        }) : pending.pixels;
        const before = el.scrollTop;
        if (Math.abs(top - before) > 1) {
          el.scrollTop = top;
          // Ce saut n'est pas un défilement : « Marquer lu au défilement » ne
          // doit compter que ce que le lecteur a défilé lui-même.
          const jump = el.scrollTop - before;
          for (const seen of seenRef.current.values()) seen.scrollTop += jump;
        }
        pending.top = el.scrollTop;
      }
      pending.list = articles;
    }
    if (!revalidating && !loading) pendingAnchorRef.current = null;
  }, [articles, revalidating, loading, scrollKey]);

  // Focus search input when opened
  useEffect(() => {
    if (searchOpen && searchInputRef.current) {
      searchInputRef.current.focus();
    }
    if (searchOpen) setHistory(loadSearchHistory(activeServerId));
  }, [searchOpen, activeServerId]);

  // « Oublier cette recherche » démonte le bouton qui avait le focus : une
  // fois la liste des puces rendue, le focus va où `focusAfterForget` le dit.
  const recentSearchesRef = useRef<HTMLDivElement>(null);
  const forgetFocus = useRef<number | 'input' | null>(null);
  useEffect(() => {
    const target = forgetFocus.current;
    if (target === null) return;
    forgetFocus.current = null;
    if (target === 'input') searchInputRef.current?.focus();
    else recentSearchesRef.current?.querySelectorAll<HTMLElement>('[data-forget-search]')[target]?.focus();
  }, [history]);

  // Le store referme la recherche dès que la vue change (`closeSearch`) : la
  // boîte doit suivre, sinon elle reste remplie au-dessus d'une liste qui
  // n'est plus filtrée — vu sur l'instance de dev, la requête « debian »
  // flottait au-dessus de « Tous les flux » entier. Clé sur la vue, pas sur
  // `searchQuery` : celui-ci est vide aussi pendant qu'on tape, et effacer
  // alors reviendrait à manger la frappe.
  const viewSignature = `${selectedFeed?.id ?? ''}:${filter}`;
  const lastViewSignature = useRef(viewSignature);
  useEffect(() => {
    if (lastViewSignature.current === viewSignature) return;
    lastViewSignature.current = viewSignature;
    setSearchValue('');
    setSearchOpen(false);
  }, [viewSignature]);

  // Une recherche lancée ailleurs (mot-clé d'un article) : le champ ouvert la montre.
  useEffect(() => {
    if (searchQuery) setSearchValue((typed) => (typed.trim() === searchQuery ? typed : searchQuery));
  }, [searchQuery]);

  // Keyboard shortcut asks for the search: open it — the effect above then
  // focuses the input once it exists.
  useEffect(() => {
    const open = () => setSearchOpen(true);
    window.addEventListener('frirss:open-search', open);
    return () => window.removeEventListener('frirss:open-search', open);
  }, []);

  function runSearch(query: string) {
    const value = query.trim();
    if (!value) return;
    search(value);
    rememberSearch(activeServerId, value);
    setHistory(loadSearchHistory(activeServerId));
  }

  function handleClearSearch() {
    setSearchValue('');
    setSearchOpen(false);
    clearSearch();
  }
  // Retour d'Android : ferme la recherche, comme sa croix, au lieu de quitter.
  useSearchBarBack(searchOpen, handleClearSearch);

  /**
   * Le clic ouvre une BOÎTE quand la confirmation est demandée (réglage
   * `confirmMarkAllRead`), au lieu de poser un « Confirmer ? » à la place du
   * bouton — issue #17 : ce second état tombait sous le curseur, donc le
   * second clic d'un double-clic le validait. Une boîte a son bouton
   * ailleurs, et elle annonce ce qui va être marqué.
   *
   * Le compte est celui de ce qui sera marqué (`markAllCount`) : tout le flux,
   * pas seulement la page affichée, mais rien de ce qui est arrivé depuis
   * l'affichage de la liste. En attendant FreshRSS, le compteur de la vue moins
   * les arrivées déjà annoncées.
   * Le retour en arrière, lui, vit dans le store (`markAllAsRead` relève les
   * non-lus avant d'appeler) et s'offre par un bandeau.
   */
  function handleMarkAllRead() {
    askMarkAll(0, confirmMarkAllRead);
  }
  /** « Marquer lus les anciens articles… » : la même question, posée même quand la confirmation est éteinte. */
  function handleMarkOlder() {
    askMarkAll(1, true);
  }
  function askMarkAll(days: MarkAllDays, confirm: boolean) {
    // Hors ligne, pas de question pour une action qui ne peut pas avoir lieu :
    // le store refuse et le dit (L-23 — la boîte s'ouvrait, et sa validation
    // ne faisait rien, sans un mot).
    // Pareil sur une liste gardée (`savedList`).
    if (!online || savedList) {
      void markAllAsRead();
      return;
    }
    if (markAllReadAction(confirm) === 'ask') {
      // Le relevé des non-lus part MAINTENANT, pendant que la question est
      // lue : il coûte une requête par millier d'articles, et ce temps ne doit
      // pas s'ajouter après la validation. Annuler l'abandonne, il n'a rien
      // écrit.
      useFeedStore.getState().prepareMarkAllUndo();
      setAsk({ kind: 'all', days });
      return;
    }
    markAllAsRead();
  }

  // Ce que la question annonce : ce que « Tout lu » marquera.
  const everyUnread = markAllCount ?? Math.max(0, (headerUnread ?? 0) - newInView);
  const askDays = ask?.kind === 'all' ? ask.days : 0;
  const toMark = askDays ? markAllOlder?.[askDays] ?? 0 : everyUnread;
  // Une catégorie ou une étiquette n'a pas de compteur ici : pas de zéro en attendant.
  const totalKnown = markAllCount !== null || headerUnread !== null;

  // « Toutes les étiquettes » est nommée par FriRSS : son nom se traduit ici, à
  // l'affichage. Le titre posé au clic (et gardé dans la dernière vue) restait
  // dans l'ancienne langue après un changement de langue.
  const viewName = selectedFeed
    ? (selectedFeed.id === ALL_LABELS_STREAM ? t('sidebar.allLabels') : selectedFeed.title)
    : null;
  const feedName = viewName ?? t('articleList.allFeeds');
  // Ce qu'une recherche fouille quand ce n'est pas tout : un flux, une
  // catégorie, une étiquette, « À lire plus tard » ou les Favoris. Sous « Non
  // lus », elle cherche partout, articles lus compris : rien à préciser.
  const searchedView = viewName
    ?? (filter === 'readlater' ? t('sidebar.readLater') : filter === 'starred' ? t('sidebar.starred') : null);
  // The view a search is scoped to — shown in the search placeholder.
  const searchScope = searchedView ?? t(filter === 'unread' ? 'sidebar.unread' : 'articleList.allFeeds');
  // No "— Favoris/Non lus" suffix: the active filter is already shown by the
  // highlighted toolbar button. "À lire plus tard" keeps its name (no toolbar
  // toggle for it). Otherwise just the feed name / "Tous les flux".
  const title = !selectedFeed && filter === 'readlater'
    ? t('articleList.readLaterSuffix')
    : feedName;
  // Écrasé par la barre d'outils quand le panneau de lecture est ouvert, le
  // titre se réduit à « To… » : l'infobulle le rend lisible en entier.
  // Le nom (« Recherche : … »), pas le verbe du bouton (« Rechercher : … »).
  // Pendant une recherche, la pastille des non-lus de la vue se tait : à côté
  // de « 471 résultats », son 4 973 ne parlait pas de ce qu'on voit.
  const heading = searchQuery
    ? t('app.labelValue', {
        label: searchedView ? t('articleList.searchHeadingIn', { scope: searchedView }) : t('articleList.searchHeading'),
        value: searchQuery,
      })
    : title;
  // « Recherche dans Orbite : lune » a deux lignes : sur une seule, à côté des
  // boutons du téléphone, il n'en restait que « Recherche d… ». Là, 124 px au
  // plus, la largeur de « Recherche : lune » : au-delà, les boutons rétrécissent.
  const headingClass = `font-bold min-w-0 ${searchQuery ? 'line-clamp-2 [overflow-wrap:anywhere]' : 'truncate'}`;

  // Dans un tirage, les dates se suivent au hasard : une seule suite, sans bande,
  // sinon « Aujourd'hui » et « Hier » alterneraient à chaque ligne.
  // Les bandes ne se regroupent que si l'ordre, les dates, le jour ou la langue
  // ont changé : un marquage les reprend telles quelles (`dateGroupsReuse.ts`).
  const datesDay = `${dateLocale()}|${new Date().toDateString()}`;
  const shownDatesRef = useRef<DateGrouping | null>(null);
  const shownGroups = useMemo(() => {
    shownDatesRef.current = groupByDateReusing(shownArticles, datesDay, shownDatesRef.current, groupByDate);
    return shownDatesRef.current.groups;
  }, [shownArticles, datesDay]);
  const groups = randomView ? [{ key: 'random', label: '', articles: shownArticles }] : shownGroups;
  const canMarkAll = canMarkAllRead(filter) && !randomView;
  // Le drapeau du store est déjà faux pendant une recherche ou un tirage ; on le
  // recoupe ici pour que la ligne ne dépende que de ce qui est à l'écran.
  const receptionNote = listReceptionOrder && articleSort === 'published' && !randomView && !searchQuery;
  const randomButton = canRandomView(filter) && !searchQuery ? {
    icon: <ShuffleIcon />,
    label: t(online || randomView ? 'articleList.random' : 'articleList.randomOffline'),
    // La phrase hors ligne n'a sa place que dans l'infobulle : affichée, elle
    // sortait les boutons voisins de la barre.
    text: t('articleList.random'),
    active: randomView,
    pressed: randomView,
    disabled: !online && !randomView,
    onClick: () => useFeedStore.getState().setRandomView(!randomView),
  } : null;
  // Tout ce qui change le contenu de la ligne : elle se mesure sur ce qu'elle porte,
  // et sans ceci, un bouton revenu après une recherche la ferait déborder.
  const actionRowRef = useRef<HTMLDivElement>(null);

  // Barre personnalisable (Préférences → Mise en page), desktop seulement :
  // `shown` rend toujours vrai ailleurs. Masquer RETIRE ; les séparateurs
  // suivent les groupes réellement affichés (`separatorsBefore`).
  const shown = useToolbarShown();
  const listBarShown = shown('listBar');
  // ☰ de secours (L-10) : voir son rendu, au-dessus du corps de la liste.
  const sidebarRescue = isDesktop && !listBarShown && !sidebarVisible;
  const showSearchBtn = shown('search');
  const showUnreadBtn = shown('unreadFilter');
  const showRandomBtn = !!randomButton && shown('random');
  const showStarredBtn = shown('starredFilter');
  const showMarkAllBtn = canMarkAll && shown('markAllRead');
  // Confirmation éteinte : « Tout lu » agit aussitôt, sans la question où se
  // choisit l'âge. La flèche l'ouvre.
  const markAllBtn = (
    <>
      <ToolbarBtn icon={<MarkAllReadIcon />} label={t('articleList.markAllRead')} onClick={handleMarkAllRead} />
      {!confirmMarkAllRead && <ToolbarBtn iconOnly icon={<ChevronDownIcon />} label={t('articleList.markOlder')} onClick={handleMarkOlder} />}
    </>
  );
  const optShown = {
    source: shown('optSource'), favicons: shown('optFavicons'),
    dateSep: shown('optDateSeparators'), serverBar: shown('optServerBar'),
  };
  // Un tirage et une recherche ont leur propre ordre : rien à proposer. Les
  // autres vues, favoris et « À lire plus tard » compris, le suivent.
  const canOrder = !randomView && !searchQuery;
  const ownOrder = !!(selectedFeed && feedOverride(feedSettings, activeServerId, selectedFeed.id).order);
  const orderChoices = useOrderChoices({ order, own: ownOrder });
  const showOrder = canOrder && shown('optOrder');
  const anyOption = optShown.source || optShown.favicons || optShown.dateSep || optShown.serverBar || showOrder;
  const showDensity = shown('density');
  const showLayout = shown('layout');
  const anyFilter = showUnreadBtn || showRandomBtn || showStarredBtn;
  const anyAction = showSearchBtn || anyFilter || showMarkAllBtn;
  const [, sep3Filters, sep3MarkAll] = separatorsBefore([showSearchBtn, anyFilter, showMarkAllBtn]);
  const [, sep2MarkAll] = separatorsBefore([showSearchBtn || anyFilter, showMarkAllBtn]);

  const toggleUnreadFilter = () => useFeedStore.getState().setUnreadFilter(filter !== 'unread');
  const toggleStarredFilter = () => useFeedStore.getState().setFilter(filter === 'starred' ? 'all' : 'starred');
  const toggleSource = isInFeed ? toggleShowSourceInFeed : toggleShowSourceInAll;

  // Chaque bouton de la barre, masqué ou non, a sa commande dans la palette
  // (`toolbarCommands.ts`) : mêmes conditions que le bouton, même gestionnaire.
  const optionLabel = (key: string) => t('app.labelValue', { label: t('articleList.viewOptions'), value: t(key) });
  const densityModes: Array<[string, string]> = [['preview', 'viewMode.preview'], ['simple', 'viewMode.standard'], ['compact', 'viewMode.compact']];
  useToolbarCommands(() => {
    const offers: ToolbarOffer[] = [
      // Pas « Non lus » / « Favoris » : ce sont aussi les noms des vues, et un
      // filtre masqué ne montre son état nulle part ailleurs.
      { command: 'unreadFilter', item: 'unreadFilter', label: t(filter === 'unread' ? 'palette.filterUnreadOff' : 'palette.filterUnreadOn') },
      { command: 'starredFilter', item: 'starredFilter', label: t(filter === 'starred' ? 'palette.filterStarredOff' : 'palette.filterStarredOn') },
      { command: 'optSource', item: 'optSource', label: optionLabel('articleList.feedSource') },
      { command: 'optFavicons', item: 'optFavicons', label: optionLabel('articleList.listFavicons') },
      { command: 'optDateSeparators', item: 'optDateSeparators', label: optionLabel('articleList.dateSeparators') },
      { command: 'optServerBar', item: 'optServerBar', label: optionLabel('articleList.serverBar') },
    ];
    // Comme les filtres : le libellé dit l'effet. « Aléatoire » tout court, une
    // fois dans le tirage, en faisait sortir sans le dire.
    if (randomButton && !randomButton.disabled) offers.push({ command: 'random', item: 'random', label: t(randomView ? 'palette.randomOff' : 'palette.randomOn') });
    // Pas le choix en cours, ni un tri sans effet.
    if (canOrder) {
      const { order: byOrder, sort: bySort } = orderChoices;
      for (const o of byOrder.options) {
        if (o.value !== byOrder.value) offers.push({ command: `order:${o.value}`, item: 'optOrder', label: t('app.labelValue', { label: byOrder.label, value: o.label }) });
      }
      for (const o of bySort.options) {
        if (!bySort.inert && o.value !== bySort.value) offers.push({ command: `sort:${o.value}`, item: 'optOrder', label: t('app.labelValue', { label: bySort.label, value: o.label }) });
      }
    }
    if (canMarkAll) {
      offers.push({ command: 'markAllRead', item: 'markAllRead', label: t('articleList.markAllRead') });
      offers.push({ command: 'markOlder', item: 'markAllRead', label: t('articleList.markOlder') });
    }
    if (!gridLayout) {
      // Pas la densité déjà active : la proposer ne ferait rien.
      for (const [mode, key] of densityModes) {
        if (mode !== viewMode) offers.push({ command: `density:${mode}`, item: 'density', label: t('app.labelValue', { label: t('articleList.displayMode'), value: t(key) }) });
      }
    }
    return offers;
  }, (command) => {
    if (command === 'unreadFilter') toggleUnreadFilter();
    else if (command === 'starredFilter') toggleStarredFilter();
    else if (command === 'random') randomButton?.onClick();
    else if (command === 'markAllRead') handleMarkAllRead();
    else if (command === 'markOlder') handleMarkOlder();
    else if (command === 'optSource') toggleSource();
    else if (command === 'optFavicons') toggleShowListFavicons();
    else if (command === 'optDateSeparators') toggleDateSep();
    else if (command === 'optServerBar') toggleTopbar();
    else if (command.startsWith('order:')) chooseListOrder(command.slice('order:'.length) as ArticleOrder);
    else if (command.startsWith('sort:')) chooseSort(command.slice('sort:'.length) as ArticleSort);
    else if (command.startsWith('density:')) useUiStore.getState().setViewMode(command.slice('density:'.length));
  });

  // `randomView` : en 2 colonnes, la pastille du tirage (`RandomChip`) partage la ligne.
  // Le titre et le compte de non-lus aussi : un autre titre déplace le passage
  // à la ligne sans changer la taille de la barre, et les traits orphelins
  // restaient marqués selon l'ancien (relecture 1.9.0).
  // Le compte des non-lus, en chiffres tabulaires : seule sa LONGUEUR change la
  // place qu'il prend. Remesurer la barre à chaque marquage forçait deux mises
  // en page de toute la liste (120 ms chacune dans WebKit, mille lignes ; MIN-5).
  // `sidebarVisible` : le bouton « afficher la barre latérale » entre dans la
  // barre quand le tiroir de la tablette se referme, sans que la liste change
  // de largeur (aucun `ResizeObserver`).
  useToolbarFold(actionRowRef, [t('articleList.search'), t('articleList.random'), !!randomButton, canMarkAll, is2Panel, layout, shown, randomView, heading, headerUnread ? String(headerUnread).length : 0, !!searchQuery, sidebarVisible]);
  // Une bande dit combien d'articles porte sa date, pas combien sont montés.
  const allDatesRef = useRef<DateGrouping | null>(null);
  const groupTotals = useMemo(() => {
    allDatesRef.current = groupByDateReusing(articles, datesDay, allDatesRef.current, groupByDate);
    return new Map(allDatesRef.current.groups.map((g) => [g.key, g.articles.length]));
  }, [articles, datesDay]);

  // Une liste vide ne veut dire « il n'y a plus rien » que si le flux est
  // épuisé. Vidée alors que `continuation` promet une page suivante, elle
  // affichait « tout est lu » — en vert, en grand, comme une réussite —
  // au-dessus d'articles qui attendaient encore sur le serveur.
  //
  // ⚠️ La première correction rendait le squelette dans ce cas : un squelette
  // que RIEN ne pouvait terminer (voir `listBodyState`). L'état neutre
  // `empty-more` le remplace : il ne prétend rien et propose la page suivante.
  const bodyState = listBodyState({
    loading,
    articleCount: articles.length,
    hasContinuation,
    searching: !!searchQuery,
    scanning: searchScan.running,
    failed: listFailed,
  });
  // Le bouton « charger la suite » de l'état vide neutre reste inactif tant
  // qu'un clic ne peut pas agir sans risque — page déjà en vol, ou vue encore
  // en cours de revalidation depuis un hit du cache mémoire (voir
  // `canLoadMore` : cliquer dans cette fenêtre perdrait la course contre
  // `loadArticles` et jetterait le travail du clic).
  const loadMoreBusy = !canLoadMore({ hasContinuation, loadingMore, revalidating });
  // Les articles prennent la place de « Afficher la liste gardée » : un appui
  // parti pour lui (réponse arrivée juste avant le doigt, second appui) en
  // ouvrait un, qui passait lu. Sa place seule reste sans effet un instant.
  const slowGoneRef = useRef<{ at: number; box: DOMRect } | null>(null);
  const slowButtonRef = useCallback((el: HTMLButtonElement) => {
    slowGoneRef.current = null;
    return () => { slowGoneRef.current = { at: performance.now(), box: el.getBoundingClientRect() }; };
  }, []);
  const dropStrayTap = (e: ReactMouseEvent) => {
    const gone = slowGoneRef.current;
    if (!gone || e.detail === 0 || performance.now() - gone.at > STRAY_TAP_MS) return; // detail 0 : clavier
    const { left, right, top, bottom } = gone.box;
    if (e.clientX < left - STRAY_TAP_EDGE || e.clientX > right + STRAY_TAP_EDGE
      || e.clientY < top - STRAY_TAP_EDGE || e.clientY > bottom + STRAY_TAP_EDGE) return;
    e.preventDefault();
    e.stopPropagation();
  };
  /** Charge la liste à jour et la remonte : bandeau des nouveautés, liste gardée. */
  function loadNewFromTop() {
    void loadNewArticles();
    // La liste relue finira de remonter à son arrivée (plus haut).
    toTopOnArrivalRef.current = { key: scrollKeyRef.current, list: useFeedStore.getState().articles };
    // Le bouton disparaît avec le clic : sans ce focus, le clavier
    // retombe sur `<body>` (M1, revue finale). `preventScroll` — le
    // `scrollTo` juste après fait déjà remonter la liste.
    listRef.current?.focus({ preventScroll: true });
    listRef.current?.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }
  const newPlacement = newArticlesPlacement({ order, randomView, empty: articles.length === 0, hasContinuation });
  const endOfListMarkAll = showEndOfListMarkAll({
    hasContinuation: hasContinuation || hiddenRows > 0,
    loading,
    loadingMore,
    searchQuery,
    filter,
    articles,
  });

  return (
    <div className="article-list h-full flex flex-col overflow-x-hidden" style={{ background: 'var(--panel-bg)' }}>
      {menuArticle && articleMenu && (
        <ArticleContextMenu
          article={menuArticle}
          isReadLater={!!menuArticle.labels?.includes(READ_LATER_LABEL)}
          canMarkRange={canMarkAll}
          x={articleMenu.x}
          y={articleMenu.y}
          sheet={isMobile}
          onClose={closeArticleMenu}
          onOpenSource={() => openArticleAtSource(menuArticle, selectArticleAtSource)}
          onToggleRead={() => { void toggleRead(menuArticle); }}
          onMarkRange={(direction) => {
            // Le menu se ferme derrière ce clic : l'article est capturé ici,
            // il ne sera plus atteignable par `menuArticle` ensuite.
            if (markAllReadAction(confirmMarkAllRead) === 'ask' && !savedList) {
              setAsk({ kind: direction, article: menuArticle });
              return;
            }
            void markReadRelative(menuArticle, entryDirection(direction, order));
          }}
          onToggleStar={() => { void toggleStar(menuArticle); }}
          onToggleReadLater={() => { void toggleReadLater(menuArticle); }}
          onLabels={() => setLabelPick(articleMenu)}
          onCopyLink={() => { void copyArticleLink(menuArticle.url); }}
          onShare={() => { void shareArticle(menuArticle, t); }}
        />
      )}
      {pickArticle && labelPick && (
        <div className="contents" {...labelEcho}>
          <LabelPicker article={pickArticle} open onClose={closeLabelPick} at={labelPick} />
        </div>
      )}
      {/* Header — barre entière masquée (desktop), il ne reste que la zone de
          recherche, et seulement quand une recherche est ouverte ou active. */}
      {(listBarShown || searchOpen || !!searchQuery) && (
      <div
        className="article-list-header flex-shrink-0"
        style={{
          background: 'var(--panel-header-bg)',
          borderBottom: '1px solid var(--panel-border)',
        }}
      >
        {isMobile ? (
          /* ── Mobile: single row — title + icons spread across free space ── */
          <div className="relative px-2 py-1.5 flex items-center gap-1">
            {!sidebarVisible && (
              <button
                onClick={toggleSidebar}
                className="p-1.5 -ml-1 rounded transition-colors hover-tint flex-shrink-0"
                style={{ color: 'var(--list-summary)' }}
                title={t('sidebar.showSidebar')}
                aria-label={t('sidebar.showSidebar')}
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5M3.75 17.25h16.5" />
                </svg>
              </button>
            )}
            <h2 dir="auto" className={`text-[15px] ${headingClass} ${searchQuery ? 'leading-tight max-w-[124px]' : ''}`} title={heading} style={{ color: 'var(--list-title)' }}>
              {heading}
            </h2>
            {!searchQuery && <HeaderUnread count={headerUnread} />}
            <div className="flex-1 flex items-center">
              <ToolbarBtn flex1 iconOnly icon={<SearchIcon />} label={t('articleList.search')} onClick={() => setSearchOpen(true)} />
              <ToolbarBtn flex1 iconOnly icon={<MarkUnreadIcon />} label={t('articleList.unread')} active={filter === 'unread'} pressed={filter === 'unread'}
                onClick={toggleUnreadFilter} />
              {randomButton && <ToolbarBtn flex1 iconOnly {...randomButton} />}
              <ToolbarBtn flex1 iconOnly icon={<StarIcon filled={filter === 'starred'} />} label={t('articleList.starred')} active={filter === 'starred'} pressed={filter === 'starred'}
                onClick={toggleStarredFilter} />
              {canMarkAll && (
                <ToolbarBtn flex1 iconOnly icon={<MarkAllReadIcon />} label={t('articleList.markAllRead')} onClick={handleMarkAllRead} />
              )}
              <ToolbarBtn flex1 iconOnly icon={<OptionsIcon />} label={t('articleList.viewOptions')} active={optionsOpen} sheetOpen={optionsOpen}
                onClick={() => setOptionsOpen((o) => !o)} />
            </div>

            {/* Feuille du bas plutôt que menu ancré : ancré, il s'ouvrait en
                haut de l'écran, hors de portée du pouce. */}
            <BottomSheet
              open={optionsOpen}
              onClose={() => setOptionsOpen(false)}
              title={t('articleList.viewOptions')}
            >
              <SheetRow icon={<SourceGlyph />} label={t('articleList.feedSource')} active={showSource}
                onClick={isInFeed ? toggleShowSourceInFeed : toggleShowSourceInAll} />
              <SheetRow icon={<FaviconGlyph />} label={t('articleList.listFavicons')} active={showListFavicons}
                onClick={toggleShowListFavicons} />
              <SheetRow icon={<DateGlyph />} label={t('articleList.dateSeparators')} active={dateSepActive}
                onClick={toggleDateSep} />
              <SheetRow icon={<TopbarGlyph on={topbarVisible} />} label={t('articleList.serverBar')} active={topbarVisible}
                onClick={toggleTopbar} />
              {canMarkAll && !confirmMarkAllRead && (
                <>
                  <SheetDivider />
                  <SheetRow icon={<MarkAllReadIcon />} label={t('articleList.markOlder')}
                    onClick={() => { setOptionsOpen(false); handleMarkOlder(); }} />
                </>
              )}

              {!gridLayout && (
                <>
                  <SheetDivider />
                  <div className="px-4 py-3 flex items-center justify-between gap-2">
                    <span className="text-[15px] font-medium" style={{ color: 'var(--list-title)' }}>{t('articleList.displayMode')}</span>
                    <ViewModeSwitcher />
                  </div>
                </>
              )}
              {canOrder && <OrderRows order={order} own={ownOrder} />}
            </BottomSheet>
          </div>
        ) : !listBarShown ? null : is2Panel ? (
          /* ── 2-panel: single unified toolbar ── */
          <div ref={actionRowRef} className="list-actions px-3 py-2 flex items-center gap-2 min-h-[48px]">
            {!sidebarVisible && (
              <button
                onClick={toggleSidebar}
                className="p-1.5 rounded transition-colors hover-tint flex-shrink-0"
                style={{ color: 'var(--list-summary)' }}
                title={t('sidebar.showSidebar')}
                aria-label={t('sidebar.showSidebar')}
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5M3.75 17.25h16.5" />
                </svg>
              </button>
            )}

            {/* 6rem : le titre ne se réduit pas à rien avant que la ligne déborde.
                `data-fold-title` : court et coupé, il fait céder des mots aux boutons. */}
            <div className="min-w-[6rem] flex items-center gap-2">
              <h2 data-fold-title={searchQuery ? undefined : ''} dir="auto" className={`text-[16px] ${headingClass} ${searchQuery ? 'leading-tight' : ''}`} title={heading} style={{ color: 'var(--list-title)' }}>
                {heading}
              </h2>
              {!searchQuery && <HeaderUnread count={headerUnread} />}
              {randomView && !showRandomBtn && <RandomChip onExit={focusList} />}
            </div>

            {anyAction && (
              <>
                <div data-toolbar-sep="" className="w-px h-4 mx-1 flex-shrink-0" style={{ background: 'var(--panel-border)' }} />

                {/* Inline toolbar actions */}
                <div className="flex items-center gap-0.5 flex-shrink-0">
                  {showSearchBtn && <ToolbarBtn cede={1} icon={<SearchIcon />} label={t('articleList.search')} shortcut="F" onClick={() => setSearchOpen(true)} />}
                  {showUnreadBtn && <ToolbarBtn icon={<MarkUnreadIcon />} label={t('articleList.unread')} active={filter === 'unread'} pressed={filter === 'unread'}
                    onClick={toggleUnreadFilter} />}
                  {showRandomBtn && randomButton && <ToolbarBtn cede={2} {...randomButton} />}
                  {showStarredBtn && <ToolbarBtn icon={<StarIcon filled={filter === 'starred'} />} label={t('articleList.starred')} active={filter === 'starred'} pressed={filter === 'starred'}
                    onClick={toggleStarredFilter} />}
                  {sep2MarkAll && <ToolbarSep />}
                  {showMarkAllBtn && markAllBtn}
                </div>
              </>
            )}

            <div className="flex-1" />

            <div className="flex items-center gap-1.5 flex-shrink-0">
              {/* Les quatre bascules d'affichage et l'ordre forment un groupe, comme la
                  densité et la disposition en ont déjà un. Vide, la piste
                  n'est pas rendue : son fond resterait seul à l'écran. */}
              {anyOption && (
                <div className="option-track">
                  {optShown.source && (
                    <SourceToggle
                      active={showSource}
                      onClick={toggleSource}
                      tooltip={isInFeed ? t('articleList.sourceToggleFeed') : t('articleList.sourceToggleAll')}
                    />
                  )}
                  {optShown.favicons && <FaviconToggle />}
                  {optShown.dateSep && <DateSepToggle active={dateSepActive} onClick={toggleDateSep} />}
                  {optShown.serverBar && <TopbarToggle />}
                  {showOrder && <OrderButton order={order} own={ownOrder} />}
                </div>
              )}
              {!gridLayout && showDensity && <ViewModeSwitcher />}
              {isDesktop && showLayout && <LayoutToggle overridden={feedLayoutOverride} />}
            </div>
          </div>
        ) : (
          /* ── 3-panel: compact two-row layout (title row + actions row) ── */
          <>
            {/* Le titre garde 8rem : dans une colonne de liste étroite (~340 px
                à 1 280 px de large), les dix bascules prenaient toute la place
                et « BleepingComputer » devenait « B ». Les bascules passent
                alors sur une seconde ligne, alignées à droite. */}
            <div className="px-3 py-2 flex flex-wrap items-center gap-x-2 gap-y-1.5">
              {!sidebarVisible && (
                <button
                  onClick={toggleSidebar}
                  className="p-1.5 rounded transition-colors hover-tint flex-shrink-0"
                  style={{ color: 'var(--list-summary)' }}
                  title={t('sidebar.showSidebar')}
                  aria-label={t('sidebar.showSidebar')}
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5M3.75 17.25h16.5" />
                  </svg>
                </button>
              )}

              <div className="min-w-[8rem] flex-1 flex items-center gap-2">
                <h2 dir="auto" className={`text-[16px] ${headingClass}`} title={heading} style={{ color: 'var(--list-title)' }}>
                  {heading}
                </h2>
                {!searchQuery && <HeaderUnread count={headerUnread} />}
                {randomView && !showRandomBtn && <RandomChip onExit={focusList} />}
              </div>

              {/* Texte agrandi : plus larges que la colonne, ces groupes passent à la ligne. */}
              {(anyOption || showDensity || showLayout) && (
                <div className="flex flex-wrap items-center justify-end gap-1.5 ml-auto">
                  {anyOption && (
                    <div className="option-track">
                      {optShown.source && (
                        <SourceToggle
                          active={showSource}
                          onClick={toggleSource}
                          tooltip={isInFeed ? t('articleList.sourceToggleFeed') : t('articleList.sourceToggleAll')}
                        />
                      )}
                      {optShown.favicons && <FaviconToggle />}
                      {optShown.dateSep && <DateSepToggle active={showDateSeparators} onClick={toggleDateSeparators} />}
                      {optShown.serverBar && <TopbarToggle />}
                      {showOrder && <OrderButton order={order} own={ownOrder} />}
                    </div>
                  )}
                  {showDensity && <ViewModeSwitcher />}
                  {showLayout && <LayoutToggle overridden={feedLayoutOverride} />}
                </div>
              )}
            </div>

            {/* À la ligne si la place manque : à 340 px, largeur par défaut de la
                colonne, « Tout lu » sortait de la barre dans six langues, et rien
                ne le remplace. */}
            {/* Sans aucun bouton, la rangée n'est pas rendue : son filet du
                haut resterait seul, une bande vide sous le titre. */}
            {anyAction && (
            <div ref={actionRowRef} className="list-actions pl-2 pr-0.5 py-1 flex items-center gap-0.5" style={{ borderTop: '1px solid var(--panel-border)' }}>
              {/* Rechercher cède son mot d'abord, Aléatoire ensuite, et seulement si
                  la ligne déborde (`useToolbarFold`) : à 340 px, largeur par défaut,
                  ils en faisaient sortir « Tout lu ». */}
              {showSearchBtn && <ToolbarBtn cede={1} icon={<SearchIcon />} label={t('articleList.search')} shortcut="F" onClick={() => setSearchOpen(true)} />}
              {sep3Filters && <ToolbarSep />}
              {showUnreadBtn && <ToolbarBtn icon={<MarkUnreadIcon />} label={t('articleList.unread')} active={filter === 'unread'} pressed={filter === 'unread'}
                onClick={toggleUnreadFilter} />}
              {showRandomBtn && randomButton && <ToolbarBtn cede={2} {...randomButton} />}
              {showStarredBtn && <ToolbarBtn icon={<StarIcon filled={filter === 'starred'} />} label={t('articleList.starred')} active={filter === 'starred'} pressed={filter === 'starred'}
                onClick={toggleStarredFilter} />}
              {sep3MarkAll && <ToolbarSep />}
              {showMarkAllBtn && markAllBtn}
            </div>
            )}
          </>
        )}

        {/* Search bar (expandable) */}
        {searchOpen && (
          <SearchBar
            ref={searchInputRef}
            value={searchValue}
            scope={searchScope}
            mobile={isMobile}
            topRule={listBarShown}
            onChange={setSearchValue}
            onSubmit={() => runSearch(searchValue)}
            onClose={handleClearSearch}
          />
        )}

        {/* Recherches récentes — seulement quand le champ est vide, sinon elles
            recouvriraient ce que l'utilisateur est en train de taper. */}
        {searchOpen && !searchValue.trim() && history.length > 0 && (
          <div
            ref={recentSearchesRef}
            className="px-3 pb-2 pt-2 flex flex-wrap items-center gap-1.5"
            style={{ borderTop: '1px solid var(--panel-border)' }}
          >
            <span
              className="text-[10px] font-semibold uppercase tracking-wider mr-0.5"
              style={{ color: 'var(--list-time)' }}
            >
              {t('articleList.recentSearches')}
            </span>
            {history.map((q) => (
              <span
                key={q}
                className="inline-flex items-center rounded-full text-[11px]"
                style={{ background: 'var(--list-active)', color: 'var(--list-title)' }}
              >
                <button
                  type="button"
                  onClick={() => { setSearchValue(q); runSearch(q); }}
                  className="pl-2.5 pr-1 py-1 rounded-l-full"
                >
                  {q}
                </button>
                <button
                  type="button"
                  data-forget-search
                  onClick={() => {
                    const index = history.indexOf(q);
                    forgetSearch(activeServerId, q);
                    const remaining = loadSearchHistory(activeServerId);
                    forgetFocus.current = focusAfterForget(index, remaining.length);
                    setHistory(remaining);
                  }}
                  className="pr-2 pl-0.5 py-1 rounded-r-full opacity-50 hover:opacity-100 transition-opacity"
                  aria-label={t('app.labelValue', { label: t('articleList.forgetSearch'), value: q })}
                  title={t('articleList.forgetSearch')}
                >
                  <svg className="w-2.5 h-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Search indicator */}
        {searchQuery && !searchOpen && (
          <div
            className="px-3 py-1 flex items-center gap-2"
            style={{ ...(listBarShown ? { borderTop: '1px solid var(--panel-border)' } : {}), background: 'var(--accent-glow)' }}
          >
            <svg className="w-3 h-3 flex-shrink-0" style={{ color: 'var(--accent)' }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
            </svg>
            <span className="text-[11px] flex-1 truncate" style={{ color: 'var(--accent)' }}>
              {searchQuery}
            </span>
            <SaveSearchButton className="p-0.5 rounded transition-colors hover-tint" color="var(--accent)" />
            <button
              onClick={handleClearSearch}
              aria-label={t('articleList.clearSearch')}
              title={t('articleList.clearSearch')}
              className="p-0.5 rounded transition-colors hover-tint"
              style={{ color: 'var(--accent)' }}
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        )}
      </div>
      )}

      {/* La question, quand le réglage la demande. Le titre porte le COMPTE et
          le périmètre : c'est ce qui distingue une action d'un filtre au
          moment précis où la confusion se produit (issue #17). */}
      <ConfirmDialog
        open={!!ask}
        title={
          ask?.kind === 'above' ? t('dialog.markAboveTitle')
            : ask?.kind === 'below' ? t('dialog.markBelowTitle')
              : toMark ? t('dialog.markAllTitle', { count: toMark })
                : t(askDays ? 'dialog.markOlderTitle' : 'dialog.markAllTitleAll')
        }
        message={title}
        // Une autre vue ouverte dessous : la question gardait l'ancien nombre
        // sous le nouveau nom.
        subject={currentView}
        // L'avertissement ne vaut que pour le vidage complet : une plage est
        // annulable par `markReadRelative`, qui connaît ses identifiants.
        warning={ask?.kind === 'all' && (toMark >= UNDO_CAP || markAllUnsure === 'capped')
          ? t('dialog.markAllNoUndo', { count: UNDO_CAP })
          : undefined}
        confirmLabel={t('dialog.markAllConfirm')}
        // La boîte reste tant que l'action tourne — elle montre alors qu'elle
        // travaille — et se ferme quand c'est fait.
        onConfirm={async () => {
          if (ask?.kind === 'above' || ask?.kind === 'below') {
            await markReadRelative(ask.article, entryDirection(ask.kind, order));
          } else {
            await markAllAsRead(askDays);
          }
          setAsk(null);
        }}
        onCancel={() => {
          if (ask?.kind === 'all') useFeedStore.getState().cancelMarkAllUndo();
          setAsk(null);
        }}
      >
        {ask?.kind === 'all' && (
          <MarkAllScope days={ask.days} onChange={(days) => setAsk({ kind: 'all', days })} total={totalKnown ? everyUnread : null} older={markAllOlder} waiting={!markAllUnsure} />
        )}
      </ConfirmDialog>

      <SearchScanBar
        scan={searchScan}
        results={searchResults.length}
        includesRead={filter === 'unread'}
        // Au doigt, pas d'infobulle : un long nom de flux coupé dans le titre se
        // lit ici en entier (la recherche, elle, est dans le champ).
        scope={isDesktop ? null : searchedView}
        onStop={stopSearch}
        onRetry={retrySearch}
      />

      {/* ☰ de secours (L-10, 1.9.0). Sur desktop, masquer la barre de la liste
          emporte son ☰ ; si la barre latérale est fermée elle aussi, plus rien
          ne la rouvre sans clavier (`b`, palette) — un iPad en paysage est un
          desktop. Seulement dans ce cas. Ancre de hauteur nulle : la liste
          commence toujours tout en haut, le bouton se pose dans le rail que
          le corps de la liste lui réserve à gauche (`.list-body--rail`, A-3 :
          posé sur la première ligne, il en recouvrait la pastille « non lu »),
          sous la zone de recherche si elle est ouverte. */}
      {sidebarRescue && (
        <div className="list-sidebar-reveal-anchor">
          <button
            type="button"
            // Le bouton disparaît avec le clic : le focus passe dans la barre
            // latérale qu'il ouvre, sinon il retombe sur `<body>`.
            onClick={() => { flushSync(toggleSidebar); focusSidebar(); }}
            className="list-sidebar-reveal list-sidebar-reveal--rail"
            title={t('sidebar.showSidebar')}
            aria-label={t('sidebar.showSidebar')}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5M3.75 17.25h16.5" />
            </svg>
          </button>
        </div>
      )}

      {/* List */}
      <div
        ref={listRef}
        data-article-scroll
        onClickCapture={dropStrayTap}
        tabIndex={-1}
        className={`flex-1 overflow-y-auto overflow-x-hidden nice-scroll relative outline-none${sidebarRescue ? ' list-body--rail' : ''}`}
        // Les séparateurs de date descendent sous le bandeau tant qu'il
        // s'affiche, au lieu d'être recouverts (`newArticlesOffsetStyle`).
        style={{ ...newArticlesOffsetStyle(newArticlesBannerShown), ...listThumbStyle(listThumbWidth) } as CSSProperties}
      >
        <NewArticlesBanner
          enabled={showNewArticlesPill || !!savedList}
          label={savedNotice ? t('articleList.savedListUpdate') : undefined}
          count={showNewArticlesPill ? newArticlesBannerCount : 0}
          placement={newPlacement}
          onClick={() => {
            if (newPlacement !== 'above' && !savedNotice) {
              if (newPlacement === 'below') void showArrivalsBelow();
              else dismissNewArticles();
              listRef.current?.focus({ preventScroll: true });
              return;
            }
            loadNewFromTop();
          }}
          onDismiss={savedNotice ? () => {
            setSavedNoticeClosed(true);
            listRef.current?.focus({ preventScroll: true });
          } : dismissNewArticles}
        />
        {/* Montée en permanence : une région qui naît avec son texte n'est
            souvent pas annoncée. */}
        <div className="sr-only" role="status">{bodyState === 'skeleton' && loading && serverSlow ? t('emptyState.serverSlow') : ''}</div>
        {/* Pull-to-refresh spinner */}
        {(pull > 0 || refreshing) && (
          <div className="absolute left-0 right-0 top-0 z-20 flex justify-center pointer-events-none">
            <div
              className="mt-1.5 w-7 h-7 rounded-full flex items-center justify-center"
              style={{
                transform: `translateY(${Math.max(0, pull - 30)}px)`,
                opacity: refreshing ? 1 : Math.min(1, pull / PULL_TRIGGER),
                transition: (pull > 0 && !refreshing) ? 'none' : 'all 0.25s ease',
              }}
            >
              <svg
                className={`w-5 h-5 ${refreshing ? 'animate-spin' : ''}`}
                style={{ color: 'var(--accent)', transform: refreshing ? undefined : `rotate(${pull * 4}deg)` }}
                fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
            </div>
          </div>
        )}
        <div style={{ transform: pull ? `translateY(${pull}px)` : undefined, transition: (pull > 0 && !refreshing) ? 'none' : 'transform 0.25s ease' }}>
        {/* Le réglage demande la date de publication mais cette liste est dans
            l'ordre de réception (sens « anciens d'abord », vue qui a renoncé au
            tri, liste préparée hors ligne) : on le dit, sans bouton. Rien
            n'est rendu sinon, donc aucun décalage. Texte simple, pas d'alerte. */}
        {bodyState === 'rows' && receptionNote && (
          <div
            className="edge-px-4 py-1.5 text-[11px]"
            style={{ color: 'var(--list-time)', borderBottom: '1px solid var(--panel-border)' }}
          >
            {t('articleList.receptionOrderNote')}
          </div>
        )}
        {bodyState === 'skeleton' ? (
          // La grille n'a pas de densité : ses lignes d'attente gardent la vignette.
          <>
            {loading && serverSlow && (
              <EmptyState
                filter={filter}
                searchQuery={searchQuery}
                scoped={!!selectedFeed}
                failed={false}
                slow={serverSlow}
                actionRef={slowButtonRef}
                onRetry={() => {
                  listRef.current?.focus({ preventScroll: true });
                  void useFeedStore.getState().showSavedList();
                }}
                awaitingPage={false}
                loadMoreBusy={false}
                onLoadMore={() => {}}
              />
            )}
            <ListSkeleton viewMode={gridLayout ? 'preview' : viewMode} />
          </>
        ) : bodyState === 'empty' || bodyState === 'empty-more' || bodyState === 'failed' ? (
          <EmptyState
            filter={filter}
            searchQuery={searchQuery}
            scoped={!!selectedFeed}
            failed={bodyState === 'failed'}
            refused={serverRefused}
            onRetry={() => {
              // « Nouveau tirage » et « Réessayer » disparaissent sous le
              // squelette : le focus passe à la liste, comme au pied du tirage.
              listRef.current?.focus({ preventScroll: true });
              const { loadArticles, loadSubscriptions, subscriptions } = useFeedStore.getState();
              void loadArticles();
              // Première ouverture ratée : la barre latérale est vide aussi.
              if (bodyState === 'failed' && !subscriptions.length) void loadSubscriptions();
            }}
            awaitingPage={bodyState === 'empty-more'}
            loadMoreBusy={loadMoreBusy}
            onLoadMore={() => { void loadMore(); }}
            random={randomView}
          />
        ) : gridLayout && !gridDateSeparators ? (
          /* Grid, default: one continuous gallery, no date bands. */
          <div className={gridClassName(gridCardFill)} style={gridStyle}>
            {shownArticles.map(renderCard)}
          </div>
        ) : (
          /* La clé vient du groupe, jamais de sa position : `${label}-${index}`
             changeait la clé de toutes les bandes suivantes dès qu'une bande se
             vidait, et React remontait leurs sous-arbres entiers — les lignes
             remontées rejouant leur animation d'entrée (voir `DateGroup.key`). */
          groups.map((group) => (
            <div key={group.key}>
              {dateSepActive && !randomView && (
                <DateSeparator label={group.label} count={groupTotals.get(group.key) ?? group.articles.length} />
              )}
              {gridLayout ? (
                <div className={gridClassName(gridCardFill)} style={gridStyle}>
                  {group.articles.map(renderCard)}
                </div>
              ) : (
                group.articles.map((article) => (
                  <ListArticleRow
                    key={article.id}
                    article={article}
                    viewMode={viewMode}
                    showSource={showSource}
                    rowActions={rowActions}
                    favicon={showListFavicons ? iconByFeedId.get(article.sourceId) ?? null : undefined}
                    staggerIndex={staggerById.get(article.id)}
                    active={selectedArticle?.id === article.id}
                    searchTerms={searchTerms}
                    touch={!isDesktop}
                    age={ageOf(article)}
                    handlers={rowHandlers}
                  />
                ))
              )}
            </div>
          ))
        )}
        {loadingMore && (
          <div className="edge-px-3 py-3 text-center text-xs" style={{ color: 'var(--list-summary)' }}>
            {t('articleList.loading')}
          </div>
        )}
        {bodyState === 'rows' && randomView && (
          <div
            className="edge-px-6 py-8 text-center"
            style={{ borderTop: '1px solid var(--panel-border)' }}
          >
            <button
              onClick={() => {
                // Le squelette remplace la liste et ce bouton avec elle : sans
                // ce focus, le clavier retombe sur `<body>`. Le tirage repart
                // du haut de lui-même (`randomDraw`).
                listRef.current?.focus({ preventScroll: true });
                void useFeedStore.getState().loadArticles();
              }}
              className="px-3.5 py-2 rounded-full text-xs font-semibold transition-colors"
              style={{
                color: 'var(--accent)',
                background: 'var(--accent-glow)',
                border: '1.5px solid color-mix(in srgb, var(--accent) 30%, transparent)',
              }}
            >
              {t('articleList.randomAgain')}
            </button>
          </div>
        )}
        {bodyState === 'rows' && savedList && !hasContinuation && hiddenRows === 0 && !loadingMore && (
          /* Le bas d'une liste gardée n'est pas la fin de la vue : ni « fin de
             la liste », ni « Tout marquer lu » sur ce qui n'a pas été montré. */
          <div
            className="edge-px-6 py-8 text-center flex flex-col items-center gap-3"
            style={{ borderTop: '1px solid var(--panel-border)' }}
          >
            <p className="text-xs" style={{ color: 'var(--list-summary)' }}>{t('articleList.savedListEnd')}</p>
            {savedList === 'answered' && (
              <button
                onClick={loadNewFromTop}
                className="px-3.5 py-2 rounded-full text-xs font-semibold transition-colors"
                style={{
                  color: 'var(--accent)',
                  background: 'var(--accent-glow)',
                  border: '1.5px solid color-mix(in srgb, var(--accent) 30%, transparent)',
                }}
              >
                {t('articleList.savedListUpdate')}
              </button>
            )}
          </div>
        )}
        {bodyState === 'rows' && endOfListMarkAll && !savedList && !randomView && (
          /* « Marquer lu au défilement » ne marque qu'à la sortie par le haut :
             les derniers articles ne sortent jamais. Ce pied leur donne une
             issue, la même action que la barre d'outils (boîte de confirmation
             et Annuler compris). Voir `showEndOfListMarkAll`. */
          <div
            className="edge-px-6 py-8 text-center flex flex-col items-center gap-3"
            style={{ borderTop: '1px solid var(--panel-border)' }}
          >
            <p className="text-xs" style={{ color: 'var(--list-summary)' }}>
              {t('articleList.endOfList')}
            </p>
            <button
              onClick={handleMarkAllRead}
              className="px-3.5 py-2 rounded-full text-xs font-semibold transition-colors"
              style={{
                color: 'var(--accent)',
                background: 'var(--accent-glow)',
                border: '1.5px solid color-mix(in srgb, var(--accent) 30%, transparent)',
              }}
            >
              {t('articleList.endOfListMarkRead')}
            </button>
          </div>
        )}
        </div>
      </div>
    </div>
  );
}

/* ── Toolbar components ─────────────────────────────────────────── */

/**
 * Compte de non-lus de la vue, à côté du titre. `null` = vue sans compte qui
 * ait un sens ; `0` = vue à jour, on n'affiche rien plutôt qu'un zéro.
 */
function HeaderUnread({ count }: { count: number | null }) {
  const { t } = useTranslation();
  if (!count) return null;
  return (
    <span
      className="unread-badge flex-shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums"
      style={{ color: 'var(--badge-ink, var(--accent))', background: 'var(--badge-bg)' }}
      title={t('articleList.unread')}
    >
      {count}
    </span>
  );
}

/**
 * Le tirage aléatoire en cours, quand son bouton est masqué (Préférences →
 * Mise en page) : rien d'autre ne disait pourquoi la liste n'était plus dans
 * l'ordre. Le toucher fait sortir du tirage — le seul chemin restant hors de
 * la palette, qui n'existe qu'au clavier. Le bouton visible, il se tait : le
 * bouton enfoncé le dit déjà. Le téléphone et la tablette montrent toujours
 * le bouton.
 */
function RandomChip({ onExit }: { onExit: () => void }) {
  const { t } = useTranslation();
  // Le nom accessible commence par le mot affiché (WCAG 2.5.3) : un
  // `aria-label` « Quitter le tirage » l'aurait remplacé, et « Zufällig »
  // n'est pas dans « Zufallsauswahl verlassen ».
  return (
    <button
      type="button"
      className="random-chip"
      // La pastille disparaît avec le clic : le focus passe à la liste, comme
      // au pied du tirage, sinon il retombe sur `<body>`.
      onClick={() => { useFeedStore.getState().setRandomView(false); onExit(); }}
      title={t('palette.randomOff')}
    >
      <ShuffleIcon />
      <span>{t('articleList.random')}</span>
      <span className="sr-only">{t('palette.randomOff')}</span>
      <svg className="random-chip__close" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.4} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
      </svg>
    </button>
  );
}

/** `data-toolbar-sep` : repéré par `useToolbarFold`, masqué s'il reste seul au bout d'une ligne repliée. */
function ToolbarSep() {
  return <div data-toolbar-sep="" className="w-px h-4 mx-0.5" style={{ background: 'var(--panel-border)' }} />;
}

interface ToolbarBtnProps {
  icon: ReactNode;
  label: string;
  /** Le mot affiché, s'il diffère du nom complet. */
  text?: string;
  shortcut?: string;
  onClick?: () => void;
  active?: boolean;
  /** Une bascule : en icône seule, son état ne passerait que par la couleur. */
  pressed?: boolean;
  /** Ouvre une feuille du bas : elle est ouverte, ou non. */
  sheetOpen?: boolean;
  disabled?: boolean;
  iconOnly?: boolean;
  /** Son rang pour céder son mot quand `.list-actions` manque de place. */
  cede?: 1 | 2;
  flex1?: boolean;
}

function ToolbarBtn({ icon, label, text, shortcut, onClick, active, pressed, sheetOpen, disabled, iconOnly, cede, flex1 }: ToolbarBtnProps) {
  return (
    <button
      onClick={onClick}
      aria-pressed={pressed}
      aria-haspopup={sheetOpen === undefined ? undefined : 'dialog'}
      aria-expanded={sheetOpen}
      disabled={disabled}
      className={`flex items-center justify-center gap-1 ${flex1 ? 'flex-1 py-2 [&_svg]:w-[19px] [&_svg]:h-[19px]' : iconOnly ? 'p-1.5' : 'px-2 py-1'} rounded-md text-[11px] transition-colors whitespace-nowrap disabled:opacity-40 ${
        active
          ? ''
          : 'hover-tint'
      }`}
      style={{
        color: active ? 'var(--on-accent)' : 'var(--list-summary)',
        background: active ? 'var(--accent)' : undefined,
      }}
      data-tip={shortcut ? `${label} (${shortcut})` : label}
      // The label is hidden by `iconOnly`, and by CSS on mobile — without this
      // the button has no accessible name at all in those cases.
      aria-label={label}
    >
      {icon}
      {!iconOnly && <span data-cede={cede}>{text ?? label}</span>}
    </button>
  );
}

function SearchIcon() {
  return (
    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
    </svg>
  );
}

function ShuffleIcon() {
  return (
    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 7h3.5c1.6 0 3 .8 3.9 2.1l3.2 5.8c.9 1.3 2.3 2.1 3.9 2.1H21M3 17h3.5c1.3 0 2.5-.6 3.4-1.5M13.1 8.5c.9-.9 2.1-1.5 3.4-1.5H21M18 4l3 3-3 3M18 14l3 3-3 3" />
    </svg>
  );
}

function MarkUnreadIcon() {
  return (
    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75" />
    </svg>
  );
}

function MarkAllReadIcon() {
  return (
    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
    </svg>
  );
}

function StarIcon({ filled }: { filled?: boolean }) {
  return (
    <svg
      className="w-3.5 h-3.5"
      fill={filled ? 'currentColor' : 'none'}
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2}
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z"
      />
    </svg>
  );
}

/* ── Mobile view-options sheet (icons + rows) ───────────────────── */

function OptionsIcon() {
  // Sliders / adjustments — clearer "display options" affordance.
  return (
    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 7h11M18 7h3M3 17h3M10 17h11" />
      <circle cx="16" cy="7" r="2.2" />
      <circle cx="8" cy="17" r="2.2" />
    </svg>
  );
}

function SourceGlyph() {
  return (
    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 6h.008v.008H6V6z" />
    </svg>
  );
}

function FaviconGlyph() {
  return (
    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}>
      <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" />
      <circle cx="12" cy="12" r="3.2" />
    </svg>
  );
}

function DateGlyph() {
  return (
    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5" />
    </svg>
  );
}

function TopbarGlyph({ on }: { on?: boolean }) {
  return (
    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      {on && <path d="M5 4h14a2 2 0 0 1 2 2v2.5H3V6a2 2 0 0 1 2-2z" fill="currentColor" stroke="none" />}
      <path d="M3 8.5h18" />
    </svg>
  );
}

function SheetDivider() {
  return <div className="my-1 h-px mx-2" style={{ background: 'var(--panel-border)' }} />;
}

interface SheetRowProps {
  icon: ReactNode;
  label: string;
  active?: boolean;
  onClick?: () => void;
}

function SheetRow({ icon, label, active, onClick }: SheetRowProps) {
  return (
    <button
      onClick={onClick}
      aria-pressed={!!active}
      className="sheet-row w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors hover-tint"
      style={{ color: active ? 'var(--accent)' : 'var(--list-title)' }}
    >
      <span className="flex-shrink-0">{icon}</span>
      <span className="flex-1 font-medium">{label}</span>
      {active && (
        <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      )}
    </button>
  );
}

/* ── Empty state ────────────────────────────────────────────────── */

/** Durée et marge (px) où un appui à la place du bouton disparu est ignoré. */
const STRAY_TAP_MS = 700;
const STRAY_TAP_EDGE = 24;

interface EmptyStateProps {
  filter: Filter;
  searchQuery: string;
  /** Un flux, une catégorie ou une étiquette est choisi : la recherche ne
   *  couvre pas tout, « Chercher dans tous les flux » a donc un sens. */
  scoped: boolean;
  /** Liste vide parce que le chargement a échoué — voir `listBodyState`. */
  failed: boolean;
  /** FreshRSS a refusé le mot de passe d'API (401 de lui) : le dire. */
  refused?: boolean;
  /** Le serveur tarde (`feedStore.serverSlow`) : le dire, au-dessus des lignes d'attente. */
  slow?: 'kept' | 'none';
  actionRef?: Ref<HTMLButtonElement>;
  onRetry: () => void;
  /** Tirage vide : voir `drawRandomList`. */
  random?: boolean;
  /** Liste vide alors qu'une page reste promise — voir `listBodyState`. */
  awaitingPage: boolean;
  /** Le bouton « charger la suite » doit-il s'afficher occupé/inactif ?
   *  Vrai pendant le chargement ET pendant la revalidation d'arrière-plan
   *  d'une vue déjà peinte par le cache — voir `canLoadMore`. */
  loadMoreBusy: boolean;
  onLoadMore: () => void;
}

/** Le nom de la vue suivante qui a des non-lus, ou `null`. */
function useNextUnreadView(wanted: boolean): string | null {
  const currentId = useFeedStore((s) => s.selectedFeed?.id);
  const subscriptions = useFeedStore((s) => s.subscriptions);
  const unreadCounts = useFeedStore((s) => s.unreadCounts);
  const categoryOrder = useUiStore((s) => s.categoryOrder);
  const feedOrder = useUiStore((s) => s.feedOrder);
  if (!wanted) return null;
  const next = nextUnreadView(currentId, orderSidebarCategories(subscriptions, categoryOrder, feedOrder, ''), unreadCounts);
  return next.kind === 'feed' ? next.feed.title : next.kind === 'category' ? next.category.label : null;
}

function EmptyState({ filter, searchQuery, scoped, failed, refused, slow, actionRef, onRetry, awaitingPage, loadMoreBusy, onLoadMore, random }: EmptyStateProps) {
  const { t } = useTranslation();
  let icon: ReactNode;
  let title: string;
  let subtitle: string;

  if (slow) {
    icon = (
      <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    );
    title = t('emptyState.serverSlow');
    subtitle = t(slow === 'kept' ? 'emptyState.serverSlowKeptHint' : 'emptyState.serverSlowHint');
  } else if (failed) {
    // Le chargement a échoué et rien ne le remplace : ne surtout pas dire
    // « Tout est lu ! » (c'était le cas), mais l'échec, et l'action qui le lève.
    icon = (
      <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
      </svg>
    );
    // Un refus de FreshRSS (mot de passe d'API changé) dit où le régler,
    // plutôt qu'une panne sans cause (campagne 1.11.2, m3).
    title = t(refused ? 'emptyState.serverRefused' : 'emptyState.loadFailed');
    subtitle = t(refused ? 'emptyState.serverRefusedHint' : 'emptyState.loadFailedHint');
  } else if (awaitingPage) {
    // État neutre : la liste n'a plus de ligne à montrer mais le flux n'est
    // pas épuisé. Il n'affirme donc RIEN — ni « tout est lu », ni « aucun
    // favori » — et donne la seule action qui avance : charger la suite.
    // C'est ce qui remplace le squelette sans fin de la première correction.
    icon = (
      <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 5.25l-7.5 7.5-7.5-7.5m15 6l-7.5 7.5-7.5-7.5" />
      </svg>
    );
    title = t('emptyState.morePages');
    subtitle = t('emptyState.morePagesHint');
  } else if (searchQuery) {
    icon = (
      <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
      </svg>
    );
    title = t('emptyState.noResults');
    subtitle = t('emptyState.noResultsHint');
  } else if (random) {
    // « Tout est lu » serait faux : le tirage vient de se vider, ou l'ancienneté
    // réglée n'a rien ramené. Il peut rester des milliers d'articles.
    icon = <ShuffleIcon />;
    title = t('articleList.randomEmpty');
    subtitle = t('articleList.randomEmptyHint');
  } else if (filter === 'unread') {
    icon = (
      <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    );
    title = t('emptyState.allRead');
    subtitle = t('emptyState.allReadHint');
  } else if (filter === 'starred') {
    icon = (
      <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z" />
      </svg>
    );
    title = t('emptyState.noStarred');
    subtitle = t('emptyState.noStarredHint');
  } else if (filter === 'readlater') {
    icon = (
      <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    );
    title = t('emptyState.noReadLater');
    subtitle = t('emptyState.noReadLaterHint');
  } else {
    icon = (
      <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 7.5h1.5m-1.5 3h1.5m-7.5 3h7.5m-7.5 3h7.5m3-9h3.375c.621 0 1.125.504 1.125 1.125V18a2.25 2.25 0 01-2.25 2.25M16.5 7.5V18a2.25 2.25 0 002.25 2.25M16.5 7.5V4.875c0-.621-.504-1.125-1.125-1.125H4.125C3.504 3.75 3 4.254 3 4.875V18a2.25 2.25 0 002.25 2.25h13.5M6 7.5h3v3H6v-3z" />
      </svg>
    );
    title = t('emptyState.noArticles');
    subtitle = t('emptyState.noArticlesHint');
  }

  const isSuccess = filter === 'unread' && !searchQuery && !awaitingPage && !failed && !random && !slow;

  // Le flux (ou la catégorie) suivant qui a des non-lus, dans l'ordre de la
  // barre latérale : celui de `selectNextUnreadFeed`.
  const nextView = useNextUnreadView(isSuccess);

  // Six états vides partagent un gabarit alors qu'ils ne disent pas la même
  // chose. « Tout est lu » est une réussite — le moment où l'application a fini
  // son travail — et « aucun résultat » est une impasse, qui doit proposer la
  // sortie. Un écran vide est une invitation à agir, pas un constat : celui-là
  // ne doit JAMAIS être une impasse (c'est ce qu'était le squelette sans fin).
  let action: { label: string; run: () => void; busy?: boolean } | null = null;
  if (slow) {
    if (slow === 'kept') action = { label: t('emptyState.serverSlowAction'), run: onRetry };
  } else if (failed) {
    action = { label: t('emptyState.loadFailedAction'), run: onRetry };
  } else if (awaitingPage) {
    action = {
      label: loadMoreBusy ? t('articleList.loading') : t('emptyState.morePagesAction'),
      run: onLoadMore,
      busy: loadMoreBusy,
    };
  } else if (searchQuery) {
    // Seulement si cela élargit vraiment : sans flux choisi, sous Tous ou Non
    // lus (qui ne restreint pas une recherche), on cherche déjà partout, et le
    // bouton relançait la même recherche.
    if (scoped || filter === 'starred' || filter === 'readlater') action = {
      label: t('emptyState.noResultsAction'),
      run: () => {
        const store = useFeedStore.getState();
        store.selectView(null, 'all');
        store.search(searchQuery);
      },
    };
  } else if (random) {
    action = { label: t('articleList.randomAgain'), run: onRetry };
  } else if (isSuccess) {
    action = {
      label: t('emptyState.allReadAction'),
      run: () => useFeedStore.getState().setUnreadFilter(false),
    };
  }

  return (
    <div className="edge-px-8 py-12 text-center flex flex-col items-center gap-3">
      <div
        className="rounded-full flex items-center justify-center"
        style={{
          width: isSuccess ? 72 : 56,
          height: isSuccess ? 72 : 56,
          background: isSuccess ? 'var(--accent-glow)' : 'color-mix(in srgb, var(--panel-border) 40%, transparent)',
          color: isSuccess ? 'var(--accent)' : 'var(--list-summary)',
          boxShadow: isSuccess ? '0 0 0 8px color-mix(in srgb, var(--accent) 7%, transparent)' : undefined,
        }}
      >
        {icon}
      </div>
      <p
        className="font-semibold"
        style={{
          color: isSuccess ? 'var(--accent)' : 'var(--list-title)',
          fontSize: isSuccess ? '17px' : '14px',
        }}
      >
        {title}
      </p>
      <p className="text-xs max-w-[36ch]" style={{ color: 'var(--list-summary)' }}>{subtitle}</p>
      {nextView && (
        <button
          onClick={() => useFeedStore.getState().selectNextUnreadFeed()}
          className="mt-1 px-3.5 py-2 rounded-full text-xs font-semibold max-w-full truncate"
          style={{ color: 'var(--on-accent)', background: 'var(--accent)' }}
        >
          {t('emptyState.nextFeedAction', { name: nextView })}
        </button>
      )}
      {action && (
        <button
          ref={actionRef}
          onClick={action.run}
          disabled={action.busy}
          className="mt-1 px-3.5 py-2 rounded-full text-xs font-semibold transition-colors"
          style={{
            color: 'var(--accent)',
            background: 'var(--accent-glow)',
            border: '1.5px solid color-mix(in srgb, var(--accent) 30%, transparent)',
            opacity: action.busy ? 0.6 : undefined,
            cursor: action.busy ? 'default' : undefined,
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

/* ── Article row ─────────────────────────────────────────────────── */

type MobileArticleRowProps = Omit<ComponentProps<typeof SwipeableArticleRow>, 'onSwipeDecided' | 'swipeBlocked'>;

/**
 * Une ligne d'article au doigt : le balayage enveloppe la ligne, et les deux
 * gestes s'excluent. La direction décidée annule l'appui long (un balayage
 * n'ouvre jamais le menu) ; un appui long abouti bloque le balayage du même
 * contact (le glisser qui suit un menu ouvert ne bascule rien). « L'appui
 * long », ce sont TOUS ceux de la ligne : le sien (menu) et ceux de ses
 * boutons Favori / À lire plus tard (classement), inscrits dans le registre
 * fourni ici (`rowPress.ts`).
 */
export function MobileArticleRow({ children, ...swipe }: MobileArticleRowProps) {
  const [presses] = useState(createRowPressRegistry);
  return (
    <RowPressContext.Provider value={presses}>
      <SwipeableArticleRow
        {...swipe}
        onSwipeDecided={presses.cancelAll}
        swipeBlocked={presses.firedThisContact}
      >
        {children}
      </SwipeableArticleRow>
    </RowPressContext.Provider>
  );
}

interface ArticleRowProps {
  article: Article;
  viewMode: string;
  showSource: boolean;
  rowActions: RowActionSettings;
  /** URL de l'icône du flux ; `null` = pas d'icône connue mais on affiche le
   *  repli (pastille-lettre) ; `undefined` = favicons désactivés. */
  favicon?: string | null;
  /** Retard d'apparition, ou `undefined` pour ne pas animer. Décidé par
   *  `staggerIndexes` : seule une PREMIÈRE apparition dans la vue s'anime. */
  staggerIndex?: number;
  active: boolean;
  /** Les termes de la recherche en cours, à marquer dans le titre et le résumé. */
  searchTerms?: readonly string[];
  onSelect: () => void;
  onToggleStar: (e: ReactMouseEvent) => void;
  onToggleRead: (e: ReactMouseEvent) => void;
  onToggleReadLater: (e: ReactMouseEvent) => void;
  onOpenSource: (e: ReactMouseEvent) => void;
  /** Clic droit, touche Menu ou appui long : ouvre le menu de l'article. Absent, le navigateur garde son menu. */
  onOpenMenu?: (point: { x: number; y: number }) => void;
  /** Le titre-lien a été ouvert par le navigateur (clic molette, ⌘/Ctrl-clic) : marquer lu sans sélectionner. Voir `TitleLink`. */
  onOpenedInBackground?: () => void;
}

/**
 * Exporté pour les tests (`ArticleRow.compact.test.tsx`) : la ligne compacte
 * est le mode le plus retouché des trois et n'était couverte par rien : l'ordre
 * des icônes, l'emplacement réservé et « le clic n'ouvre pas l'article » ne
 * tenaient qu'à travers la carte de la vue grille. `ArticleList` reste
 * l'unique consommateur applicatif.
 */
export function ArticleRow({ article, viewMode, showSource, rowActions, favicon, staggerIndex, active, searchTerms, onSelect, onToggleStar, onToggleRead, onToggleReadLater, onOpenSource, onOpenMenu, onOpenedInBackground }: ArticleRowProps) {
  const { t } = useTranslation();
  // La bulle de l'heure (publication, réception) : retenue par ligne, pour ne
  // pas formater deux dates par ligne à chaque rendu d'une longue liste.
  const { id: articleId, published: articlePublished } = article;
  const timeTip = useMemo(() => exactTimesTip({ id: articleId, published: articlePublished }, t, dateLocale()), [articleId, articlePublished, t]);
  // Les appuis longs de la ligne et de ses boutons : le registre du balayage
  // qui l'enveloppe sur mobile, sinon le sien — le drag natif de la ligne
  // (Chrome Android) doit les voir tous, quelle que soit la disposition.
  const outerPresses = useContext(RowPressContext);
  const [ownPresses] = useState(createRowPressRegistry);
  const presses = outerPresses ?? ownPresses;
  const gestures = useArticleMenuGestures(onOpenMenu, onOpenSource, { presses, onDragStart: handleDragStart });
  const provide = (node: ReactNode) => <RowPressContext.Provider value={presses}>{node}</RowPressContext.Provider>;
  const isReadLater = article.labels?.includes(READ_LATER_LABEL);
  // L'article ouvert est lu aussitôt : son titre reste foncé tant qu'il est
  // ouvert, sinon la ligne choisie portait le titre le plus pâle de la liste.
  // La graisse, elle, dit toujours « lu ».
  const titleColor = article.read && !active ? 'list-title-read' : 'list-title';
  const thumbnail = viewMode === 'preview' ? extractImageFromContent(article.content) : null;
  // La vignette rétrécit la colonne : le terme cherché doit venir plus tôt.
  const preview = viewMode !== 'compact' && resultSummary(article, searchTerms ?? [], thumbnail ? NARROW_SUMMARY : undefined);
  // Décalage d'apparition. Le seuil et le droit d'animer sont décidés en
  // amont (`staggerIndexes`) : une ligne déjà rendue n'en reçoit pas, sans
  // quoi elle rejouerait l'animation d'entrée en clignotant dès qu'un retrait
  // la fait remonter.
  const stagger = staggerIndex !== undefined
    ? { 'data-stagger': '', style: { animationDelay: `${staggerIndex * 25}ms` } }
    : null;

  function handleDragStart(e: ReactDragEvent<HTMLElement>) {
    e.dataTransfer.setData('application/frirss-article', article.id);
    e.dataTransfer.effectAllowed = 'link';
    e.dataTransfer.setData('application/frirss-article-json', JSON.stringify(article));

    // Custom lightweight drag image
    const ghost = document.createElement('div');
    ghost.textContent = articleTitle(article, t);
    Object.assign(ghost.style, {
      position: 'fixed', left: '-9999px', top: '0',
      maxWidth: '220px', padding: '6px 12px',
      borderRadius: '8px', fontSize: '11px', fontWeight: '600',
      background: 'var(--accent)', color: 'var(--on-accent)',
      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
    });
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, 110, 16);
    requestAnimationFrame(() => ghost.remove());
  }

  if (viewMode === 'compact') {
    return provide(
      <div
        role="article"
        aria-label={spokenTitle(article, t)}
        tabIndex={0}
        draggable
        {...gestures}
        onClick={onSelect}
        onKeyDown={(e) => enterOpensRow(e) && onSelect()}
        className={`article-row w-full text-left flex flex-wrap items-center gap-2 edge-px-4 py-2 cursor-pointer ${
          active ? 'article-row-active bg-[var(--list-selected)]' : 'hover:bg-[var(--list-hover)]'
        }`}
        {...(stagger ? { 'data-stagger': '' } : {})}
        data-article-id={article.id}
        aria-current={active ? 'true' : undefined}
        style={{ borderBottom: '1px solid var(--panel-border)', ...(stagger?.style ?? {}) }}
      >
        {/* Always reserve space for the unread dot to avoid alignment shift */}
        <div
          className={`w-1.5 h-1.5 rounded-full flex-shrink-0${article.read ? '' : ' article-row__unread'}`}
          style={{ background: article.read ? 'transparent' : 'var(--list-unread-bar)' }}
        />
        {favicon !== undefined && (
          <FeedFavicon iconUrl={favicon ?? undefined} title={article.source} size={14} />
        )}
        {/* M-10 — la source et le titre se partagent ce que laissent le
            point, l'icône, l'heure et les boutons : un tiers au plus pour la
            source (jamais plus que son texte), le reste au titre. Avant, la
            source gardait 80 px et ne rétrécissait pas : à 320 px le titre
            tombait à 0 et la ligne débordait de l'écran avec le ✓. Rien ne
            se masque ici : masquer la source ou des boutons reste un réglage
            de l'utilisateur. Mesures : docs/FEATURES.md.
            Texte du navigateur agrandi : la largeur minimale du titre (nulle à
            la taille normale) fait passer l'heure et les boutons dessous. */}
        {showSource && (
          <span
            dir="auto"
            className="font-medium uppercase truncate text-start"
            data-theme="list-source"
            onPointerEnter={tipWhenCut}
            style={{
              color: 'var(--list-source)', fontSize: 'var(--fs-list-source)',
              flexGrow: 1, flexShrink: 1, flexBasis: '0px', minWidth: '0px', maxWidth: 'max-content',
            }}
          >
            {article.source}
          </span>
        )}
        <span
          dir="auto"
          className={`article-title text-start truncate ${article.read ? 'font-normal' : 'font-medium'}`}
          data-theme={titleColor}
          onPointerEnter={tipWhenCut}
          style={{
            color: `var(--${titleColor})`, fontSize: 'var(--fs-list-title)',
            flexGrow: 2, flexShrink: 1, flexBasis: '0px', minWidth: 'max(0px, 8rem - 128px)',
          }}
        >
          <TitleLink url={article.url} label={spokenTitle(article, t)} onOpenedInBackground={onOpenedInBackground}>
            <Highlighted text={listTitle(article, t)} terms={searchTerms} />
          </TitleLink>
        </span>
        <span className="text-[10px] flex-shrink-0" data-theme="list-time" data-tip={timeTip} style={{ color: 'var(--list-time)' }}>
          {timeAgo(article.published, t, dateLocale())}
        </span>
        {/* `gap-2` (8 px), pas `gap-1` : quatre cibles de 22 px côte à côte —
            `.article-row button` est exempté du `min-height: 40px` tactile,
            juste en dessous du minimum WCAG 2.5.8 — et un doigt qui visait le
            ✓ tombait sur « ouvrir à la source », qui ouvre un onglet, marque
            lu ET sélectionne l'article. Huit pixels de largeur de ligne contre
            une méprise coûteuse. */}
        <ArticleRowActions
          article={article}
          isReadLater={isReadLater}
          settings={rowActions}
          className="flex items-center gap-2 flex-shrink-0 ml-auto"
          onToggleStar={onToggleStar}
          onToggleReadLater={onToggleReadLater}
          onOpenSource={onOpenSource}
          onToggleRead={onToggleRead}
        />
      </div>
    );
  }

  return provide(
    <div
      role="article"
      aria-label={spokenTitle(article, t)}
      tabIndex={0}
      draggable
      {...gestures}
      onClick={onSelect}
      onKeyDown={(e) => enterOpensRow(e) && onSelect()}
      /* Unread marker. The compact row has a dot; these rows had nothing but a
         bolder title in a darker grey — invisible on a matt screen, at an
         angle, or to an eye that separates greys poorly. The bar is drawn in
         CSS off this attribute, reusing the `inset 3px` idiom that already
         marks the selected row. */
      data-unread={article.read ? undefined : ''}
      className={`article-row w-full text-left flex gap-3 edge-px-4 py-3 cursor-pointer ${
        active ? 'article-row-active bg-[var(--list-selected)]' : 'hover:bg-[var(--list-hover)]'
      }`}
      {...(stagger ? { 'data-stagger': '' } : {})}
      data-article-id={article.id}
      aria-current={active ? 'true' : undefined}
      style={{ borderBottom: '1px solid var(--panel-border)', ...(stagger?.style ?? {}) }}
    >
      {thumbnail && viewMode === 'preview' && (
        <div className="article-row__thumb rounded overflow-hidden flex-shrink-0">
          <img
            src={thumbnail}
            alt=""
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover"
            onLoad={(e) => markSmallThumb(e.currentTarget)}
            onError={(e) => { const p = e.currentTarget.parentElement; if (p) p.style.display = 'none'; }}
          />
        </div>
      )}

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-0.5">
          {favicon !== undefined && (
            <FeedFavicon iconUrl={favicon ?? undefined} title={article.source} size={16} />
          )}
          {showSource && (
            <span
              dir="auto"
              className="font-semibold uppercase tracking-wide min-w-0 truncate text-start"
              data-theme="list-source"
              title={article.source}
              style={{ color: 'var(--list-source)', fontSize: 'var(--fs-list-source)' }}
            >
              {article.source}
            </span>
          )}
          <span className="text-[10px] flex-shrink-0" data-theme="list-time" data-tip={timeTip} style={{ color: 'var(--list-time)' }}>
            {timeAgo(article.published, t, dateLocale())}
          </span>
        </div>

        <h3
          dir="auto"
          className={`article-title text-start leading-snug mb-1 ${article.read ? 'font-normal' : 'font-semibold'}`}
          data-theme={titleColor}
          style={{ color: `var(--${titleColor})`, fontSize: 'var(--fs-list-title)' }}
        >
          <TitleLink url={article.url} label={spokenTitle(article, t)} onOpenedInBackground={onOpenedInBackground}>
            <Highlighted text={listTitle(article, t)} terms={searchTerms} />
          </TitleLink>
        </h3>

        {preview && (
          <p dir="auto" className="text-start line-clamp-2 leading-relaxed" data-theme="list-summary" style={{ color: 'var(--list-summary)', fontSize: 'var(--fs-list-summary)' }}>
            <Highlighted text={preview} terms={searchTerms} />
          </p>
        )}
      </div>

      {/* Une COLONNE, et elle coûte de la hauteur — c'est assumé. Quatre
          boutons empilés mesurent 102 px, alors que le bloc de texte voisin
          (source + titre + résumé sur deux lignes) en fait 79,25 : la colonne
          devient donc ce qui dicte la hauteur de la ligne, qui passe de
          104,25 px à 127 px, soit +22,75 px (mesuré au navigateur sur ce
          balisage et la feuille de styles construite, panneau de 420 px).
          Une grille 2 × 2 rendait ces 22,75 px, et elle a été refusée : les
          quatre icônes doivent rester alignées comme les trois d'avant.
          Rétrécir les boutons n'est PAS l'échappatoire : ils font déjà
          22 × 22 px, sous le minimum de 24 px de WCAG 2.5.8, parce que
          `.article-row button` est exempté du `min-height: 40px` tactile.
          Les deux autres modes gardent leur disposition en ligne. */}
      <ArticleRowActions
        article={article}
        isReadLater={isReadLater}
        settings={rowActions}
        className="flex flex-col items-center gap-1 flex-shrink-0 pt-0.5"
        onToggleStar={onToggleStar}
        onToggleReadLater={onToggleReadLater}
        onOpenSource={onOpenSource}
        onToggleRead={onToggleRead}
      />
    </div>
  );
}

/**
 * Les gestes d'une ligne ou d'une carte, rendus par la liste. Les mêmes d'un
 * rendu à l'autre (ils lisent l'état du moment de l'appel), pour que la ligne
 * mémoïsée ne se rende qu'avec ce qu'elle montre.
 */
interface RowHandlers {
  open: (article: Article) => void;
  toggleStar: (article: Article) => void;
  toggleRead: (article: Article) => void;
  toggleReadLater: (article: Article) => void;
  openSource: (article: Article) => void;
  openMenu: (article: Article, point: { x: number; y: number }) => void;
  openedInBackground: (article: Article) => void;
}

type ListArticleRowProps = Omit<ArticleRowProps, 'onSelect' | 'onToggleStar' | 'onToggleRead' | 'onToggleReadLater' | 'onOpenSource' | 'onOpenMenu' | 'onOpenedInBackground'> & {
  /** Téléphone et tablette : la ligne se balaie. */
  touch: boolean;
  /** L'âge de l'article en minutes : l'heure relative suit quand il change. */
  age: number;
  handlers: RowHandlers;
};

/**
 * Une ligne de la liste, mémoïsée (MIN-5, campagne 1.11.5-r3) : un marquage
 * rendait les mille lignes montées, 150 à 440 ms par image dans Safari. Elle
 * se rend quand une de ses props change — l'article (lu, favori, étiquettes,
 * titre : le store en fait un nouvel objet), la sélection, la densité, la
 * source, les icônes, les boutons, la recherche, l'âge en minutes — et ses rappels,
 * posés ici, partent de l'article de son dernier rendu, qui est l'article
 * courant.
 */
const ListArticleRow = memo(function ListArticleRow({ article, touch, age: _age, handlers, ...display }: ListArticleRowProps) {
  const { t } = useTranslation();
  const swipe = useUiStore((s) => s.swipeActions);
  const row = (
    <ArticleRow
      article={article}
      {...display}
      onSelect={() => handlers.open(article)}
      onToggleStar={(e) => { e.stopPropagation(); handlers.toggleStar(article); }}
      onToggleRead={(e) => { e.stopPropagation(); handlers.toggleRead(article); }}
      onToggleReadLater={(e) => { e.stopPropagation(); handlers.toggleReadLater(article); }}
      onOpenSource={(e) => { e.stopPropagation(); handlers.openSource(article); }}
      onOpenMenu={(point) => handlers.openMenu(article, point)}
      onOpenedInBackground={() => handlers.openedInBackground(article)}
    />
  );
  if (!touch) return <div>{row}</div>;
  return (
    <MobileArticleRow
      left={swipeSide(swipe.left, article, handlers, t)}
      right={swipeSide(swipe.right, article, handlers, t)}
    >
      {row}
    </MobileArticleRow>
  );
});

type ListArticleCardProps = Omit<ComponentProps<typeof ArticleCard>, 'onSelect' | 'onToggleStar' | 'onToggleRead' | 'onToggleReadLater' | 'onOpenSource' | 'onOpenMenu' | 'onOpenedInBackground'> & {
  age: number;
  handlers: RowHandlers;
};

/** La carte de la grille, mémoïsée comme la ligne (`ListArticleRow`). */
const ListArticleCard = memo(function ListArticleCard({ article, age: _age, handlers, ...display }: ListArticleCardProps) {
  return (
    <ArticleCard
      article={article}
      {...display}
      onSelect={() => handlers.open(article)}
      onToggleStar={(e) => { e.stopPropagation(); handlers.toggleStar(article); }}
      onToggleRead={(e) => { e.stopPropagation(); handlers.toggleRead(article); }}
      onToggleReadLater={(e) => { e.stopPropagation(); handlers.toggleReadLater(article); }}
      onOpenSource={(e) => { e.stopPropagation(); handlers.openSource(article); }}
      onOpenMenu={(point) => handlers.openMenu(article, point)}
      onOpenedInBackground={() => handlers.openedInBackground(article)}
    />
  );
});

interface ToggleProps {
  active: boolean;
  onClick: () => void;
}

function DateSepToggle({ active, onClick }: ToggleProps) {
  const { t } = useTranslation();
  return (
    <button
      onClick={onClick}
      data-tip={active ? t('articleList.hideDateSep') : t('articleList.showDateSep')}
      aria-label={t('articleList.dateSeparators')}
      aria-pressed={active}
      {...noFocusOnPointer}
      className={`option-toggle ${active ? 'option-toggle--on' : ''}`}
    >
      <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5" />
      </svg>
    </button>
  );
}

function TopbarToggle() {
  const { t } = useTranslation();
  const topbarVisible = useServerBarShown();
  const toggleTopbar = useUiStore((s) => s.toggleTopbar);
  return (
    <button
      onClick={toggleTopbar}
      data-tip={topbarVisible ? t('articleList.hideTopbar') : t('articleList.showTopbar')}
      aria-label={t('articleList.serverBar')}
      aria-pressed={topbarVisible}
      {...noFocusOnPointer}
      className={`option-toggle ${topbarVisible ? 'option-toggle--on' : ''}`}
    >
      {/* Deux serveurs empilés. L'ancienne fenêtre à bandeau — un rectangle
          arrondi barré d'un trait — se confondait avec le calendrier voisin. */}
      <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
        <rect x="3.5" y="4.5" width="17" height="6.5" rx="2" />
        <rect x="3.5" y="13" width="17" height="6.5" rx="2" />
        <path d="M7.25 7.75h.01M7.25 16.25h.01" strokeWidth={2.2} />
      </svg>
    </button>
  );
}

/** Favicons dans la liste — même groupe que « nom du flux » et « dates ». */
function FaviconToggle() {
  const { t } = useTranslation();
  const on = useUiStore((s) => s.showListFavicons);
  const toggle = useUiStore((s) => s.toggleShowListFavicons);
  const label = on ? t('articleList.hideListFavicons') : t('articleList.showListFavicons');
  return (
    <button
      onClick={toggle}
      data-tip={label}
      aria-label={label}
      aria-pressed={on}
      {...noFocusOnPointer}
      className={`option-toggle ${on ? 'option-toggle--on' : ''}`}
    >
      {/* Carré arrondi + pastille : une icône de site, pas une image. */}
      <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}>
        <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" />
        <circle cx="12" cy="12" r="3.2" fill={on ? 'currentColor' : 'none'} />
      </svg>
    </button>
  );
}

interface SourceToggleProps {
  active: boolean;
  onClick: () => void;
  tooltip: string;
}

function SourceToggle({ active, onClick, tooltip }: SourceToggleProps) {
  return (
    <button
      onClick={onClick}
      data-tip={tooltip}
      aria-label={tooltip}
      aria-pressed={active}
      {...noFocusOnPointer}
      className={`option-toggle ${active ? 'option-toggle--on' : ''}`}
    >
      {/* Source/feed name icon — tag with "Aa" */}
      <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M6 6h.008v.008H6V6z" />
      </svg>
    </button>
  );
}

function LayoutToggle({ overridden }: { overridden?: boolean }) {
  const { t } = useTranslation();
  const { panelLayout, setPanelLayout } = useUiStore();

  // These buttons set the GLOBAL default; say so on every button (a tooltip on
  // the group alone would never show, the buttons cover it). When the current
  // feed overrides it, add why the view may not follow the click.
  const tip = (name: string) =>
    `${name} — ${t('articleList.layoutScopeAll')}` +
    (overridden ? ` · ${t('articleList.layoutOverridden')}` : '');

  return (
    <div
      data-theme="list-active"
      className="relative flex items-center gap-0.5 rounded-md p-0.5"
      style={{ background: 'var(--list-active)' }}
    >
      {/* This feed overrides the global layout — the buttons below still set
          the global default, so flag the discrepancy. */}
      {overridden && (
        <span
          className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full pointer-events-none"
          style={{ background: 'var(--accent)' }}
        />
      )}
      <button
        onClick={() => setPanelLayout('2')}
        data-tip={tip(t('articleList.listOnly'))}
        aria-label={t('articleList.listOnly')}
        aria-pressed={panelLayout === '2'}
        {...noFocusOnPointer}
        className={`p-1 rounded transition-all ${
          panelLayout === '2'
            ? 'bg-[var(--panel-bg)] shadow-sm text-[var(--accent)]'
            : 'text-[var(--list-summary)] hover:text-[var(--list-title)]'
        }`}
      >
        {/* Single column icon — list only */}
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
          <rect x="3" y="4.5" width="18" height="15" rx="1.5" />
          <path strokeLinecap="round" d="M7 9h10M7 12h10M7 15h6" />
        </svg>
      </button>
      <button
        onClick={() => setPanelLayout('3')}
        data-tip={tip(t('articleList.listAndReading'))}
        aria-label={t('articleList.listAndReading')}
        aria-pressed={panelLayout === '3'}
        {...noFocusOnPointer}
        className={`p-1 rounded transition-all ${
          panelLayout === '3'
            ? 'bg-[var(--panel-bg)] shadow-sm text-[var(--accent)]'
            : 'text-[var(--list-summary)] hover:text-[var(--list-title)]'
        }`}
      >
        {/* Two columns icon — list + reading pane */}
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
          <rect x="3" y="4.5" width="18" height="15" rx="1.5" />
          <line x1="11" y1="4.5" x2="11" y2="19.5" />
          <path strokeLinecap="round" d="M6 9h3M6 12h3M14 9h4M14 11.5h4M14 14h2.5" />
        </svg>
      </button>
      <button
        onClick={() => setPanelLayout('grid')}
        data-tip={tip(t('articleList.gridLayout'))}
        aria-label={t('articleList.gridLayout')}
        aria-pressed={panelLayout === 'grid'}
        {...noFocusOnPointer}
        className={`p-1 rounded transition-all ${
          panelLayout === 'grid'
            ? 'bg-[var(--panel-bg)] shadow-sm text-[var(--accent)]'
            : 'text-[var(--list-summary)] hover:text-[var(--list-title)]'
        }`}
      >
        {/* Grid icon — full-width card gallery */}
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75h6.5v6.5h-6.5v-6.5zm10 0h6.5v6.5h-6.5v-6.5zm-10 10h6.5v6.5h-6.5v-6.5zm10 0h6.5v6.5h-6.5v-6.5z" />
        </svg>
      </button>
    </div>
  );
}
