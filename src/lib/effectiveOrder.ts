import type { FeedSetting } from '../stores/uiStore';
import { feedOverride } from './feedOverride';

/** Order in which a view lists its articles. FreshRSS serves `newest` unless asked otherwise. */
export type ArticleOrder = 'newest' | 'oldest';

/** Coerce a stored or synced value to a known order; anything else is the default. */
export function normalizeArticleOrder(v: unknown): ArticleOrder {
  return v === 'oldest' ? 'oldest' : 'newest';
}

/**
 * Critère du tri global. FreshRSS range toujours par réception ; `published`
 * trie les plus récents d'abord sur la date de publication.
 */
export type ArticleSort = 'received' | 'published';

/** Ramène une valeur stockée ou synchronisée à un critère connu ; tout le reste est la réception. */
export function normalizeArticleSort(v: unknown): ArticleSort {
  return v === 'published' ? 'published' : 'received';
}

/**
 * L'ordre d'une liste : le sens, plus la date de publication. Celle-ci n'existe
 * que pour les plus récents d'abord ; lire les plus anciens d'abord suit
 * toujours l'ordre de réception.
 */
export type ListOrder = ArticleOrder | 'published';

/** `published` seulement quand le sens est `newest` et le critère `published`. */
export function effectiveListOrder(order: ArticleOrder, sort: ArticleSort): ListOrder {
  return order === 'newest' && sort === 'published' ? 'published' : order;
}

/** A position on screen, as the row menu names it. */
export type ScreenDirection = 'above' | 'below';

/**
 * Article order in effect for the current view: a per-feed override wins over
 * the global (synced) order. An absent override means "follow the global".
 * Sibling of `effectiveLayout()`; the only place that reads `FeedSetting.order`.
 */
export function effectiveOrder(
  globalOrder: ArticleOrder,
  feedSettings: Record<string, FeedSetting>,
  feedId: string | undefined,
  serverId?: string | number | null,
): ArticleOrder {
  if (!feedId) return globalOrder;
  return feedOverride(feedSettings, serverId, feedId).order || globalOrder;
}

/**
 * Translate a position on screen into an entry direction for the range
 * mark-read action, whose `'above'` means "entries newer than this one".
 * That holds only while the newest sits on top: with the oldest first, the
 * rows above are the OLDER entries, so the direction flips.
 */
export function entryDirection(screen: ScreenDirection, order: ArticleOrder): ScreenDirection {
  if (order === 'newest') return screen;
  return screen === 'above' ? 'below' : 'above';
}
