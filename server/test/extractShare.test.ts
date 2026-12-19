import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { Request, Response, NextFunction } from 'express';

// ── La part de la file par compte, vue de la route (campagne 1.11.5-r2, #7)
// La file elle-même est couverte dans `server/test/extract.test.ts`
// (`withExtractSlot — une part par compte`). Ici : la route nomme le compte
// qui demande l'article, sans quoi la part ne compterait rien.
const { accounts } = vi.hoisted(() => ({ accounts: [] as Array<string | undefined> }));

vi.mock('../extract.js', async () => {
  const actual = await vi.importActual<typeof import('../extract.js')>('../extract.js');
  return {
    ...actual,
    withExtractSlot: (_run: unknown, account?: string) => {
      accounts.push(account);
      return Promise.reject(new actual.ExtractorBusyError());
    },
  };
});

vi.mock('../middleware/auth.js', () => ({
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    (req as Request & { user: { id: number } }).user = { id: 42 };
    next();
  },
  requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

const { dnsLookup } = vi.hoisted(() => ({ dnsLookup: vi.fn() }));

vi.mock('dns', () => {
  const promises = { lookup: dnsLookup };
  const lookup = vi.fn();
  return { default: { lookup, promises }, lookup, promises };
});

const extractRoutes = (await import('../routes/extract.js')).default;

const app = express();
app.use('/api/extract', extractRoutes);

describe('extract — la file compte par compte', () => {
  it('l’analyse prend la place du compte qui demande l’article', async () => {
    dnsLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, status: 200,
      headers: new Headers({ 'content-type': 'text/html' }),
      body: new ReadableStream<Uint8Array>({
        start(c) { c.enqueue(new TextEncoder().encode('<html><body><p>x</p></body></html>')); c.close(); },
      }),
    }));

    const res = await request(app).get('/api/extract').query({ url: 'https://news.example.com/part' });

    expect(res.status).toBe(503);
    expect(accounts).toEqual(['42']);
    vi.unstubAllGlobals();
  });
});
