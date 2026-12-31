import type { Subscription, UnreadCount } from '../types';

/** Sans article depuis plus longtemps, un flux est dit silencieux. */
const SILENT_AFTER_MS = 90 * 86_400_000;

/**
 * Quand FreshRSS a reçu le dernier article de chaque flux, en millisecondes. Il
 * le rend avec les compteurs : aucune requête de plus. `0` : aucun article gardé,
 * on ne sait rien de ce flux.
 */
export function newestItemTimes(counts: readonly UnreadCount[]): Record<string, number> {
  const times: Record<string, number> = {};
  for (const { id, newestItemTimestampUsec } of counts) {
    const ms = Math.floor(Number(newestItemTimestampUsec) / 1000);
    if (id.startsWith('feed/') && ms > 0) times[id] = ms;
  }
  return times;
}

/** La date du dernier article si le flux est silencieux, sinon `null`. */
export function silentSince(newest: number | undefined, now = Date.now()): number | null {
  return newest !== undefined && now - newest > SILENT_AFTER_MS ? newest : null;
}

/** Les flux silencieux, du plus ancien au plus récent. */
export function silentFeeds(feeds: readonly Subscription[], newest: Record<string, number>, now = Date.now()): Array<{ feed: Subscription; since: number }> {
  return feeds
    .flatMap((feed) => { const since = silentSince(newest[feed.id], now); return since === null ? [] : [{ feed, since }]; })
    .sort((a, b) => a.since - b.since);
}

/** « août 2026 », dans la langue de l'interface. */
export function monthOf(ms: number, locale: string): string {
  return new Date(ms).toLocaleDateString(locale, { month: 'long', year: 'numeric' });
}
