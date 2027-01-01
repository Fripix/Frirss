import { describe, it, expect } from 'vitest';
import { formatBytes, formatDuration } from './formatUnits';

const plain = (s: string) => s.replace(/\s/g, ' ');

describe('formatDuration — les deux plus grandes unités', () => {
  it.each([
    [0, '1 min'], [59, '1 min'], [125, '2 min'], [3600, '1 h'], [3660, '1 h 1 min'],
    [86400, '1 j'], [90_000, '1 j 1 h'], [90_060, '1 j 1 h'], [40 * 86400 + 60, '40 j'],
  ])('%i s → %s', (s, text) => { expect(plain(formatDuration(s, 'fr'))).toBe(text); });
  it('suit la langue', () => { expect(plain(formatDuration(3 * 86400, 'en'))).toBe('3 days'); });
});

describe('formatBytes', () => {
  it('sépare le nombre de l’unité par une espace qui se voit, et ne se coupe pas', () => {
    expect(formatBytes(13e6, 'fr')).toBe('13\u00a0Mo');
  });
  it.each([[500, '1 ko'], [68_000, '68 ko'], [1_500_000, '1,5 Mo'], [250_000_000, '250 Mo'], [2_340_000_000, '2,3 Go']])(
    '%i → %s', (n, text) => { expect(plain(formatBytes(n, 'fr'))).toBe(text); });
});
