import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  FAVICON_CONCURRENCY, FAVICON_REFUSED_PAUSE_MS, queueFavicon, quotaFromHeaders, resetFaviconQueue,
  type FaviconAnswer,
} from './faviconQueue';

/*
 * Issue #37, suite : avec beaucoup de flux, les icônes épuisaient le quota de
 * requêtes du compte (`FRIRSS_PROXY_RATE_LIMIT`, 600 par minute, partagé avec
 * la lecture, l'extraction, l'IA et Instapaper). Elles partaient toutes
 * ensemble, une requête par flux : premier chargement, revérification de la
 * semaine, changement de version. Mesuré à 700 flux : 108 icônes refusées, et
 * toute autre requête du compte refusée jusqu'à la fin de la minute.
 *
 * Règle : les icônes passent par une file qui ne prend jamais plus de la
 * moitié du quota annoncé par le serveur, quatre requêtes à la fois.
 */

const url = (n: number) => `https://rss.example/f.php?h=${n}`;

/** Un serveur dont chaque réponse se libère à la main. */
function manualServer() {
  const calls: string[] = [];
  const release = new Map<string, (answer: FaviconAnswer) => void>();
  const fetchImage = (u: string) => new Promise<FaviconAnswer>((resolve) => { calls.push(u); release.set(u, resolve); });
  const answer = async (u: string, a: FaviconAnswer = { value: 'data:image/png;base64,OK' }) => {
    release.get(u)!(a);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { calls, fetchImage, answer };
}

beforeEach(() => { vi.useFakeTimers(); resetFaviconQueue(); });
afterEach(() => vi.useRealTimers());

describe('queueFavicon', () => {
  it('quatre requêtes à la fois, la suivante part quand une revient', async () => {
    const server = manualServer();
    for (let n = 1; n <= 10; n++) void queueFavicon(url(n), server.fetchImage);
    expect(FAVICON_CONCURRENCY).toBe(4);
    expect(server.calls).toHaveLength(4);
    await server.answer(url(1));
    expect(server.calls).toHaveLength(5);
  });

  it('rend l’icône reçue', async () => {
    const server = manualServer();
    const asked = queueFavicon(url(1), server.fetchImage);
    await server.answer(url(1), { value: 'data:image/png;base64,ABC' });
    expect(await asked).toBe('data:image/png;base64,ABC');
  });

  it('une adresse demandée par deux endroits de l’écran ne part qu’une fois', async () => {
    const server = manualServer();
    const a = queueFavicon(url(1), server.fetchImage);
    const b = queueFavicon(url(1), server.fetchImage);
    expect(server.calls).toEqual([url(1)]);
    await server.answer(url(1));
    expect(await a).toBe(await b);
  });

  it('la moitié du quota du compte est consommée : la file attend la remise à zéro', async () => {
    const server = manualServer();
    for (let n = 1; n <= 10; n++) void queueFavicon(url(n), server.fetchImage);
    await server.answer(url(1), { value: 'x', quota: { limit: 600, remaining: 300, resetMs: 30_000 } });
    expect(server.calls).toHaveLength(4); // rien de plus ne part
    await vi.advanceTimersByTimeAsync(29_999);
    expect(server.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(5);
  });

  it('tant qu’il reste plus de la moitié du quota, elle continue', async () => {
    const server = manualServer();
    for (let n = 1; n <= 10; n++) void queueFavicon(url(n), server.fetchImage);
    await server.answer(url(1), { value: 'x', quota: { limit: 600, remaining: 301, resetMs: 30_000 } });
    expect(server.calls).toHaveLength(5);
  });

  it('sans quota annoncé (limite coupée par l’administrateur), elle ne s’arrête pas', async () => {
    const server = manualServer();
    for (let n = 1; n <= 10; n++) void queueFavicon(url(n), server.fetchImage);
    for (let n = 1; n <= 10; n++) await server.answer(url(n));
    expect(server.calls).toHaveLength(10);
  });

  it('le serveur refuse (429) : la file s’arrête le temps annoncé, une minute à défaut', async () => {
    const server = manualServer();
    for (let n = 1; n <= 10; n++) void queueFavicon(url(n), server.fetchImage);
    await server.answer(url(1), { value: null, refused: true });
    expect(server.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(FAVICON_REFUSED_PAUSE_MS - 1);
    expect(server.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(5);
  });

  it('une icône absente de l’écran passe avant les revérifications', async () => {
    const server = manualServer();
    for (let n = 1; n <= 8; n++) void queueFavicon(url(n), server.fetchImage); // revérifications
    void queueFavicon(url(99), server.fetchImage, { urgent: true });            // une pastille-lettre attend
    await server.answer(url(1));
    expect(server.calls.at(-1)).toBe(url(99));
  });

  it('une requête qui échoue rend `null` et ne bloque pas la suite', async () => {
    const fetchImage = vi.fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue({ value: 'x' });
    const failed = queueFavicon(url(1), fetchImage);
    const next = queueFavicon(url(2), fetchImage);
    await vi.advanceTimersByTimeAsync(0);
    expect(await failed).toBeNull();
    expect(await next).toBe('x');
  });
});

describe('quotaFromHeaders', () => {
  const headers = (h: Record<string, string>) => (name: string) => h[name];

  it('lit le quota annoncé par le serveur, la remise à zéro en millisecondes', () => {
    expect(quotaFromHeaders(headers({ 'ratelimit-limit': '600', 'ratelimit-remaining': '412', 'ratelimit-reset': '37' })))
      .toEqual({ limit: 600, remaining: 412, resetMs: 37_000 });
  });

  it('sans ces en-têtes, ou illisibles : pas de quota connu', () => {
    expect(quotaFromHeaders(headers({}))).toBeUndefined();
    expect(quotaFromHeaders(headers({ 'ratelimit-limit': 'abc', 'ratelimit-remaining': '1', 'ratelimit-reset': '1' }))).toBeUndefined();
  });

  it('le serveur envoie bien ces en-têtes (`standardHeaders` du limiteur du proxy)', () => {
    const proxy = fs.readFileSync(path.resolve(__dirname, '../../server/routes/proxy.ts'), 'utf8');
    expect(proxy).toMatch(/export const proxyRateLimiter[\s\S]{0,200}standardHeaders: true/);
  });
});
