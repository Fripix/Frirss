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
    // Le compte « 7 » a déjà toutes ses places : refusé. Les autres passent.
    withExtractSlot: (_run: unknown, account?: string) => {
      accounts.push(account);
      if (account === '7' || account === '42') return Promise.reject(new actual.ExtractorBusyError());
      return Promise.resolve({ title: 'T', content: '<p>article</p>', textContent: 'article', length: 7 });
    },
  };
});

vi.mock('../middleware/auth.js', () => ({
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    (req as Request & { user: { id: number } }).user = { id: Number(req.header('x-test-user') || 42) };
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

// Relecture du lot (M1) : un lecteur d'un autre compte qui attend la même
// URL (coalescence) recevait le `busy` de la part du compte qui avait lancé
// l'extraction, alors que la file avait de la place pour lui. Il retente une
// fois, sous son propre compte.
describe('extract — un lecteur coalescé n’hérite pas du refus d’un autre compte', () => {
  const html = () => ({
    ok: true, status: 200,
    headers: new Headers({ 'content-type': 'text/html' }),
    body: new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new TextEncoder().encode('<html><body><p>x</p></body></html>')); c.close(); },
    }),
  });

  const coalesced = async (first: string, second: string) => {
    accounts.length = 0;
    dnsLookup.mockReset();
    dnsLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const fetchMock = vi.fn()
      .mockImplementationOnce(async () => { await held; return html(); })
      .mockImplementation(async () => html());
    vi.stubGlobal('fetch', fetchMock);
    const url = `https://news.example.com/partagee-${first}-${second}`;
    const a = request(app).get('/api/extract').set('x-test-user', first).query({ url }).then((r) => r);
    while (dnsLookup.mock.calls.length < 1) await new Promise((r) => setTimeout(r, 2));
    const b = request(app).get('/api/extract').set('x-test-user', second).query({ url }).then((r) => r);
    while (dnsLookup.mock.calls.length < 2) await new Promise((r) => setTimeout(r, 2));
    // Après sa résolution DNS, le second lecteur a encore quelques étapes
    // asynchrones (cache, échecs récents) avant de rejoindre l'extraction en
    // cours. La première reste suspendue tant qu'on ne la libère pas : attendre
    // un peu de vrai temps ne change rien au cas testé, et évite qu'une machine
    // chargée libère la première avant que le second l'ait rejointe.
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    await new Promise((r) => setTimeout(r, 100));
    release();
    const [ra, rb] = await Promise.all([a, b]);
    vi.unstubAllGlobals();
    return { ra, rb, fetches: fetchMock.mock.calls.length };
  };

  it('le compte refusé reçoit `busy`, l’autre compte qui attendait la même URL obtient l’article', async () => {
    const { ra, rb, fetches } = await coalesced('7', '8');
    expect(ra.status).toBe(503);
    expect(rb.status).toBe(200);
    expect(rb.body.content).toBe('<p>article</p>');
    expect(accounts).toEqual(['7', '8']);
    expect(fetches).toBe(2);
  });

  it('le même compte sur deux appareils ne retente pas : une requête au site, un seul refus partagé', async () => {
    const { ra, rb, fetches } = await coalesced('7', '7');
    expect(ra.status).toBe(503);
    expect(rb.status).toBe(503);
    expect(accounts).toEqual(['7']);
    expect(fetches).toBe(1);
  });

  it('un article obtenu se partage tel quel, sans seconde requête', async () => {
    const { ra, rb, fetches } = await coalesced('8', '7');
    expect(ra.status).toBe(200);
    expect(rb.status).toBe(200);
    expect(accounts).toEqual(['8']);
    expect(fetches).toBe(1);
  });
});
