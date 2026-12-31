import { describe, it, expect } from 'vitest';
import { newestItemTimes, silentFeeds, silentSince } from './silentFeeds';

const DAY = 86_400_000; const now = Date.UTC(2026, 11, 31);
const usec = (ms: number) => `${ms}000`;

describe('flux silencieux', () => {
  it('lit la date du dernier article reçu, telle que FreshRSS la rend', () => {
    expect(newestItemTimes([
      { id: 'feed/1', count: 0, newestItemTimestampUsec: usec(now) },
      { id: 'feed/2', count: 0, newestItemTimestampUsec: '0' }, // aucun article : rien à dire
      { id: 'feed/3', count: 0 },
      { id: 'user/-/label/A', count: 0, newestItemTimestampUsec: usec(now) },
    ])).toEqual({ 'feed/1': now });
  });

  it('au-delà de trois mois seulement', () => {
    expect(silentSince(now - 89 * DAY, now)).toBeNull();
    expect(silentSince(now - 91 * DAY, now)).toBe(now - 91 * DAY);
    expect(silentSince(undefined, now)).toBeNull();
  });

  it('les plus anciens d’abord, avec leur date', () => {
    const feeds = [{ id: 'feed/1', title: 'A' }, { id: 'feed/2', title: 'B' }, { id: 'feed/3', title: 'C' }] as never;
    const r = silentFeeds(feeds, { 'feed/1': now - 100 * DAY, 'feed/2': now, 'feed/3': now - 900 * DAY }, now);
    expect(r.map((x) => x.feed.id)).toEqual(['feed/3', 'feed/1']);
    expect(r[0].since).toBe(now - 900 * DAY);
  });
});
