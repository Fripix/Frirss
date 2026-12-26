import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { Request, Response, NextFunction } from 'express';

// ── L'agent que l'extraction annonce au site (campagne 1.11.5-r2, #18) ──
// Sans `User-Agent`, le `fetch` de Node envoie « node », que TechCrunch
// refuse (403) : « Article complet indisponible » sur tout le site. La route
// se nomme : « FriRSS », sans version ni adresse — mesuré sur une centaine de
// sites, aucun ne le refuse quand il acceptait « node ».
vi.mock('../extract.js', async () => {
  const actual = await vi.importActual<typeof import('../extract.js')>('../extract.js');
  return { ...actual, withExtractSlot: () => Promise.reject(new actual.ExtractorBusyError()) };
});

vi.mock('../middleware/auth.js', () => ({
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    (req as Request & { user: { id: number } }).user = { id: 1 };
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

const { default: extractRoutes } = await import('../routes/extract.js');
const { EXTRACT_USER_AGENT } = await import('../userAgent.js');

const app = express();
app.use('/api/extract', extractRoutes);

const page = (status = 200, headers: Record<string, string> = { 'content-type': 'text/html' }) => ({
  ok: status < 300, status,
  headers: new Headers(headers),
  body: new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(new TextEncoder().encode('<html><body><p>x</p></body></html>')); c.close(); },
  }),
});

describe('extract — l’agent annoncé au site', () => {
  it('se nomme « FriRSS », et demande du HTML', async () => {
    dnsLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    const fetchMock = vi.fn().mockResolvedValue(page());
    vi.stubGlobal('fetch', fetchMock);

    await request(app).get('/api/extract').query({ url: 'https://news.example.com/agent' });

    expect(EXTRACT_USER_AGENT).toBe('FriRSS');
    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(headers['User-Agent']).toBe('FriRSS');
    expect(headers.Accept).toBe('text/html');
    vi.unstubAllGlobals();
  });

  it('le garde d’un saut de redirection à l’autre', async () => {
    dnsLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(page(301, { location: 'https://www.news.example.com/agent-final' }))
      .mockResolvedValueOnce(page());
    vi.stubGlobal('fetch', fetchMock);

    await request(app).get('/api/extract').query({ url: 'https://news.example.com/agent-redirige' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) expect((call[1].headers as Record<string, string>)['User-Agent']).toBe('FriRSS');
    vi.unstubAllGlobals();
  });
});
