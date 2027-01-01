import { runToolbarCommand } from '../../lib/toolbarCommands';
import { orderSidebarCategories, UNCATEGORIZED } from '../../lib/sidebarOrder';
import { useEffect, useMemo, useState, useCallback, useRef, useId, type ReactNode, type CSSProperties, type MouseEvent as ReactMouseEvent, type DragEvent as ReactDragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../ConfirmDialog';
import { useOnServerChange } from '../../hooks/useOnServerChange';
import { keyLabel } from '../../lib/keyLabel';
import { useFeedStore, READ_LATER_LABEL, getSampleArticleUrl } from '../../stores/feedStore';
import { feedSiteUrl } from '../../lib/feedSiteUrl';
import { openExternal } from '../../lib/openExternal';
import { useAuthStore } from '../../stores/authStore';
import { randomViewKey } from '../../lib/randomDraw';
import { feedOverride } from '../../lib/feedOverride';
import { useUiStore } from '../../stores/uiStore';
import type { ArticleOrder } from '../../lib/effectiveOrder';
import { homeUnreadTotal } from '../../lib/mainStream';
import { homeEntryActive } from '../../lib/unreadScope';
import { specialRowCounts } from '../../lib/specialUnread';
import { createTurnOnDetector } from '../../lib/turnOnDetector';
import { useThemeStore } from '../../stores/themeStore';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { useLongPress } from '../../hooks/useLongPress';
import AddFeedDialog from './AddFeedDialog';
import {
  ContextMenuItem, DeleteItem, MarkAllReadItem, MenuChoice, MenuDivider, MenuHeader, RenameForm, RenameItem, SidebarMenu, type MenuPlacement,
} from './SidebarMenu';
import { useInMenuSheet } from './menuSheet';
import LabelContextMenu, { type LabelTarget } from './LabelContextMenu';
import { nameOf } from '../../lib/labelNames';
import { useLabelEdits } from '../Preferences/useLabelEdits';
import { menuAnchor } from '../../lib/articleMenu';
import type { Article, Subscription, Tag } from '../../types';
import { groupLabels } from '../../utils/labels';
import {
  savedCategories, isSavedCategory, READ_LATER_PREFIX, STARRED_PREFIX,
} from '../../lib/savedCategories';
import FeedFavicon from '../FeedFavicon';
import { isSavedSearch, savedSearchesOf, searchHere, type SavedSearch } from '../../lib/savedSearches';
import ToggleSwitch from '../ToggleSwitch';
import { monthOf, silentSince } from '../../lib/silentFeeds';
import { ALL_LABELS_STREAM } from '../../lib/allLabelsStream';
import { resolveVersionLabel } from '../../lib/version';
import { byData, focusFirstIfLost, focusIsLost } from '../../lib/focusWhenLost';

const SIDEBAR_FONT_MIN = 11;
const SIDEBAR_FONT_MAX = 18;

type DragItem =
  | { type: 'category'; id: string }
  | { type: 'feed'; id: string; catId: string };

// Réglage « non-lus des Favoris et d'À lire plus tard » : sa dernière valeur
// vue, retenue hors du composant (voir `createTurnOnDetector`, R-5).
const specialUnreadTurnedOn = createTurnOnDetector(useUiStore.getState().showSpecialUnread);
const specialTotalsTurnedOn = createTurnOnDetector(useUiStore.getState().showSpecialTotals);

/**
 * Choisir une vue ferme le tiroir, même celle déjà affichée : `App` ne le
 * ferme que si la vue change. Sur ordinateur, la barre latérale n'est pas un
 * tiroir : elle reste.
 */
function closeDrawer(): void {
  const { sidebarIsPreference, setSidebarVisible } = useUiStore.getState();
  if (!sidebarIsPreference) setSidebarVisible(false);
}

/**
 * Un appui long ne focalise rien : la ligne prend le focus avant d'ouvrir son
 * menu, qui le lui rend en se fermant. Rend la place de la ligne.
 */
function focusRow(row: HTMLElement | null): DOMRect | undefined {
  row?.focus({ preventScroll: true });
  return row?.getBoundingClientRect();
}

type MenuOpener = (point: { x: number; y: number }) => void;

/** Le menu d'une étiquette : clic droit, touche Menu, appui long. Rien sans `onOpenMenu`. */
function useLabelMenuGestures(onOpenMenu: MenuOpener | undefined) {
  const ref = useRef<HTMLButtonElement>(null);
  const press = useLongPress(() => {
    const rect = focusRow(ref.current);
    if (rect) onOpenMenu?.({ x: rect.right, y: rect.top });
  }, { enabled: !!onOpenMenu });
  return {
    ref,
    onClickCapture: press.onClickCapture,
    onTouchStart: press.onTouchStart,
    onTouchEnd: press.onTouchEnd,
    onTouchMove: press.onTouchMove,
    onTouchCancel: press.onTouchCancel,
    onContextMenu: onOpenMenu && ((e: ReactMouseEvent<HTMLElement>) => {
      if (press.claimContextMenu(e)) return;
      e.preventDefault();
      onOpenMenu(menuAnchor(e, e.currentTarget.getBoundingClientRect()));
    }),
  };
}

export default function Sidebar() {
  const { t } = useTranslation();
  // Les chevrons de catégorie se nomment « Replier » + le nom de leur
  // catégorie (`aria-labelledby`), comme ceux des groupes d'étiquettes.
  const catIdBase = useId();
  const {
    subscriptions,
    unreadCounts,
    selectedFeed,
    filter,
    homeEntry,
    selectView,
    selectHomeAll,
    selectCategory,
    refresh,
    labels,
    toggleStar,
    toggleReadLater,
    toggleArticleLabel,
    starredCount,
    readLaterCount,
    specialUnread,
    loadSpecialCounts,
    renameFeed,
    removeFeed,
  } = useFeedStore();
  const serverUrl = useAuthStore((s) => s.serverUrl);
  const logout = useAuthStore((s) => s.logout);
  const unreadOnlyScope = useUiStore((s) => s.unreadOnlyScope);
  const showSpecialTotals = useUiStore((s) => s.showSpecialTotals);
  const showSpecialUnread = useUiStore((s) => s.showSpecialUnread);
  const specialPrefs = { showTotals: showSpecialTotals, showUnread: showSpecialUnread };
  const starredRow = specialRowCounts(starredCount, specialUnread.starred, specialPrefs);
  const readLaterRow = specialRowCounts(readLaterCount, specialUnread.readLater, specialPrefs);
  // Réglage allumé ici ou arrivé d'un autre appareil : le relevé part tout de
  // suite plutôt qu'au prochain passage de `syncCounts`. Pas à chaque montage :
  // `b` et la sortie du mode Focus remontent la barre (R-5).
  // Le total aussi : il n'est plus relevé tant que son réglage est éteint.
  useEffect(() => {
    const unreadOn = specialUnreadTurnedOn(showSpecialUnread);
    const totalsOn = specialTotalsTurnedOn(showSpecialTotals);
    if (unreadOn || totalsOn) void loadSpecialCounts();
  }, [showSpecialUnread, showSpecialTotals, loadSpecialCounts]);
  const {
    showFavicons,
    toggleFavicons,
    labelsAfterFeeds,
    organizeMode,
    setOrganizeMode,
    categoryOrder,
    setCategoryOrder,
    feedOrder,
    setFeedOrder,
    hideReadFeeds,
    toggleHideReadFeeds,
  } = useUiStore();

  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const breakpoint = useBreakpoint();
  const isMobile = breakpoint === 'mobile';
  // La touche réellement configurée : « (B) » restait écrit en dur après une réassignation.
  const sidebarKey = useUiStore((s) => s.shortcuts.toggleSidebar);
  const setLayoutMode = useUiStore((s) => s.setLayoutMode);
  const appTitle = useUiStore((s) => s.appTitle);
  const appLogo = useUiStore((s) => s.appLogo);
  const logoMode = useUiStore((s) => s.logoMode);
  const theme = useThemeStore((s) => s.theme);
  const setFontSize = useThemeStore((s) => s.setFontSize);
  const sidebarFontSize = parseInt(theme.fontSizes['sidebar-feed']) || 13;

  const collapsedCategories = useUiStore((s) => s.collapsedCategories);
  const toggleCategoryCollapsed = useUiStore((s) => s.toggleCategoryCollapsed);
  const savedCollapsed = useUiStore((s) => s.savedCollapsed);
  const toggleSavedCollapsed = useUiStore((s) => s.toggleSavedCollapsed);
  const setSavedCollapsed = useUiStore((s) => s.setSavedCollapsed);
  const savedCategoryNames = useUiStore((s) => s.savedCategoryNames);
  // The « + » of Favoris / À lire plus tard, or a right-click on the row,
  // starts a new category there.
  const [addingIn, setAddingIn] = useState<string | null>(null);
  const startAdding = (prefix: string) => { setSavedCollapsed(prefix, false); setAddingIn(prefix); };
  // Sans catégorie, rien à déplier : pas de chevron.
  const hasSaved = (prefix: string) => savedCategories(labels, prefix, savedCategoryNames[prefix]).length > 0;
  const [refreshing, setRefreshing] = useState(false);
  const [dragItem, setDragItem] = useState<DragItem | null>(null);
  const [addFeedOpen, setAddFeedOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<
    { x: number; y: number } & (
      | { kind: 'feed'; feed: Subscription }
      | { kind: 'category'; category: { name: string; open: () => void } }
      | { kind: 'search'; search: SavedSearch }
      | { kind: 'label'; label: LabelTarget }
    ) | null
  >(null);
  // Le doigt de l'appui long est encore posé dans le tiroir quand le menu s'ouvre :
  // en glissant, il refermait le tiroir dessous. Écouteur natif, comme celui du
  // tiroir, qui entend le geste avant React.
  const rootRef = useRef<HTMLDivElement>(null);
  const menuOpen = contextMenu !== null;
  useEffect(() => {
    const el = rootRef.current;
    if (!menuOpen || !el) return;
    const keep = (e: TouchEvent) => e.stopPropagation();
    el.addEventListener('touchmove', keep, { passive: true });
    return () => el.removeEventListener('touchmove', keep);
  }, [menuOpen]);
  // « Tout lu » porte sur la vue affichée : le menu l'ouvre, puis la liste pose
  // sa propre question (nombre, anciens seulement, « Annuler »). Une vue en
  // ordre aléatoire ne se marque pas.
  const randomViews = useUiStore((s) => s.randomViews);
  const activeServerId = useAuthStore((s) => s.activeServerId);
  // Recherches enregistrées : la vue où elles ont été faites, puis la recherche.
  const savedSearches = useUiStore((s) => s.savedSearches);
  const searches = useMemo(() => savedSearchesOf(savedSearches, activeServerId), [savedSearches, activeServerId]);
  const searchQuery = useFeedStore((s) => s.searchQuery);
  const currentSearch = searchQuery ? searches.find((s) => isSavedSearch([s], searchHere(searchQuery, activeServerId, selectedFeed, filter))) : undefined;
  // Une recherche gardée ouverte est la ligne marquée : sa vue ne l'est pas en plus.
  const markedFeed = currentSearch ? null : selectedFeed;
  /** La vue de la recherche, sous son nom d'aujourd'hui ; absente : disparue. */
  const viewOf = (s: SavedSearch): Subscription | undefined => {
    const id = s.view?.id;
    if (!id) return undefined;
    if (id === ALL_LABELS_STREAM) return { id, title: t('sidebar.allLabels') } as Subscription;
    return subscriptions.find((f) => f.id === id)
      ?? (labels.some((l) => l.id === id) || categories.some((c) => c.id === id) ? (s.view as Subscription) : undefined);
  };
  const searchLabel = (s: SavedSearch) => {
    const where = (viewOf(s) ?? s.view)?.title ?? (s.filter ? t(s.filter === 'starred' ? 'sidebar.starred' : 'sidebar.readLater') : '');
    return where ? `${s.q} · ${where}` : s.q;
  };
  const openSearch = (s: SavedSearch) => {
    const known = viewOf(s);
    // Sa vue a disparu : partout, plutôt que nulle part.
    selectView(known ?? null, s.filter ?? (known ? undefined : 'all'));
    void useFeedStore.getState().search(s.q);
    closeDrawer();
  };
  const canMarkAll = (viewId: string, unread: number) => unread > 0 && !randomViews[randomViewKey(activeServerId, viewId)];
  const openThenMarkAll = (open: () => void) => {
    open();
    useUiStore.getState().setReadingFocus(false); // en Focus, la liste n'est pas montée
    const viewId = useFeedStore.getState().selectedFeed?.id;
    // La liste gardée s'affiche d'abord, avec sa borne d'alors : marquer
    // aussitôt laissait non lus les articles arrivés depuis, que le compteur montrait.
    const settled = (s: { selectedFeed: Subscription | null; searchQuery: string; revalidating: boolean }) => {
      const same = s.selectedFeed?.id === viewId && !s.searchQuery;
      if (same && s.revalidating) return false;
      if (same) setTimeout(() => runToolbarCommand('markAllRead'));
      return true;
    };
    if (settled(useFeedStore.getState())) return;
    const stop = useFeedStore.subscribe((s) => { if (settled(s)) stop(); });
  };

  // L'ordre vit dans `lib/sidebarOrder` : « flux suivant avec non-lus »
  // (issue #35) parcourt exactement la même liste.
  const categories = useMemo(
    () => orderSidebarCategories(subscriptions, categoryOrder, feedOrder, t('sidebar.uncategorized')),
    [subscriptions, categoryOrder, feedOrder, t],
  );

  // When "hide read feeds" is on, drop feeds with no unread — and categories
  // left empty — but always keep the feed you're currently viewing. Disabled
  // in organize mode so every feed stays draggable.
  const displayCategories = useMemo(() => {
    if (!hideReadFeeds || organizeMode) return categories;
    const keepId = selectedFeed?.id;
    return categories
      .map((cat) => ({
        ...cat,
        feeds: cat.feeds.filter((f) => (unreadCounts[f.id] || 0) > 0 || f.id === keepId),
      }))
      .filter((cat) => cat.feeds.length > 0);
  }, [categories, hideReadFeeds, organizeMode, unreadCounts, selectedFeed]);

  // Only the feeds the home view shows: a feed FreshRSS keeps in its category
  // must not swell a badge the list cannot honour.
  const totalUnread = useMemo(() => homeUnreadTotal(unreadCounts, subscriptions), [unreadCounts, subscriptions]);

  // Le flux ou la catégorie ouverts sans clic dans la barre (`n`, le saut
  // après « Tout marquer comme lu », la palette) pouvaient rester hors de vue,
  // barre défilée ailleurs : la ligne est ramenée au bord le plus proche. Le
  // focus clavier la suit s'il était sur une autre ligne de la barre. Une
  // ligne pas encore rendue (catégorie en train de se déplier) est reprise
  // au rendu suivant.
  const navRef = useRef<HTMLElement>(null);
  const revealed = useRef<string | null>(null);
  // Le saut arrivé pendant qu'une boîte a le focus (« Tout lu » confirmé
  // depuis une ligne avec Maj+A, la palette) : la boîte rend ensuite le focus
  // à son déclencheur, l'ANCIENNE ligne, parfois hors de vue. Retenu ici, et
  // honoré au premier focus qui arrive hors de cette boîte : sur une autre
  // ligne de la barre, il passe à la ligne ouverte. Une frappe ou un clic
  // d'abord, et c'est l'utilisateur qui mène : on oublie. `row` : la ligne
  // qui avait le focus avant la boîte ; avec « Masquer les flux lus » elle
  // quitte la barre avec le saut, et la boîte n'a plus à qui rendre le focus.
  const followAfterDialog = useRef<{ dialog: Element | null; row: HTMLElement | null } | null>(null);
  // La dernière ligne de la barre qui a eu le focus, gardée tant qu'il est
  // dans une boîte ; oubliée quand il part ailleurs ou retombe sur la page
  // (un clic Safari ne focalise rien : sans cela, chaque flux ouvert au clic
  // aurait armé le transfert).
  const lastRow = useRef<HTMLElement | null>(null);
  // Observe la boîte retenue jusqu'à sa fermeture (voir `watchDialog`).
  const watcher = useRef<MutationObserver | null>(null);
  const selectedId = selectedFeed?.id ?? null;
  useEffect(() => {
    const nav = navRef.current;
    // Une vue sans ligne (accueil, Non lus, Favoris, une étiquette) oublie la
    // dernière ligne montrée : revenir ensuite au même flux doit la ramener.
    if (!nav || !selectedId) { revealed.current = null; return; }
    if (revealed.current === selectedId) return;
    const row = [...nav.querySelectorAll<HTMLElement>('[data-view-id]')].find((el) => el.dataset.viewId === selectedId);
    if (!row) { revealed.current = null; return; }
    revealed.current = selectedId;
    const box = nav.getBoundingClientRect();
    if (box.height > 0) {
      const r = row.getBoundingClientRect();
      const margin = 8;
      if (r.top < box.top) nav.scrollTop += r.top - box.top - margin;
      else if (r.bottom > box.bottom) nav.scrollTop += r.bottom - box.bottom + margin;
    }
    /** Arme le transfert pour la vague de tâches en cours seulement. */
    function armBriefly(pending: { dialog: Element | null; row: HTMLElement | null }) {
      followAfterDialog.current = pending;
      // Deux tours : le retour de focus d'une surface (`useReturnFocus`) est
      // posé dans la même vague d'effets, parfois après celui-ci.
      setTimeout(() => setTimeout(() => {
        if (followAfterDialog.current === pending) followAfterDialog.current = null;
      }, 0), 0);
    }

    /**
     * Suit la boîte jusqu'à sa fermeture. Si elle n'a rendu le focus à personne
     * parce que la ligne de départ a disparu, il va à la ligne ouverte ; sinon
     * le transfert vit encore une vague (retour de focus différé).
     */
    function watchDialog(pending: { dialog: Element | null; row: HTMLElement | null }) {
      const until = Date.now() + 60_000;
      const observer = new MutationObserver(() => {
        if (followAfterDialog.current !== pending || Date.now() > until) { observer.disconnect(); return; }
        if (pending.dialog?.isConnected) return;
        observer.disconnect();
        const nav = navRef.current;
        const openId = useFeedStore.getState().selectedFeed?.id;
        if (focusIsLost() && pending.row && !pending.row.isConnected && nav && openId) {
          followAfterDialog.current = null;
          byData(nav, 'data-view-id', openId)?.focus({ preventScroll: true });
          return;
        }
        armBriefly({ dialog: null, row: pending.row });
      });
      watcher.current = observer;
      observer.observe(document.body, { childList: true, subtree: true });
    }
    const active = document.activeElement;
    followAfterDialog.current = null;
    watcher.current?.disconnect();
    const lost = focusIsLost();
    // Une boîte posée PAR-DESSUS la barre (pas le tiroir mobile qui la
    // contient, ni du contenu d'article) : celle qui a le focus, ou, focus
    // perdu, la dernière ouverte (bouton désactivé pendant le travail).
    const overBar = (el: Element | null | undefined) => !!el && !el.contains(nav) && !el.closest('.article-content');
    const own = active?.closest('[aria-modal="true"]');
    const dialog = overBar(own) ? own! : lost ? [...document.querySelectorAll('[aria-modal="true"]')].filter(overBar).at(-1) ?? null : null;
    if (active instanceof HTMLElement && active !== row && active.hasAttribute('data-view-id') && nav.contains(active)) {
      row.focus({ preventScroll: true });
    } else if (dialog && !nav.contains(active)) {
      const pending = { dialog, row: lastRow.current };
      followAfterDialog.current = pending;
      watchDialog(pending);
    } else if (lost && lastRow.current && !lastRow.current.isConnected) {
      // « Masquer les flux lus », sans boîte : la ligne focalisée est partie
      // avec le saut.
      row.focus({ preventScroll: true });
    } else if (lost && lastRow.current) {
      // La palette fermée dans le même rendu que le saut : elle rend le focus
      // à la tâche suivante. Le transfert ne vit que jusque-là.
      armBriefly({ dialog: null, row: lastRow.current });
    }
  }, [selectedId, displayCategories, collapsedCategories]);

  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const pending = followAfterDialog.current;
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;
      const bar = navRef.current;
      if (bar?.contains(target) && target.hasAttribute('data-view-id')) lastRow.current = target;
      else if (!target.closest('[aria-modal="true"]') || target.closest('[aria-modal="true"]')!.contains(bar)) lastRow.current = null;
      if (!pending) return;
      if (pending.dialog?.isConnected && pending.dialog.contains(target)) return;
      followAfterDialog.current = null;
      const nav = navRef.current;
      const openId = useFeedStore.getState().selectedFeed?.id;
      if (!nav || !openId || !nav.contains(target) || !target.hasAttribute('data-view-id') || target.dataset.viewId === openId) return;
      byData(nav, 'data-view-id', openId)?.focus({ preventScroll: true });
    };
    // Le focus qui retombe sur la page depuis une ligne encore là (clic
    // ailleurs, Safari) : cette ligne n'est plus « la dernière focalisée ».
    // Vérifié après coup : Chromium émet aussi `focusout` quand la ligne est
    // RETIRÉE de la page (« Masquer les flux lus »), et elle doit alors rester
    // la ligne de départ.
    const onFocusOut = (e: FocusEvent) => {
      const left = e.target;
      if (left !== lastRow.current || e.relatedTarget) return;
      queueMicrotask(() => {
        if (lastRow.current === left && (left as HTMLElement).isConnected && focusIsLost()) lastRow.current = null;
      });
    };
    const forget = () => { followAfterDialog.current = null; };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('keydown', forget, true);
    document.addEventListener('pointerdown', forget, true);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('keydown', forget, true);
      document.removeEventListener('pointerdown', forget, true);
      watcher.current?.disconnect();
    };
  }, []);

  // « Se désabonner » emporte la ligne du flux, et le focus tombait sur la
  // page : il va au flux suivant de la même catégorie, au précédent, sinon à
  // la catégorie (ou, vidée, à sa voisine). Relevé AVANT l'appel.
  const [focusAfterRemoval, setFocusAfterRemoval] = useState<{ ids: string[] } | null>(null);
  useEffect(() => {
    if (!focusAfterRemoval) return;
    const nav = navRef.current;
    focusFirstIfLost(focusAfterRemoval.ids.map((id) => byData(nav, 'data-view-id', id)));
  }, [focusAfterRemoval]);
  async function unsubscribe(feedId: string): Promise<boolean> {
    const at = displayCategories.findIndex((c) => c.feeds.some((f) => f.id === feedId));
    const group = displayCategories[at];
    const i = group ? group.feeds.findIndex((f) => f.id === feedId) : -1;
    const ids = group ? [
      group.feeds[i + 1]?.id, i > 0 ? group.feeds[i - 1]?.id : undefined, group.id,
      displayCategories[at + 1]?.id, at > 0 ? displayCategories[at - 1]?.id : undefined,
    ].filter((id): id is string => !!id && id !== feedId) : [];
    const ok = await removeFeed(feedId);
    if (ok) setFocusAfterRemoval({ ids });
    return ok;
  }

  // Renommer ou supprimer une étiquette, retirer une recherche : la ligne part,
  // le focus va à la ligne sous son nouveau nom, à la voisine, sinon à ce qui
  // suit. Une fois le menu fermé seulement : tant qu'il est là, le focus n'est
  // pas perdu.
  const { owners: nameOwnersNow, rename: renameLabel, remove: removeLabel } = useLabelEdits();
  const labelUnreadServer = useFeedStore((s) => s.labelUnreadServer);
  const rowsToFocus = useRef<(() => Array<HTMLElement | null | undefined>) | null>(null);
  useEffect(() => {
    const rows = rowsToFocus.current;
    if (menuOpen || !rows) return;
    rowsToFocus.current = null;
    focusFirstIfLost(rows());
  }, [menuOpen]);
  const focusLabel = (ids: string[]) => {
    rowsToFocus.current = () => [...ids.map((id) => byData(navRef.current, 'data-label-id', id)), byData(navRef.current, 'data-view-id', ALL_LABELS_STREAM)];
  };
  function removeSearch(search: SavedSearch) {
    const rows = [...navRef.current?.querySelectorAll<HTMLElement>('[data-saved-search]') ?? []];
    const i = searches.findIndex((s) => isSavedSearch([s], search));
    // Sans autre recherche : la première étiquette, catégorie ou flux, juste dessous.
    rowsToFocus.current = () => [rows[i + 1], rows[i - 1], navRef.current?.querySelector<HTMLElement>('[data-view-id]')];
    useUiStore.getState().toggleSavedSearch(search);
  }
  const renameLabelRow = (labelId: string, name: string) => renameLabel(labelId, name, (id) => focusLabel([id]));
  async function deleteLabelRow(labelId: string): Promise<boolean> {
    const rows = [...(navRef.current?.querySelectorAll<HTMLElement>('[data-label-id]') ?? [])].map((el) => el.dataset.labelId!);
    const i = rows.indexOf(labelId);
    const ok = await removeLabel(labelId);
    if (ok) focusLabel([rows[i + 1], rows[i - 1]].filter((id) => !!id));
    return ok;
  }

  function toggleCategory(catId: string) {
    toggleCategoryCollapsed(catId);
  }

  async function handleRefresh() {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  }

  // Drag & drop for categories
  const handleCatDragStart = useCallback((e: ReactDragEvent, catId: string) => {
    setDragItem({ type: 'category', id: catId });
    e.dataTransfer.effectAllowed = 'move';
  }, []);

  const handleCatDragOver = useCallback((e: ReactDragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }, []);

  const handleCatDrop = useCallback(
    (e: ReactDragEvent, targetCatId: string) => {
      e.preventDefault();
      if (!dragItem || dragItem.type !== 'category') return;
      const ids = categories.map((c) => c.id);
      const fromIdx = ids.indexOf(dragItem.id);
      const toIdx = ids.indexOf(targetCatId);
      if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;
      const newOrder = [...ids];
      newOrder.splice(fromIdx, 1);
      newOrder.splice(toIdx, 0, dragItem.id);
      setCategoryOrder(newOrder);
      setDragItem(null);
    },
    [dragItem, categories, setCategoryOrder]
  );

  // Drag & drop for feeds within a category
  const handleFeedDragStart = useCallback((e: ReactDragEvent, feedId: string, catId: string) => {
    setDragItem({ type: 'feed', id: feedId, catId });
    e.dataTransfer.effectAllowed = 'move';
  }, []);

  const handleFeedDrop = useCallback(
    (e: ReactDragEvent, targetFeedId: string, catId: string) => {
      e.preventDefault();
      if (!dragItem || dragItem.type !== 'feed' || dragItem.catId !== catId) return;
      const cat = categories.find((c) => c.id === catId);
      if (!cat) return;
      const ids = cat.feeds.map((f) => f.id);
      const fromIdx = ids.indexOf(dragItem.id);
      const toIdx = ids.indexOf(targetFeedId);
      if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;
      const newOrder = [...ids];
      newOrder.splice(fromIdx, 1);
      newOrder.splice(toIdx, 0, dragItem.id);
      setFeedOrder(catId, newOrder);
      setDragItem(null);
    },
    [dragItem, categories, setFeedOrder]
  );

  const serverName = (() => {
    try {
      return new URL(serverUrl).hostname;
    } catch {
      return serverUrl;
    }
  })();

  // Ne ferme que CE menu : la réponse tardive d'un renommage fermait le suivant.
  const closeMenu = () => setContextMenu((now) => (now === contextMenu ? null : now));
  const menuPlacement = { x: contextMenu?.x ?? 0, y: contextMenu?.y ?? 0, sheet: isMobile, onClose: closeMenu };
  const openLabel = (label: { id: string; title: string }) => { selectView(label as Subscription); closeDrawer(); };

  /** Avant les catégories, ou après (réglage `labelsAfterFeeds`). */
  const labelSection = labels.length > 0 && (
    <>
      <div className="h-px mx-3 my-3" style={{ background: 'var(--sidebar-divider)' }} />
      <LabelSection
        labels={labels}
        selectedFeed={markedFeed}
        selectLabel={openLabel}
        allSelected={markedFeed?.id === ALL_LABELS_STREAM}
        onViewAll={() => { selectView({ id: ALL_LABELS_STREAM, title: t('sidebar.allLabels') } as Subscription); closeDrawer(); }}
        onArticleDrop={(article, labelId) => {
          if (!article.labels?.includes(labelId)) {
            toggleArticleLabel(article, labelId);
          }
        }}
        onOpenMenu={(label, point) => setContextMenu({ kind: 'label', label, ...point })}
      />
    </>
  );

  return (
    <div ref={rootRef} className={`sidebar h-full flex flex-col ${isMobile ? 'sidebar-mobile' : ''}`} style={{ background: 'var(--sidebar-bg)' }}>
      {/* Header — gradient vert */}
      <div
        className="sidebar-header px-4 py-5 pb-4 flex-shrink-0"
        style={{ background: 'var(--sidebar-header-bg)' }}
      >
        {/* Texte du navigateur agrandi : les boutons passent sous le nom au lieu de sortir
            du panneau. À la taille normale, tout tient et rien ne bouge. */}
        <div className={`flex items-center gap-2.5 ${appLogo && logoMode === 'large' ? '' : 'flex-wrap'}`}>
          {appLogo && logoMode === 'large' ? (
            /* Full mode: the custom logo replaces the title + server name */
            <img
              src={appLogo}
              alt={appTitle}
              className="h-8 flex-shrink-0 object-contain rounded"
              style={{ maxWidth: 'calc(100% - 80px)' }}
            />
          ) : (
            /* Compact mode (custom small logo) OR default: logo + title + server */
            <>
              <img
                src={appLogo || '/logo_frirss.png'}
                alt={appTitle}
                className={`w-9 h-9 rounded-lg flex-shrink-0 object-contain ${appLogo ? '' : 'bg-white p-0.5'}`}
              />
              <div className="flex-1" style={{ minWidth: 'max(0px, 6rem - 96px)' }}>
                {/* Plus un titre : le `h1` de la page est porté par `AppMain`. */}
                <p
                  className="font-extrabold text-[17px] leading-tight truncate tracking-tight"
                  style={{
                    background: 'linear-gradient(180deg, #ffffff 0%, rgba(255,255,255,0.72) 100%)',
                    WebkitBackgroundClip: 'text',
                    backgroundClip: 'text',
                    WebkitTextFillColor: 'transparent',
                    color: 'transparent',
                    filter: 'drop-shadow(0 1px 1px rgba(0,0,0,0.18))',
                  }}
                >{appTitle}</p>
                <p className="text-[11px] truncate" style={{ color: 'rgb(255 255 255 / var(--sidebar-dim, 0.7))' }}>
                  {serverName}
                </p>
              </div>
            </>
          )}
          <div className="flex items-center gap-2.5 flex-shrink-0 ml-auto">
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            className={`flex-shrink-0 rounded transition-colors hover:bg-white/20 text-white/80 ${isMobile ? 'p-2' : 'p-1.5'}`}
            title={t('sidebar.refresh')}
            aria-label={t('sidebar.refresh')}
          >
            <svg
              className={`${isMobile ? 'w-5 h-5' : 'w-4 h-4'} ${refreshing ? 'animate-spin' : ''}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </button>
          <button
            onClick={toggleSidebar}
            className={`flex-shrink-0 rounded transition-colors hover:bg-white/20 text-white/80 ${isMobile ? 'p-2' : 'p-1.5'}`}
            title={t('sidebar.hideSidebar') + (isMobile || !sidebarKey ? '' : ` (${keyLabel(sidebarKey, t)})`)}
            aria-label={t('sidebar.hideSidebar')}
          >
            {isMobile ? (
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            ) : (
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />
              </svg>
            )}
          </button>
          </div>
        </div>
      </div>

      {/* Toolbar — favicon toggle + organize (desktop-oriented controls
          hidden on mobile to declutter; only Add feed remains) */}
      <div className="sidebar-tools px-3 py-2 flex items-center gap-1 flex-shrink-0" style={{ borderBottom: '1px solid var(--sidebar-divider)' }}>
        {/* Sans boîte à la souris. Au doigt, les deux boutons de disposition
            s'ajoutent : le groupe passe à la ligne et le « + » reste visible. */}
        <div className="sidebar-tools__group">
        {/* Layout toggle (desktop / mobile) — only shown on touch tablets via CSS */}
        <div className="layout-toggle items-center gap-0.5 mr-1">
          <button
            onClick={() => setLayoutMode('desktop')}
            className="p-1.5 rounded transition-colors hover-tint"
            style={{ color: breakpoint === 'desktop' ? 'var(--accent)' : 'var(--sidebar-text)' }}
            title={t('sidebar.layoutDesktop')}
            aria-label={t('sidebar.layoutDesktop')}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 17.25v1.007a3 3 0 01-.879 2.122L7.5 21h9l-.621-.621A3 3 0 0115 18.257V17.25m6-12V15a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 15V5.25m18 0A2.25 2.25 0 0018.75 3H5.25A2.25 2.25 0 003 5.25m18 0V12a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 12V5.25" />
            </svg>
          </button>
          <button
            onClick={() => setLayoutMode('mobile')}
            className="p-1.5 rounded transition-colors hover-tint"
            style={{ color: breakpoint !== 'desktop' ? 'var(--accent)' : 'var(--sidebar-text)' }}
            title={t('sidebar.layoutMobile')}
            aria-label={t('sidebar.layoutMobile')}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 1.5H8.25A2.25 2.25 0 006 3.75v16.5a2.25 2.25 0 002.25 2.25h7.5A2.25 2.25 0 0018 20.25V3.75a2.25 2.25 0 00-2.25-2.25H13.5m-3 0V3h3V1.5m-3 0h3m-3 18.75h3" />
            </svg>
          </button>
        </div>
        <button
          onClick={toggleHideReadFeeds}
          className="p-1.5 rounded transition-colors hover-tint"
          style={{ color: hideReadFeeds ? 'var(--accent)' : 'var(--sidebar-text)' }}
          title={hideReadFeeds ? t('sidebar.showReadFeeds') : t('sidebar.hideReadFeeds')}
          aria-label={hideReadFeeds ? t('sidebar.showReadFeeds') : t('sidebar.hideReadFeeds')}
        >
          {hideReadFeeds ? (
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.451 10.451 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
            </svg>
          ) : (
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
          )}
        </button>
        {!isMobile && (
          <>
            <button
              onClick={toggleFavicons}
              className="p-1.5 rounded transition-colors hover-tint"
              style={{ color: showFavicons ? 'var(--accent)' : 'var(--sidebar-text)' }}
              title={showFavicons ? t('sidebar.hideFavicons') : t('sidebar.showFavicons')}
              aria-label={showFavicons ? t('sidebar.hideFavicons') : t('sidebar.showFavicons')}
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3.75 21h16.5A2.25 2.25 0 0022.5 18.75V5.25A2.25 2.25 0 0020.25 3H3.75A2.25 2.25 0 001.5 5.25v13.5A2.25 2.25 0 003.75 21z" />
              </svg>
            </button>
            <button
              onClick={() => setOrganizeMode(!organizeMode)}
              className="p-1.5 rounded transition-colors hover-tint"
              style={{ color: organizeMode ? 'var(--accent)' : 'var(--sidebar-text)' }}
              title={organizeMode ? t('sidebar.organizeEnd') : t('sidebar.organize')}
              aria-label={organizeMode ? t('sidebar.organizeEnd') : t('sidebar.organize')}
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5M3.75 17.25h16.5" />
              </svg>
            </button>

            {/* Sidebar font size control */}
            <div className="flex items-center gap-0 ml-1">
              <button
                onClick={() => { if (sidebarFontSize > SIDEBAR_FONT_MIN) setFontSize('sidebar-feed', String(sidebarFontSize - 1)); }}
                disabled={sidebarFontSize <= SIDEBAR_FONT_MIN}
                className="p-1 rounded transition-colors hover-tint disabled:opacity-30"
                style={{ color: 'var(--sidebar-text)' }}
                title={t('sidebar.reduceText')}
                aria-label={t('sidebar.reduceText')}
              >
                <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <text x="3" y="20" fontSize="18" fontWeight="bold" fill="currentColor" stroke="none">A</text>
                </svg>
              </button>
              <button
                onClick={() => { if (sidebarFontSize < SIDEBAR_FONT_MAX) setFontSize('sidebar-feed', String(sidebarFontSize + 1)); }}
                disabled={sidebarFontSize >= SIDEBAR_FONT_MAX}
                className="p-1 rounded transition-colors hover-tint disabled:opacity-30"
                style={{ color: 'var(--sidebar-text)' }}
                title={t('sidebar.enlargeText')}
                aria-label={t('sidebar.enlargeText')}
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <text x="3" y="20" fontSize="22" fontWeight="bold" fill="currentColor" stroke="none">A</text>
                </svg>
              </button>
            </div>
          </>
        )}

        </div>
        <div className="flex-1 sidebar-tools__spacer" />
        {/* Au téléphone, le libellé vit DANS le bouton, contre son « + » : seul
            à gauche, il suivait l'icône œil et semblait la nommer. Toute la
            ligne « Ajouter un flux + » se touche. */}
        <button
          onClick={() => setAddFeedOpen(true)}
          className={`rounded transition-colors hover-tint ${isMobile ? 'flex items-center gap-1.5 py-2 pl-2.5 pr-2' : 'p-1.5'}`}
          style={{ color: 'var(--accent)' }}
          title={t('sidebar.addFeed')}
          aria-label={t('sidebar.addFeed')}
        >
          {isMobile && (
            <span className="text-xs font-semibold" style={{ color: 'var(--sidebar-text)' }}>
              {t('sidebar.addFeed')}
            </span>
          )}
          <svg className={isMobile ? 'w-5 h-5' : 'w-3.5 h-3.5'} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
          </svg>
        </button>
        {organizeMode && (
          <span className="sidebar-tools__mode text-[9px] ml-1 uppercase tracking-wider" style={{ color: 'var(--sidebar-accent-text, var(--accent))' }}>
            {t('sidebar.organizing')}
          </span>
        )}
      </div>

      {/* Filters */}
      <nav ref={navRef} className="flex-1 overflow-y-auto sidebar-scroll py-2">
        <FilterItem
          icon={
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 13.5h3.86a2.25 2.25 0 012.012 1.244l.256.512a2.25 2.25 0 002.013 1.244h3.218a2.25 2.25 0 002.013-1.244l.256-.512a2.25 2.25 0 012.013-1.244h3.859m-17.5 0V6.75A2.25 2.25 0 014.5 4.5h15A2.25 2.25 0 0121.75 6.75v6.75m-19.5 0v4.5A2.25 2.25 0 004.5 19.5h15a2.25 2.25 0 002.25-2.25v-4.5" />
            </svg>
          }
          label={t('sidebar.allFeeds')}
          active={!currentSearch && homeEntryActive('all', { hasFeed: !!selectedFeed, filter, scope: unreadOnlyScope, homeEntry })}
          count={totalUnread}
          onClick={() => { selectHomeAll(); closeDrawer(); }}
        />
        <FilterItem
          icon={
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
          }
          label={t('sidebar.unread')}
          active={!currentSearch && homeEntryActive('unread', { hasFeed: !!selectedFeed, filter, scope: unreadOnlyScope, homeEntry })}
          count={totalUnread}
          onClick={() => { selectView(null, 'unread'); closeDrawer(); }}
        />
        <FilterItem
          icon={
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z" />
            </svg>
          }
          label={t('sidebar.starred')}
          active={!currentSearch && filter === 'starred' && !selectedFeed}
          count={starredRow.count}
          badge={starredRow.badge}
          badgeColor="var(--sidebar-star)"
          onClick={() => { selectView(null, 'starred'); closeDrawer(); }}
          onArticleDrop={(article) => {
            if (!article.starred) toggleStar(article);
          }}
          onContextMenu={(e) => { e.preventDefault(); startAdding(STARRED_PREFIX); }}
          onAdd={() => startAdding(STARRED_PREFIX)}
          onToggleCollapse={() => toggleSavedCollapsed(STARRED_PREFIX)}
          collapsed={!!savedCollapsed[STARRED_PREFIX]}
          hasChildren={hasSaved(STARRED_PREFIX)}
        />
        <SavedCategoryList searchMarked={!!currentSearch} prefix={STARRED_PREFIX} adding={addingIn === STARRED_PREFIX} onAddingDone={() => setAddingIn((cur) => (cur === STARRED_PREFIX ? null : cur))} />
        <FilterItem
          icon={
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          }
          label={t('sidebar.readLater')}
          active={!currentSearch && filter === 'readlater' && !selectedFeed}
          count={readLaterRow.count}
          badge={readLaterRow.badge}
          badgeColor="var(--sidebar-readlater)"
          onClick={() => { selectView(null, 'readlater'); closeDrawer(); }}
          onArticleDrop={(article) => {
            if (!article.labels?.includes(READ_LATER_LABEL)) toggleReadLater(article);
          }}
          onContextMenu={(e) => { e.preventDefault(); startAdding(READ_LATER_PREFIX); }}
          onAdd={() => startAdding(READ_LATER_PREFIX)}
          onToggleCollapse={() => toggleSavedCollapsed(READ_LATER_PREFIX)}
          collapsed={!!savedCollapsed[READ_LATER_PREFIX]}
          hasChildren={hasSaved(READ_LATER_PREFIX)}
        />
        <SavedCategoryList searchMarked={!!currentSearch} prefix={READ_LATER_PREFIX} adding={addingIn === READ_LATER_PREFIX} onAddingDone={() => setAddingIn((cur) => (cur === READ_LATER_PREFIX ? null : cur))} />

        {searches.map((s) => (
          <FilterItem
            key={`${s.view?.id ?? ''}|${s.filter ?? ''}|${s.q}`}
            icon={
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
              </svg>
            }
            savedSearch
            label={searchLabel(s)}
            active={s === currentSearch}
            onClick={() => openSearch(s)}
            onContextMenu={(e) => { e.preventDefault(); setContextMenu({ kind: 'search', search: s, x: e.clientX, y: e.clientY }); }}
            onLongPress={(point) => setContextMenu({ kind: 'search', search: s, ...point })}
          />
        ))}

        {!labelsAfterFeeds && labelSection}

        <div className="h-px mx-3 my-3" style={{ background: 'var(--sidebar-divider)' }} />

        {/* Categories & feeds */}
        {displayCategories.map((cat, catIndex) => {
          const catUnread = cat.feeds.reduce(
            (sum, f) => sum + (unreadCounts[f.id] || 0), 0
          );
          const chevronId = `${catIdBase}-${catIndex}-chevron`;
          const nameId = `${catIdBase}-${catIndex}-name`;
          const openCategory = () => { selectCategory({ id: cat.id, label: cat.label }); closeDrawer(); };
          const openMenu = !organizeMode && cat.id !== UNCATEGORIZED && canMarkAll(cat.id, catUnread)
            ? (x: number, y: number) => setContextMenu({ kind: 'category', category: { name: cat.label, open: openCategory }, x, y })
            : undefined;
          return (
            <div
              key={cat.id}
              className="mb-3"
              draggable={organizeMode}
              onDragStart={organizeMode ? (e) => handleCatDragStart(e, cat.id) : undefined}
              onDragOver={organizeMode ? handleCatDragOver : undefined}
              onDrop={organizeMode ? (e) => handleCatDrop(e, cat.id) : undefined}
            >
              <div
                className={`sidebar-category-row w-full flex items-center gap-2 px-4 py-1.5 text-[11px] font-bold tracking-widest uppercase transition-colors ${
                  organizeMode ? 'cursor-grab active:cursor-grabbing' : 'hover-tint'
                } ${markedFeed?.id === cat.id ? 'sidebar-feed-active' : ''}`}
                data-theme={markedFeed?.id === cat.id ? 'sidebar-text-active' : 'sidebar-category-text'}
                style={{
                  color: markedFeed?.id === cat.id ? 'var(--sidebar-text-active)' : 'var(--sidebar-category-text)',
                  fontSize: 'var(--fs-sidebar-category)',
                }}
              >
                {organizeMode && (
                  <svg className="w-3 h-3 flex-shrink-0 opacity-50" fill="currentColor" viewBox="0 0 20 20">
                    <path d="M7 2a2 2 0 10.001 4.001A2 2 0 007 2zm0 6a2 2 0 10.001 4.001A2 2 0 007 8zm0 6a2 2 0 10.001 4.001A2 2 0 007 14zm6-12a2 2 0 10.001 4.001A2 2 0 0013 2zm0 6a2 2 0 10.001 4.001A2 2 0 0013 8zm0 6a2 2 0 10.001 4.001A2 2 0 0013 14z" />
                  </svg>
                )}
                {/* Chevron: dedicated collapse/expand toggle. Nommé « Replier
                    la catégorie » + son nom : un lecteur d'écran l'annonçait
                    onze fois sans dire laquelle. */}
                <button
                  id={chevronId}
                  onClick={(e) => { e.stopPropagation(); toggleCategory(cat.id); }}
                  className="category-chevron flex-shrink-0 hover:opacity-70 transition-opacity"
                  aria-label={collapsedCategories[cat.id] ? t('sidebar.expandCategory') : t('sidebar.collapseCategory')}
                  aria-labelledby={`${chevronId} ${nameId}`}
                  aria-expanded={!collapsedCategories[cat.id]}
                >
                  <svg
                    className={`w-3 h-3 transition-transform ${collapsedCategories[cat.id] ? '' : 'rotate-90'}`}
                    fill="currentColor"
                    viewBox="0 0 20 20"
                  >
                    <path
                      fillRule="evenodd"
                      d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z"
                      clipRule="evenodd"
                    />
                  </svg>
                </button>
                {/* Name: opens the aggregated "all articles in this category" view. */}
                <CategoryName
                  id={nameId}
                  viewId={cat.id}
                  label={cat.label}
                  isSelected={markedFeed?.id === cat.id}
                  onSelect={organizeMode ? undefined : openCategory}
                  onOpenMenu={openMenu}
                />
                {catUnread > 0 && (
                  <span className="relative flex-shrink-0 min-w-6 h-5 -my-1 flex items-center justify-center">
                    {openMenu && (
                      <button
                        type="button"
                        className="absolute inset-0 items-center justify-center rounded-md sidebar-feed-edit-btn"
                        style={{ background: 'rgba(255,255,255,0.1)' }}
                        title={t('sidebar.editCategory')}
                        aria-label={t('sidebar.editCategory')}
                        aria-expanded={contextMenu?.kind === 'category' && contextMenu.category.name === cat.label}
                        onClick={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          // Ce bouton se cache avec le survol : le menu, fermé, rend le focus au nom.
                          document.getElementById(nameId)?.focus({ preventScroll: true });
                          openMenu(r.right, r.top);
                        }}
                      >
                        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" style={{ color: 'var(--sidebar-text-active)' }}>
                          <circle cx="6" cy="12" r="1.5" />
                          <circle cx="12" cy="12" r="1.5" />
                          <circle cx="18" cy="12" r="1.5" />
                        </svg>
                      </button>
                    )}
                    <span className={openMenu ? 'sidebar-feed-count' : undefined}><CategoryBadge count={catUnread} kind="unread" /></span>
                  </span>
                )}
              </div>
              {!collapsedCategories[cat.id] &&
                cat.feeds.map((feed) => (
                  <FeedItem
                    key={feed.id}
                    feed={feed}
                    isSelected={markedFeed?.id === feed.id}
                    unreadCount={unreadCounts[feed.id] || 0}
                    showFavicons={showFavicons}
                    organizeMode={organizeMode}
                    onSelect={() => { selectView(feed); closeDrawer(); }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setContextMenu({ kind: 'feed', feed, x: e.clientX, y: e.clientY });
                    }}
                    onOpenMenu={(rect) => {
                      setContextMenu({ kind: 'feed', feed, x: rect.right, y: rect.top });
                    }}
                    onDragStart={(e) => { e.stopPropagation(); handleFeedDragStart(e, feed.id, cat.id); }}
                    onDragOver={(e) => { e.stopPropagation(); e.preventDefault(); }}
                    onDrop={(e) => { e.stopPropagation(); handleFeedDrop(e, feed.id, cat.id); }}
                  />
                ))}
            </div>
          );
        })}

        {labelsAfterFeeds && labelSection}
      </nav>

      {/* App version. Dev/test builds show a beta label (e.g. "v1.3.4b3") in the
          accent colour so it's clear which test build is running. */}
      <div className="px-3 pb-1 flex-shrink-0 text-center select-none">
        <span
          className="text-[10px]"
          style={
            __APP_DEV_VERSION__
              ? { color: 'var(--sidebar-accent-text, var(--accent))', opacity: 'var(--sidebar-dim, 0.85)' }
              : { color: 'var(--sidebar-text)', opacity: 'var(--sidebar-dim, 0.45)' }
          }
        >
          {resolveVersionLabel(__APP_DEV_VERSION__, __APP_VERSION__)}
        </span>
      </div>

      {/* Footer */}
      <div
        className="sidebar-bottom p-3 flex-shrink-0 flex items-center gap-1"
        style={{ borderTop: '1px solid var(--sidebar-divider)' }}
      >
        {/* Le libellé cède, les icônes non : à la largeur minimale (160 px)
            les trois icônes et le texte ne tiennent pas ensemble, et c'est
            l'engrenage qui sortait du cadre. */}
        <button
          onClick={logout}
          className="text-[11px] transition-colors hover:text-white/60 truncate min-w-0"
          style={{ color: 'var(--sidebar-text)' }}
          title={t('sidebar.disconnect')}
        >
          {t('sidebar.disconnect')}
        </button>
        <div className="flex-1 min-w-0" />
        {/* Étoile et soutien, à côté de l'engrenage des préférences. Discrets :
            c'est une application qu'on ouvre vingt fois par jour, un appel au
            soutien qui se voit en permanence y deviendrait pesant. */}
        <a
          href="https://github.com/Fripix/Frirss"
          target="_blank"
          rel="noopener noreferrer"
          className="sidebar-link"
          title={t('sidebar.starOnGithub')}
          aria-label={t('sidebar.starOnGithub')}
        >
          <svg viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
          </svg>
        </a>
        <a
          href="https://buymeacoffee.com/fripix"
          target="_blank"
          rel="noopener noreferrer"
          className="sidebar-link"
          title={t('sidebar.support')}
          aria-label={t('sidebar.support')}
        >
          {/* Tasse dessinée en traits, pas le logo de la marque : elle reste
              dans la famille d'icônes de l'application. */}
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 8h12v7a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V8z" />
            <path d="M16 10h2.2a2.3 2.3 0 0 1 0 4.6H16" />
            <path d="M7.5 3.2v1.6M11 2.6v2.2M14.5 3.2v1.6" />
          </svg>
        </a>
        <button
          onClick={() => useThemeStore.getState().openPreferences()}
          className="p-1.5 rounded-md transition-colors hover-tint-strong flex-shrink-0"
          style={{ color: 'var(--sidebar-text-active)' }}
          title={t('sidebar.preferences')}
          aria-label={t('sidebar.preferences')}
        >
          <svg className="w-[18px] h-[18px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 011.37.49l1.296 2.247a1.125 1.125 0 01-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a6.759 6.759 0 010 .255c-.007.378.138.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 01-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.57 6.57 0 01-.22.128c-.331.183-.581.495-.644.869l-.213 1.28c-.09.543-.56.941-1.11.941h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 01-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 01-1.369-.49l-1.297-2.247a1.125 1.125 0 01.26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 010-.255c.007-.378-.138-.75-.43-.992l-1.004-.827a1.125 1.125 0 01-.26-1.43l1.297-2.247a1.125 1.125 0 011.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.087.22-.128.332-.183.582-.495.644-.869l.214-1.281z" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
        </button>
      </div>

      {addFeedOpen && <AddFeedDialog onClose={() => setAddFeedOpen(false)} />}
      {contextMenu?.kind === 'search' && (
        <SearchContextMenu
          {...menuPlacement}
          name={searchLabel(contextMenu.search)}
          onRemove={() => removeSearch(contextMenu.search)}
        />
      )}
      {contextMenu?.kind === 'category' && (
        <CategoryContextMenu
          {...menuPlacement}
          name={contextMenu.category.name}
          onMarkAllRead={() => openThenMarkAll(contextMenu.category.open)}
        />
      )}
      {contextMenu?.kind === 'feed' && (
        <FeedContextMenu
          {...menuPlacement}
          feed={contextMenu.feed}
          onMarkAllRead={canMarkAll(contextMenu.feed.id, unreadCounts[contextMenu.feed.id] || 0)
            ? () => openThenMarkAll(() => { selectView(contextMenu.feed); closeDrawer(); })
            : undefined}
          onRename={renameFeed}
          onDelete={unsubscribe}
        />
      )}
      {contextMenu?.kind === 'label' && (
        <LabelContextMenu
          {...menuPlacement}
          label={contextMenu.label}
          owners={nameOwnersNow}
          // Avant FreshRSS 1.26, le serveur ne compte pas les non-lus d'une
          // étiquette : l'entrée reste, et la liste dira s'il n'y avait rien.
          onMarkAllRead={canMarkAll(contextMenu.label.id, labelUnreadServer === true ? unreadCounts[contextMenu.label.id] || 0 : 1)
            ? () => openThenMarkAll(() => openLabel({ id: contextMenu.label.id, title: nameOf(contextMenu.label.id) }))
            : undefined}
          onRename={renameLabelRow}
          onDelete={deleteLabelRow}
        />
      )}
    </div>
  );
}

interface FeedContextMenuProps extends MenuPlacement {
  /** Absent : rien à marquer dans ce flux. */
  onMarkAllRead?: () => void;
  feed: Subscription;
  onRename: (feedId: string, title: string) => Promise<boolean>;
  onDelete: (feedId: string) => Promise<boolean>;
}

/**
 * Shell shared by the per-feed override pickers: a segmented row of icon
 * buttons, same look as the toolbar's layout toggle so the two read as the
 * same control. '' = follow the global setting.
 */
function OverridePicker({ value, onChange, options, label }: {
  value: string;
  onChange: (v: string) => void;
  options: { id: string; title: string; icon: ReactNode }[];
  /** Le réglage que le groupe choisit : les trois groupes du menu commencent
   *  tous par « Par défaut », qui sans lui ne disait pas de quoi. */
  label: string;
}) {
  const sheet = useInMenuSheet();
  return (
    <div
      role="group"
      aria-label={label}
      data-theme="list-active"
      className="flex items-center gap-0.5 rounded-md p-0.5 flex-shrink-0"
      style={{ background: 'var(--list-active)' }}
    >
      {options.map((opt) => (
        <button
          key={opt.id || 'default'}
          onClick={() => onChange(opt.id)}
          title={opt.title}
          aria-label={opt.title}
          aria-pressed={value === opt.id}
          className={`${sheet ? 'w-11 h-11 flex items-center justify-center' : 'p-1'} rounded transition-all ${
            value === opt.id
              ? 'bg-[var(--panel-bg)] shadow-sm text-[var(--accent)]'
              : 'text-[var(--list-summary)] hover:text-[var(--list-title)]'
          }`}
        >
          <svg className={sheet ? 'w-5 h-5' : 'w-3.5 h-3.5'} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
            {opt.icon}
          </svg>
        </button>
      ))}
    </div>
  );
}

// Reset arrow — "go back to the global setting". Shared by every override picker.
const RESET_ICON = <path strokeLinecap="round" strokeLinejoin="round" d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3" />;

/** Per-feed layout picker: default / list / side by side / grid. */
function FeedLayoutPicker({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const { t } = useTranslation();
  const options = [
    { id: '', title: t('sidebar.feedLayoutDefault'), icon: RESET_ICON },
    {
      id: '2',
      title: t('articleList.listOnly'),
      icon: (
        <>
          <rect x="3" y="4.5" width="18" height="15" rx="1.5" />
          <path strokeLinecap="round" d="M7 9h10M7 12h10M7 15h6" />
        </>
      ),
    },
    {
      id: '3',
      title: t('articleList.listAndReading'),
      icon: (
        <>
          <rect x="3" y="4.5" width="18" height="15" rx="1.5" />
          <line x1="11" y1="4.5" x2="11" y2="19.5" />
          <path strokeLinecap="round" d="M6 9h3M6 12h3M14 9h4M14 11.5h4M14 14h2.5" />
        </>
      ),
    },
    {
      id: 'grid',
      title: t('articleList.gridLayout'),
      icon: <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75h6.5v6.5h-6.5v-6.5zm10 0h6.5v6.5h-6.5v-6.5zm-10 10h6.5v6.5h-6.5v-6.5zm10 0h6.5v6.5h-6.5v-6.5z" />,
    },
  ];
  return <OverridePicker value={value} onChange={onChange} options={options} label={label} />;
}

/**
 * Per-feed full-article picker: default / yes / no. The document glyph,
 * filled for "yes", outlined for "no".
 */
function FeedAutoExtractPicker({ value, onChange, label }: { value: boolean | undefined; onChange: (v: boolean | '') => void; label: string }) {
  const { t } = useTranslation();
  const DOC = 'M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z';
  const options = [
    { id: '', title: t('sidebar.feedLayoutDefault'), icon: RESET_ICON },
    { id: 'on', title: t('sidebar.autoExtractOn'), icon: <path strokeLinecap="round" strokeLinejoin="round" fill="currentColor" fillOpacity={0.25} d={DOC} /> },
    { id: 'off', title: t('sidebar.autoExtractOff'), icon: <><path strokeLinecap="round" strokeLinejoin="round" d={DOC} /><path strokeLinecap="round" d="M4 4l16 16" /></> },
  ];
  const current = value === true ? 'on' : value === false ? 'off' : '';
  return <OverridePicker value={current} onChange={(v) => onChange(v === 'on' ? true : v === 'off' ? false : '')} options={options} label={label} />;
}

/**
 * Per-feed order picker: default / newest first / oldest first / random. The glyphs
 * are the two sort marks, told apart by the ARROW: down for newest first
 * (descending), up for oldest first (ascending). The bars alone did not do
 * it — at 14 px, which of two bars is the longer one is invisible, and the
 * pair read as the same icon.
 */
function FeedOrderPicker({ value, onChange, label }: { value: ArticleOrder | 'random' | ''; onChange: (v: ArticleOrder | 'random' | '') => void; label: string }) {
  const { t } = useTranslation();
  const options = [
    { id: '', title: t('sidebar.feedLayoutDefault'), icon: RESET_ICON },
    {
      id: 'newest',
      title: t('preferences.general.articleOrderNewest'),
      icon: <path strokeLinecap="round" strokeLinejoin="round" d="m3 15 4 4 4-4M7 19V5M12 7h9M12 13h5" />,
    },
    {
      id: 'oldest',
      title: t('preferences.general.articleOrderOldest'),
      icon: <path strokeLinecap="round" strokeLinejoin="round" d="m3 9 4-4 4 4M7 5v14M12 11h5M12 17h9" />,
    },
    {
      id: 'random',
      title: t('articleList.random'),
      icon: <path strokeLinecap="round" strokeLinejoin="round" d="M3 7h3.5c1.6 0 3 .8 3.9 2.1l3.2 5.8c.9 1.3 2.3 2.1 3.9 2.1H21M3 17h3.5c1.3 0 2.5-.6 3.4-1.5M13.1 8.5c.9-.9 2.1-1.5 3.4-1.5H21M18 4l3 3-3 3M18 14l3 3-3 3" />,
    },
  ];
  return <OverridePicker value={value} onChange={(v) => onChange(v as ArticleOrder | 'random' | '')} options={options} label={label} />;
}

export function FeedContextMenu({ feed, onMarkAllRead, onRename, onDelete, onClose, ...placement }: FeedContextMenuProps) {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState<'rename' | 'confirmDelete' | null>(null);
  const [renameValue, setRenameValue] = useState(feed.title);
  // Le menu agit sur un numéro de flux, et l'autre serveur a le sien. La question se
  // referme d'elle-même, sauf validée : elle attend alors sa réponse.
  useOnServerChange(() => { if (mode !== 'confirmDelete') onClose(); });
  const pushToast = useUiStore((s) => s.pushToast);
  const feedSettings = useUiStore((s) => s.feedSettings);
  const setFeedAutoExtract = useUiStore((s) => s.setFeedAutoExtract);
  const setFeedLayout = useUiStore((s) => s.setFeedLayout);
  const setFeedOpenSite = useUiStore((s) => s.setFeedOpenSite);
  const silent = silentSince(useFeedStore((s) => s.newestItems?.[feed.id]));
  const setFeedArticleOrder = useUiStore((s) => s.setFeedArticleOrder);
  const setViewRandom = useUiStore((s) => s.setViewRandom);
  const feedAutoExtract = feedSettings[feed.id]?.autoExtract; // true | false | undefined (= suit le défaut)
  const activeServerId = useAuthStore((s) => s.activeServerId);
  const overrides = feedOverride(feedSettings, activeServerId, feed.id);
  const feedLayout = overrides.layout || '';
  const isRandom = useUiStore((s) => !!s.randomViews[randomViewKey(activeServerId, feed.id)]);
  const feedOrder = isRandom ? 'random' : overrides.order || '';

  async function rename() {
    if (renameValue.trim() && renameValue.trim() !== feed.title) {
      // Un échec se dit : le menu se fermait comme si le flux était renommé.
      const ok = await onRename(feed.id, renameValue.trim());
      if (!ok) pushToast(t('sidebar.renameFailed'), { tone: 'error' });
    }
    onClose();
  }

  return (
    <>
      <SidebarMenu {...placement} onClose={onClose} title={mode === 'rename' ? t('sidebar.renameFeed') : feed.title} locked={mode === 'confirmDelete'} shape={mode}>
        {mode === 'rename' ? (
          <RenameForm label={t('sidebar.renameFeed')} value={renameValue} onChange={setRenameValue} onSubmit={rename} onCancel={onClose} />
        ) : (
          <>
            <MenuHeader name={feed.title} note={silent !== null ? t('sidebar.silentSince', { date: monthOf(silent, i18n.language) }) : undefined} />
            <RenameItem label={t('sidebar.rename')} onClick={() => setMode('rename')} />
            {onMarkAllRead && <MarkAllReadItem onClick={() => { onClose(); onMarkAllRead(); }} />}
            <ContextMenuItem
              icon={
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
                </svg>
              }
              label={t('sidebar.openSite')}
              onClick={() => {
                openExternal(feedSiteUrl(feed, getSampleArticleUrl(feed.id)));
                onClose();
              }}
            />
            {/* Full article: follow the global default, or this feed's own yes/no —
                same three-position picker as the layout and the order below. */}
            <MenuDivider />
            <MenuChoice label={t('sidebar.autoExtract')}>
              <FeedAutoExtractPicker
                label={t('sidebar.autoExtract')}
                value={feedAutoExtract}
                onChange={(v) => {
                  setFeedAutoExtract(feed.id, v);
                  onClose();
                }}
              />
            </MenuChoice>
            <MenuChoice label={t('sidebar.openSiteDirectly')} toggle>
              <ToggleSwitch checked={!!overrides.openSite} onChange={(on) => setFeedOpenSite(feed.id, on)} ariaLabel={t('sidebar.openSiteDirectly')} />
            </MenuChoice>

            {/* Per-feed layout override — falls back to the global layout when empty */}
            <MenuDivider />
            <MenuChoice label={t('sidebar.feedLayoutThisFeed')}>
              <FeedLayoutPicker
                label={t('sidebar.feedLayoutThisFeed')}
                value={feedLayout}
                onChange={(v) => {
                  setFeedLayout(feed.id, v);
                  onClose();
                }}
              />
            </MenuChoice>

            {/* Per-feed order override — the list is reloaded when this feed is on
                screen: the order is part of the request, not a local sort. */}
            <MenuChoice label={t('sidebar.feedOrderThisFeed')}>
              <FeedOrderPicker
                label={t('sidebar.feedOrderThisFeed')}
                value={feedOrder}
                onChange={(v) => {
                  // Le menu choisit l'un ou l'autre : le bouton de la liste, lui, laisse l'ordre
                  // du flux en place pour le jour où on l'éteint.
                  setFeedArticleOrder(feed.id, v === 'random' ? '' : v);
                  setViewRandom(activeServerId, feed.id, v === 'random');
                  const fs = useFeedStore.getState();
                  if (fs.selectedFeed?.id === feed.id) {
                    const random = v === 'random';
                    if (random !== fs.randomView) fs.setRandomView(random);
                    // L'ordre a changé. Hors ligne, sous Favoris ou en recherche, le tirage
                    // n'a pas lieu : la liste doit suivre quand même.
                    if (!fs.randomView && !useFeedStore.getState().randomView) void fs.loadArticles();
                  }
                  onClose();
                }}
              />
            </MenuChoice>

            <MenuDivider />
            <DeleteItem label={t('sidebar.unsubscribe')} onClick={() => setMode('confirmDelete')} />
          </>
        )}
      </SidebarMenu>
      {/* La boîte de confirmation remplace le menu : la mini-confirmation posait
          son bouton à l'endroit de l'entrée qui l'ouvrait (double-clic = validé),
          et disait « Supprimer » pour l'action nommée « Se désabonner ». */}
      <ConfirmDialog
        open={mode === 'confirmDelete'}
        title={t('sidebar.unsubscribeTitle', { name: feed.title })}
        warning={t('sidebar.unsubscribeWarning')}
        confirmLabel={t('sidebar.unsubscribe')}
        danger
        onConfirm={async () => {
          const ok = await onDelete(feed.id);
          if (!ok) pushToast(t('sidebar.unsubscribeFailed'), { tone: 'error' });
          onClose();
        }}
        onCancel={onClose}
      />
    </>
  );
}

/** Le menu d'une catégorie : clic droit, « ⋯ » au survol, ou appui long. */
function CategoryContextMenu({ name, onMarkAllRead, onClose, ...placement }: MenuPlacement & { name: string; onMarkAllRead: () => void }) {
  useOnServerChange(onClose);
  return (
    <SidebarMenu {...placement} onClose={onClose} title={name}>
      <MenuHeader name={name} />
      <MarkAllReadItem onClick={() => { onClose(); onMarkAllRead(); }} />
    </SidebarMenu>
  );
}

/** Le menu d'une recherche enregistrée. */
function SearchContextMenu({ name, onRemove, onClose, ...placement }: MenuPlacement & { name: string; onRemove: () => void }) {
  const { t } = useTranslation();
  useOnServerChange(onClose);
  return (
    <SidebarMenu {...placement} onClose={onClose} title={name}>
      <MenuHeader name={name} />
      <ContextMenuItem
        icon={
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        }
        label={t('articleList.unsaveSearch')}
        onClick={() => { onRemove(); onClose(); }}
      />
    </SidebarMenu>
  );
}

interface CategoryNameProps {
  id: string;
  viewId: string;
  label: string;
  isSelected: boolean;
  /** Mode organisation : la ligne se glisse, elle ne s'ouvre pas. */
  onSelect?: () => void;
  /** Absent : cette catégorie n'a pas de menu. */
  onOpenMenu?: (x: number, y: number) => void;
}

/** Le nom d'une catégorie : ouvre sa vue ; au doigt, l'appui long ouvre son menu. */
function CategoryName({ id, viewId, label, isSelected, onSelect, onOpenMenu }: CategoryNameProps) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const press = useLongPress(() => {
    const rect = focusRow(btnRef.current);
    if (rect) onOpenMenu?.(rect.left, rect.bottom);
  }, { enabled: !!onOpenMenu });
  return (
    <button
      ref={btnRef}
      id={id}
      data-view-id={viewId}
      aria-current={isSelected || undefined}
      onClick={onSelect}
      onClickCapture={press.onClickCapture}
      onTouchStart={press.onTouchStart}
      onTouchEnd={press.onTouchEnd}
      onTouchMove={press.onTouchMove}
      onTouchCancel={press.onTouchCancel}
      onContextMenu={onOpenMenu && ((e) => {
        if (press.claimContextMenu(e)) return;
        e.preventDefault();
        onOpenMenu(e.clientX, e.clientY);
      })}
      dir="auto"
      className="truncate flex-1 text-left uppercase tracking-widest"
    >
      {label}
    </button>
  );
}

interface FeedItemProps {
  feed: Subscription;
  isSelected: boolean;
  unreadCount: number;
  showFavicons: boolean;
  organizeMode: boolean;
  onSelect: () => void;
  onContextMenu: (e: ReactMouseEvent) => void;
  onOpenMenu: (rect: DOMRect) => void;
  onDragStart: (e: ReactDragEvent) => void;
  onDragOver: (e: ReactDragEvent) => void;
  onDrop: (e: ReactDragEvent) => void;
}

/**
 * Ligne d'un flux.
 *
 * L'appui long au doigt (`useLongPress`, 500 ms comme partout) ouvre le menu.
 * ⚠️ Ce geste n'est pas un agrément, c'est le SEUL chemin tactile vers les
 * quatre actions d'un flux — renommer, ouvrir le site, extraction automatique,
 * se désabonner. Le ⋯ ne paraît qu'au survol, et il occupe l'emplacement du
 * compteur de non-lus : l'afficher en permanence au doigt masquerait le
 * compteur, ce qui coûterait plus que ça ne rapporte. Le clic droit, lui,
 * n'existe pas au doigt. Sans cet appui long, ces quatre actions étaient
 * réservées au bureau — l'extraction automatique par flux comprise, alors
 * qu'elle se règle depuis un téléphone dans l'usage réel.
 */
export function FeedItem({ feed, isSelected, unreadCount, showFavicons, organizeMode, onSelect, onContextMenu, onOpenMenu, onDragStart, onDragOver, onDrop }: FeedItemProps) {
  const { t } = useTranslation();
  const btnRef = useRef<HTMLButtonElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedErrors = useFeedStore((s) => s.feedErrors);
  const hasError = !!feedErrors[feed.id];
  // Pulse this row when the last manual refresh brought new articles to it.
  const gotNew = useFeedStore((s) => (s.refreshResult?.newByFeed[feed.id] ?? 0) > 0);

  // Prefetch this feed's first page so opening it is instant (dedup'd in-store).
  const prefetch = () => { useFeedStore.getState().prefetchView(feed); };

  // Au doigt seulement : le bureau a déjà le clic droit et le ⋯, et armer le
  // geste à la souris surprendrait qui maintient le bouton enfoncé. Inerte en
  // mode organisation, où la ligne se glisse.
  const press = useLongPress(() => {
    const rect = focusRow(btnRef.current);
    if (rect) onOpenMenu(rect);
  }, { enabled: !organizeMode });

  return (
    <button
      ref={btnRef}
      data-view-id={feed.id}
      aria-current={isSelected || undefined}
      onClick={organizeMode ? undefined : onSelect}
      // Le clic qui termine un appui long ne doit pas charger le flux derrière
      // le menu qui vient de s'ouvrir : avalé en capture.
      onClickCapture={organizeMode ? undefined : press.onClickCapture}
      onTouchStart={organizeMode ? undefined : press.onTouchStart}
      onTouchEnd={organizeMode ? undefined : press.onTouchEnd}
      onTouchMove={organizeMode ? undefined : press.onTouchMove}
      onTouchCancel={organizeMode ? undefined : press.onTouchCancel}
      onPointerDown={organizeMode ? undefined : prefetch}
      onContextMenu={organizeMode ? undefined : (e) => {
        // Chrome Android émet `contextmenu` pendant l'appui long — mesuré à
        // ~491 ms, AVANT le minuteur. Transmis, il ouvrait le menu au point du
        // doigt, puis le minuteur le rouvrait au rectangle de la ligne. Ici
        // l'appui aboutit tout de suite (même ancre), ou son écho est absorbé.
        if (press.claimContextMenu(e)) return;
        onContextMenu(e);
      }}
      onMouseEnter={organizeMode ? undefined : () => { hoverTimer.current = setTimeout(prefetch, 120); }}
      onMouseLeave={organizeMode ? undefined : () => { if (hoverTimer.current) clearTimeout(hoverTimer.current); }}
      draggable={organizeMode}
      onDragStart={organizeMode ? onDragStart : undefined}
      onDragOver={organizeMode ? onDragOver : undefined}
      onDrop={organizeMode ? onDrop : undefined}
      className={`group w-full flex items-center gap-2 px-4 pl-7 py-1.5 sidebar-feed-item ${
        organizeMode
          ? 'cursor-grab active:cursor-grabbing'
          : isSelected
            ? 'sidebar-feed-active'
            : ''
      } ${gotNew ? 'feed-new-pulse' : ''}`}
      data-theme={isSelected ? 'sidebar-text-active' : 'sidebar-text'}
      style={{
        color: isSelected ? 'var(--sidebar-text-active)' : 'var(--sidebar-text)',
        fontSize: 'var(--fs-sidebar-feed)',
      }}
    >
      {organizeMode && (
        <svg className="w-2.5 h-2.5 flex-shrink-0 opacity-40" fill="currentColor" viewBox="0 0 20 20">
          <path d="M7 2a2 2 0 10.001 4.001A2 2 0 007 2zm0 6a2 2 0 10.001 4.001A2 2 0 007 8zm0 6a2 2 0 10.001 4.001A2 2 0 007 14zm6-12a2 2 0 10.001 4.001A2 2 0 0013 2zm0 6a2 2 0 10.001 4.001A2 2 0 0013 8zm0 6a2 2 0 10.001 4.001A2 2 0 0013 14z" />
        </svg>
      )}
      {showFavicons && (
        <span className="relative flex-shrink-0">
          <FeedFavicon iconUrl={feed.iconUrl} title={feed.title} />
          {hasError && (
            <span
              className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full"
              style={{ background: 'var(--danger, #ef4444)' }}
              title={t('sidebar.loadError')}
            />
          )}
        </span>
      )}
      {!showFavicons && hasError && (
        <span
          className="w-1.5 h-1.5 rounded-full flex-shrink-0"
          style={{ background: 'var(--danger, #ef4444)' }}
          title={t('sidebar.loadError')}
        />
      )}
      {/* `dir="auto"` : tronqué dans un bloc de gauche à droite, un nom arabe ou
          persan perdait son début. L'alignement reste à gauche. */}
      <span dir="auto" className="truncate flex-1 text-left">
        {feed.title}
      </span>
      {/* Right side: fixed height container to avoid layout shift */}
      {!organizeMode && (
        <span className="flex-shrink-0 min-w-6 h-5 flex items-center justify-center relative">
          {/* Compte et « ⋯ » sont rendus tous deux ; c'est le CSS qui échange
              l'un pour l'autre au survol, sous `(hover: hover)`. Un état
              JavaScript de survol se coinçait (mouseleave perdu, ou une tape qui
              émet mouseenter sans jamais mouseleave) et le compte disparaissait. */}
          <>
            <span
              className="absolute inset-0 items-center justify-center rounded-md sidebar-feed-edit-btn"
              style={{ background: 'rgba(255,255,255,0.1)' }}
              onClick={(e) => {
                e.stopPropagation();
                const rect = btnRef.current?.getBoundingClientRect();
                if (rect) onOpenMenu(rect);
              }}
              title={t('sidebar.editFeed')}
            >
              <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" style={{ color: 'var(--sidebar-text-active)' }}>
                <circle cx="6" cy="12" r="1.5" />
                <circle cx="12" cy="12" r="1.5" />
                <circle cx="18" cy="12" r="1.5" />
              </svg>
            </span>
            {unreadCount > 0 && <span className="sidebar-feed-count"><UnreadBadge count={unreadCount} /></span>}
          </>
        </span>
      )}
    </button>
  );
}

/**
 * Categories filed under Favoris / À lire plus tard. They are prefixed labels,
 * so each row is a plain FilterItem — which already accepts an article drop,
 * making drag-to-file work with no extra machinery.
 */
export function SavedCategoryList({ prefix, adding = false, onAddingDone, searchMarked = false }: { prefix: string; adding?: boolean; onAddingDone?: () => void; searchMarked?: boolean }) {
  const { t } = useTranslation();
  const labels = useFeedStore((s) => s.labels);
  const selectedFeed = useFeedStore((s) => s.selectedFeed);
  const selectView = useFeedStore((s) => s.selectView);
  const toggleArticleLabel = useFeedStore((s) => s.toggleArticleLabel);
  const deleteLabel = useFeedStore((s) => s.deleteLabel);
  const collapsed = useUiStore((s) => s.savedCollapsed[prefix]);
  const names = useUiStore((s) => s.savedCategoryNames[prefix]);
  const addSavedCategory = useUiStore((s) => s.addSavedCategory);
  const removeSavedCategory = useUiStore((s) => s.removeSavedCategory);

  const listRef = useRef<HTMLDivElement>(null);
  const [name, setName] = useState('');
  // La catégorie dont la suppression attend confirmation : la croix supprimait
  // l'étiquette sur le serveur d'un seul clic.
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null);
  const pushToast = useUiStore((s) => s.pushToast);
  const stopAdding = () => { setName(''); onAddingDone?.(); };
  // Le champ s'en va avec le focus : il retourne au « + » de sa ligne.
  const backToAdd = () => {
    listRef.current?.previousElementSibling?.querySelector<HTMLElement>('.sidebar-row-add')?.focus({ preventScroll: true });
  };
  const cats = useMemo(() => savedCategories(labels, prefix, names), [labels, prefix, names]);

  if (collapsed) return null;

  return (
    <div className="ml-5" ref={listRef}>
      {cats.map((cat) => (
        <div key={cat.id} className="group relative flex items-center">
          <div className="flex-1 min-w-0">
            <FilterItem
              icon={
                <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 12.75V12A2.25 2.25 0 014.5 9.75h15A2.25 2.25 0 0121.75 12v.75m-8.69-6.44l-2.12-2.12a1.5 1.5 0 00-1.061-.44H4.5A2.25 2.25 0 002.25 6v12a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9a2.25 2.25 0 00-2.25-2.25h-5.379a1.5 1.5 0 01-1.06-.44z" />
                </svg>
              }
              label={cat.name}
              active={!searchMarked && selectedFeed?.id === cat.id}
              onClick={() => { selectView({ id: cat.id, title: cat.name } as Subscription); closeDrawer(); }}
              // Dropping an article files it here — FilterItem already handles it.
              onArticleDrop={(article) => { toggleArticleLabel(article, cat.id); }}
              onLongPress={() => setDeleting({ id: cat.id, name: cat.name })}
            />
          </div>
          <button
            onClick={() => setDeleting({ id: cat.id, name: cat.name })}
            title={t('saved.deleteCategory')}
            // Révélée au survol seulement. Sans survol (toucher), elle restait
            // invisible mais cliquable : un tap sur le bord droit de la ligne
            // supprimait l'étiquette sur le serveur, sans confirmation. Retirée
            // au toucher, où l'appui long sur la ligne pose la même question.
            className="absolute right-1 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity p-1 rounded hover-tint-strong [@media(hover:none)]:hidden"
            style={{ color: 'var(--sidebar-text)' }}
            aria-label={t('saved.deleteCategory')}
          >
            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      ))}

      {/* Creating a category is possible right here — no article needed first.
          Opened by the « + » of the row above. */}
      {adding && (
        <form
          className="px-4 py-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            addSavedCategory(prefix, name);
            backToAdd();
            stopAdding();
          }}
        >
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => { if (!name.trim()) stopAdding(); }}
            onKeyDown={(e) => {
              // Pendant une composition (chinois, japonais), Échap est à elle.
              if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.stopPropagation();
              backToAdd();
              stopAdding();
            }}
            aria-label={t('saved.newCategory')}
            placeholder={t('saved.newCategory')}
            className="w-full px-2 py-1 rounded text-[13px]"
            style={{ background: 'rgba(255,255,255,0.08)', color: 'var(--sidebar-text-active)', border: 'none' }}
          />
        </form>
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={t('saved.deleteTitle', { name: deleting?.name ?? '' })}
        message={t('saved.deleteMessage')}
        confirmLabel={t('saved.deleteCategory')}
        danger
        onConfirm={async () => {
          if (!deleting) return;
          const target = deleting;
          // Seules les étiquettes que le serveur connaît s'y suppriment ; un nom
          // créé ici sans article rangé n'existe que dans les préférences.
          const ok = labels.some((l) => l.id === target.id) ? await deleteLabel(target.id) : true;
          if (ok) removeSavedCategory(prefix, target.name);
          else pushToast(t('preferences.labels.deleteFailed'), { tone: 'error' });
          setDeleting(null);
        }}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

interface FilterItemProps {
  icon: ReactNode;
  label: string;
  active: boolean;
  count?: number;
  badge?: number;
  badgeColor?: string;
  onClick: () => void;
  onArticleDrop?: (article: Article) => void;
  /** Right-click handler — used to manage the saved categories. */
  onContextMenu?: (e: ReactMouseEvent) => void;
  /** Appui long au doigt. */
  onLongPress?: (point: { x: number; y: number }) => void;
  /** « + » au bout de la ligne : une nouvelle catégorie dans cette section. */
  onAdd?: () => void;
  /** Optional chevron to reveal the saved categories underneath. */
  onToggleCollapse?: () => void;
  collapsed?: boolean;
  hasChildren?: boolean;
  /** Une recherche enregistrée : sa ligne peut partir, et le focus doit trouver ses voisines. */
  savedSearch?: boolean;
}

export function FilterItem({ icon, label, active, count, badge, badgeColor, onClick, onArticleDrop, onContextMenu, onLongPress, onAdd, onToggleCollapse, collapsed, hasChildren, savedSearch }: FilterItemProps) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const press = useLongPress((point) => { focusRow(btnRef.current); onLongPress?.(point); }, { enabled: !!onLongPress });
  const { t } = useTranslation();
  const [dragOver, setDragOver] = useState(false);
  const chevronId = useId();
  const addId = useId();
  const nameId = useId();

  function handleDragOver(e: ReactDragEvent) {
    if (!onArticleDrop) return;
    if (e.dataTransfer.types.includes('application/frirss-article')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'link';
      setDragOver(true);
    }
  }

  function handleDragLeave(e: ReactDragEvent) {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setDragOver(false);
  }

  function handleDrop(e: ReactDragEvent) {
    e.preventDefault();
    setDragOver(false);
    if (!onArticleDrop) return;
    const json = e.dataTransfer.getData('application/frirss-article-json');
    if (json) {
      try {
        onArticleDrop(JSON.parse(json));
      } catch { /* ignore */ }
    }
  }

  return (
    <div
      className={`group/row relative sidebar-filter-row ${onAdd ? 'sidebar-row--add' : 'flex items-center'}`}
      data-open={(onAdd && active) || undefined}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <button
        ref={btnRef}
        onClick={onClick}
        onClickCapture={press.onClickCapture}
        onTouchStart={press.onTouchStart}
        onTouchEnd={press.onTouchEnd}
        onTouchMove={press.onTouchMove}
        onTouchCancel={press.onTouchCancel}
        onContextMenu={(e) => { if (!press.claimContextMenu(e)) onContextMenu?.(e); }}
        className={`flex-1 min-w-0 items-center py-2 transition-all ${onAdd ? 'sidebar-row-main' : 'flex gap-3 px-4'} ${
          dragOver ? 'drop-highlight' : active ? 'tint' : 'hover-tint'
        }`}
        data-chosen={(active && !dragOver) || undefined}
        data-saved-search={savedSearch || undefined}
        aria-current={active || undefined}
        style={{
          color: dragOver ? 'var(--on-accent)' : active ? 'var(--sidebar-text-active)' : 'var(--sidebar-text)',
          background: dragOver ? 'var(--accent)' : undefined,
          borderRadius: '6px',
          margin: dragOver ? '2px 6px' : '0',
          boxShadow: dragOver ? '0 0 12px color-mix(in srgb, var(--accent) 50%, transparent)' : undefined,
          fontSize: 'var(--fs-sidebar-feed)',
        }}
      >
        {icon}
        <span id={nameId} dir="auto" className="flex-1 text-left font-medium truncate">{label}</span>
        {dragOver && (
          <svg className="w-4 h-4 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
          </svg>
        )}
        {/* Favoris et À lire plus tard peuvent porter les deux : les non-lus
            (pastille des flux) puis le total (pastille colorée d'origine),
            rapprochés pour se lire comme une paire. */}
        {!dragOver && ((count ?? 0) > 0 || (badge ?? 0) > 0) && (
          <span className="sidebar-row-counts flex-shrink-0 flex items-center gap-1.5">
            {(count ?? 0) > 0 && <UnreadBadge count={count ?? 0} />}
            {(badge ?? 0) > 0 && <SpecialBadge count={badge ?? 0} color={badgeColor} />}
          </span>
        )}
      </button>
      {/* Chevron sits in the left padding, absolutely positioned: putting it in
          the flow (either side) would shift the icon or the unread count. */}
      {hasChildren && onToggleCollapse && !dragOver && (
        <button
          onClick={(e) => { e.stopPropagation(); onToggleCollapse(); }}
          className={`absolute left-0 top-0 bottom-0 w-4 flex items-center justify-center transition-opacity ${
            // Sans survol (toucher), replié, il restait invisible : plus aucun
            // moyen de rouvrir la section.
            collapsed ? 'opacity-0 group-hover/row:opacity-70 focus:opacity-100 [@media(hover:none)]:opacity-70' : 'opacity-70'
          }`}
          style={{ color: 'var(--sidebar-text)' }}
          id={chevronId}
          aria-label={collapsed ? t('sidebar.expandCategory') : t('sidebar.collapseCategory')}
          aria-labelledby={`${chevronId} ${nameId}`}
          aria-expanded={!collapsed}
        >
          <svg
            className={`w-2.5 h-2.5 transition-transform ${collapsed ? '' : 'rotate-90'}`}
            fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </button>
      )}
      {/* Entre le nom et les comptes, sans rien prendre au nom : voir
          `.sidebar-row-slot`. Hors du bouton de la ligne (pas de bouton dans un
          bouton). Masqué, pas retiré, pendant un glisser. */}
      {onAdd && (
        <div className="sidebar-row-slot" data-name={label}>
          <button
            onClick={(e) => { e.stopPropagation(); onAdd(); }}
            className={`sidebar-row-add ${dragOver ? 'invisible' : ''}`}
            id={addId}
            data-tip={t('saved.newCategory')}
            aria-label={t('saved.newCategory')}
            aria-labelledby={`${addId} ${nameId}`}
          >
            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}

function SpecialBadge({ count, color }: { count: number; color?: string }) {
  return (
    <span
      className="flex-shrink-0 min-w-[22px] h-[18px] px-1.5 flex items-center justify-center rounded-md text-[9px] font-bold tabular-nums"
      style={{
        color,
        background: `color-mix(in srgb, ${color} 15%, transparent)`,
        border: `1px solid color-mix(in srgb, ${color} 25%, transparent)`,
      }}
    >
      {count}
    </span>
  );
}

/**
 * Le badge se contracte brièvement quand le compte change.
 *
 * C'est le retour le plus fréquent de toute l'application — ouvrir un article
 * décrémente le compteur du flux — et c'était le seul signe que l'écriture est
 * bien passée côté serveur, sans aucune transition. Le pendant de
 * `feed-new-pulse`, qui signale l'arrivée de contenu, dans l'autre sens.
 */
function UnreadBadge({ count }: { count: number }) {
  const { t } = useTranslation();
  const [bump, setBump] = useState(false);
  const prev = useRef(count);
  // Déjà allumé, il ne se rallume pas : seul le minuteur repart. Relancé à
  // chaque compte, le `setState` laissait une mise à jour en attente après
  // chaque marquage, et une longue file de marquages lents (mille lignes,
  // WebKit) menait React à « Maximum update depth exceeded » (#185).
  const lit = useRef(false);

  useEffect(() => {
    if (prev.current !== count && count > 0) {
      if (!lit.current) { lit.current = true; setBump(true); }
      const timer = setTimeout(() => { lit.current = false; setBump(false); }, 300);
      prev.current = count;
      return () => clearTimeout(timer);
    }
    prev.current = count;
  }, [count]);

  if (!count) return null;
  return (
    <span
      {...(bump ? { 'data-bump': '' } : {})}
      // Sans libellé, le chiffre se colle au nom de la ligne pour un lecteur
      // d'écran (« Developpez.com70 ») : le badge dit lui-même ce qu'il compte.
      aria-label={t('sidebar.unreadCount', { count })}
      className="unread-badge flex-shrink-0 min-w-[22px] h-[20px] px-[7px] flex items-center justify-center rounded-full text-[10px] font-bold tabular-nums"
      style={{
        // `--sidebar-badge-*` et non `--badge-*` : ces derniers sont réglés
        // pour le panneau clair, où l'accent d'un thème clair est assombri —
        // donc invisible ici, sur une barre latérale sombre.
        color: 'var(--sidebar-badge-text)',
        background: 'var(--sidebar-badge-bg)',
      }}
    >
      {count}
    </span>
  );
}

/**
 * `kind` dit ce que le chiffre compte, pour que le lecteur d'écran le nomme :
 * - `unread` : compte de non-lus (catégorie de flux) ;
 * - `items` : nombre d'articles d'une étiquette. Il vient d'un point de
 *   terminaison de dénombrement (`/stream/items/ids`) appelé sans filtre
 *   « non lus » : c'est le TOTAL, lus compris — jamais un compte de non-lus.
 */
function CategoryBadge({ count, kind }: { count: number; kind: 'unread' | 'items' }) {
  const { t } = useTranslation();
  // Le libellé en texte masqué, pas en `aria-label` : sur un simple <span> sans
  // rôle (le compte d'une catégorie est hors de son bouton), beaucoup de
  // lecteurs d'écran ignorent `aria-label` et ne lisaient que « 70 ».
  // `relative` : le texte masqué est en position absolue ; sans parent
  // positionné il se rapporte à la page, échappe au rognage de la barre
  // latérale et allonge le document, qui devient défilable tout entier.
  return (
    <span className="relative flex-shrink-0 text-[10px] font-semibold tabular-nums" style={{ color: 'var(--sidebar-text)', opacity: 'var(--sidebar-dim, 0.5)' }}>
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{t(kind === 'unread' ? 'sidebar.unreadCount' : 'sidebar.itemCount', { count })}</span>
    </span>
  );
}

interface LabelSectionProps {
  labels: Tag[];
  selectedFeed: Subscription | null;
  selectLabel: (label: { id: string; title: string }) => void;
  onArticleDrop: (article: Article, labelId: string) => void;
  /** Ouvre « Toutes les étiquettes » (discussion #7) : le nom de la section, comme celui d'une catégorie. */
  onViewAll?: () => void;
  allSelected?: boolean;
  /** Absent : les étiquettes n'ont pas de menu. */
  onOpenMenu?: (label: LabelTarget, point: { x: number; y: number }) => void;
}

export function LabelSection({ labels, selectedFeed, selectLabel, onArticleDrop, onViewAll, allSelected = false, onOpenMenu }: LabelSectionProps) {
  const { t } = useTranslation();
  const collapsed = useUiStore((s) => s.labelsCollapsed);
  const setCollapsed = useUiStore((s) => s.setLabelsCollapsed);
  const collapsedGroups = useUiStore((s) => s.collapsedLabelGroups);
  const toggleLabelGroup = useUiStore((s) => s.toggleLabelGroup);
  const labelColors = useThemeStore((s) => s.labelColors);
  const openPreferences = useThemeStore((s) => s.openPreferences);
  const labelOrder = useUiStore((s) => s.labelOrder);
  const labelSortAlpha = useUiStore((s) => s.labelSortAlpha);
  const showLabelCounts = useUiStore((s) => s.showLabelCounts);
  const showLabelUnread = useUiStore((s) => s.showLabelUnread);
  const labelCounts = useFeedStore((s) => s.labelCounts);
  const unreadCounts = useFeedStore((s) => s.unreadCounts);
  // Rien sans le serveur : avant FreshRSS 1.26, `unread-count` ignore les
  // étiquettes, et les clés qu'un ✓ local créerait mentiraient.
  const labelUnreadServer = useFeedStore((s) => s.labelUnreadServer);
  const labelUnreadOn = showLabelUnread && labelUnreadServer === true;
  const unreadOf = (id: string) => (labelUnreadOn ? unreadCounts[id] : undefined);

  // Resolve the effective color for a label (own color > inherited parent color > null)
  const resolveLabelColor = useCallback((labelId: string): string | null => {
    // Own color?
    if (labelColors[labelId]?.color) return labelColors[labelId].color;
    // Check parent
    const labelName = labelId.split('/label/').pop();
    if (!labelName) return null;
    const slashIdx = labelName.indexOf('/');
    if (slashIdx > 0) {
      const parentName = labelName.substring(0, slashIdx);
      const parentId = labelId.split('/label/')[0] + '/label/' + parentName;
      const parentEntry = labelColors[parentId];
      if (parentEntry?.color && parentEntry.inherit !== false) {
        return parentEntry.color;
      }
    }
    return null;
  }, [labelColors]);

  const items = useMemo(
    // Saved categories live under Favoris / À lire plus tard — showing them
    // here too would be the main source of confusion in this design.
    () => groupLabels(labels.filter((t) => !isSavedCategory(t.id)), labelOrder, labelSortAlpha),
    [labels, labelOrder, labelSortAlpha]
  );

  const menuOf = (label: LabelTarget): MenuOpener | undefined => onOpenMenu && ((point) => onOpenMenu(label, point));

  function toggleGroup(name: string) {
    toggleLabelGroup(name);
  }

  // Separate standalone labels from groups for rendering
  const standaloneLabels = items.filter((i) => i.type === 'single');
  const groups = items.filter((i) => i.type !== 'single');

  return (
    <div className="mb-1">
      {/* Section header: "ÉTIQUETTES" — same style and behaviour as a feed
          category header: the chevron folds the section, the name opens every
          tagged article in one list (discussion #7). It only folded before. */}
      <div className="flex items-center">
        <div
          className={`flex-1 min-w-0 flex items-center gap-2 px-4 py-1.5 text-[11px] font-bold tracking-widest uppercase transition-colors hover-tint ${allSelected ? 'sidebar-feed-active' : ''}`}
          data-theme={allSelected ? 'sidebar-text-active' : 'sidebar-category-text'}
          style={{
            color: allSelected ? 'var(--sidebar-text-active)' : 'var(--sidebar-category-text)',
            fontSize: 'var(--fs-sidebar-category)',
          }}
        >
          <button
            onClick={(e) => { e.stopPropagation(); setCollapsed(!collapsed); }}
            className="category-chevron flex-shrink-0 hover:opacity-70 transition-opacity"
            aria-label={collapsed ? t('sidebar.expandLabels') : t('sidebar.collapseLabels')}
            aria-expanded={!collapsed}
          >
            <svg
              className={`w-3 h-3 transition-transform ${collapsed ? '' : 'rotate-90'}`}
              fill="currentColor"
              viewBox="0 0 20 20"
            >
              <path
                fillRule="evenodd"
                d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z"
                clipRule="evenodd"
              />
            </svg>
          </button>
          <button
            data-view-id={ALL_LABELS_STREAM}
            aria-current={allSelected || undefined}
            // Que des catégories enregistrées (rangées sous Favoris / À lire plus
            // tard, exclues de la vue) : rien à ouvrir, le nom replie comme avant.
            onClick={(items.length > 0 ? onViewAll : undefined) ?? (() => setCollapsed(!collapsed))}
            className="truncate flex-1 text-left uppercase tracking-widest"
          >
            {t('sidebar.labels')}
          </button>
        </div>
        <button
          onClick={() => openPreferences('labels')}
          className="p-1.5 mr-2 rounded transition-colors hover-tint-strong"
          style={{ color: 'var(--sidebar-text)' }}
          title={t('sidebar.manageLabels')}
          aria-label={t('sidebar.manageLabels')}
        >
          <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M10.343 3.94c.09-.542.56-.94 1.11-.94h1.093c.55 0 1.02.398 1.11.94l.149.894c.07.424.384.764.78.93.398.164.855.142 1.205-.108l.737-.527a1.125 1.125 0 011.45.12l.773.774c.39.389.44 1.002.12 1.45l-.527.737c-.25.35-.272.806-.107 1.204.165.397.505.71.93.78l.893.15c.543.09.94.56.94 1.109v1.094c0 .55-.397 1.02-.94 1.11l-.893.149c-.425.07-.765.383-.93.78-.165.398-.143.854.107 1.204l.527.738c.32.447.269 1.06-.12 1.45l-.774.773a1.125 1.125 0 01-1.449.12l-.738-.527c-.35-.25-.806-.272-1.204-.107-.397.165-.71.505-.78.929l-.15.894c-.09.542-.56.94-1.11.94h-1.094c-.55 0-1.019-.398-1.11-.94l-.148-.894c-.071-.424-.384-.764-.781-.93-.398-.164-.854-.142-1.204.108l-.738.527c-.447.32-1.06.269-1.45-.12l-.773-.774a1.125 1.125 0 01-.12-1.45l.527-.737c.25-.35.273-.806.108-1.204-.165-.397-.506-.71-.93-.78l-.894-.15c-.542-.09-.94-.56-.94-1.109v-1.094c0-.55.398-1.02.94-1.11l.894-.149c.424-.07.765-.383.93-.78.165-.398.143-.854-.108-1.204l-.526-.738a1.125 1.125 0 01.12-1.45l.773-.773a1.125 1.125 0 011.45-.12l.737.527c.35.25.807.272 1.204.107.397-.165.71-.505.78-.929l.15-.894z" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
        </button>
      </div>

      {!collapsed && (
        <>
          {/* Standalone labels — shown like feed items with tag icon */}
          {standaloneLabels.map((item) => (
            <LabelDropItem
              key={item.tag!.id}
              labelId={item.tag!.id}
              name={item.name}
              isSelected={selectedFeed?.id === item.tag!.id}
              onClick={() => selectLabel({ id: item.tag!.id, title: item.name })}
              onOpenMenu={menuOf({ id: item.tag!.id, name: item.name })}
              onArticleDrop={onArticleDrop}
              labelColor={resolveLabelColor(item.tag!.id)}
              count={showLabelCounts ? labelCounts[item.tag!.id] : undefined}
              unread={unreadOf(item.tag!.id)}
            />
          ))}

          {/* Label groups — sub-section style distinct from main "ÉTIQUETTES" header */}
          {groups.map((item) => {
            const isGroupCollapsed = collapsedGroups[item.name] === true;
            const hasParentTag = item.type === 'parent';
            const isParentSelected = hasParentTag && selectedFeed?.id === item.tag?.id;
            const parentLabelColor = hasParentTag && item.tag ? resolveLabelColor(item.tag.id) : null;

            return (
              <div key={item.name} className="mb-1">
                <LabelGroupHeader
                  name={item.name}
                  count={!showLabelCounts ? undefined
                    : hasParentTag && item.tag ? labelCounts[item.tag.id]
                    : (item.children ?? []).reduce((s, c) => s + (labelCounts[c.tag.id] ?? 0), 0)}
                  unread={!labelUnreadOn ? undefined
                    : hasParentTag && item.tag ? unreadCounts[item.tag.id]
                    : (item.children ?? []).reduce((s, c) => s + (unreadCounts[c.tag.id] ?? 0), 0)}
                  isCollapsed={!!isGroupCollapsed}
                  isSelected={!!isParentSelected}
                  hasParentTag={hasParentTag}
                  onToggle={() => toggleGroup(item.name)}
                  onViewArticles={hasParentTag && item.tag
                    ? () => selectLabel({ id: item.tag!.id, title: item.name })
                    : undefined
                  }
                  labelId={item.tag?.id}
                  onOpenMenu={item.tag && menuOf({ id: item.tag.id, name: item.name, hasChildren: true })}
                  labelColor={parentLabelColor}
                />

                {/* Child labels — indented under parent */}
                {!isGroupCollapsed && (item.children ?? []).map(({ tag, leafName, fullName }) => (
                  <LabelDropItem
                    key={tag.id}
                    labelId={tag.id}
                    name={leafName}
                    isSelected={selectedFeed?.id === tag.id}
                    onClick={() => selectLabel({ id: tag.id, title: fullName })}
                    onOpenMenu={menuOf({ id: tag.id, name: leafName })}
                    onArticleDrop={onArticleDrop}
                    labelColor={resolveLabelColor(tag.id)}
                    count={showLabelCounts ? labelCounts[tag.id] : undefined}
                    unread={unreadOf(tag.id)}
                    isChild
                  />
                ))}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

interface LabelGroupHeaderProps {
  name: string;
  count?: number;
  unread?: number;
  isCollapsed: boolean;
  isSelected: boolean;
  hasParentTag: boolean;
  onToggle: () => void;
  onViewArticles?: () => void;
  /** L'étiquette du même nom que le groupe ; sans elle, le groupe n'est qu'un préfixe, et n'a pas de menu. */
  labelId?: string;
  onOpenMenu?: MenuOpener;
  labelColor: string | null;
}

export function LabelGroupHeader({ name, count, unread, isCollapsed, isSelected, hasParentTag, onToggle, onViewArticles, labelId, onOpenMenu, labelColor }: LabelGroupHeaderProps) {
  const { t } = useTranslation();
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chevronId = useId();
  const nameId = useId();
  const gestures = useLabelMenuGestures(onOpenMenu && ((point) => {
    // Un premier clic attend peut-être encore son double : il ouvrirait
    // l'étiquette derrière le menu.
    if (clickTimer.current) {
      clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
    onOpenMenu(point);
  }));

  function handleClick(e: ReactMouseEvent) {
    if (hasParentTag) {
      // Le premier clic attend encore : l'écraser sans l'annuler laissait
      // partir une ouverture de plus. Second clic d'un vrai double-clic
      // (`detail` 2) : rien, `handleDoubleClick` replie. Deux activations
      // sans double-clic (Entrée deux fois, double-tape sans `dblclick`) :
      // une seule ouverture. Limite : un double-clic plus lent que 250 ms
      // ouvre les articles avant de replier.
      if (clickTimer.current) {
        clearTimeout(clickTimer.current);
        clickTimer.current = null;
      }
      if (e.detail >= 2) return;
      // Single click → view articles (delayed to distinguish from double-click)
      clickTimer.current = setTimeout(() => {
        clickTimer.current = null;
        onViewArticles?.();
      }, 250);
    } else {
      // No parent label → single click just toggles
      onToggle();
    }
  }

  function handleDoubleClick() {
    // Cancel the pending single-click action
    if (clickTimer.current) {
      clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
    onToggle();
  }

  const iconColor = labelColor || 'var(--accent)';

  return (
    // Deux boutons voisins, pas imbriqués : le chevron est le seul moyen de
    // replier quand le clic ouvre les articles (étiquette parente). C'était un
    // <span onClick> sans rôle ni tabulation, de 16 px — rien au clavier.
    <div
      className={`w-full flex items-center gap-1 px-4 transition-colors sidebar-feed-item ${
        isSelected ? 'sidebar-feed-active' : ''
      }`}
      style={{
        color: isSelected ? 'var(--sidebar-text-active)' : 'var(--sidebar-text)',
        fontSize: 'var(--fs-sidebar-feed)',
      }}
    >
      {/* Nommé « Replier » + le nom du groupe : un lecteur d'écran lisait N
          fois « Replier » sans dire lequel. */}
      <button
        type="button"
        id={chevronId}
        onClick={onToggle}
        className="flex-shrink-0 flex items-center justify-center min-w-[1.75rem] min-h-[1.75rem] rounded hover-tint-strong transition-colors"
        aria-label={isCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}
        aria-labelledby={`${chevronId} ${nameId}`}
        aria-expanded={!isCollapsed}
        title={isCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}
      >
        <svg
          className={`w-3 h-3 transition-transform ${isCollapsed ? '' : 'rotate-90'}`}
          fill="currentColor"
          viewBox="0 0 20 20"
          style={{ opacity: 0.4 }}
          aria-hidden="true"
        >
          <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
        </svg>
      </button>
      <button
        {...gestures}
        type="button"
        data-label-id={labelId}
        aria-current={isSelected || undefined}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        aria-expanded={hasParentTag ? undefined : !isCollapsed}
        className="flex-1 min-w-0 flex items-center gap-1 py-1.5"
      >
        {/* Tag icon — uses label color */}
        <LabelTagIcon
          className="w-3.5 h-3.5"
          style={{ color: iconColor, opacity: 0.6 }}
        />
        {/* Name */}
        <span id={nameId} dir="auto" className="truncate flex-1 text-left font-semibold">{name}</span>
        <LabelCounts unread={unread} count={count} />
      </button>
    </div>
  );
}

function LabelTagIcon({ className = 'w-3.5 h-3.5', style }: { className?: string; style?: CSSProperties }) {
  return (
    <svg
      className={`${className} flex-shrink-0`}
      style={style || { color: 'var(--sidebar-text)', opacity: 0.45 }}
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={1.5}
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 6h.008v.008H6V6z" />
    </svg>
  );
}

interface LabelDropItemProps {
  labelId: string;
  name: string;
  isSelected: boolean;
  onClick: () => void;
  onArticleDrop: (article: Article, labelId: string) => void;
  onOpenMenu?: MenuOpener;
  labelColor: string | null;
  isChild?: boolean;
  /** Total de l'étiquette, lus compris (pastille grise). */
  count?: number;
  /** Non-lus de l'étiquette (pastille des flux), indépendant du total. */
  unread?: number;
}

/**
 * Une étiquette peut porter les deux : les non-lus (pastille des flux) puis
 * le total (pastille grise), rapprochés pour se lire comme une paire — la
 * même disposition que Favoris et « À lire plus tard » (issue #29).
 */
function LabelCounts({ unread, count }: { unread?: number; count?: number }) {
  if (!(unread ?? 0) && count === undefined) return null;
  return (
    <span className="flex-shrink-0 flex items-center gap-1.5">
      {(unread ?? 0) > 0 && <UnreadBadge count={unread ?? 0} />}
      {count !== undefined && <CategoryBadge count={count} kind="items" />}
    </span>
  );
}

function LabelDropItem({ labelId, name, isSelected, onClick, onArticleDrop, onOpenMenu, labelColor, isChild, count, unread }: LabelDropItemProps) {
  const gestures = useLabelMenuGestures(onOpenMenu);
  const [dragOver, setDragOver] = useState(false);

  function handleDragOver(e: ReactDragEvent) {
    if (e.dataTransfer.types.includes('application/frirss-article')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'link';
      setDragOver(true);
    }
  }

  function handleDragLeave(e: ReactDragEvent) {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setDragOver(false);
  }

  function handleDrop(e: ReactDragEvent) {
    e.preventDefault();
    setDragOver(false);
    const json = e.dataTransfer.getData('application/frirss-article-json');
    if (json) {
      try {
        onArticleDrop(JSON.parse(json), labelId);
      } catch { /* ignore */ }
    }
  }

  const iconColor = labelColor || 'var(--sidebar-text)';

  return (
    <button
      {...gestures}
      data-label-id={labelId}
      aria-current={isSelected || undefined}
      onClick={onClick}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`w-full flex items-center gap-2 px-4 py-1.5 sidebar-feed-item ${
        isChild ? 'pl-10' : 'pl-7'
      } ${dragOver ? '' : isSelected ? 'sidebar-feed-active' : ''}`}
      style={{
        color: dragOver ? 'var(--on-accent)' : isSelected ? 'var(--sidebar-text-active)' : 'var(--sidebar-text)',
        background: dragOver ? 'var(--accent)' : undefined,
        borderRadius: dragOver ? '6px' : undefined,
        margin: dragOver ? '2px 6px' : '0',
        boxShadow: dragOver ? '0 0 12px color-mix(in srgb, var(--accent) 50%, transparent)' : undefined,
        fontSize: 'var(--fs-sidebar-feed)',
      }}
    >
      <LabelTagIcon
        style={dragOver
          ? { color: 'var(--on-accent)', opacity: 1 }
          : { color: iconColor, opacity: labelColor ? 0.7 : 0.45 }
        }
      />
      <span dir="auto" className="truncate flex-1 text-left">{name}</span>
      {!dragOver && <LabelCounts unread={unread} count={count} />}
      {dragOver && (
        <svg className="w-4 h-4 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
        </svg>
      )}
    </button>
  );
}

