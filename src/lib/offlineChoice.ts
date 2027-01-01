import type { Article, Subscription } from '../types';
import { UNCATEGORIZED } from './sidebarOrder';

/**
 * Ce que la préparation hors ligne télécharge : quelles catégories, et sur
 * combien de jours. Propre à chaque appareil, comme la mise à jour à l'ouverture.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

/** 90 jours au plus : un flux ne dépasse de toute façon pas `PREPARED_MAX` articles. */
export const OFFLINE_DAYS = [7, 14, 30, 90] as const;
export type OfflineDays = (typeof OFFLINE_DAYS)[number];
const DEFAULT_DAYS: OfflineDays = 30;

export const normalizeOfflineDays = (v: unknown): OfflineDays =>
  OFFLINE_DAYS.find((d) => d === v) ?? DEFAULT_DAYS;

/**
 * Les catégories ÉCARTÉES, par serveur : deux serveurs donnent le même
 * identifiant à deux catégories différentes, et une catégorie créée plus tard
 * n'y est pas, donc se télécharge. Supprimée ailleurs, elle y reste sans effet.
 */
export type OfflineExcluded = Record<string, string[]>;

export function normalizeOfflineExcluded(v: unknown): OfflineExcluded {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v)
    .map(([server, ids]) => [server, Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []] as const)
    .filter(([, ids]) => ids.length));
}

/** Ce flux se télécharge-t-il ? La catégorie est celle de la barre latérale. */
export const isFeedKept = (feed: Subscription, excluded: readonly string[]): boolean =>
  !excluded.includes(feed.categories?.[0]?.id || UNCATEGORIZED);

/** Articles complets et listes : jamais moins de 30 jours, ils servent aussi à la lecture ordinaire. */
export const retentionDays = (days: OfflineDays): number => Math.max(DEFAULT_DAYS, days);

/**
 * Cet article, préparé lors d'un passage précédent (`preparedAt`), est-il rendu
 * par la durée choisie ? Sous 30 jours, dès qu'il en sort. À partir de 30,
 * seulement si cette durée ne l'aurait jamais pris (elle a été réduite) : celui
 * qui vieillit garde son article complet le temps habituel.
 */
export function droppedByChoice(a: Pick<Article, 'published'>, days: OfflineDays, now: number, preparedAt: number): boolean {
  const limit = days * DAY_MS;
  return a.published < now - limit && (days < DEFAULT_DAYS || a.published < preparedAt - limit);
}
