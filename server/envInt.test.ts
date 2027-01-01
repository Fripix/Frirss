import { describe, it, expect, vi, afterEach } from 'vitest';
import { envInt } from './envInt.js';

const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
afterEach(() => { warn.mockClear(); });
const read = (raw: string | undefined, opts = {}) => envInt('CACHE_X', 50, { min: 1, ...opts }, { CACHE_X: raw });

describe('envInt', () => {
  it('absente ou vide : le défaut, sans un mot', () => {
    expect([read(undefined), read(''), read('  ')]).toEqual([50, 50, 50]);
    expect(warn).not.toHaveBeenCalled();
  });
  it('un entier, avec espaces', () => {
    expect([read('20'), read(' 20 ')]).toEqual([20, 20]);
    expect(warn).not.toHaveBeenCalled();
  });
  it('« 24h » vaut 24, comme avant, mais le journal le dit', () => {
    expect(read('24h')).toBe(24);
    expect(warn.mock.calls[0][0]).toContain('using 24');
  });
  it.each(['on', 'vingt', '-3', '0'])('« %s » : le défaut, et le journal le dit', (raw) => {
    expect(read(raw)).toBe(50);
    expect(warn.mock.calls[0][0]).toContain('CACHE_X');
  });
  it('au-delà du maximum : le maximum, et le journal le dit', () => {
    expect(read('99999', { max: 35_791 })).toBe(35_791);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

// `CACHE_SYNC_INTERVAL=on` valait NaN : la relève repartait sans pause, en
// boucle ; `CACHE_ARTICLES_PER_FEED` illisible vidait toutes les listes.
describe('réglages du cache illisibles', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); vi.restoreAllMocks(); });

  it('l’intervalle illisible éteint la relève', async () => {
    vi.resetModules();
    vi.stubEnv('CACHE_SYNC_INTERVAL', 'on');
    vi.doMock('./cache.js', () => ({ cacheEnabled: true, cacheSet: vi.fn(), cacheKey: vi.fn(), serverCacheIdentity: vi.fn(), cacheableEntry: vi.fn(), cacheGet: vi.fn() }));
    const { startBackgroundSync } = await import('./worker.js');
    const loop = vi.spyOn(globalThis, 'setInterval').mockReturnValue({ unref() {} } as never);
    const first = vi.spyOn(globalThis, 'setTimeout').mockReturnValue({ unref() {} } as never);
    startBackgroundSync();
    expect(loop).not.toHaveBeenCalled();
    expect(first).not.toHaveBeenCalled();
    vi.doUnmock('./cache.js');
  });

  it('un intervalle trop long pour le minuteur de Node est ramené à son maximum', async () => {
    vi.resetModules();
    vi.stubEnv('CACHE_SYNC_INTERVAL', '99999');
    vi.doMock('./cache.js', () => ({ cacheEnabled: true, cacheSet: vi.fn(), cacheKey: vi.fn(), serverCacheIdentity: vi.fn(), cacheableEntry: vi.fn(), cacheGet: vi.fn() }));
    const { startBackgroundSync } = await import('./worker.js');
    const loop = vi.spyOn(globalThis, 'setInterval').mockReturnValue({ unref() {} } as never);
    vi.spyOn(globalThis, 'setTimeout').mockReturnValue({ unref() {} } as never);
    startBackgroundSync();
    expect(loop.mock.calls[0][1]).toBeLessThanOrEqual(2 ** 31 - 1);
    vi.doUnmock('./cache.js');
  });

  it.each(['cinquante', '0'])('CACHE_ARTICLES_PER_FEED=%s : les listes gardent leurs articles', async (raw) => {
    vi.resetModules();
    vi.stubEnv('CACHE_ARTICLES_PER_FEED', raw);
    const { cacheableEntry } = await import('./cache.js');
    const body = JSON.stringify({ items: Array.from({ length: 60 }, (_, id) => ({ id })) });
    expect(JSON.parse(cacheableEntry(body)!).items).toHaveLength(50);
  });

  // Redis refuse une durée nulle : rien n'entrait dans le cache, sans un mot.
  it.each([['0', 86_400], ['60', 60]])('CACHE_TTL=%s : les listes sont gardées %i secondes', async (raw, seconds) => {
    vi.resetModules();
    vi.stubEnv('REDIS_URL', 'redis://cache.test');
    vi.stubEnv('CACHE_TTL', raw);
    const set = vi.fn(async () => 'OK');
    vi.doMock('ioredis', () => ({ Redis: class { on() {} set = set; } }));
    const { cacheSet } = await import('./cache.js');
    await cacheSet('k', 'v');
    expect(set).toHaveBeenCalledWith('k', 'v', 'EX', seconds);
    vi.doUnmock('ioredis');
  });
});
