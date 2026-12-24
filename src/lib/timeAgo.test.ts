import { describe, it, expect, vi, afterEach } from 'vitest';
import { timeAgo } from './timeAgo';

const t = ((k: string, o?: { count?: number }) => (o ? `${k}:${o.count}` : k)) as unknown as Parameters<typeof timeAgo>[1];

describe('timeAgo', () => {
  afterEach(() => vi.useRealTimers());
  it('shows "now" under a minute', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-08-18T12:00:00Z'));
    expect(timeAgo(Date.now() - 30_000, t, 'en')).toBe('time.now');
  });
  it('shows minutes under an hour', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-08-18T12:00:00Z'));
    expect(timeAgo(Date.now() - 5 * 60_000, t, 'en')).toBe('time.minutes:5');
  });
  it('shows hours under a day', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-08-18T12:00:00Z'));
    expect(timeAgo(Date.now() - 3 * 3_600_000, t, 'en')).toBe('time.hours:3');
  });
  it('shows days beyond a day', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-08-18T12:00:00Z'));
    expect(timeAgo(Date.now() - 2 * 86_400_000, t, 'en')).toBe('time.days:2');
  });
});

/*
 * Un article daté dans le futur affichait « à l'instant » jusqu'à sa date
 * (un flux qui écrit 2031 par erreur, un agenda qui date ses entrées du jour
 * de l'événement). Au-delà d'un jour d'avance, l'heure de la ligne porte la
 * date, comme sa bande et le volet de lecture. En deçà (horloge de l'appareil
 * en retard, flux qui oublie son fuseau : jusqu'à 14 h), « à l'instant »
 * reste. Une date illisible ne rend rien, sans exception.
 */
describe('timeAgo — dates dans le futur et hors limites', () => {
  afterEach(() => vi.useRealTimers());
  const NOW = new Date('2026-12-24T12:00:00Z');

  it('quelques minutes ou quelques heures d’avance : « à l’instant »', () => {
    vi.useFakeTimers().setSystemTime(NOW);
    expect(timeAgo(Date.now() + 5 * 60_000, t, 'en')).toBe('time.now');
    expect(timeAgo(Date.now() + 14 * 3_600_000, t, 'en')).toBe('time.now');
  });

  it('plus d’un jour d’avance : la date, avec l’année si elle diffère', () => {
    vi.useFakeTimers().setSystemTime(NOW);
    expect(timeAgo(new Date(2031, 0, 1, 12).getTime(), t, 'en')).toBe('Jan 1, 2031');
    expect(timeAgo(new Date(2026, 11, 28, 12).getTime(), t, 'en')).toBe('Dec 28');
    expect(timeAgo(new Date(2031, 0, 1, 12).getTime(), t, 'fr')).toBe('1 janv. 2031');
  });

  it('les dates extrêmes valides : une date, sans exception', () => {
    vi.useFakeTimers().setSystemTime(NOW);
    expect(timeAgo(8.64e15, t, 'en')).toMatch(/275760$/);
    expect(timeAgo(-62_135_596_800_000, t, 'en')).toMatch(/^time\.days:\d+$/);
  });

  it('une date illisible : rien', () => {
    vi.useFakeTimers().setSystemTime(NOW);
    expect(timeAgo(Number.NaN, t, 'en')).toBe('');
    expect(timeAgo(8.64e15 + 1, t, 'en')).toBe('');
  });
});
