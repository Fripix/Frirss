import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { Request, Response, NextFunction } from 'express';

/*
 * Un article qui ne s'extrait pas laissait `GET /api/extract 502` au journal,
 * sans dire quel site. Il est désormais nommé, avec la raison : l'origine
 * seule, jamais l'adresse de l'article (un historique de lecture, et parfois
 * un jeton dans la requête).
 */
const { extractInWorker, withExtractSlot } = vi.hoisted(() => ({ extractInWorker: vi.fn(), withExtractSlot: vi.fn() }));
vi.mock('../extract.js', async () => {
  const actual = await vi.importActual<typeof import('../extract.js')>('../extract.js');
  return { ...actual, extractInWorker, withExtractSlot };
});
vi.mock('../middleware/auth.js', () => ({
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    (req as Request & { user: { id: number } }).user = { id: 1 };
    next();
  },
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock('dns', () => {
  const promises = { lookup: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]) };
  const lookup = vi.fn();
  return { default: { lookup, promises }, lookup, promises };
});

const { default: router, forgetExtractFailuresForTests } = await import('../routes/extract.js');
const { extractFailuresToday, forgetExtractFailure } = await import('../extractFailures.js');
const { ExtractTimeoutError, ExtractorBusyError, PageTooComplexError } = await import('../extract.js');
const app = express();
app.use('/api/extract', router);

const page = (status: number, type = 'text/html', length = 20) => ({
  ok: status < 400, status,
  headers: new Headers({ 'content-type': type }),
  body: new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(length).fill(97)); c.close(); } }),
});
const URL_SECRET = 'https://alice:motdepasse@news.example.com/mon-article?token=s3cr3t';
const ask = () => request(app).get('/api/extract').query({ url: URL_SECRET });

let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  forgetExtractFailuresForTests();
  withExtractSlot.mockReset().mockImplementation((run: () => unknown) => run());
  extractInWorker.mockReset().mockResolvedValue({ title: 'T', content: '<p>x</p>' });
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('/api/extract — quel site a échoué', () => {
  const cases: [string, number, () => void, string][] = [
    ['le site refuse', 502, () => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(page(403))), 'site answered 403'],
    ['ce n’est pas une page', 415, () => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(page(200, 'video/mp4'))), 'not a web page'],
    ['page trop lourde', 413, () => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(page(200, 'text/html', 3 * 1024 * 1024))), 'page too large'],
    ['analyse trop longue', 504, () => extractInWorker.mockRejectedValue(new ExtractTimeoutError()), 'extraction timed out'],
    ['page piégée', 422, () => extractInWorker.mockRejectedValue(new PageTooComplexError('depth')), 'page too complex (depth)'],
    ['rien à lire', 422, () => extractInWorker.mockResolvedValue(null), 'no article found'],
    ['le site ne répond pas', 504, () => vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Object.assign(new Error('x'), { name: 'AbortError' }))), 'timeout'],
  ];
  it.each(cases)('%s (%i)', async (_name, status, arrange, reason) => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(page(200))));
    arrange();
    expect((await ask()).status).toBe(status);
    expect(warn.mock.calls.map((c) => c.join(' '))).toEqual([`Extract error: ${reason} → https://news.example.com`]);
    expect(extractFailuresToday()).toEqual({ count: 1, sites: ['news.example.com'] });
  });

  it('lu au second essai, l’article sort du compte du jour', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page(503)).mockResolvedValueOnce(page(200)));
    await ask();
    expect(extractFailuresToday().count).toBe(1);
    expect((await ask()).status).toBe(200);
    expect(extractFailuresToday().count).toBe(0);
  });

  it('une file pleine n’est pas un échec du site', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(page(200)));
    withExtractSlot.mockRejectedValue(new ExtractorBusyError());
    forgetExtractFailure(URL_SECRET);
    expect((await ask()).status).toBe(503);
    expect(extractFailuresToday().count).toBe(0);
  });

  it('un échec gardé en mémoire n’est pas écrit à chaque demande', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(page(200)));
    extractInWorker.mockResolvedValue(null);
    for (let i = 0; i < 3; i++) expect((await ask()).status).toBe(422);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('une file pleine n’accuse pas le site', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(page(200)));
    withExtractSlot.mockRejectedValue(new ExtractorBusyError());
    expect((await ask()).status).toBe(503);
    expect(warn).not.toHaveBeenCalled();
  });
});
