import { useAuthStore } from '../stores/authStore';
import { useFeedStore } from '../stores/feedStore';
import { useUiStore } from '../stores/uiStore';
import type { ArticleOrder, ArticleSort } from './effectiveOrder';
import { feedOverride } from './feedOverride';

/**
 * Choisir l'ordre ou le tri des articles, et montrer aussitôt la liste qui va
 * avec : ils font partie de la demande à FreshRSS, pas d'un tri sur place.
 * Un seul chemin pour les Préférences, la liste et la palette.
 */

/** Un tirage ne dépend pas de l'ordre. */
function reloadForOrder(): void {
  const feed = useFeedStore.getState();
  if (!feed.randomView) void feed.loadArticles();
}

/** L'ordre général (Préférences → Lecture). */
export function chooseOrder(order: ArticleOrder): void {
  const ui = useUiStore.getState();
  if (order === ui.articleOrder) return;
  ui.setArticleOrder(order);
  reloadForOrder();
}

/**
 * L'ordre depuis la liste. Un flux qui a le sien passe devant l'ordre général :
 * c'est le sien qui change, sinon le choix resterait sans effet à l'écran.
 */
export function chooseListOrder(order: ArticleOrder): void {
  const ui = useUiStore.getState();
  const feedId = useFeedStore.getState().selectedFeed?.id;
  const own = feedId && feedOverride(ui.feedSettings, useAuthStore.getState().activeServerId, feedId).order;
  if (!feedId || !own) { chooseOrder(order); return; }
  if (order === own) return;
  ui.setFeedArticleOrder(feedId, order);
  reloadForOrder();
}

/** Le tri, toujours général. `reloadForSort` laisse lui-même un tirage en place. */
export function chooseSort(sort: ArticleSort): void {
  const ui = useUiStore.getState();
  if (sort === ui.articleSort) return;
  ui.setArticleSort(sort);
  useFeedStore.getState().reloadForSort();
}
