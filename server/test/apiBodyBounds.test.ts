import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import request from 'supertest';

/*
 * Une réponse d'API (fournisseur IA, SSO, Instapaper) était lue en entier,
 * sans plafond : un fournisseur déréglé qui renvoyait 400 Mo arrêtait FriRSS
 * pour tout le monde (« Zone Allocation failed »).
 */
vi.mock('dns', () => {
  const promises = { lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]) };
  return { default: { lookup: vi.fn(), promises }, lookup: vi.fn(), promises };
});

const { default: app } = await import('../index.js');
const { default: db, setSetting } = await import('../db.js');
const { callProvider, listModels } = await import('../ai/providers.js');
const { createProvider } = await import('../ai/store.js');
const { getDiscovery, clearDiscoveryCache } = await import('../oidc.js');
const { verifyToken } = await import('../instapaper.js');
const { MAX_API_BODY_BYTES, readApiText } = await import('../apiBody.js');

const MB = 1024 * 1024;
const provider = { id: 1, name: 'P', type: 'openai' as const, baseUrl: 'https://ai.example.com', model: 'm', hasAdminKey: false, shared: true, position: 0 };
const call = { system: 's', user: 'u' };

/** Un corps qui commence bien et ne finit jamais ; compte ce qu'on lui a pris. */
function endless(status = 200, head = '{"choices":[{"message":{"content":"') {
  const seen = { bytes: 0, cancelled: false };
  const chunk = new Uint8Array(MB).fill(97);
  const body = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(new TextEncoder().encode(head)); },
    pull(c) {
      seen.bytes += chunk.byteLength;
      // Un code sans plafond ne doit pas remplir la mémoire du test.
      if (seen.bytes > 40 * MB) c.error(new Error('lu sans plafond')); else c.enqueue(chunk);
    },
    cancel() { seen.cancelled = true; },
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
  return seen;
}
const answer = (body: BodyInit, status = 200) => vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
const chat = (content: string) => JSON.stringify({ model: 'm', choices: [{ message: { content }, finish_reason: 'stop' }] });
function expectBounded(seen: { bytes: number; cancelled: boolean }) {
  expect(seen.bytes).toBeLessThanOrEqual(MAX_API_BODY_BYTES + 2 * MB);
  expect(seen.cancelled).toBe(true);
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('réponse sans fin : lecture arrêtée au plafond, connexion rendue', () => {
  it('réponse d’un fournisseur IA', async () => {
    const seen = endless();
    const err = await callProvider(provider, null, call).catch((e: Error) => e);
    expect(err).toMatchObject({ kind: 'technical', message: 'P: Upstream response too large' });
    expect((err as { timedOut?: boolean }).timedOut).toBeUndefined();
    expectBounded(seen);
  });

  it('erreur d’un fournisseur IA : elle garde son motif', async () => {
    const seen = endless(429, 'x');
    await expect(callProvider(provider, null, call)).rejects.toMatchObject({ kind: 'quota' });
    expectBounded(seen);
  });

  it('liste des modèles, et son erreur', async () => {
    const ok = endless(200, '{"data":["');
    await expect(listModels(provider, null)).rejects.toMatchObject({ kind: 'technical', message: 'models: Upstream response too large' });
    expectBounded(ok);
    const refused = endless(401, 'x');
    await expect(listModels(provider, null)).rejects.toMatchObject({ kind: 'auth' });
    expectBounded(refused);
  });

  it('découverte SSO', async () => {
    setSetting('oidc_issuer', 'https://idp.example.com/');
    clearDiscoveryCache();
    const seen = endless(200, '{"issuer":"');
    await expect(getDiscovery()).rejects.toThrow('Upstream response too large');
    expectBounded(seen);
    setSetting('oidc_issuer', '');
  });

  it('Instapaper : le jeton vérifié reste accepté, sans nom de compte', async () => {
    const seen = endless(200, '{"username":"');
    expect(await verifyToken('jeton')).toEqual({ username: null });
    expectBounded(seen);
  });
});

describe('retour SSO', () => {
  const comeBack = async (idp: (url: string) => Response) => {
    setSetting('oidc_enabled', 'true');
    setSetting('oidc_issuer', 'https://idp.example.com/');
    clearDiscoveryCache();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('.well-known')
      ? new Response(JSON.stringify({ authorization_endpoint: 'https://idp.example.com/a', token_endpoint: 'https://idp.example.com/token', userinfo_endpoint: 'https://idp.example.com/me' }))
      : idp(String(url)))));
    const start = await request(app).get('/api/auth/oidc/login');
    const cookies = (start.headers['set-cookie'] as unknown as string[]).map((c) => c.split(';')[0]).join('; ');
    const state = new URL(start.headers.location).searchParams.get('state')!;
    return (await request(app).get(`/api/auth/oidc/callback?code=c&state=${encodeURIComponent(state)}`).set('Cookie', cookies)).headers.location;
  };
  const huge = (status = 200) => new Response('x'.repeat(MAX_API_BODY_BYTES + 1), { status });

  it('jeton ou profil démesuré : retour en erreur, et le journal reste court', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await comeBack(() => huge(400))).toBe('/#oidc_error=token_exchange');
    expect(await comeBack(() => huge())).toBe('/#oidc_error=callback_failed');
    expect(await comeBack((u) => (u.endsWith('/token') ? new Response('{"access_token":"at"}') : huge()))).toBe('/#oidc_error=callback_failed');
    expect(await comeBack(() => new Response('y'.repeat(100_000), { status: 400 }))).toBe('/#oidc_error=token_exchange');
    for (const line of log.mock.calls) expect(line.map(String).join(' ').length).toBeLessThan(5_000);
  });

  it('un profil ordinaire ouvre la session', async () => {
    expect(await comeBack((u) => new Response(u.endsWith('/token') ? '{"access_token":"at"}' : '{"sub":"s1","preferred_username":"alice"}')))
      .toMatch(/^\/#oidc_token=/);
    db.prepare('DELETE FROM users').run();
  });
});

describe('ce que le plafond ne doit pas gêner', () => {
  it('une réponse d’un million de signes accentués, coupée n’importe où', async () => {
    const text = 'é'.repeat(1_000_000);
    const bytes = new TextEncoder().encode(chat(text));
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += 65_537) chunks.push(bytes.slice(i, i + 65_537));
    answer(new ReadableStream({ start(c) { for (const k of chunks) c.enqueue(k); c.close(); } }));
    expect((await callProvider(provider, null, call)).text).toBe(text);
  });

  it('cinq mille modèles décrits longuement', async () => {
    const data = Array.from({ length: 5_000 }, (_, i) => ({ id: `m-${i}`, created: i, description: 'd'.repeat(600) }));
    answer(JSON.stringify({ data }));
    expect(await listModels(provider, null)).toHaveLength(5_000);
  });

  it('un BOM en tête, que `json()` retirait', async () => {
    answer(`\uFEFF${chat('ok')}`);
    expect((await callProvider(provider, null, call)).text).toBe('ok');
  });

  it('une réponse qui n’est pas du JSON garde son message', async () => {
    answer('<html>');
    await expect(callProvider(provider, null, call)).rejects.toMatchObject({ kind: 'technical', message: 'P: non-JSON response' });
    answer('');
    await expect(listModels(provider, null)).rejects.toMatchObject({ kind: 'technical', message: 'models: non-JSON response' });
  });

  it('un corps qui n’arrive jamais : abandonné au délai, connexion rendue', async () => {
    vi.useFakeTimers();
    let cancelled = false;
    const resp = new Response(new ReadableStream({ cancel() { cancelled = true; } }));
    const pending = readApiText(resp, 5_000).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await pending).toMatchObject({ name: 'AbortError' });
    expect(cancelled).toBe(true);
  });
});

describe('vu par l’utilisateur', () => {
  let token = '';
  beforeAll(async () => {
    token = (await request(app).post('/api/auth/register').send({ username: 'root', password: 'secret123', email: 'r@example.com' })).body.token;
    setSetting('ai_enabled', 'true');
  });
  it('le résumé échoue proprement (502, fournisseur nommé)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const id = createProvider({ name: 'Démesuré', type: 'openai', baseUrl: 'https://ai.example.com', model: 'm', adminKey: 'k', shared: true }).id;
    endless();
    const res = await request(app).post('/api/ai/summary').set('Authorization', `Bearer ${token}`)
      .send({ articleId: 'a', title: 't', html: `<p>${'mot '.repeat(100)}</p>`, fallback: false });
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'ai_failed', kind: 'technical', provider: { id, name: 'Démesuré' } });
  });
});
