// @vitest-environment jsdom
//
// Safari annonce parfois « pas de réseau » (`navigator.onLine` à faux) alors
// que la liste vient d'arriver : le bandeau « Hors ligne » restait affiché et
// « Aléatoire » grisé. Une vraie réponse du serveur l'emporte.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, cleanup } from '@testing-library/react';

let onLine = true;
let answer: () => Promise<Response>;
const fetchMock = vi.fn((..._a: unknown[]) => answer());
const ok = async () => new Response('{"status":"ok"}', { status: 200, headers: { 'Content-Type': 'application/json' } });
const down = async () => { throw new TypeError('Failed to fetch'); };
const flush = () => vi.advanceTimersByTimeAsync(0);
let stop: () => void;

async function start() {
  vi.resetModules();
  const net = await import('./network');
  const { useOnlineStatus } = await import('../hooks/useOnlineStatus');
  const watch = net.watchNetwork();
  stop = watch.stop;
  return { ...net, ready: watch.ready, useOnlineStatus };
}

beforeEach(() => {
  vi.useFakeTimers();
  onLine = true;
  answer = ok;
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => onLine });
});
afterEach(() => { stop?.(); cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('l’état réseau', () => {
  it('annoncé en ligne : aucune demande de vérification, démarrage immédiat', async () => {
    const net = await start();
    await net.ready;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(net.isOffline()).toBe(false);
  });

  it('annoncé hors ligne à tort : la réponse du serveur l’emporte, avant le premier affichage', async () => {
    onLine = false;
    const net = await start();
    expect(net.isOffline()).toBe(true);
    await net.ready;
    expect(net.isOffline()).toBe(false);
  });

  it('vraiment hors ligne : le reste, et l’app démarre sans attendre', async () => {
    onLine = false; answer = down;
    const net = await start();
    await net.ready;
    expect(net.isOffline()).toBe(true);
  });

  it('serveur muet : l’app démarre quand même, au bout d’un court instant', async () => {
    onLine = false; answer = () => new Promise(() => {});
    const net = await start();
    let ready = false;
    void net.ready.then(() => { ready = true; });
    await vi.advanceTimersByTimeAsync(1000);
    expect(ready).toBe(true);
    expect(net.isOffline()).toBe(true);
  });

  // Firefox « hors connexion » ressert ce qu'il a gardé, `no-store` compris.
  it('chaque vérification a une adresse jamais vue, qu’aucun cache ne peut resservir', async () => {
    onLine = false; answer = down;
    await start();
    await vi.advanceTimersByTimeAsync(31_000);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.length).toBeGreaterThan(1);
    expect(new Set(urls).size).toBe(urls.length);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: 'no-store', redirect: 'manual' });
  });

  it.each([
    ['la page d’un portail', async () => new Response('<html>Connexion</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })],
    ['une erreur du relais', async () => new Response('{"status":"degraded"}', { status: 503 })],
  ])('%s n’est pas une preuve', async (_n, page) => {
    onLine = false; answer = page;
    const net = await start();
    await net.ready;
    expect(net.isOffline()).toBe(true);
  });

  it('l’écran et les gestes en attente suivent : « online » à la preuve, « offline » quand elle tombe', async () => {
    onLine = false; answer = down;
    const net = await start();
    await net.ready;
    const events: string[] = [];
    const log = (e: Event) => events.push(e.type);
    window.addEventListener('online', log); window.addEventListener('offline', log);
    const { result } = renderHook(() => net.useOnlineStatus());
    expect(result.current).toBe(false);
    answer = ok;
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
    answer = down;
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current).toBe(false);
    expect(net.isOffline()).toBe(true);
    expect(events).toEqual(['online', 'offline']);
    window.removeEventListener('online', log); window.removeEventListener('offline', log);
  });

  it('une vraie coupure est crue tout de suite, puis vérifiée', async () => {
    const net = await start();
    await net.ready;
    onLine = false; answer = down;
    window.dispatchEvent(new Event('offline'));
    expect(net.isOffline()).toBe(true);
    await flush();
    expect(net.isOffline()).toBe(true);
    onLine = true;
    window.dispatchEvent(new Event('online'));
    expect(net.isOffline()).toBe(false);
  });

  it('une preuve ne survit pas à une vraie coupure', async () => {
    onLine = false;
    const net = await start();
    await net.ready;
    expect(net.isOffline()).toBe(false);
    onLine = true;
    window.dispatchEvent(new Event('online'));
    onLine = false; answer = down;
    window.dispatchEvent(new Event('offline'));
    expect(net.isOffline()).toBe(true);
    await flush();
    expect(net.isOffline()).toBe(true);
  });

  it('onglet caché : aucune vérification, puis une au retour', async () => {
    onLine = false; answer = down;
    const net = await start();
    await net.ready;
    fetchMock.mockClear();
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).not.toHaveBeenCalled();
    hidden.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    hidden.mockRestore();
  });
});
