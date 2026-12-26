// @vitest-environment jsdom
//
// Une seule personne, un seul compte : un réglage remis à sa valeur d'avant
// n'était jamais enregistré, parce que ce qu'on croyait du serveur était périmé.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const b64url = (v: string) => btoa(v).replace(/=+$/, '');
type Prefs = Record<string, unknown>;
let server: Prefs;
const pages: Array<() => void> = [];

async function openPage() {
  vi.resetModules();
  const get = vi.fn(async (): Promise<Prefs> => structuredClone(server));
  const save = vi.fn(async (p: Prefs) => { server = { ...server, ...structuredClone(p) }; });
  vi.doMock('../api/backend', () => ({ getPreferences: get, savePreferences: save }));
  const { useUiStore } = await import('../stores/uiStore');
  const sync = await import('./prefsSync');
  pages.push(sync.stopSync);
  return { get, save, sync, ui: useUiStore };
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const offline = async (): Promise<never> => { throw new Error('Network Error'); };

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  localStorage.setItem('frirss_backendToken', `${b64url('{}')}.${b64url('{"userId":1}')}.sig`);
  server = { appTitle: 'Avant', categoryOrder: ['a', 'b'] };
});
afterEach(() => {
  vi.restoreAllMocks();
  pages.splice(0).forEach((stop) => stop());
  vi.useRealTimers();
});

describe('un même compte : un réglage remis à sa valeur d’avant est enregistré', () => {
  it('deux onglets : l’autre, resté en arrière-plan, revient avant l’envoi', async () => {
    const a = await openPage();
    await a.sync.hydratePrefs();
    const b = await openPage();
    await b.sync.hydratePrefs();
    a.ui.getState().setAppTitle('Essai');
    await wait(1000);
    expect(server.appTitle).toBe('Essai');
    a.ui.getState().setAppTitle('Avant');
    await b.sync.refreshPrefs();
    await wait(1000);
    expect(server.appTitle).toBe('Avant');
    expect(b.ui.getState().appTitle).toBe('Avant');
  });

  it('réponse d’un envoi perdue, app rouverte hors ligne, puis le réseau', async () => {
    const a = await openPage();
    await a.sync.hydratePrefs();
    a.save.mockImplementationOnce(async (p) => { server = { ...server, ...p }; throw new Error('timeout'); });
    a.ui.getState().setAppTitle('Essai');
    await wait(1000);
    vi.clearAllTimers(); // app tuée
    const again = await openPage();
    again.get.mockImplementationOnce(offline);
    await again.sync.hydratePrefs();
    again.ui.getState().setAppTitle('Avant');
    await wait(10_000);
    expect(server.appTitle).toBe('Avant');
  });
});

it('premier démarrage de cette version hors ligne, deux onglets : une collection changée dans le second est gardée', async () => {
  localStorage.setItem('frirss_categoryOrder', '["a","b"]');
  const a = await openPage();
  a.get.mockImplementationOnce(offline);
  await a.sync.hydratePrefs();
  const b = await openPage();
  b.get.mockImplementationOnce(offline);
  await b.sync.hydratePrefs();
  a.ui.getState().setAppTitle('Essai');
  b.ui.getState().setCategoryOrder(['b', 'a']);
  await wait(10_000);
  expect(server).toMatchObject({ appTitle: 'Essai', categoryOrder: ['b', 'a'] });
});

it('stockage presque plein : une modification hors ligne survit à la fermeture', async () => {
  server.feedOrder = { x: Array.from({ length: 300 }, (_, i) => `feed/${i}`) };
  const a = await openPage();
  await a.sync.hydratePrefs();
  a.save.mockImplementation(offline);
  const real = Storage.prototype.setItem;
  const max = localStorage.getItem('frirss_prefsSync_1')!.length;
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
    if (k === 'frirss_prefsSync_1' && v.length > max) throw new DOMException('plein', 'QuotaExceededError');
    real.call(this, k, v);
  });
  a.ui.getState().setAppTitle('Essai');
  vi.clearAllTimers(); // app tuée
  full.mockRestore();
  const again = await openPage();
  await again.sync.hydratePrefs();
  await wait(1000);
  expect(server.appTitle).toBe('Essai');
});
