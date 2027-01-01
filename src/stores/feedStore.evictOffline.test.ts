// @vitest-environment jsdom
//
// Un mois sans réseau : la relance de l'app effaçait les listes de plus de
// 30 jours, sans pouvoir les recharger. Il ne restait rien à lire.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../lib/offlineStore', async (original) => ({ ...(await original<object>()), listEvictOlderThan: vi.fn(async () => {}) }));
vi.mock('../api/feeds', async (original) => ({ ...(await original<object>()), getStarredItems: vi.fn(async () => { throw new Error('réseau'); }), getStreamContents: vi.fn(async () => { throw new Error('réseau'); }) }));

import { useFeedStore } from './feedStore';
import { useUiStore } from './uiStore';
import { listEvictOlderThan } from '../lib/offlineStore';

let onLine: boolean | undefined = true;
beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => onLine });
});
afterEach(() => { onLine = true; });

describe('les listes de plus de 30 jours', () => {
  it('restent tant que l’appareil est hors ligne', async () => {
    onLine = false;
    await useFeedStore.getState().warmOfflineCache();
    expect(listEvictOlderThan).not.toHaveBeenCalled();
  });

  it.each([[true], [undefined]])('partent sinon (onLine = %s)', async (v) => {
    onLine = v;
    await useFeedStore.getState().warmOfflineCache();
    expect(listEvictOlderThan).toHaveBeenCalledTimes(1);
  });

  // Sous 30 jours, la durée choisie ne joue que sur la préparation : la liste
  // des favoris, relue en échec une semaine durant, serait partie avec.
  it.each([[7, 30], [30, 30], [90, 90]] as const)('hors ligne réglé sur %i jours : gardées %i jours', async (days, kept) => {
    useUiStore.setState({ offlineDays: days });
    await useFeedStore.getState().warmOfflineCache();
    const limit = vi.mocked(listEvictOlderThan).mock.calls[0][0];
    expect(Math.round((Date.now() - limit) / (24 * 60 * 60 * 1000))).toBe(kept);
    useUiStore.setState({ offlineDays: 30 });
  });
});
