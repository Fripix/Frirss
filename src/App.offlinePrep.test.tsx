// @vitest-environment jsdom
//
// La préparation hors ligne à l'ouverture, au plus une par heure. Notée par une
// horloge en avance, puis remise à l'heure, elle attendait que l'heure notée
// arrive : des jours ou des mois sans préparation, sans rien dire.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('./api/backend', async (original) => ({
  ...(await original<object>()),
  getAuthStatus: () => new Promise(() => {}),
  getServers: () => new Promise(() => {}),
}));
vi.mock('./lib/extractCache', async (original) => ({ ...(await original<object>()), hydrateExtractCache: async () => {} }));
vi.mock('./components/ArticleList/ArticleList', () => ({ default: () => null }));
vi.mock('./components/Sidebar/Sidebar', () => ({ default: () => null }));

import App from './App';
import { useAuthStore } from './stores/authStore';
import { useFeedStore } from './stores/feedStore';
import { useUiStore } from './stores/uiStore';

const HOUR = 3_600_000;
const KEY = 'frirss_lastOfflinePrep';
const prepareOffline = vi.fn(async () => {});

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  prepareOffline.mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  useAuthStore.setState({ backendToken: null, isAuthenticated: true } as never);
  useFeedStore.setState({
    loadSubscriptions: async () => {}, restoreSubscriptionsSnapshot: () => new Promise(() => {}),
    warmOfflineCache: async () => {}, warmFeedLists: async () => {}, prepareOffline,
  } as never);
  useUiStore.setState({ layoutMode: 'desktop', autoOffline: true, topbarVisible: false } as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(noted: string | null) {
  if (noted !== null) localStorage.setItem(KEY, noted);
  render(<App />);
  await act(async () => { await vi.advanceTimersByTimeAsync(8100); });
  return prepareOffline.mock.calls.length;
}

describe('App — préparation hors ligne à l’ouverture', () => {
  it('jamais faite : part', async () => { expect(await open(null)).toBe(1); });
  it('il y a deux heures : part', async () => { expect(await open(String(Date.now() - 2 * HOUR))).toBe(1); });
  it('il y a dix minutes : attend', async () => { expect(await open(String(Date.now() - HOUR / 6))).toBe(0); });
  it('notée dans le futur (horloge en avance) : part, et se note à la bonne heure', async () => {
    expect(await open(String(Date.now() + 90 * 24 * HOUR))).toBe(1);
    expect(Number(localStorage.getItem(KEY))).toBeLessThanOrEqual(Date.now());
  });
  it('option éteinte : ne part pas, même notée dans le futur', async () => {
    useUiStore.setState({ autoOffline: false } as never);
    expect(await open(String(Date.now() + HOUR))).toBe(0);
  });
});
