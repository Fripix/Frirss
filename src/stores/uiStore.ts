import { renameSavedSearches, toggleSavedSearch, type SavedSearch } from '../lib/savedSearches';
import { normalizeMutedWhere, type MutedWhere } from '../lib/mutedWords';
import { normalizeSwipeActions, type SwipeAction, type SwipeActions } from '../lib/swipeActions';
import type { SpotMark } from '../lib/readingSpot';
import { savedCategoryOf } from '../lib/savedCategories';
import { create, type StateCreator } from 'zustand';
import { normalizeArticleOrder, normalizeArticleSort, type ArticleOrder, type ArticleSort } from '../lib/effectiveOrder';
import { serverViewKey } from '../lib/feedOverride';
import { useAuthStore } from './authStore';
import {
  normalizeRandomAmount, normalizeRandomCount, normalizeRandomUnit, normalizeRandomViews, randomViewKey,
  RANDOM_DEFAULT_COUNT, type RandomWindowUnit,
} from '../lib/randomDraw';
import { normalizeStartupView, type StartupView } from '../lib/startupView';
import { clampEditMb, type OfflineImagePreset, type OfflineImageSized, type OfflineImageSizes } from '../lib/offlineImages';
import { normalizeOfflineDays, normalizeOfflineExcluded, type OfflineDays, type OfflineExcluded } from '../lib/offlineChoice';
import { normalizeRowActions, type RowActionKind, type RowActionSettings } from '../lib/rowActions';
import {
  normalizeToolbarVisibility, resetToolbarZone as resetZone,
  type ToolbarToggleId, type ToolbarVisibility, type ToolbarZone,
} from '../lib/toolbarItems';
import { isAiLanguage, type AiLanguage } from '../lib/aiLanguages';
import { normalizeUnreadScope, switchUnreadScope, unreadChoiceKey, unreadOnlyFor, type UnreadScope } from '../lib/unreadScope';
import { clampReadingBody, MOBILE_READING_DEFAULT } from '../lib/readingFontSize';
import { GRID_CARD_WIDTH_DEFAULT, normalizeGridCardFill, normalizeGridCardWidth, normalizeGridImageRatio, type GridImageRatio } from '../lib/gridCards';
import { LIST_THUMB_WIDTH_DEFAULT, normalizeListThumbWidth } from '../lib/listThumbnail';
import { READING_COLUMN_WIDTH_DEFAULT, normalizeReadingColumnWidth } from '../lib/readingColumn';
import { writeLocal } from '../lib/localStore';
import { toggledServerBarMode, type ServerBarMode } from '../lib/serverList';

function loadJson<T>(key: string, fallback: T): T {
  try {
    const val = localStorage.getItem(key);
    return val ? (JSON.parse(val) as T) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Longueur visée des résumés IA, en pour cent de l'article : un multiple de 5
 * entre 5 et 50 (le pas du curseur). Toute autre valeur — client plus ancien,
 * chaîne, valeur trafiquée — revient au défaut, 20.
 */
export function normalizeAiSummaryRatio(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 5 && v <= 50 && v % 5 === 0 ? v : 20;
}

/**
 * Identifiant d'un fournisseur d'IA : un entier strictement positif, sinon
 * « pas de préférence » (`null`). Une valeur trafiquée ou venue d'un client
 * étranger ne doit jamais désigner un fournisseur au hasard.
 */
export function normalizeAiProviderId(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null;
}

/**
 * Une entrée posée ou retirée (`undefined`) dans une table rangée par nom de
 * catégorie. Clé calculée et non `table[nom] = …` : pour une catégorie nommée
 * « __proto__ », l'affectation n'ajoute aucune entrée.
 */
function withNamedEntry<T>(table: Record<string, T>, name: string, value: T | undefined): Record<string, T> {
  if (value !== undefined) return { ...table, [name]: value };
  const next = { ...table };
  delete next[name];
  return next;
}

/**
 * Fournisseur d'IA par catégorie : `{ nomDeCatégorie: idFournisseur }`. Ne garde
 * que les noms non vides dont l'identifiant est valide ; tout le reste (non-objet,
 * tableau, entrée corrompue) est écarté plutôt que de faire échouer le chargement.
 */
export function normalizeAiCategoryProviders(v: unknown): Record<string, number> {
  let out: Record<string, number> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [name, id] of Object.entries(v)) {
    const valid = normalizeAiProviderId(id);
    if (name !== '' && valid !== null) out = withNamedEntry(out, name, valid);
  }
  return out;
}

/**
 * Réglages par catégorie (résumé, traduction, panneau) où « faux » est une
 * valeur à part entière : `{ nomDeCatégorie: true | false }`. L'absence
 * d'entrée n'est pas « éteint » mais « suit le réglage global » : une
 * catégorie éteinte sous un réglage global allumé doit tenir. Les `{ nom: true }`
 * d'avant (le résumé et la traduction ne connaissaient que `true`) restent
 * valables tels quels. Tout le reste (non-objet, tableau, nom vide, valeur non
 * booléenne) est écarté.
 */
export function normalizeAiCategoryBooleans(v: unknown): Record<string, boolean> {
  let out: Record<string, boolean> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [name, on] of Object.entries(v)) {
    if (name !== '' && typeof on === 'boolean') out = withNamedEntry(out, name, on);
  }
  return out;
}

/** Langue cible de la traduction : `'ui'` (celle de l'interface) ou une langue de la liste fermée. */
function normalizeAiTranslationLanguage(v: unknown): 'ui' | AiLanguage {
  return isAiLanguage(v) ? v : 'ui';
}

/** Any preset value we no longer ship falls back to 'standard'. */
function normalizeImagePreset(v: unknown): OfflineImagePreset {
  return v === 'none' || v === 'light' || v === 'standard' || v === 'max' ? v : 'standard';
}

/** Le niveau quitté en éteignant, ici ou depuis un autre appareil : `restoreOfflineImages` le rend. */
function noteImagePresetLeft(left: OfflineImagePreset, next: OfflineImagePreset): void {
  if (next === 'none' && left !== 'none') writeLocal('frirss_offlineImageLast', JSON.stringify(left));
}

export type Shortcuts = Record<string, string>;

/* Identifiant croissant : deux messages identiques doivent coexister, donc la
 * clé ne peut pas être le texte. */
let toastSeq = 0;

const defaultShortcuts: Shortcuts = {
  nextArticle: 'ArrowDown',
  prevArticle: 'ArrowUp',
  openArticle: 'ArrowRight',
  markUnread: 'u',
  toggleStar: 'd',
  markRead: 'r',
  openOriginal: 'o',
  toggleSidebar: 'b',
  search: 'f',
  readLater: 'l',
  summarize: 's',
  translate: 't',
  nextUnreadFeed: 'n',
  // Discussion #40 : Maj+A (la casse d'une lettre suit la touche Maj, voir
  // `shortcutKey`). Fait ce que fait le bouton « Tout lu » de la liste,
  // confirmation comprise ; n'agit que là où ce bouton existe.
  markAllRead: 'A',
  // Discussion #36. N'agit que si le compte a branché Instapaper (garde dans
  // useKeyboardNav) ; sinon la touche reste au navigateur.
  instapaper: 'i',
};

/**
 * Les raccourcis enregistrés (localStorage ou synchronisés d'un autre appareil)
 * peuvent dater d'avant un raccourci ajouté depuis : sans cette fusion, l'action
 * nouvelle n'aurait aucune touche. Les valeurs de l'utilisateur gagnent ; un
 * objet qui n'en est pas un (valeur étrangère) retombe sur les défauts.
 */
function withDefaultShortcuts(stored: unknown): Shortcuts {
  const own = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Shortcuts) : {};
  // Une action ajoutée depuis ne reçoit sa touche par défaut que si l'utilisateur
  // ne l'a pas déjà donnée à une autre : `s` (Résumer, 1.7.0) gardé par
  // « Rechercher » aurait laissé le résumé muet, l'autre action passant avant.
  // Sinon elle arrive sans touche (`''`, qui ne correspond à aucune), à régler.
  const taken = new Set(Object.values(own));
  const merged: Shortcuts = { ...own };
  for (const [action, key] of Object.entries(defaultShortcuts)) {
    if (!(action in own)) merged[action] = taken.has(key) ? '' : key;
  }
  return merged;
}

export interface FeedSetting {
  autoExtract?: boolean;
  /**
   * Per-feed panel layout override ('2' | '3' | 'grid'). Empty/absent means the
   * feed follows the global panelLayout. Synced — "this feed reads better as a
   * grid" is a property of the feed, true on every device.
   */
  layout?: string;
  /**
   * Per-feed article order override. Absent means the feed follows the global
   * `articleOrder`. Synced, like `layout`: reading a feed oldest-first is a
   * property of the feed. Resolve through `effectiveOrder()` only.
   */
  order?: ArticleOrder;
  /**
   * Ouvrir un article de ce flux mène à la page du site, pas au volet. Rangé par
   * serveur, synchronisé comme `layout`. À lire par `feedOverride()`.
   */
  openSite?: boolean;
  /**
   * Per-feed AI provider override (id of a provider). Absent means the feed
   * follows its category, then the preferred provider. Synced, like `layout`:
   * "this feed is summarised by the local model" is a property of the feed.
   */
  aiProvider?: number;
  /**
   * Traduire / résumer automatiquement les articles de ce flux à l'ouverture.
   * Absent = le flux suit sa catégorie ; `false` est un choix à part entière
   * (un flux qui s'éteint sous une catégorie allumée). Synchronisé. À résoudre
   * par `autoFor()` (src/lib/aiAuto.ts), jamais en lisant directement.
   */
  aiAutoTranslate?: boolean;
  aiAutoSummary?: boolean;
  /**
   * Panneau « Résumé IA » toujours visible pour ce flux (`true`) ou seulement
   * avec une demande ou un résumé (`false`). Absent = le flux suit sa catégorie,
   * puis le réglage global. Synchronisé. À résoudre par `panelFor()`.
   */
  aiPanel?: boolean;
  /**
   * Traduire le résumé dès qu'il s'affiche (`true`) ou non (`false`). Absent =
   * le flux suit sa catégorie, puis le réglage global. À résoudre par
   * `autoFor('summaryTranslate')`.
   */
  aiAutoSummaryTranslate?: boolean;
}

/**
 * Message transitoire. L'application n'avait aucun retour de ce genre — deux
 * bandeaux fixes (hors ligne, relève) et rien d'autre — donc une action réussie
 * ne se disait jamais, et une action échouée ne se disait qu'en changeant l'état
 * affiché.
 */
export interface Toast {
  id: number;
  message: string;
  /**
   * Action facultative. N'en poser une que si elle est réellement réalisable.
   *
   * Si elle REND UNE PROMESSE, le bandeau lui appartient jusqu'à ce qu'elle
   * l'ait relâché : c'est ainsi que l'annulation d'un « tout marquer comme
   * lu » garde sa place à l'écran pendant qu'elle travaille.
   */
  action?: { label: string; run: () => void | Promise<void> };
  /** Message d'échec : couleur d'alerte plutôt que neutre. */
  tone?: 'error';
  /**
   * Avancement d'un travail long porté par ce bandeau. Tant qu'il est là, le
   * bandeau ne s'efface pas tout seul — il dit ce qui se passe, et c'est
   * l'appelant qui le libère.
   */
  progress?: { done: number; total: number };
  /** Jamais chassé par un message suivant : un « Annuler » ne se rattrape pas. */
  keep?: true;
  /** Sur un écran étroit, les boutons passent sous le texte, trop long à côté. */
  stack?: true;
}

/** Au-delà, les plus anciens sortent — une pile de messages masquerait l'app.
 *  Sauf ceux marqués `keep`, qui partent d'eux-mêmes. */
export const MAX_TOASTS = 3;
/** Au-delà, l'article laissé en route depuis le plus longtemps est oublié. */
const MAX_READING_SPOTS = 30;

export interface UiState {
  /** Fenêtre d'aide-mémoire des raccourcis (`?`). Ni persistée ni synchronisée. */
  shortcutHelpOpen: boolean;
  setShortcutHelpOpen: (open: boolean) => void;
  /** Palette de commandes (⌘K). Ni persistée ni synchronisée. */
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;

  toasts: Toast[];
  /** Empile un message ; renvoie son identifiant. */
  pushToast: (message: string, opts?: Omit<Toast, 'id' | 'message'>) => number;
  /** Change un bandeau déjà affiché — message, avancement, ton. */
  updateToast: (id: number, patch: Partial<Omit<Toast, 'id'>>) => void;
  dismissToast: (id: number) => void;

  viewMode: string;
  setViewMode: (mode: string) => void;
  mobileReadingFontSize: number;
  setMobileReadingFontSize: (px: number) => void;
  showFavicons: boolean;
  toggleFavicons: () => void;
  /** Quelles icônes d'action apparaissent sur une ligne d'article. */
  rowActions: RowActionSettings;
  /** Ce que fait le balayage d'une ligne, un choix par sens. Synchronisé. */
  swipeActions: SwipeActions;
  setSwipeAction: (side: keyof SwipeActions, action: SwipeAction) => void;
  setRowAction: (kind: RowActionKind, visible: boolean) => void;
  /** Boutons et barres affichés sur desktop (Préférences → Mise en page). Voir `src/lib/toolbarItems.ts`. */
  toolbarVisibility: ToolbarVisibility;
  setToolbarVisible: (id: ToolbarToggleId, visible: boolean) => void;
  /** « Tout réafficher » d'une zone. */
  resetToolbarZone: (zone: ToolbarZone | 'shortcuts') => void;
  sidebarVisible: boolean;
  /** Vrai sur le bureau : la barre latérale y est une préférence. Ailleurs, `sidebarVisible` pilote le tiroir et rien n'est enregistré. Posé par `useDrawerOffDesktop`. */
  sidebarIsPreference: boolean;
  toggleSidebar: () => void;
  setSidebarVisible: (v: boolean) => void;
  // Reading Focus mode: hide the sidebar + article list, reading pane fills the
  // viewport. Ephemeral (per-session), toggled by button / double-click / Esc.
  readingFocus: boolean;
  setReadingFocus: (v: boolean) => void;
  toggleReadingFocus: () => void;
  topbarVisible: boolean;
  /** `topbarVisible` a été choisi, pas laissé au défaut (`serverBarMode`). */
  topbarChosen: boolean;
  /** Montre ou cache la barre des serveurs, selon ce qui est à l'écran (`toggledServerBarMode`). */
  toggleTopbar: () => void;
  setServerBarMode: (mode: ServerBarMode) => void;
  organizeMode: boolean;
  setOrganizeMode: (v: boolean) => void;
  categoryOrder: string[];
  setCategoryOrder: (order: string[]) => void;
  feedOrder: Record<string, string[]>;
  setFeedOrder: (catId: string, feedIds: string[]) => void;
  labelOrder: string[];
  setLabelOrder: (order: string[]) => void;
  labelSortAlpha: boolean;
  setLabelSortAlpha: (v: boolean) => void;
  /** Étiquettes après les catégories dans la barre latérale, au lieu d'avant. */
  labelsAfterFeeds: boolean;
  setLabelsAfterFeeds: (v: boolean) => void;
  /** Total des étiquettes dans la sidebar (le chiffre historique, lus compris). */
  showLabelCounts: boolean;
  setShowLabelCounts: (v: boolean) => void;
  /** Non-lus des étiquettes, indépendant du total (issue #29). */
  showLabelUnread: boolean;
  setShowLabelUnread: (v: boolean) => void;
  /** Total des Favoris et d'« À lire plus tard » dans la sidebar (le chiffre historique). */
  showSpecialTotals: boolean;
  setShowSpecialTotals: (v: boolean) => void;
  /** Non-lus des Favoris et d'« À lire plus tard », indépendant du total. */
  showSpecialUnread: boolean;
  setShowSpecialUnread: (v: boolean) => void;
  // Hide feeds (and now-empty categories) that have no unread articles.
  hideReadFeeds: boolean;
  toggleHideReadFeeds: () => void;
  // Require a second click on "Mark all as read" (guards accidental clicks).
  // Synced per-user. Off → mark immediately.
  confirmMarkAllRead: boolean;
  setConfirmMarkAllRead: (v: boolean) => void;
  // Marquer un article lu quand il sort de l'écran par le haut. Éteint par
  // défaut : c'est une écriture déclenchée par un geste passif, personne ne
  // doit se la voir imposer par une mise à jour. Synchronisé.
  markReadOnScroll: boolean;
  setMarkReadOnScroll: (v: boolean) => void;
  // Pastille « N nouveaux articles » en haut de la liste (discussion #14).
  // Activée par défaut : elle signale, elle n'écrit rien. Synchronisé.
  showNewArticlesPill: boolean;
  setShowNewArticlesPill: (v: boolean) => void;
  // Panneau « Résumé IA » replié : mémoire GLOBALE (pas par article) et
  // synchronisée. Déplié par défaut. Synchronisé.
  aiPanelCollapsed: boolean;
  setAiPanelCollapsed: (v: boolean) => void;
  // Le panneau s'est-il déjà déplié tout seul, au premier « Résumer » lancé
  // replié ? Une seule fois, puis le choix de l'utilisateur prime. Local à
  // l'appareil, comme `layoutMode` : ce n'est pas une préférence.
  aiPanelAutoExpanded: boolean;
  markAiPanelAutoExpanded: () => void;
  // Longueur visée des résumés IA, en % de l'article (5…50, pas de 5). Synchronisé.
  aiSummaryRatio: number;
  setAiSummaryRatio: (v: number) => void;
  // Vue grille (#26) : largeur minimale des cartes (160…480 px, au pixel) et
  // format de leur image. Synchronisés, communs à tous les thèmes.
  gridCardWidth: number;
  setGridCardWidth: (v: number) => void;
  gridImageRatio: GridImageRatio;
  setGridImageRatio: (v: GridImageRatio) => void;
  gridCardFill: boolean;
  setGridCardFill: (v: boolean) => void;
  resetGridCards: () => void;
  // Vignette des lignes en vue Aperçu (#34) : largeur 56…160 px, 80 par
  // défaut (la vignette d'origine). Propre à l'appareil, hors `UI_SYNC_KEYS` :
  // la bonne taille n'est pas la même sur téléphone et sur grand écran.
  listThumbWidth: number;
  setListThumbWidth: (v: number) => void;
  resetListThumb: () => void;
  // Colonne de lecture limitée : l'article est centré dans une colonne plus
  // étroite — marges latérales plus larges, images et vidéos réduites
  // d'autant. Désactivé par défaut (la pleine largeur reste le comportement
  // historique). Propre à l'appareil, comme la largeur des panneaux : c'est un
  // réglage géométrique, hors `UI_SYNC_KEYS` (décision du 2026-11-24).
  limitReadingColumn: boolean;
  setLimitReadingColumn: (v: boolean) => void;
  // Largeur de cette colonne, au choix du lecteur (curseur dans la même
  // section). Propre à l'appareil ; ne sert que si l'interrupteur est actif.
  readingColumnWidth: number;
  setReadingColumnWidth: (v: number) => void;
  // Routage des fournisseurs d'IA. Synchronisé, jamais une clé : seulement des
  // identifiants de fournisseurs. `null` = aucune préférence (le premier de la
  // liste). Résolution : flux > catégorie > préféré.
  aiPreferredProvider: number | null;
  setAiPreferredProvider: (id: number | null) => void;
  // Si le fournisseur échoue, le suivant de la liste prend le relais.
  aiFallback: boolean;
  setAiFallback: (on: boolean) => void;
  // Résumer sans clic à l'ouverture d'un article. Désactivé par défaut : chaque
  // résumé est un appel (éventuellement facturé) au fournisseur.
  aiAutoSummary: boolean;
  setAiAutoSummary: (on: boolean) => void;
  // Panneau « Résumé IA » toujours visible (défaut), ou seulement avec une
  // demande ou un résumé. Le réglage d'un flux, puis d'une catégorie, prime ;
  // lire par panelFor(). N'engage aucun coût : pas d'avertissement.
  aiPanelAlways: boolean;
  setAiPanelAlways: (on: boolean) => void;
  // Par catégorie : { nom: true | false }, `null` retire l'entrée (suit le global).
  aiCategoryPanel: Record<string, boolean>;
  setAiCategoryPanel: (name: string, v: boolean | null) => void;
  // Traduire le résumé dès qu'il s'affiche (vers la langue cible). Éteint par
  // défaut : un court appel de plus par résumé. Flux > catégorie > global,
  // lire par autoFor('summaryTranslate').
  aiAutoSummaryTranslate: boolean;
  setAiAutoSummaryTranslate: (on: boolean) => void;
  aiCategoryAutoSummaryTranslate: Record<string, boolean>;
  setAiCategoryAutoSummaryTranslate: (name: string, v: boolean | null) => void;
  // Fournisseur par catégorie : { nom de catégorie: id }. `null` retire l'entrée.
  aiCategoryProviders: Record<string, number>;
  setAiCategoryProvider: (name: string, id: number | null) => void;
  /** Set (or clear, with null) this feed's AI provider override. */
  setFeedAiProvider: (feedId: string, id: number | null) => void;
  // Traduction. Langue cible : 'ui' (langue de l'interface) ou une langue de
  // la liste fermée. Fournisseur : `null` = le même que le résumé. Synchronisé.
  aiTranslationLanguage: 'ui' | AiLanguage;
  setAiTranslationLanguage: (v: 'ui' | AiLanguage) => void;
  aiTranslationProvider: number | null;
  setAiTranslationProvider: (id: number | null) => void;
  // Traduction / résumé automatiques par catégorie : { nom: true | false },
  // comme le panneau ; `null` retire l'entrée (suit le global). Le réglage
  // d'un flux (feedSettings) prime ; lire par autoFor().
  aiCategoryAutoTranslate: Record<string, boolean>;
  setAiCategoryAutoTranslate: (name: string, v: boolean | null) => void;
  aiCategoryAutoSummary: Record<string, boolean>;
  setAiCategoryAutoSummary: (name: string, v: boolean | null) => void;
  // L'avertissement de coût a été accepté, une fois par compte. Faux à la
  // déconnexion et absent des préférences d'un autre compte (comme aiAutoSummary).
  aiAutoTranslateConfirmed: boolean;
  setAiAutoTranslateConfirmed: (v: boolean) => void;
  aiAutoSummaryConfirmed: boolean;
  setAiAutoSummaryConfirmed: (v: boolean) => void;
  /** Set (or clear, with '') this feed's automatic translation / summary. */
  setFeedAiAutoTranslate: (feedId: string, v: boolean | '') => void;
  setFeedAiAutoSummary: (feedId: string, v: boolean | '') => void;
  /** Set (or clear, with '') this feed's always-visible AI panel choice. */
  setFeedAiPanel: (feedId: string, v: boolean | '') => void;
  setFeedAiAutoSummaryTranslate: (feedId: string, v: boolean | '') => void;
  /** Oublie les automatismes et les choix de fournisseur, globaux, par catégorie et par flux (déconnexion). */
  forgetAiAccountChoices: () => void;
  // Favicons dans la LISTE d'articles. Réglage distinct de `showFavicons`, qui
  // gouverne la barre latérale : les couper dans la liste sans les perdre dans
  // la barre est une demande légitime, et partager un seul réglage rendrait le
  // bouton de la liste surprenant. Synchronisé.
  showListFavicons: boolean;
  toggleShowListFavicons: () => void;
  // Show a click-to-load player for YouTube videos. Off → a plain link.
  inlineVideos: boolean;
  setInlineVideos: (v: boolean) => void;
  // Préférences : ouvrir une section replie les autres (sinon elles restent
  // dépliées jusqu'à un clic sur elles). Désactivé par défaut. Synchronisé.
  prefsNavAutoCollapse: boolean;
  setPrefsNavAutoCollapse: (v: boolean) => void;
  // Issue #35 : après « Tout marquer comme lu » sur un flux ou une catégorie,
  // ouvrir le flux (la catégorie) suivant qui a encore des non-lus. Désactivé
  // par défaut. Synchronisé.
  markAllJumpNext: boolean;
  setMarkAllJumpNext: (v: boolean) => void;
  // Collapse state persisted per-user (synced): whole ÉTIQUETTES section,
  // individual label groups, and feed categories.
  labelsCollapsed: boolean;
  setLabelsCollapsed: (v: boolean) => void;
  /** Collapsed state of the category lists under Favoris / À lire plus tard. */
  savedCollapsed: Record<string, boolean>;
  toggleSavedCollapsed: (prefix: string) => void;
  setSavedCollapsed: (prefix: string, v: boolean) => void;
  /**
   * Category names created by the user, per prefix. Synced. The server has no
   * empty label, so this is what lets a category exist before anything is filed
   * into it; it is materialised as a real label on the first article.
   */
  savedCategoryNames: Record<string, string[]>;
  /** Où reprendre les longs articles quittés en route : `serveur|article`. */
  readingSpots: Record<string, SpotMark & { at: number }>;
  setReadingSpot: (key: string, mark: SpotMark | null) => void;
  /** Recherches gardées dans la barre latérale ; à lire par `savedSearchesOf()`. */
  savedSearches: SavedSearch[];
  toggleSavedSearch: (search: SavedSearch) => void;
  renameSavedSearches: (serverId: string | number | null | undefined, oldId: string, newId: string, title: string) => void;
  /** Mots masqués ; à lire par `mutedWordsOf()` ou `mutedMatcher()`. */
  mutedWords: readonly string[];
  setMutedWords: (words: readonly string[]) => void;
  mutedWhere: MutedWhere;
  setMutedWhere: (where: MutedWhere) => void;
  /** Par serveur, l'identifiant du dernier article examiné (`muteArrivals`). */
  mutedUpTo: Record<string, string>;
  setMutedUpTo: (serverId: string, upTo: string) => void;
  addSavedCategory: (prefix: string, name: string) => void;
  removeSavedCategory: (prefix: string, name: string) => void;
  /** Une étiquette renommée, déplacée ou supprimée (`null`) : le nom gardé suit. */
  followSavedCategory: (oldId: string, newId: string | null) => void;
  collapsedLabelGroups: Record<string, boolean>;
  toggleLabelGroup: (name: string) => void;
  collapsedCategories: Record<string, boolean>;
  toggleCategoryCollapsed: (catId: string) => void;
  // "Unread only" filter preference, kept independently per feed/label and
  // per server (`<serveur>|<vue>`, `unreadChoiceKey`; '' = the "all feeds"
  // landing view, shared by every server). Bare keys come from earlier
  // versions and stay read until the view is touched. Synced per-user.
  unreadOnlyByFeed: Record<string, boolean>;
  /** Range le choix de la vue `feedKey` sous le serveur actif. */
  setFeedUnreadOnly: (feedKey: string, on: boolean) => void;
  // Portée du filtre « Non lus » : 'feed' = chaque vue retient son choix
  // (unreadOnlyByFeed), 'all' = un seul état pour toutes (unreadOnlyAll).
  // Ne jamais lire ces champs directement pour décider d'un filtre : passer
  // par isUnreadOnly(). Voir src/lib/unreadScope.ts. Synchronisé.
  unreadOnlyScope: UnreadScope;
  unreadOnlyAll: boolean;
  setUnreadOnlyAll: (on: boolean) => void;
  /** `currentKey` : clé de la vue affichée (id du flux ou de l'étiquette, '' pour l'accueil). */
  setUnreadOnlyScope: (scope: UnreadScope, currentKey: string) => void;
  // Auto-refresh the offline cache on app open (local per-device, never synced).
  autoOffline: boolean;
  setAutoOffline: (v: boolean) => void;
  /** Jours gardés par la préparation hors ligne. Propre à l'appareil, comme `autoOffline`. */
  offlineDays: OfflineDays;
  setOfflineDays: (days: OfflineDays) => void;
  /** Catégories que la préparation ne télécharge pas, par serveur. Propre à l'appareil. */
  offlineExcluded: OfflineExcluded;
  setOfflineCategory: (serverId: string | number | null | undefined, categoryId: string, on: boolean) => void;
  /** Une catégorie renommée garde son choix : son identifiant est son nom. */
  moveOfflineCategory: (serverId: string | number | null | undefined, oldId: string, newId: string) => void;
  // Which offline image budget is active (synced — a comfort preference).
  // 'none' disables image prefetch entirely.
  offlineImagePreset: OfflineImagePreset;
  /** Rallume les images hors ligne au dernier niveau choisi sur cet appareil. */
  restoreOfflineImages: () => void;
  setOfflineImagePreset: (p: OfflineImagePreset) => void;
  // Edited preset sizes in Mo. Device-local, never synced: they are absolute
  // megabytes weighed against a quota that differs on every device — pushing a
  // desktop's 8 Go onto a phone would be wrong. An absent entry follows the
  // quota-derived suggestion.
  offlineImageSizes: OfflineImageSizes;
  setOfflineImageSize: (preset: OfflineImageSized, mb: number) => void;
  resetOfflineImageSizes: () => void;
  showDateSeparators: boolean;
  toggleDateSeparators: () => void;
  // Group grid cards by date. Independent of showDateSeparators (which drives
  // the list views) and OFF by default — the grid is a continuous gallery.
  gridDateSeparators: boolean;
  toggleGridDateSeparators: () => void;
  showSourceInFeed: boolean;
  showSourceInAll: boolean;
  toggleShowSourceInFeed: () => void;
  toggleShowSourceInAll: () => void;
  panelLayout: string;
  setPanelLayout: (layout: string) => void;
  feedSettings: Record<string, FeedSetting>;
  /** Set this feed's full-article choice (true/false), or clear it with '' to follow the default. */
  setFeedAutoExtract: (feedId: string, value: boolean | '') => void;
  // Open articles as their extracted full text unless a feed says otherwise.
  // Synced. Off by default: extraction costs a request per article, on the
  // server and against the proxy rate limit — a reader who always wants the
  // full text opts in (discussion #19). Resolve through effectiveAutoExtract().
  autoExtractDefault: boolean;
  setAutoExtractDefault: (on: boolean) => void;
  // What opens at launch and on reload: the last view (historical default),
  // or always one of the two home entries. Synced. See src/lib/startupView.ts.
  startupView: StartupView;
  setStartupView: (v: StartupView) => void;
  /** Set (or clear, with '') this feed's layout override. */
  setFeedLayout: (feedId: string, layout: string) => void;
  setFeedOpenSite: (feedId: string, on: boolean) => void;
  // Order of the article list. Synced: "I read the oldest first" is a habit,
  // not a device trait. Never read directly to order a view — resolve through
  // effectiveOrder(), which lets a feed override it.
  articleOrder: ArticleOrder;
  setArticleOrder: (order: ArticleOrder) => void;
  // Critère du tri : réception (FreshRSS) ou publication. Synced, comme
  // `articleOrder`. Ne vaut que pour les plus récents d'abord : se lit à travers
  // effectiveListOrder(), jamais seul.
  articleSort: ArticleSort;
  setArticleSort: (sort: ArticleSort) => void;
  /** Set (or clear, with '') this feed's article order override. */
  setFeedArticleOrder: (feedId: string, order: ArticleOrder | '') => void;
  /**
   * Les vues (flux, catégorie, étiquette, ou `''` pour l'accueil) qui s'ouvrent en
   * tirage, par serveur (`randomViewKey`). Synced. Pas dans `feedSettings` : `feed/12`
   * ne désigne pas le même flux d'un serveur à l'autre. Pas un ordre non plus : un
   * tirage ne se pagine ni ne se range, et `effectiveOrder` n'a pas à le connaître.
   */
  randomViews: Record<string, true>;
  setViewRandom: (serverId: string | number | null | undefined, viewId: string, on: boolean) => void;
  /** Le choix suit une étiquette ou une catégorie renommée. */
  moveViewRandom: (serverId: string | number | null | undefined, oldId: string, newId: string) => void;
  /** Affichage aléatoire : articles par tirage. Synced. */
  randomCount: number;
  setRandomCount: (count: number) => void;
  /** Ancienneté maximale d'un tirage, 0 = tous les articles. Synced. */
  randomWindowAmount: number;
  randomWindowUnit: RandomWindowUnit;
  setRandomWindow: (amount: number, unit: RandomWindowUnit) => void;
  appTitle: string;
  appLogo: string | null;
  logoMode: 'small' | 'large';
  // Force the layout regardless of screen width ('auto' = follow width).
  // Local to each device — never synced (a tablet can be mobile while the
  // desktop stays desktop).
  layoutMode: 'auto' | 'desktop' | 'mobile';
  setAppTitle: (title: string) => void;
  setAppLogo: (dataUrl: string | null) => void;
  setLogoMode: (mode: 'small' | 'large') => void;
  setLayoutMode: (mode: 'auto' | 'desktop' | 'mobile') => void;
  shortcuts: Shortcuts;
  setShortcut: (action: string, key: string) => void;
  resetShortcuts: () => void;
  /** The "enable feed refreshing" hint is offered once, then never again. */
  refreshHintDismissed: boolean;
  dismissRefreshHint: () => void;
  /**
   * `onlyPresent` : n'appliquer que les clés présentes, sans forcer le moindre
   * défaut pour une clé absente — la relecture au premier plan
   * (`prefsSync.refreshPrefs`). Le tri des comptes anciens ne vaut qu'au démarrage.
   */
  applyServerPrefs: (prefs: Record<string, unknown> | null | undefined, opts?: { onlyPresent?: boolean }) => void;
}

/**
 * Per-feed override set (or cleared with '') and persisted. The entry
 * disappears once it carries no setting at all, so a feed back on every
 * global default leaves no trace in the synced table.
 */
/**
 * L'ordre et la disposition appartiennent au serveur actif (`serverViewKey`). L'entrée
 * sans serveur de la version publiée perd ce réglage, sinon elle ressortirait sous un
 * « Défaut ». Sans serveur (démarrage, tests du magasin seul), rien ne change.
 */
function withServerOverride<K extends 'layout' | 'order' | 'openSite'>(
  settings: Record<string, FeedSetting>,
  feedId: string,
  key: K,
  value: FeedSetting[K] | '',
): Record<string, FeedSetting> {
  const serverId = useAuthStore.getState().activeServerId;
  if (serverId === null || serverId === undefined) return withFeedOverride(settings, feedId, key, value);
  return withFeedOverride(withFeedOverride(settings, serverViewKey(serverId, feedId), key, value), feedId, key, '');
}

function withFeedOverride<K extends 'layout' | 'order' | 'openSite' | 'autoExtract' | 'aiProvider' | 'aiAutoTranslate' | 'aiAutoSummary' | 'aiPanel' | 'aiAutoSummaryTranslate'>(
  settings: Record<string, FeedSetting>,
  feedId: string,
  key: K,
  value: FeedSetting[K] | '',
): Record<string, FeedSetting> {
  const entry = { ...settings[feedId] };
  // '' clears; `false` is a choice of its own (a feed opting out of a global
  // default), so only the empty string removes the key.
  if (value !== '' && value !== undefined) entry[key] = value as FeedSetting[K];
  else delete entry[key];

  const next = { ...settings, [feedId]: entry };
  if (Object.keys(entry).length === 0) delete next[feedId];

  writeLocal('frirss_feedSettings', JSON.stringify(next));
  return next;
}

/** Réglages IA d'un flux : ils engagent un coût et ne passent pas d'un compte à l'autre. */
const AI_FEED_KEYS = ['aiProvider', 'aiAutoTranslate', 'aiAutoSummary', 'aiPanel', 'aiAutoSummaryTranslate'] as const;

/**
 * `settings` sans les réglages IA par flux. Les autres réglages du flux
 * restent ; une entrée qui n'en porte plus aucun disparaît, comme avec
 * `withFeedOverride`.
 */
export function withoutAiFeedOverrides(settings: Record<string, FeedSetting>): Record<string, FeedSetting> {
  const next: Record<string, FeedSetting> = {};
  for (const [id, entry] of Object.entries(settings)) {
    const kept = { ...entry };
    for (const k of AI_FEED_KEYS) delete kept[k];
    if (Object.keys(kept).length > 0) next[id] = kept;
  }
  return next;
}

const createUiState: StateCreator<UiState> = (set, get) => ({
  // Article list view mode
  viewMode: localStorage.getItem('frirss_viewMode') || 'preview',
  setViewMode: (mode) => {
    writeLocal('frirss_viewMode', mode);
    set({ viewMode: mode });
  },

  // Reading-pane body font size on mobile/tablet — independent from the
  // desktop theme value (which is synced); defaults a notch bigger for touch.
  mobileReadingFontSize: parseInt(localStorage.getItem('frirss_mobileReadingFontSize') ?? '', 10) || MOBILE_READING_DEFAULT,
  setMobileReadingFontSize: (px) => {
    const v = clampReadingBody(px, true);
    writeLocal('frirss_mobileReadingFontSize', String(v));
    set({ mobileReadingFontSize: v });
  },

  // Show favicons in sidebar
  showFavicons: loadJson('frirss_showFavicons', true),
  toggleFavicons: () => {
    set((state) => {
      const next = !state.showFavicons;
      writeLocal('frirss_showFavicons', JSON.stringify(next));
      return { showFavicons: next };
    });
  },

  // Icônes d'action d'une ligne d'article (Préférences → Mise en page)
  rowActions: normalizeRowActions(loadJson('frirss_rowActions', null)),
  swipeActions: normalizeSwipeActions(loadJson('frirss_swipeActions', null)),
  setSwipeAction: (side, action) => {
    const next = { ...get().swipeActions, [side]: action };
    writeLocal('frirss_swipeActions', JSON.stringify(next));
    set({ swipeActions: next });
  },
  setRowAction: (kind, visible) => {
    set((state) => {
      const next = { ...state.rowActions, [kind]: visible };
      writeLocal('frirss_rowActions', JSON.stringify(next));
      return { rowActions: next };
    });
  },

  // Barres personnalisables sur desktop — un seul objet, comme rowActions.
  toolbarVisibility: normalizeToolbarVisibility(loadJson('frirss_toolbarVisibility', null)),
  setToolbarVisible: (id, visible) => {
    set((state) => {
      const next = { ...state.toolbarVisibility, [id]: visible };
      writeLocal('frirss_toolbarVisibility', JSON.stringify(next));
      return { toolbarVisibility: next };
    });
  },
  resetToolbarZone: (zone) => {
    set((state) => {
      const next = resetZone(state.toolbarVisibility, zone);
      writeLocal('frirss_toolbarVisibility', JSON.stringify(next));
      return { toolbarVisibility: next };
    });
  },

  // Sidebar visibility
  // Sous 1024 px la valeur pilote le tiroir, qui ne doit pas s'ouvrir au
  // chargement ; la préférence stockée reste intacte (`useDrawerOffDesktop`).
  sidebarVisible: loadJson('frirss_sidebarVisible', true) && !(typeof window !== 'undefined' && window.innerWidth < 1024),
  // Hors bureau, ouvrir ou fermer le tiroir ne touche pas la préférence du
  // bureau : la fermer là-bas masquait la barre latérale au retour sur
  // ordinateur (iPad qu'on tourne, fenêtre redimensionnée, disposition forcée).
  sidebarIsPreference: !(typeof window !== 'undefined' && window.innerWidth < 1024),
  toggleSidebar: () => {
    set((state) => {
      const next = !state.sidebarVisible;
      if (state.sidebarIsPreference) writeLocal('frirss_sidebarVisible', JSON.stringify(next));
      return { sidebarVisible: next };
    });
  },
  setSidebarVisible: (v) => {
    if (get().sidebarIsPreference) writeLocal('frirss_sidebarVisible', JSON.stringify(v));
    set({ sidebarVisible: v });
  },

  // Reading Focus mode (ephemeral — always starts off on a fresh load).
  readingFocus: false,
  setReadingFocus: (v) => set({ readingFocus: v }),
  toggleReadingFocus: () => set((s) => ({ readingFocus: !s.readingFocus })),

  // Barre des serveurs. Les composants lisent `useServerBarShown`, jamais
  // `topbarVisible` : sans choix, tout dépend du nombre de serveurs.
  topbarVisible: loadJson('frirss_topbarVisible', true),
  topbarChosen: loadJson<unknown>('frirss_topbarChosen', false) === true,
  toggleTopbar: () => {
    get().setServerBarMode(toggledServerBarMode(get(), useAuthStore.getState()));
  },
  setServerBarMode: (mode) => {
    const next = { topbarVisible: mode !== 'hide', topbarChosen: mode !== 'auto' };
    writeLocal('frirss_topbarVisible', JSON.stringify(next.topbarVisible));
    writeLocal('frirss_topbarChosen', JSON.stringify(next.topbarChosen));
    set(next);
  },

  // Sidebar organize mode
  organizeMode: false,
  setOrganizeMode: (v) => set({ organizeMode: v }),

  // Custom category order (array of category IDs)
  categoryOrder: loadJson('frirss_categoryOrder', [] as string[]),
  setCategoryOrder: (order) => {
    writeLocal('frirss_categoryOrder', JSON.stringify(order));
    set({ categoryOrder: order });
  },

  // Custom feed order within categories { [catId]: [feedId, feedId, ...] }
  feedOrder: loadJson('frirss_feedOrder', {} as Record<string, string[]>),
  setFeedOrder: (catId, feedIds) => {
    set((state) => {
      const next = { ...state.feedOrder, [catId]: feedIds };
      writeLocal('frirss_feedOrder', JSON.stringify(next));
      return { feedOrder: next };
    });
  },

  // Label ordering: flat array of label IDs in display order
  labelOrder: loadJson('frirss_labelOrder', [] as string[]),
  setLabelOrder: (order) => {
    writeLocal('frirss_labelOrder', JSON.stringify(order));
    set({ labelOrder: order });
  },
  // When true, ignore custom order and sort alphabetically
  labelSortAlpha: loadJson('frirss_labelSortAlpha', true),
  setLabelSortAlpha: (v) => {
    writeLocal('frirss_labelSortAlpha', JSON.stringify(v));
    set({ labelSortAlpha: v });
  },
  labelsAfterFeeds: loadJson('frirss_labelsAfterFeeds', false),
  setLabelsAfterFeeds: (v) => {
    writeLocal('frirss_labelsAfterFeeds', JSON.stringify(v));
    set({ labelsAfterFeeds: v });
  },
  // Show the article count next to each label in the sidebar.
  showLabelCounts: loadJson('frirss_showLabelCounts', true),
  setShowLabelCounts: (v) => {
    writeLocal('frirss_showLabelCounts', JSON.stringify(v));
    set({ showLabelCounts: v });
  },
  showLabelUnread: loadJson('frirss_showLabelUnread', false),
  setShowLabelUnread: (v) => {
    writeLocal('frirss_showLabelUnread', JSON.stringify(v));
    set({ showLabelUnread: v });
  },
  showSpecialTotals: loadJson('frirss_showSpecialTotals', true),
  setShowSpecialTotals: (v) => {
    writeLocal('frirss_showSpecialTotals', JSON.stringify(v));
    set({ showSpecialTotals: v });
  },
  showSpecialUnread: loadJson('frirss_showSpecialUnread', false),
  setShowSpecialUnread: (v) => {
    writeLocal('frirss_showSpecialUnread', JSON.stringify(v));
    set({ showSpecialUnread: v });
  },

  // Show only feeds with unread articles (declutters large feed lists).
  hideReadFeeds: loadJson('frirss_hideReadFeeds', false),
  toggleHideReadFeeds: () => {
    set((state) => {
      const next = !state.hideReadFeeds;
      writeLocal('frirss_hideReadFeeds', JSON.stringify(next));
      return { hideReadFeeds: next };
    });
  },

  // Confirm before "Mark all as read". On by default since the decision of
  // 2026-09-30 (it was off from 2026-09-25): "Mark all as read" and both range
  // entries ask first for anyone who never touched the setting. Whoever chose
  // explicitly keeps their choice — the stored value wins.
  confirmMarkAllRead: loadJson('frirss_confirmMarkAllRead', true),
  setConfirmMarkAllRead: (v) => {
    writeLocal('frirss_confirmMarkAllRead', JSON.stringify(v));
    set({ confirmMarkAllRead: v });
  },

  showListFavicons: loadJson('frirss_showListFavicons', true),
  toggleShowListFavicons: () => set((state) => {
    const next = !state.showListFavicons;
    writeLocal('frirss_showListFavicons', JSON.stringify(next));
    return { showListFavicons: next };
  }),

  markReadOnScroll: loadJson('frirss_markReadOnScroll', false),
  setMarkReadOnScroll: (v) => {
    writeLocal('frirss_markReadOnScroll', JSON.stringify(v));
    set({ markReadOnScroll: v });
  },

  // Seul un `false` explicite l'éteint : c'est le défaut qui doit gagner.
  showNewArticlesPill: loadJson<boolean>('frirss_showNewArticlesPill', true) !== false,
  setShowNewArticlesPill: (v) => {
    writeLocal('frirss_showNewArticlesPill', JSON.stringify(v));
    set({ showNewArticlesPill: v });
  },

  // Seul un `true` explicite le replie : c'est le défaut (déplié) qui doit gagner.
  aiPanelCollapsed: loadJson<boolean>('frirss_aiPanelCollapsed', false) === true,
  setAiPanelCollapsed: (v) => {
    writeLocal('frirss_aiPanelCollapsed', JSON.stringify(v));
    set({ aiPanelCollapsed: v });
  },

  aiPanelAutoExpanded: loadJson<boolean>('frirss_aiPanelAutoExpanded', false) === true,
  markAiPanelAutoExpanded: () => {
    writeLocal('frirss_aiPanelAutoExpanded', 'true');
    set({ aiPanelAutoExpanded: true });
  },

  aiSummaryRatio: normalizeAiSummaryRatio(loadJson<unknown>('frirss_aiSummaryRatio', 20)),
  setAiSummaryRatio: (v) => {
    const value = normalizeAiSummaryRatio(v);
    writeLocal('frirss_aiSummaryRatio', JSON.stringify(value));
    set({ aiSummaryRatio: value });
  },

  gridCardWidth: normalizeGridCardWidth(loadJson<unknown>('frirss_gridCardWidth', GRID_CARD_WIDTH_DEFAULT)),
  setGridCardWidth: (v) => {
    const value = normalizeGridCardWidth(v);
    writeLocal('frirss_gridCardWidth', JSON.stringify(value));
    set({ gridCardWidth: value });
  },
  gridImageRatio: normalizeGridImageRatio(loadJson<unknown>('frirss_gridImageRatio', '16:9')),
  setGridImageRatio: (v) => {
    const value = normalizeGridImageRatio(v);
    writeLocal('frirss_gridImageRatio', JSON.stringify(value));
    set({ gridImageRatio: value });
  },
  gridCardFill: normalizeGridCardFill(loadJson<unknown>('frirss_gridCardFill', true)),
  setGridCardFill: (v) => {
    const value = normalizeGridCardFill(v);
    writeLocal('frirss_gridCardFill', JSON.stringify(value));
    set({ gridCardFill: value });
  },
  resetGridCards: () => {
    get().setGridCardWidth(GRID_CARD_WIDTH_DEFAULT);
    get().setGridImageRatio('16:9');
    get().setGridCardFill(true);
  },

  listThumbWidth: normalizeListThumbWidth(loadJson<unknown>('frirss_listThumbWidth', LIST_THUMB_WIDTH_DEFAULT)),
  setListThumbWidth: (v) => {
    const value = normalizeListThumbWidth(v);
    writeLocal('frirss_listThumbWidth', JSON.stringify(value));
    set({ listThumbWidth: value });
  },
  resetListThumb: () => get().setListThumbWidth(LIST_THUMB_WIDTH_DEFAULT),
  limitReadingColumn: loadJson<boolean>('frirss_limitReadingColumn', false) === true,
  setLimitReadingColumn: (v) => {
    writeLocal('frirss_limitReadingColumn', JSON.stringify(v));
    set({ limitReadingColumn: v });
  },
  readingColumnWidth: normalizeReadingColumnWidth(loadJson<unknown>('frirss_readingColumnWidth', READING_COLUMN_WIDTH_DEFAULT)),
  setReadingColumnWidth: (v) => {
    const value = normalizeReadingColumnWidth(v);
    writeLocal('frirss_readingColumnWidth', JSON.stringify(value));
    set({ readingColumnWidth: value });
  },

  aiPreferredProvider: normalizeAiProviderId(loadJson<unknown>('frirss_aiPreferredProvider', null)),
  setAiPreferredProvider: (id) => {
    const value = normalizeAiProviderId(id);
    writeLocal('frirss_aiPreferredProvider', JSON.stringify(value));
    set({ aiPreferredProvider: value });
  },
  aiFallback: loadJson<unknown>('frirss_aiFallback', true) !== false,
  setAiFallback: (on) => {
    writeLocal('frirss_aiFallback', JSON.stringify(on));
    set({ aiFallback: on });
  },
  aiAutoSummary: loadJson<unknown>('frirss_aiAutoSummary', false) === true,
  setAiAutoSummary: (on) => {
    writeLocal('frirss_aiAutoSummary', JSON.stringify(on));
    set({ aiAutoSummary: on });
  },
  aiPanelAlways: loadJson<unknown>('frirss_aiPanelAlways', true) !== false,
  setAiPanelAlways: (on) => {
    writeLocal('frirss_aiPanelAlways', JSON.stringify(on));
    set({ aiPanelAlways: on });
  },
  aiCategoryPanel: normalizeAiCategoryBooleans(loadJson<unknown>('frirss_aiCategoryPanel', {})),
  setAiCategoryPanel: (name, v) => {
    const next = withNamedEntry(get().aiCategoryPanel, name, typeof v === 'boolean' ? v : undefined);
    writeLocal('frirss_aiCategoryPanel', JSON.stringify(next));
    set({ aiCategoryPanel: next });
  },
  aiAutoSummaryTranslate: loadJson<unknown>('frirss_aiAutoSummaryTranslate', false) === true,
  setAiAutoSummaryTranslate: (on) => {
    writeLocal('frirss_aiAutoSummaryTranslate', JSON.stringify(on));
    set({ aiAutoSummaryTranslate: on });
  },
  aiCategoryAutoSummaryTranslate: normalizeAiCategoryBooleans(loadJson<unknown>('frirss_aiCategoryAutoSummaryTranslate', {})),
  setAiCategoryAutoSummaryTranslate: (name, v) => {
    const next = withNamedEntry(get().aiCategoryAutoSummaryTranslate, name, typeof v === 'boolean' ? v : undefined);
    writeLocal('frirss_aiCategoryAutoSummaryTranslate', JSON.stringify(next));
    set({ aiCategoryAutoSummaryTranslate: next });
  },
  aiCategoryProviders: normalizeAiCategoryProviders(loadJson<unknown>('frirss_aiCategoryProviders', {})),
  setAiCategoryProvider: (name, id) => {
    const next = withNamedEntry(get().aiCategoryProviders, name, normalizeAiProviderId(id) ?? undefined);
    writeLocal('frirss_aiCategoryProviders', JSON.stringify(next));
    set({ aiCategoryProviders: next });
  },
  setFeedAiProvider: (feedId, id) => {
    set((state) => ({ feedSettings: withFeedOverride(state.feedSettings, feedId, 'aiProvider', id ?? '') }));
  },

  aiTranslationLanguage: normalizeAiTranslationLanguage(loadJson<unknown>('frirss_aiTranslationLanguage', 'ui')),
  setAiTranslationLanguage: (v) => {
    const value = normalizeAiTranslationLanguage(v);
    writeLocal('frirss_aiTranslationLanguage', JSON.stringify(value));
    set({ aiTranslationLanguage: value });
  },
  aiTranslationProvider: normalizeAiProviderId(loadJson<unknown>('frirss_aiTranslationProvider', null)),
  setAiTranslationProvider: (id) => {
    const value = normalizeAiProviderId(id);
    writeLocal('frirss_aiTranslationProvider', JSON.stringify(value));
    set({ aiTranslationProvider: value });
  },
  aiCategoryAutoTranslate: normalizeAiCategoryBooleans(loadJson<unknown>('frirss_aiCategoryAutoTranslate', {})),
  setAiCategoryAutoTranslate: (name, v) => {
    const next = withNamedEntry(get().aiCategoryAutoTranslate, name, typeof v === 'boolean' ? v : undefined);
    writeLocal('frirss_aiCategoryAutoTranslate', JSON.stringify(next));
    set({ aiCategoryAutoTranslate: next });
  },
  aiCategoryAutoSummary: normalizeAiCategoryBooleans(loadJson<unknown>('frirss_aiCategoryAutoSummary', {})),
  setAiCategoryAutoSummary: (name, v) => {
    const next = withNamedEntry(get().aiCategoryAutoSummary, name, typeof v === 'boolean' ? v : undefined);
    writeLocal('frirss_aiCategoryAutoSummary', JSON.stringify(next));
    set({ aiCategoryAutoSummary: next });
  },
  // Un choix de fournisseur peut désigner un fournisseur payant : il repart
  // au défaut (`null` : le préféré « par défaut », la traduction « même que le
  // résumé »). La langue cible et le repli restent : une langue et un
  // interrupteur de sécurité n'engagent aucun coût par eux-mêmes.
  forgetAiAccountChoices: () => {
    const feedSettings = withoutAiFeedOverrides(get().feedSettings);
    writeLocal('frirss_feedSettings', JSON.stringify(feedSettings));
    for (const k of ['aiCategoryAutoTranslate', 'aiCategoryAutoSummary', 'aiCategoryProviders', 'aiCategoryPanel', 'aiCategoryAutoSummaryTranslate']) {
      writeLocal(`frirss_${k}`, JSON.stringify({}));
    }
    for (const k of ['aiPreferredProvider', 'aiTranslationProvider']) {
      writeLocal(`frirss_${k}`, JSON.stringify(null));
    }
    set({
      feedSettings, aiCategoryAutoTranslate: {}, aiCategoryAutoSummary: {}, aiCategoryProviders: {}, aiCategoryPanel: {}, aiCategoryAutoSummaryTranslate: {},
      aiPreferredProvider: null, aiTranslationProvider: null,
    });
  },
  aiAutoTranslateConfirmed: loadJson<unknown>('frirss_aiAutoTranslateConfirmed', false) === true,
  setAiAutoTranslateConfirmed: (v) => {
    writeLocal('frirss_aiAutoTranslateConfirmed', JSON.stringify(v));
    set({ aiAutoTranslateConfirmed: v });
  },
  aiAutoSummaryConfirmed: loadJson<unknown>('frirss_aiAutoSummaryConfirmed', false) === true,
  setAiAutoSummaryConfirmed: (v) => {
    writeLocal('frirss_aiAutoSummaryConfirmed', JSON.stringify(v));
    set({ aiAutoSummaryConfirmed: v });
  },
  setFeedAiAutoTranslate: (feedId, v) => {
    set((state) => ({ feedSettings: withFeedOverride(state.feedSettings, feedId, 'aiAutoTranslate', v) }));
  },
  setFeedAiAutoSummary: (feedId, v) => {
    set((state) => ({ feedSettings: withFeedOverride(state.feedSettings, feedId, 'aiAutoSummary', v) }));
  },
  setFeedAiPanel: (feedId, v) => {
    set((state) => ({ feedSettings: withFeedOverride(state.feedSettings, feedId, 'aiPanel', v) }));
  },
  setFeedAiAutoSummaryTranslate: (feedId, v) => {
    set((state) => ({ feedSettings: withFeedOverride(state.feedSettings, feedId, 'aiAutoSummaryTranslate', v) }));
  },

  inlineVideos: loadJson('frirss_inlineVideos', true),
  setInlineVideos: (v) => {
    writeLocal('frirss_inlineVideos', JSON.stringify(v));
    set({ inlineVideos: v });
  },

  prefsNavAutoCollapse: loadJson('frirss_prefsNavAutoCollapse', false),
  setPrefsNavAutoCollapse: (v) => {
    writeLocal('frirss_prefsNavAutoCollapse', JSON.stringify(v));
    set({ prefsNavAutoCollapse: v });
  },

  markAllJumpNext: loadJson('frirss_markAllJumpNext', false),
  setMarkAllJumpNext: (v) => {
    writeLocal('frirss_markAllJumpNext', JSON.stringify(v));
    set({ markAllJumpNext: v });
  },

  // Whole ÉTIQUETTES section collapsed?
  labelsCollapsed: loadJson('frirss_labelsCollapsed', false),
  setLabelsCollapsed: (v) => {
    writeLocal('frirss_labelsCollapsed', JSON.stringify(v));
    set({ labelsCollapsed: v });
  },

  savedCategoryNames: loadJson('frirss_savedCategoryNames', {} as Record<string, string[]>),
  readingSpots: loadJson('frirss_readingSpots', {} as Record<string, SpotMark & { at: number }>),
  setReadingSpot: (key, mark) => {
    set((state) => {
      const { [key]: before, ...others } = state.readingSpots;
      if (!mark && !before) return {};
      // Le même endroit : rien à renvoyer à chaque passage à l'arrière-plan.
      if (mark && before && before.index === mark.index && before.read === mark.read && before.gap === mark.gap && before.count === mark.count) return {};
      const recent = Object.entries(others).sort(([, a], [, b]) => (b?.at || 0) - (a?.at || 0));
      const next = Object.fromEntries(mark ? [[key, { ...mark, at: Date.now() }], ...recent].slice(0, MAX_READING_SPOTS) : recent);
      writeLocal('frirss_readingSpots', JSON.stringify(next));
      return { readingSpots: next };
    });
  },
  savedSearches: loadJson('frirss_savedSearches', [] as SavedSearch[]),
  toggleSavedSearch: (search) => {
    set((state) => {
      const next = toggleSavedSearch(state.savedSearches, search);
      writeLocal('frirss_savedSearches', JSON.stringify(next));
      return { savedSearches: next };
    });
  },
  renameSavedSearches: (serverId, oldId, newId, title) => {
    const before = get().savedSearches;
    const next = renameSavedSearches(before, serverId, oldId, newId, title);
    if (next === before) return;
    writeLocal('frirss_savedSearches', JSON.stringify(next));
    set({ savedSearches: [...next] });
  },
  mutedWords: loadJson('frirss_mutedWords', [] as string[]),
  setMutedWords: (words) => {
    const { mutedWords: before, mutedUpTo } = get();
    writeLocal('frirss_mutedWords', JSON.stringify(words));
    set({ mutedWords: words });
    // Un mot ajouté ne vaut que pour la suite : le premier repart de maintenant,
    // un autre aussi sur les serveurs qui ne sont pas ouverts.
    const kept = !words.length || !before.length ? {}
      : words.some((w) => !before.includes(w)) ? markHereOnly(mutedUpTo)
      : mutedUpTo;
    if (kept === mutedUpTo) return;
    writeLocal('frirss_mutedUpTo', JSON.stringify(kept));
    set({ mutedUpTo: kept });
  },
  mutedWhere: normalizeMutedWhere(loadJson('frirss_mutedWhere', 'title')),
  setMutedWhere: (where) => {
    const wider = where === 'all' && get().mutedWhere !== 'all';
    writeLocal('frirss_mutedWhere', JSON.stringify(where));
    set({ mutedWhere: where });
    if (!wider) return;
    // Comme un mot ajouté : plus d'articles concernés, pour la suite seulement.
    const kept = markHereOnly(get().mutedUpTo);
    writeLocal('frirss_mutedUpTo', JSON.stringify(kept));
    set({ mutedUpTo: kept });
  },
  mutedUpTo: loadJson('frirss_mutedUpTo', {} as Record<string, string>),
  setMutedUpTo: (serverId, upTo) => {
    const next = { ...get().mutedUpTo, [serverId]: upTo };
    writeLocal('frirss_mutedUpTo', JSON.stringify(next));
    set({ mutedUpTo: next });
  },
  addSavedCategory: (prefix, name) => {
    const clean = name.trim().replace(/\//g, ' ');
    if (!clean) return;
    set((state) => {
      const list = state.savedCategoryNames[prefix] ?? [];
      if (list.includes(clean)) return {};
      const next = { ...state.savedCategoryNames, [prefix]: [...list, clean] };
      writeLocal('frirss_savedCategoryNames', JSON.stringify(next));
      return { savedCategoryNames: next };
    });
  },
  removeSavedCategory: (prefix, name) => {
    set((state) => {
      const next = {
        ...state.savedCategoryNames,
        [prefix]: (state.savedCategoryNames[prefix] ?? []).filter((n) => n !== name),
      };
      writeLocal('frirss_savedCategoryNames', JSON.stringify(next));
      return { savedCategoryNames: next };
    });
  },
  followSavedCategory: (oldId, newId) => {
    set((state) => {
      const from = savedCategoryOf(oldId);
      const to = newId ? savedCategoryOf(newId) : null;
      const next = { ...state.savedCategoryNames };
      const known = from && next[from.prefix]?.includes(from.name);
      if (!known) return {};
      const same = to?.prefix === from.prefix;
      next[from.prefix] = next[from.prefix].filter((n) => !(same && n === to.name) || n === from.name)
        .flatMap((n) => (n !== from.name ? [n] : same ? [to.name] : []));
      if (to && !same && !next[to.prefix]?.includes(to.name)) next[to.prefix] = [...(next[to.prefix] ?? []), to.name];
      writeLocal('frirss_savedCategoryNames', JSON.stringify(next));
      return { savedCategoryNames: next };
    });
  },

  savedCollapsed: loadJson('frirss_savedCollapsed', {} as Record<string, boolean>),
  setSavedCollapsed: (prefix, v) => {
    set((state) => {
      const next = { ...state.savedCollapsed, [prefix]: v };
      writeLocal('frirss_savedCollapsed', JSON.stringify(next));
      return { savedCollapsed: next };
    });
  },
  toggleSavedCollapsed: (prefix) => {
    set((state) => {
      const next = { ...state.savedCollapsed, [prefix]: !state.savedCollapsed[prefix] };
      writeLocal('frirss_savedCollapsed', JSON.stringify(next));
      return { savedCollapsed: next };
    });
  },
  // Per-label-group collapse: { [groupName]: true }
  collapsedLabelGroups: loadJson('frirss_collapsedLabelGroups', {} as Record<string, boolean>),
  toggleLabelGroup: (name) => {
    set((state) => {
      // `=== true` : un groupe « constructor » trouve sinon une fonction héritée.
      const next = { ...state.collapsedLabelGroups, [name]: state.collapsedLabelGroups[name] !== true };
      writeLocal('frirss_collapsedLabelGroups', JSON.stringify(next));
      return { collapsedLabelGroups: next };
    });
  },
  // Per-feed-category collapse: { [catId]: true }
  collapsedCategories: loadJson('frirss_collapsedCategories', {} as Record<string, boolean>),
  toggleCategoryCollapsed: (catId) => {
    set((state) => {
      const next = { ...state.collapsedCategories, [catId]: !state.collapsedCategories[catId] };
      writeLocal('frirss_collapsedCategories', JSON.stringify(next));
      return { collapsedCategories: next };
    });
  },

  // Per-feed "unread only" preference: { ['<serveur>|<flux>']: true }
  unreadOnlyByFeed: loadJson('frirss_unreadOnlyByFeed', {} as Record<string, boolean>),
  setFeedUnreadOnly: (feedKey, on) => {
    const key = unreadChoiceKey(feedKey, useAuthStore.getState().activeServerId);
    set((state) => {
      const next = { ...state.unreadOnlyByFeed, [key]: on };
      writeLocal('frirss_unreadOnlyByFeed', JSON.stringify(next));
      return { unreadOnlyByFeed: next };
    });
  },
  unreadOnlyScope: normalizeUnreadScope(loadJson('frirss_unreadOnlyScope', 'feed')),
  unreadOnlyAll: loadJson<boolean>('frirss_unreadOnlyAll', false) === true,
  setUnreadOnlyAll: (on) => {
    writeLocal('frirss_unreadOnlyAll', JSON.stringify(on));
    set({ unreadOnlyAll: on });
  },
  // Un seul `set` pour les trois champs : la synchronisation (prefsSync) voit
  // la nouvelle portée et la table vidée dans le même changement.
  setUnreadOnlyScope: (scope, currentKey) => {
    set((state) => {
      const next = switchUnreadScope(
        { scope: state.unreadOnlyScope, all: state.unreadOnlyAll, byFeed: state.unreadOnlyByFeed },
        scope,
        currentKey,
        useAuthStore.getState().activeServerId,
      );
      if (next.scope === state.unreadOnlyScope) return {};
      writeLocal('frirss_unreadOnlyScope', JSON.stringify(next.scope));
      writeLocal('frirss_unreadOnlyAll', JSON.stringify(next.all));
      writeLocal('frirss_unreadOnlyByFeed', JSON.stringify(next.byFeed));
      return { unreadOnlyScope: next.scope, unreadOnlyAll: next.all, unreadOnlyByFeed: next.byFeed };
    });
  },
  // Auto-refresh the offline cache on app open (local, throttled in App).
  autoOffline: loadJson('frirss_autoOffline', false),
  setAutoOffline: (v) => {
    writeLocal('frirss_autoOffline', JSON.stringify(v));
    set({ autoOffline: v });
  },
  offlineDays: normalizeOfflineDays(loadJson('frirss_offlineDays', 30)),
  setOfflineDays: (days) => {
    writeLocal('frirss_offlineDays', JSON.stringify(days));
    set({ offlineDays: days });
  },
  offlineExcluded: normalizeOfflineExcluded(loadJson('frirss_offlineExcluded', {})),
  setOfflineCategory: (serverId, categoryId, on) => {
    const server = String(serverId ?? '');
    const all = get().offlineExcluded;
    const others = (all[server] ?? []).filter((id) => id !== categoryId);
    const next = normalizeOfflineExcluded({ ...all, [server]: on ? others : [...others, categoryId] });
    writeLocal('frirss_offlineExcluded', JSON.stringify(next));
    set({ offlineExcluded: next });
  },
  moveOfflineCategory: (serverId, oldId, newId) => {
    if (!get().offlineExcluded[String(serverId ?? '')]?.includes(oldId)) return;
    get().setOfflineCategory(serverId, oldId, true);
    get().setOfflineCategory(serverId, newId, false);
  },

  // Normalised on load: localStorage outlives the code, and an older version
  // stored presets ('custom') that no longer exist.
  offlineImagePreset: normalizeImagePreset(loadJson('frirss_offlineImagePreset', 'standard')),
  setOfflineImagePreset: (p) => {
    noteImagePresetLeft(get().offlineImagePreset, p);
    writeLocal('frirss_offlineImagePreset', JSON.stringify(p));
    set({ offlineImagePreset: p });
  },
  restoreOfflineImages: () => {
    const last = normalizeImagePreset(loadJson('frirss_offlineImageLast', 'standard'));
    get().setOfflineImagePreset(last === 'none' ? 'standard' : last);
  },
  offlineImageSizes: loadJson('frirss_offlineImageSizes', {} as OfflineImageSizes),
  setOfflineImageSize: (preset, mb) => {
    set((state) => {
      const next = { ...state.offlineImageSizes };
      // A cleared/zero field means "follow the suggestion" — drop the entry.
      if (mb > 0) next[preset] = clampEditMb(mb);
      else delete next[preset];
      writeLocal('frirss_offlineImageSizes', JSON.stringify(next));
      return { offlineImageSizes: next };
    });
  },
  resetOfflineImageSizes: () => {
    writeLocal('frirss_offlineImageSizes', JSON.stringify({}));
    set({ offlineImageSizes: {} });
  },

  // Show date separators in article list (Aujourd'hui, Hier, …)
  showDateSeparators: loadJson('frirss_showDateSeparators', true),
  toggleDateSeparators: () => {
    set((state) => {
      const next = !state.showDateSeparators;
      writeLocal('frirss_showDateSeparators', JSON.stringify(next));
      return { showDateSeparators: next };
    });
  },

  // Grid-only date grouping — off by default (continuous gallery).
  gridDateSeparators: loadJson('frirss_gridDateSeparators', false),
  toggleGridDateSeparators: () => {
    set((state) => {
      const next = !state.gridDateSeparators;
      writeLocal('frirss_gridDateSeparators', JSON.stringify(next));
      return { gridDateSeparators: next };
    });
  },

  // Show source name in article list
  showSourceInFeed: loadJson('frirss_showSourceInFeed', true),     // inside a specific feed
  showSourceInAll: loadJson('frirss_showSourceInAll', true),       // in "Tous les flux"
  toggleShowSourceInFeed: () => {
    set((state) => {
      const next = !state.showSourceInFeed;
      writeLocal('frirss_showSourceInFeed', JSON.stringify(next));
      return { showSourceInFeed: next };
    });
  },
  toggleShowSourceInAll: () => {
    set((state) => {
      const next = !state.showSourceInAll;
      writeLocal('frirss_showSourceInAll', JSON.stringify(next));
      return { showSourceInAll: next };
    });
  },

  // Layout: 2 panels or 3 panels
  panelLayout: localStorage.getItem('frirss_panelLayout') || '3',
  setPanelLayout: (layout) => {
    writeLocal('frirss_panelLayout', layout);
    set({ panelLayout: layout });
  },

  // Per-feed settings: { [feedId]: { autoExtract: true } }
  feedSettings: loadJson('frirss_feedSettings', {} as Record<string, FeedSetting>),
  setFeedAutoExtract: (feedId, value) => {
    set((state) => ({ feedSettings: withFeedOverride(state.feedSettings, feedId, 'autoExtract', value) }));
  },
  autoExtractDefault: loadJson<boolean>('frirss_autoExtractDefault', false) === true,
  startupView: normalizeStartupView(loadJson('frirss_startupView', 'last')),
  setStartupView: (v) => {
    writeLocal('frirss_startupView', JSON.stringify(v));
    set({ startupView: v });
  },
  setAutoExtractDefault: (on) => {
    writeLocal('frirss_autoExtractDefault', JSON.stringify(on));
    set({ autoExtractDefault: on });
  },
  setFeedOpenSite: (feedId, on) => {
    set((state) => ({ feedSettings: withServerOverride(state.feedSettings, feedId, 'openSite', on || '') }));
  },
  setFeedLayout: (feedId, layout) => {
    set((state) => ({ feedSettings: withServerOverride(state.feedSettings, feedId, 'layout', layout) }));
  },
  articleOrder: normalizeArticleOrder(loadJson('frirss_articleOrder', 'newest')),
  setArticleOrder: (order) => {
    writeLocal('frirss_articleOrder', JSON.stringify(order));
    set({ articleOrder: order });
  },
  articleSort: normalizeArticleSort(loadJson('frirss_articleSort', 'received')),
  setArticleSort: (sort) => {
    writeLocal('frirss_articleSort', JSON.stringify(sort));
    set({ articleSort: sort });
  },
  randomCount: normalizeRandomCount(loadJson('frirss_randomCount', RANDOM_DEFAULT_COUNT)),
  setRandomCount: (count) => {
    const randomCount = normalizeRandomCount(count);
    writeLocal('frirss_randomCount', JSON.stringify(randomCount));
    set({ randomCount });
  },
  randomWindowAmount: normalizeRandomAmount(loadJson('frirss_randomWindowAmount', 0)),
  randomWindowUnit: normalizeRandomUnit(loadJson('frirss_randomWindowUnit', 'hours')),
  setRandomWindow: (amount, unit) => {
    const randomWindowAmount = normalizeRandomAmount(amount);
    const randomWindowUnit = normalizeRandomUnit(unit);
    writeLocal('frirss_randomWindowAmount', JSON.stringify(randomWindowAmount));
    writeLocal('frirss_randomWindowUnit', JSON.stringify(randomWindowUnit));
    set({ randomWindowAmount, randomWindowUnit });
  },
  setFeedArticleOrder: (feedId, order) => {
    set((state) => ({ feedSettings: withServerOverride(state.feedSettings, feedId, 'order', order) }));
  },
  randomViews: normalizeRandomViews(loadJson('frirss_randomViews', {})),
  setViewRandom: (serverId, viewId, on) => {
    const key = randomViewKey(serverId, viewId);
    const { [key]: _dropped, ...others } = get().randomViews;
    const randomViews: Record<string, true> = on ? { ...others, [key]: true } : others;
    writeLocal('frirss_randomViews', JSON.stringify(randomViews));
    set({ randomViews });
  },
  moveViewRandom: (serverId, oldId, newId) => {
    if (!get().randomViews[randomViewKey(serverId, oldId)]) return;
    get().setViewRandom(serverId, oldId, false);
    get().setViewRandom(serverId, newId, true);
  },

  // App branding — custom title & logo
  appTitle: localStorage.getItem('frirss_appTitle') || 'FriRSS',
  appLogo: localStorage.getItem('frirss_appLogo') || null,
  // 'large' = the logo replaces the title (historical behaviour);
  // 'small' = a compact logo sits next to the title + server name.
  logoMode: (localStorage.getItem('frirss_logoMode') === 'small' ? 'small' : 'large'),
  layoutMode: ((): 'auto' | 'desktop' | 'mobile' => {
    const v = localStorage.getItem('frirss_layoutMode');
    return v === 'desktop' || v === 'mobile' ? v : 'auto';
  })(),
  setAppTitle: (title) => {
    const val = title.trim() || 'FriRSS';
    writeLocal('frirss_appTitle', val);
    set({ appTitle: val });
  },
  setAppLogo: (dataUrl) => {
    if (dataUrl) {
      writeLocal('frirss_appLogo', dataUrl);
    } else {
      localStorage.removeItem('frirss_appLogo');
    }
    set({ appLogo: dataUrl || null });
  },
  setLogoMode: (mode) => {
    writeLocal('frirss_logoMode', mode);
    set({ logoMode: mode });
  },
  setLayoutMode: (mode) => {
    writeLocal('frirss_layoutMode', mode);
    set({ layoutMode: mode });
  },

  // Keyboard shortcuts (configurable)
  shortcuts: withDefaultShortcuts(loadJson<Shortcuts | null>('frirss_shortcuts', null)),
  setShortcut: (action, key) => {
    set((state) => {
      const next = { ...state.shortcuts, [action]: key };
      writeLocal('frirss_shortcuts', JSON.stringify(next));
      return { shortcuts: next };
    });
  },
  resetShortcuts: () => {
    writeLocal('frirss_shortcuts', JSON.stringify(defaultShortcuts));
    set({ shortcuts: { ...defaultShortcuts } });
  },

  // Les toasts ne sont ni persistés ni synchronisés : un message transitoire
  // n'est pas une préférence, et le rejouer sur un autre appareil n'aurait
  // aucun sens.
  shortcutHelpOpen: false,
  setShortcutHelpOpen: (open) => set({ shortcutHelpOpen: open }),

  commandPaletteOpen: false,
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),

  toasts: [],
  pushToast: (message, opts) => {
    const id = ++toastSeq;
    set((state) => {
      const toasts = [...state.toasts, { id, message, ...opts }];
      while (toasts.length > MAX_TOASTS) {
        const oldest = toasts.findIndex((t) => !t.keep && t.id !== id);
        if (oldest < 0) break;
        toasts.splice(oldest, 1);
      }
      return { toasts };
    });
    return id;
  },
  updateToast: (id, patch) => set((state) => ({
    // `progress: undefined` DOIT effacer la clé : c'est ce qui rend le bandeau
    // à son minuteur d'effacement une fois le travail fini.
    toasts: state.toasts.map((t) => (t.id === id ? { ...t, ...patch } : t)),
  })),
  dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),

  refreshHintDismissed: loadJson('frirss_refreshHintDismissed', false),
  dismissRefreshHint: () => {
    writeLocal('frirss_refreshHintDismissed', JSON.stringify(true));
    set({ refreshHintDismissed: true });
  },

  // ── Server-side sync ───────────────────────────────────────────
  // Apply preferences hydrated from the backend (per-user, not browser-bound).
  // Mirrors each value to localStorage in the format the store expects:
  // raw strings for viewMode/appTitle/appLogo, JSON for the rest.
  // Geometric prefs (panelLayout, sidebarVisible) are intentionally NOT synced.
  applyServerPrefs: (prefs, opts) => {
    if (!prefs || typeof prefs !== 'object') return;
    const has = (k: string) => Object.prototype.hasOwnProperty.call(prefs, k);
    const next: Record<string, unknown> = {};
    // Les défauts forcés ci-dessous lisent l'ABSENCE d'une clé comme « compte
    // d'avant ce réglage ». Ça ne vaut que pour la lecture complète du
    // démarrage : la relecture au premier plan ne porte que ce qu'elle applique.
    const legacyRules = !opts?.onlyPresent && Object.keys(prefs).length > 0;

    // La confirmation avant « tout marquer comme lu » est passée à ACTIVE par
    // défaut (issue #17). Elle ne doit rien changer à qui utilisait déjà
    // FriRSS : un compte qui porte des préférences enregistrées mais pas
    // celle-ci vient d'avant le changement, donc il garde l'ancien
    // comportement. Un compte sans aucune préférence est neuf, et reçoit le
    // nouveau défaut.
    //
    // Le tri se fait ICI parce que `prefsSync` envoyait autrefois TOUT le jeu
    // de clés dès la première modification : côté serveur, « jamais touché » et
    // « explicitement à faux » sont indiscernables pour les comptes existants,
    // et seule l'absence complète de la clé distingue encore les deux. (Il
    // n'envoie plus que les clés modifiées : une clé jamais touchée reste
    // absente, et ce tri continue de la régler à chaque démarrage.)
    if (!has('confirmMarkAllRead') && legacyRules) {
      writeLocal('frirss_confirmMarkAllRead', 'false');
      next.confirmMarkAllRead = false;
    }

    // Même tri pour le résumé automatique, mais vers « éteint » dans tous les
    // cas : la valeur locale peut venir d'un AUTRE compte sur ce navigateur, et
    // celui-ci n'a jamais vu l'avertissement de coût qui conditionne son
    // activation. Un compte qui l'a allumé porte la clé, et la garde.
    if (!has('aiAutoSummary') && legacyRules) {
      writeLocal('frirss_aiAutoSummary', 'false');
      next.aiAutoSummary = false;
    }
    // Même règle pour la traduction automatique du résumé : un appel de plus.
    if (!has('aiAutoSummaryTranslate') && legacyRules) {
      writeLocal('frirss_aiAutoSummaryTranslate', 'false');
      next.aiAutoSummaryTranslate = false;
    }
    // Le panneau « Résumé IA » : visible, comme il l'a toujours été, pour un
    // compte dont les préférences sont plus anciennes que ce réglage — la valeur
    // locale peut venir d'un autre compte de ce navigateur. Sans coût, donc
    // « allumé » (le contraire du résumé automatique ci-dessus).
    if (!has('aiPanelAlways') && legacyRules) {
      writeLocal('frirss_aiPanelAlways', 'true');
      next.aiPanelAlways = true;
    }
    // Et les deux avertissements de coût : ils se confirment par compte.
    for (const k of ['aiAutoTranslateConfirmed', 'aiAutoSummaryConfirmed'] as const) {
      if (!has(k) && legacyRules) {
        writeLocal(`frirss_${k}`, 'false');
        next[k] = false;
      }
    }
    // Même règle pour les automatismes et les choix de fournisseur, globaux,
    // par catégorie et par flux : au défaut pour un compte qui ne les a jamais
    // réglés (la langue cible et le repli, sans coût propre, ne sont pas triés). Les réglages de
    // flux arrivent d'un bloc : si le serveur les porte, sa valeur l'emporte
    // entièrement (boucle plus bas) ; sinon seuls leurs réglages IA tombent.
    // Un compte NEUF (préférences vides) pousse l'état local au serveur : ce
    // qui le protège, c'est la remise à zéro de la déconnexion
    // (`forgetAiAccountChoices`, appelée par aiStore) et celle de `prefsSync`
    // après un autre compte (`resetSyncedUiPrefs`), pas ce tri.
    if (legacyRules) {
      for (const k of ['aiCategoryAutoTranslate', 'aiCategoryAutoSummary', 'aiCategoryProviders', 'aiCategoryPanel', 'aiCategoryAutoSummaryTranslate'] as const) {
        if (!has(k)) {
          writeLocal(`frirss_${k}`, JSON.stringify({}));
          next[k] = {};
        }
      }
      for (const k of ['aiPreferredProvider', 'aiTranslationProvider'] as const) {
        if (!has(k)) {
          writeLocal(`frirss_${k}`, JSON.stringify(null));
          next[k] = null;
        }
      }
      if (!has('feedSettings')) {
        const feedSettings = withoutAiFeedOverrides(get().feedSettings);
        writeLocal('frirss_feedSettings', JSON.stringify(feedSettings));
        next.feedSettings = feedSettings;
      }
    }

    // Raw-string keys
    if (has('viewMode') && typeof prefs.viewMode === 'string') {
      writeLocal('frirss_viewMode', prefs.viewMode);
      next.viewMode = prefs.viewMode;
    }
    if (has('appTitle') && typeof prefs.appTitle === 'string') {
      const val = prefs.appTitle.trim() || 'FriRSS';
      writeLocal('frirss_appTitle', val);
      next.appTitle = val;
    }
    if (has('appLogo')) {
      if (prefs.appLogo) {
        writeLocal('frirss_appLogo', String(prefs.appLogo));
        next.appLogo = prefs.appLogo;
      } else {
        localStorage.removeItem('frirss_appLogo');
        next.appLogo = null;
      }
    }
    if (has('logoMode') && (prefs.logoMode === 'small' || prefs.logoMode === 'large')) {
      writeLocal('frirss_logoMode', prefs.logoMode);
      next.logoMode = prefs.logoMode;
    }

    // JSON keys — state field name matches the localStorage suffix
    const jsonKeys = [
      'showFavicons', 'topbarVisible', 'topbarChosen', 'categoryOrder', 'feedOrder',
      'labelOrder', 'labelSortAlpha', 'labelsAfterFeeds', 'showLabelCounts', 'showLabelUnread', 'showSpecialTotals', 'showSpecialUnread', 'showDateSeparators', 'gridDateSeparators',
      'showSourceInFeed', 'showSourceInAll', 'feedSettings', 'shortcuts',
      'labelsCollapsed', 'savedCollapsed', 'savedCategoryNames', 'readingSpots', 'savedSearches', 'mutedWords', 'mutedWhere', 'mutedUpTo', 'collapsedLabelGroups', 'collapsedCategories', 'unreadOnlyByFeed', 'unreadOnlyScope', 'unreadOnlyAll', 'hideReadFeeds',
      'confirmMarkAllRead', 'markReadOnScroll', 'showNewArticlesPill', 'showListFavicons', 'offlineImagePreset', 'inlineVideos', 'prefsNavAutoCollapse', 'markAllJumpNext', 'refreshHintDismissed',
      'rowActions', 'swipeActions', 'toolbarVisibility', 'articleOrder', 'articleSort', 'autoExtractDefault', 'startupView', 'aiPanelCollapsed', 'aiSummaryRatio',
      'gridCardWidth', 'gridImageRatio', 'gridCardFill',
      'randomCount', 'randomWindowAmount', 'randomWindowUnit', 'randomViews',
      'aiPreferredProvider', 'aiFallback', 'aiAutoSummary', 'aiCategoryProviders',
      'aiTranslationLanguage', 'aiTranslationProvider', 'aiCategoryAutoTranslate', 'aiCategoryAutoSummary',
      'aiAutoTranslateConfirmed', 'aiAutoSummaryConfirmed', 'aiPanelAlways', 'aiCategoryPanel',
      'aiAutoSummaryTranslate', 'aiCategoryAutoSummaryTranslate',
    ];
    for (const k of jsonKeys) {
      // `aiPreferredProvider: null` is a real value ("no preference"), not an absence:
      // a device that clears it must clear it everywhere.
      if (has(k) && prefs[k] !== undefined && (prefs[k] !== null || k === 'aiPreferredProvider' || k === 'aiTranslationProvider')) {
        // A preset synced from a device still on an older version can name a
        // preset we dropped — normalise it here too, not just on load.
        const value = k === 'offlineImagePreset' ? normalizeImagePreset(prefs[k])
          : k === 'rowActions' ? normalizeRowActions(prefs[k])
          : k === 'swipeActions' ? normalizeSwipeActions(prefs[k])
          : k === 'toolbarVisibility' ? normalizeToolbarVisibility(prefs[k])
          : k === 'unreadOnlyScope' ? normalizeUnreadScope(prefs[k])
          : k === 'articleOrder' ? normalizeArticleOrder(prefs[k])
          : k === 'articleSort' ? normalizeArticleSort(prefs[k])
          : k === 'randomCount' ? normalizeRandomCount(prefs[k])
          : k === 'randomWindowAmount' ? normalizeRandomAmount(prefs[k])
          : k === 'randomWindowUnit' ? normalizeRandomUnit(prefs[k])
          : k === 'randomViews' ? normalizeRandomViews(prefs[k])
          : k === 'startupView' ? normalizeStartupView(prefs[k])
          : k === 'mutedWhere' ? normalizeMutedWhere(prefs[k])
          // A non-boolean (older or foreign client) leaves the current value alone.
          : k === 'autoExtractDefault' ? (typeof prefs[k] === 'boolean' ? prefs[k] : get().autoExtractDefault)
          : k === 'unreadOnlyAll' || k === 'topbarChosen' ? prefs[k] === true
          : k === 'showNewArticlesPill' ? prefs[k] !== false
          : k === 'aiPanelCollapsed' ? prefs[k] === true
          : k === 'aiSummaryRatio' ? normalizeAiSummaryRatio(prefs[k])
          : k === 'gridCardWidth' ? normalizeGridCardWidth(prefs[k])
          : k === 'gridImageRatio' ? normalizeGridImageRatio(prefs[k])
          : k === 'gridCardFill' ? normalizeGridCardFill(prefs[k])
          : k === 'aiPreferredProvider' ? normalizeAiProviderId(prefs[k])
          : k === 'aiCategoryProviders' ? normalizeAiCategoryProviders(prefs[k])
          : k === 'aiTranslationLanguage' ? normalizeAiTranslationLanguage(prefs[k])
          : k === 'aiTranslationProvider' ? normalizeAiProviderId(prefs[k])
          : k === 'aiCategoryAutoTranslate' || k === 'aiCategoryAutoSummary' || k === 'aiCategoryPanel' || k === 'aiCategoryAutoSummaryTranslate'
            ? normalizeAiCategoryBooleans(prefs[k])
          : k === 'aiPanelAlways' ? (typeof prefs[k] === 'boolean' ? prefs[k] : get().aiPanelAlways)
          : k === 'showSpecialTotals' ? (typeof prefs[k] === 'boolean' ? prefs[k] : get().showSpecialTotals)
          : k === 'showSpecialUnread' ? (typeof prefs[k] === 'boolean' ? prefs[k] : get().showSpecialUnread)
          : k === 'labelsAfterFeeds' ? (typeof prefs[k] === 'boolean' ? prefs[k] : get().labelsAfterFeeds)
          : k === 'showLabelUnread' ? (typeof prefs[k] === 'boolean' ? prefs[k] : get().showLabelUnread)
          // Like autoExtractDefault: a non-boolean leaves the current value alone.
          : k === 'shortcuts' ? withDefaultShortcuts(prefs[k])
          : k === 'aiFallback' ? (typeof prefs[k] === 'boolean' ? prefs[k] : get().aiFallback)
          : k === 'aiAutoSummary' ? (typeof prefs[k] === 'boolean' ? prefs[k] : get().aiAutoSummary)
          : k === 'aiAutoSummaryTranslate' ? (typeof prefs[k] === 'boolean' ? prefs[k] : get().aiAutoSummaryTranslate)
          : k === 'aiAutoTranslateConfirmed' ? (typeof prefs[k] === 'boolean' ? prefs[k] : get().aiAutoTranslateConfirmed)
          : k === 'aiAutoSummaryConfirmed' ? (typeof prefs[k] === 'boolean' ? prefs[k] : get().aiAutoSummaryConfirmed)
          : prefs[k];
        if (k === 'offlineImagePreset') noteImagePresetLeft(get().offlineImagePreset, value as OfflineImagePreset);
        writeLocal(`frirss_${k}`, JSON.stringify(value));
        next[k] = value;
      }
    }

    if (Object.keys(next).length) set(next as Partial<UiState>);
  },
});

/** Les repères des serveurs qui ne sont pas ouverts s'oublient : l'examen y repartira de maintenant. */
const markHereOnly = (marks: Record<string, string>): Record<string, string> => {
  const here = String(useAuthStore.getState().activeServerId);
  return Object.fromEntries(Object.entries(marks).filter(([id]) => id === here));
};

export const useUiStore = create<UiState>()(createUiState);

/**
 * Vrai si la vue de clé `key` (id du flux ou de l'étiquette, '' pour l'accueil)
 * s'ouvre filtrée sur les non-lus. SEULE lecture autorisée de la portée du
 * filtre — voir src/lib/unreadScope.ts.
 */
export function isUnreadOnly(key: string): boolean {
  const s = useUiStore.getState();
  return unreadOnlyFor(key, { scope: s.unreadOnlyScope, all: s.unreadOnlyAll, byFeed: s.unreadOnlyByFeed }, useAuthStore.getState().activeServerId);
}

// Keys synced to the server (logical prefs — NOT geometric: panel widths,
// 2/3-column layout and sidebar visibility stay local to each device).
export const UI_SYNC_KEYS = [
  'viewMode', 'showFavicons', 'topbarVisible', 'topbarChosen',
  'categoryOrder', 'feedOrder', 'labelOrder', 'labelSortAlpha', 'labelsAfterFeeds', 'showLabelCounts', 'showLabelUnread', 'showSpecialTotals', 'showSpecialUnread',
  'showDateSeparators', 'gridDateSeparators', 'showSourceInFeed', 'showSourceInAll',
  'feedSettings', 'appTitle', 'appLogo', 'logoMode', 'shortcuts',
  'labelsCollapsed', 'savedCollapsed', 'savedCategoryNames', 'readingSpots', 'savedSearches', 'mutedWords', 'mutedWhere', 'mutedUpTo', 'collapsedLabelGroups', 'collapsedCategories', 'unreadOnlyByFeed', 'unreadOnlyScope', 'unreadOnlyAll', 'hideReadFeeds',
  'confirmMarkAllRead', 'markReadOnScroll', 'showNewArticlesPill', 'showListFavicons',
  'offlineImagePreset', 'inlineVideos', 'prefsNavAutoCollapse', 'markAllJumpNext', 'refreshHintDismissed', 'rowActions', 'swipeActions', 'toolbarVisibility', 'articleOrder', 'articleSort', 'autoExtractDefault', 'startupView',
  'aiPanelCollapsed', 'aiSummaryRatio', 'gridCardWidth', 'gridImageRatio', 'gridCardFill',
  'randomCount', 'randomWindowAmount', 'randomWindowUnit', 'randomViews',
  'aiPreferredProvider', 'aiFallback', 'aiAutoSummary', 'aiCategoryProviders',
  'aiTranslationLanguage', 'aiTranslationProvider', 'aiCategoryAutoTranslate', 'aiCategoryAutoSummary',
  'aiAutoTranslateConfirmed', 'aiAutoSummaryConfirmed', 'aiPanelAlways', 'aiCategoryPanel',
  'aiAutoSummaryTranslate', 'aiCategoryAutoSummaryTranslate',
];

/**
 * Remet les réglages synchronisés à leur valeur d'usine, et eux seuls : ils
 * quittent le stockage, puis sont relus comme au premier lancement (un seul
 * endroit pour les défauts). Ceux de l'appareil restent. Pour un autre compte
 * sur ce navigateur (`prefsSync.ts`).
 */
export function resetSyncedUiPrefs(): void {
  for (const k of [...UI_SYNC_KEYS, 'offlineImageLast']) localStorage.removeItem(`frirss_${k}`);
  const fresh = createUiState(useUiStore.setState, useUiStore.getState, useUiStore) as unknown as Record<string, unknown>;
  useUiStore.setState(Object.fromEntries(UI_SYNC_KEYS.map((k) => [k, fresh[k]])) as Partial<UiState>);
}

// Keys into preferences.shortcuts.* in the locale files
export const shortcutActions = [
  'nextArticle', 'prevArticle', 'openArticle',
  'markRead', 'markUnread', 'markAllRead', 'toggleStar',
  'openOriginal', 'toggleSidebar', 'search', 'readLater', 'summarize', 'translate',
  'nextUnreadFeed', 'instapaper',
];

// For the shortcut footer — only show contextual shortcuts
export const shortcutGroups: Record<string, string[]> = {
  list: ['prevArticle', 'nextArticle', 'openArticle', 'markRead', 'markUnread', 'toggleStar', 'readLater', 'search'],
  reading: ['prevArticle', 'nextArticle', 'markRead', 'markUnread', 'toggleStar', 'readLater', 'openOriginal', 'summarize', 'translate', 'instapaper'],
};

// Raccourcis qui lancent un appel IA : masqués dans l'aide-mémoire et la barre
// du bas tant que l'IA est inutilisable (leur garde clavier commune vit dans
// `useKeyboardNav.ts`).
export const AI_SHORTCUTS = ['summarize', 'translate'];

// Raccourci d'Instapaper : masqué de même tant que le compte n'a pas branché
// son jeton (garde clavier dans `useKeyboardNav.ts`).
export const INSTAPAPER_SHORTCUT = 'instapaper';
