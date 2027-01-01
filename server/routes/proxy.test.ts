import { describe, it, expect, vi, afterEach } from 'vitest';
import dns from 'dns';
import { isPrivateIp, isInternalHostLiteral, targetAllowedLiteral, fetchUpstream, assertTargetSafe, redactUrl, targetBelongsToServer, proxyRateLimit, finishError, BlockedTargetError, UnresolvedTargetError } from './proxy.js';

// fetchUpstream resolves its target host before allowing the request (SSRF
// guard) — stub DNS so example.com-style test targets resolve to a public
// address without depending on real network/DNS.
vi.mock('dns', () => {
  const promises = { lookup: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]) };
  return { default: { promises }, promises };
});

describe('isPrivateIp', () => {
  it('flags IPv4 loopback / private / link-local / CGNAT', () => {
    for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.255',
                      '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  // 192.0.0.192 : les métadonnées d'Oracle Cloud ; 224 et plus : multicast,
  // réservé, diffusion. Aucun serveur web public n'y vit.
  const RESERVED = ['192.0.0.1', '192.0.0.192', '192.0.0.255', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255'];
  it('flags the reserved ranges, embedded in IPv6 too', () => {
    const hex = (ip: string) => { const [a, b, c, d] = ip.split('.').map(Number); return `${(a * 256 + b).toString(16)}:${(c * 256 + d).toString(16)}`; };
    for (const ip of RESERVED) {
      for (const form of [ip, `::ffff:${ip}`, `::ffff:${hex(ip)}`, `64:ff9b::${ip}`, `64:ff9b::${hex(ip)}`, `::${ip}`]) {
        expect(isPrivateIp(form), form).toBe(true);
      }
    }
    expect(targetAllowedLiteral('http://192.0.0.192/opc/v2/')).toBe(false);
    expect(targetAllowedLiteral('http://[::ffff:192.0.0.192]/')).toBe(false);
  });

  // 198.18.0.0/15 est réservé aussi, mais des routeurs à proxy transparent y
  // font pointer tous les noms publics : le bloquer y couperait tous les flux.
  it('allows the neighbours of the reserved ranges, and 198.18.0.0/15', () => {
    for (const ip of ['192.0.1.1', '192.0.78.9', '191.0.0.1', '193.0.0.1', '223.255.255.255', '198.18.0.5', '198.19.255.255']) {
      expect(isPrivateIp(ip), ip).toBe(false);
      expect(isPrivateIp(`::ffff:${ip}`), ip).toBe(false);
    }
  });

  it('allows public IPv4 (incl. ranges adjacent to private)', () => {
    for (const ip of ['1.1.1.1', '8.8.8.8', '93.184.216.34',
                      '172.15.0.1', '172.32.0.1', '192.169.0.1', '100.63.0.1']) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it('flags IPv6 loopback / ULA / link-local and IPv4-mapped private', () => {
    for (const ip of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1',
                      '::ffff:10.0.0.1', '::ffff:127.0.0.1']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it('allows public IPv6 and IPv4-mapped public', () => {
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false);
    expect(isPrivateIp('::ffff:8.8.8.8')).toBe(false);
  });
});

describe('isInternalHostLiteral', () => {
  it('flags localhost, bare names and private IP literals', () => {
    for (const h of ['localhost', 'app.localhost', 'freshrss', 'redis',
                     '10.0.0.5', '127.0.0.1', '[::1]']) {
      expect(isInternalHostLiteral(h), h).toBe(true);
    }
  });

  it('does not flag public hostnames (resolve-check catches DNS tricks later)', () => {
    for (const h of ['example.com', 'rss.example.com', '10.0.0.5.nip.io', '8.8.8.8']) {
      expect(isInternalHostLiteral(h), h).toBe(false);
    }
  });
});

describe('targetAllowedLiteral', () => {
  it('blocks obvious internal targets at the door', () => {
    for (const u of ['http://localhost/', 'http://10.0.0.5:6379/',
                     'http://freshrss/', 'http://[::1]/']) {
      expect(targetAllowedLiteral(u), u).toBe(false);
    }
  });

  it('lets public targets through the literal gate (resolve-check runs at fetch)', () => {
    for (const u of ['https://example.com/a', 'https://10.0.0.5.nip.io/']) {
      expect(targetAllowedLiteral(u), u).toBe(true);
    }
  });

  it('rejects malformed targets', () => {
    expect(targetAllowedLiteral('not a url')).toBe(false);
  });
});

describe('fetchUpstream', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('combines a caller AbortSignal into the outgoing request', async () => {
    let capturedInit: RequestInit | undefined;
    let resolveFetch: ((r: unknown) => void) | undefined;
    const fetchMock = vi.fn((_url: string, init: RequestInit) => {
      capturedInit = init;
      return new Promise((resolve) => { resolveFetch = resolve; });
    });
    vi.stubGlobal('fetch', fetchMock);

    const callerController = new AbortController();
    const promise = fetchUpstream('https://example.com/x', { signal: callerController.signal });

    // Let the (mocked) async DNS lookup resolve so fetch() gets called.
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((capturedInit!.signal as AbortSignal).aborted).toBe(false);

    callerController.abort();
    // The per-hop controller's signal — the one actually handed to fetch() —
    // must reflect the caller's abort. A regression that stopped forwarding
    // the caller signal would leave this false.
    expect((capturedInit!.signal as AbortSignal).aborted).toBe(true);

    resolveFetch!({ ok: true, status: 200, headers: new Headers() });
    await promise;
  });

  it('does not chase a redirect when followRedirects is false', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 302,
      headers: new Headers({ location: 'https://example.com/other' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const resp = await fetchUpstream('https://example.com/x', {
      method: 'POST',
      body: 'a=1',
      followRedirects: false,
    });

    // Returned as the raw 3xx response instead of being followed — the caller
    // sees resp.ok === false and can correctly treat this as a failure,
    // instead of the redirect target silently answering 200 to a request that
    // lost its credentials on the way. This is exactly how the FreshRSS CSRF
    // rejection (302 to the login page) surfaces honestly.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(resp.status).toBe(302);
    expect(resp.ok).toBe(false);
  });

  it('still chases a redirect by default (existing behaviour preserved)', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 302, headers: new Headers({ location: 'https://example.com/final' }) })
      .mockResolvedValueOnce({ ok: true, status: 200, headers: new Headers() });
    vi.stubGlobal('fetch', fetchMock);

    const resp = await fetchUpstream('https://example.com/start');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(resp.status).toBe(200);
  });
});

// The FreshRSS feed-refresh call must be a GET with the master token in the
// query string (FreshRSS rejects the POST form — see actualizeRequest.ts), so
// any log statement that prints a URL is now a credential-leak vector.
describe('redactUrl', () => {
  it('ne garde que l’origine et le chemin', () => {
    expect(redactUrl('https://example.com/i/?c=feed&a=actualize&user=alice&token=s3cr3t-token'))
      .toBe('https://example.com/i/');
    expect(redactUrl('https://example.com/reader/api/0/stream/contents/feed/12?q=recherche%20personnelle#x'))
      .toBe('https://example.com/reader/api/0/stream/contents/feed/12');
  });

  // `?sig=`, `?X-Amz-Signature=`, `?q=` : une liste de paramètres secrets en
  // oublierait toujours un. C'est la requête entière qui ne sort pas.
  it('retire tout paramètre, quel que soit son nom', () => {
    for (const u of ['https://example.com/i/?token=s3cr3t',
                     'https://example.com/i/?TOKEN=s3cr3t&a=x',
                     'https://cdn.example.com/a.jpg?w=800&sig=s3cr3t',
                     'https://cdn.example.com/a.jpg?X-Amz-Signature=s3cr3t',
                     'https://example.com/x?q=s3cr3t']) {
      expect(redactUrl(u), u).not.toContain('s3cr3t');
      expect(redactUrl(u), u).not.toContain('?');
    }
  });

  it('retire aussi un identifiant dans l’URL', () => {
    expect(redactUrl('https://alice:s3cr3t@example.com/x')).toBe('https://example.com/x');
  });

  it('coupe aussi une URL illisible à sa requête, sans jamais lever', () => {
    expect(redactUrl('not a url at all')).toBe('not a url at all');
    expect(redactUrl('https://bad host/x?token=s3cr3t#y')).toBe('https://bad host/x');
    expect(redactUrl('https://bad host/x#s3cr3t')).toBe('https://bad host/x');
  });
});

describe('fetchUpstream logging', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
    delete process.env.PROXY_REWRITES;
  });

  it('never writes a token into the rewrite-fallback warning', async () => {
    vi.resetModules();
    process.env.PROXY_REWRITES = 'https://rss.example.com=http://freshrss:80';
    const { fetchUpstream: fetchU } = await import('./proxy.js');

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED'),
        { cause: { code: 'ECONNREFUSED' } }))
      .mockResolvedValueOnce({ ok: true, status: 200, headers: new Headers() });
    vi.stubGlobal('fetch', fetchMock);

    const resp = await fetchU(
      'https://rss.example.com/i/?c=feed&a=actualize&user=alice&token=s3cr3t-token'
    );

    expect(resp.status).toBe(200);
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls[0].join(' ');
    expect(logged).not.toContain('s3cr3t-token');
    expect(logged).not.toContain('?');
    expect(logged).toContain('http://freshrss/i/');
  });
});

describe('targetBelongsToServer', () => {
  const SERVER = 'https://rss.example.com';

  it('accepts the server\'s own URLs', () => {
    for (const t of [SERVER, `${SERVER}/`, `${SERVER}/api/greader.php/reader/api/0/token`]) {
      expect(targetBelongsToServer(SERVER, t), t).toBe(true);
    }
  });

  it('rejects foreign hosts that merely start with the server URL', () => {
    for (const t of [`${SERVER}.attacker.tld/x`, `${SERVER}@attacker.tld/x`,
                     'https://rss.example.commercial.tld/x', 'http://rss.example.com/x']) {
      expect(targetBelongsToServer(SERVER, t), t).toBe(false);
    }
  });

  it('treats a subpath as a boundary', () => {
    const sub = 'https://rss.example.com/freshrss';
    expect(targetBelongsToServer(sub, `${sub}/api/greader.php`)).toBe(true);
    expect(targetBelongsToServer(sub, sub)).toBe(true);
    expect(targetBelongsToServer(sub, 'https://rss.example.com/freshrss-public/x')).toBe(false);
  });

  it('rejects unparseable input rather than guessing', () => {
    expect(targetBelongsToServer(SERVER, 'not-a-url')).toBe(false);
    expect(targetBelongsToServer('not-a-url', `${SERVER}/x`)).toBe(false);
  });
});

describe('proxyRateLimit', () => {
  it('defaults to a ceiling the offline prefetch never approaches', () => {
    expect(proxyRateLimit({} as NodeJS.ProcessEnv)).toBe(600);
    expect(proxyRateLimit({ FRIRSS_PROXY_RATE_LIMIT: '' } as NodeJS.ProcessEnv)).toBe(600);
  });

  it('honours an operator override', () => {
    expect(proxyRateLimit({ FRIRSS_PROXY_RATE_LIMIT: '50' } as NodeJS.ProcessEnv)).toBe(50);
  });

  it('treats 0 as disabled', () => {
    expect(proxyRateLimit({ FRIRSS_PROXY_RATE_LIMIT: '0' } as NodeJS.ProcessEnv)).toBe(0);
  });

  it('falls back to the default on junk rather than locking the proxy shut', () => {
    for (const raw of ['abc', '-5', '1.5']) {
      expect(proxyRateLimit({ FRIRSS_PROXY_RATE_LIMIT: raw } as NodeJS.ProcessEnv), raw).toBe(600);
    }
  });
});

// ── Aucune branche de `finishError` n'écrit une cible en clair ────────
// Le trou que ce bloc ferme : la branche 503 (`UnresolvedTargetError`)
// journalisait `target` sans le réduire, alors que les deux autres passaient
// par `redactUrl`. `/api/proxy` lui donne l'URL fournie par le client, et le
// préchargement d'images hors ligne y fait passer des URL de CDN signées par
// un `?token=…` : un hoquet de résolveur pendant un balayage écrivait donc en
// clair ce que la MÊME URL, échouant en 502 ou en 403, avait vu retirer.
//
// Aucune branche n'était tenue par un test — pas même celle du 403, pourtant
// correcte. C'est pour cela que la suite n'a rien vu, et c'est pour cela que
// le bloc les parcourt TOUTES plutôt que la seule qui a dérivé.
describe('finishError — la cible journalisée est toujours réduite', () => {
  const SECRET = 'https://cdn.example.com/img/hero.jpg?token=s3cr3t-cdn&w=1200';

  function fakeRes() {
    const seen: { status?: number; body?: unknown } = {};
    const res = {
      status(n: number) { seen.status = n; return res; },
      json(b: unknown) { seen.body = b; return res; },
    };
    return { res: res as unknown as Parameters<typeof finishError>[0], seen };
  }

  const branches: [string, unknown, number][] = [
    ['résolution sans réponse (503)', new UnresolvedTargetError('cdn.example.com'), 503],
    ['cible refusée (403)', new BlockedTargetError('cdn.example.com'), 403],
    ['panne amont (502)', Object.assign(new Error('boom'), { cause: { code: 'ECONNRESET' } }), 502],
  ];

  for (const [label, err, status] of branches) {
    it(`${label} : jamais le secret, toujours le reste`, () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { res, seen } = fakeRes();

      finishError(res, err, SECRET);

      expect(seen.status).toBe(status);
      const logged = [...warn.mock.calls, ...error.mock.calls].map((c) => c.join(' ')).join('\n');
      // La branche journalise — sans quoi le test passerait au vert en ne
      // vérifiant rien du tout.
      expect(logged).toContain('cdn.example.com');
      expect(logged).not.toContain('s3cr3t-cdn');
      // Le chemin survit : un journal réduit reste utile, un journal muet ne
      // l'est pas. La requête, elle, ne sort jamais.
      expect(logged).toContain('/img/hero.jpg');
      expect(logged).not.toContain('w=1200');
      // Et le corps ne nomme toujours pas la cible.
      expect(JSON.stringify(seen.body)).not.toContain('cdn.example.com');
      warn.mockRestore();
      error.mockRestore();
    });
  }

  // Un site qui ne répond plus était le seul échec muet : la ligne d'accès dit
  // `504`, jamais qui. L'origine suffit, le chemin d'une image porte souvent le
  // titre de l'article.
  it('un dépassement de délai (504) nomme le site, et rien de plus', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { res, seen } = fakeRes();

    finishError(res, Object.assign(new Error('timed out'), { name: 'AbortError' }), SECRET);

    expect(seen.status).toBe(504);
    expect(warn.mock.calls).toEqual([['Proxy error:', 'timeout →', 'https://cdn.example.com']]);
    expect(error).not.toHaveBeenCalled();
    warn.mockRestore();
    error.mockRestore();
  });
});

// L'émetteur OIDC est fixé par l'administrateur, pas par un client : en
// split-DNS il se résout en IP privée depuis le conteneur, et la garde le
// refusait (`login_failed` sans explication, sept semaines en prod). L'appelant
// peut donc déclarer un hôte de confiance — CET hôte seulement, et chaque
// saut de redirection reste gardé.
describe('assertTargetSafe — trustedHosts', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('blocks a host that resolves to a private address', async () => {
    vi.mocked(dns.promises.lookup).mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }] as never);
    await expect(assertTargetSafe('https://idp.lan.example/')).rejects.toBeInstanceOf(BlockedTargetError);
  });

  it('lets that same host through when the caller trusts it', async () => {
    vi.mocked(dns.promises.lookup).mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }] as never);
    await expect(assertTargetSafe('https://IDP.lan.example/.well-known/openid-configuration', ['idp.lan.example'])).resolves.toBeUndefined();
  });

  it('trust is per host: another private host stays blocked', async () => {
    vi.mocked(dns.promises.lookup).mockResolvedValueOnce([{ address: '10.0.0.9', family: 4 }] as never);
    await expect(assertTargetSafe('https://other.lan.example/', ['idp.lan.example'])).rejects.toBeInstanceOf(BlockedTargetError);
  });

  it('a trusted host redirecting into the private network is still blocked at the hop', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false, status: 302, headers: new Headers({ location: 'http://10.0.0.9/secret' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchUpstream('https://idp.lan.example/t', { trustedHosts: ['idp.lan.example'] }))
      .rejects.toBeInstanceOf(BlockedTargetError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
