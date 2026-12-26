import { describe, it, expect, vi } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';
import {
  createOuterAuthGuard,
  probeVerdict,
  readProbe,
  suspectsOuterAuth,
  PROBE_COOLDOWN_MS,
  REAUTH_PATH,
  type OuterAuthDeps,
  type ProbeResult,
} from './outerAuth';
import { BACKEND_AUTH_MARKERS } from './loginErrors';

// Issue #47 : FriRSS derrière un proxy d'accès (Cloudflare Access sur tout
// l'hôte, `/api/*` compris). Quand la session du PROXY expire, chaque appel
// `/api` reçoit un 302 vers l'hôte de connexion (bloqué par la CSP) ou, avec
// `X-Requested-With`, un 401 qui n'est pas le nôtre. La PWA restait sur sa
// coque en cache, sans jamais montrer la page de connexion du proxy.

const httpError = (status: number, data: unknown = '') =>
  new AxiosError('fail', 'ERR_BAD_REQUEST', { headers: new AxiosHeaders() }, null, {
    status, statusText: '', data, headers: {}, config: { headers: new AxiosHeaders() },
  } as never);
const codeError = (code: string) => new AxiosError('fail', code, { headers: new AxiosHeaders() });

describe('suspectsOuterAuth — quels échecs méritent la sonde', () => {
  it('un 401 qui n’est pas le nôtre (Access avec X-Requested-With) : oui', () => {
    expect(suspectsOuterAuth(httpError(401, ''))).toBe(true);
    expect(suspectsOuterAuth(httpError(401, '<html>Unauthorized</html>'))).toBe(true);
  });

  it('une erreur réseau sans réponse (302 vers un autre hôte bloqué par la CSP) : oui', () => {
    expect(suspectsOuterAuth(codeError('ERR_NETWORK'))).toBe(true);
  });

  // Forme 1 : le 401 de NOTRE middleware ferme la session FriRSS et mène à
  // l'écran de connexion de FriRSS. Ce n'est pas le proxy : pas de sonde.
  it('notre propre 401 (session FriRSS expirée) : non', () => {
    for (const marker of BACKEND_AUTH_MARKERS) {
      expect(suspectsOuterAuth(httpError(401, { error: marker })), marker).toBe(false);
    }
  });

  it('requête annulée, délai dépassé, autres statuts : non', () => {
    expect(suspectsOuterAuth(codeError('ERR_CANCELED'))).toBe(false);
    expect(suspectsOuterAuth(codeError('ECONNABORTED'))).toBe(false);
    expect(suspectsOuterAuth(codeError('ETIMEDOUT'))).toBe(false);
    for (const status of [400, 403, 404, 429, 500, 502, 503, 504]) {
      expect(suspectsOuterAuth(httpError(status)), String(status)).toBe(false);
    }
  });

  it('une valeur qui n’est pas une erreur axios : non', () => {
    expect(suspectsOuterAuth(null)).toBe(false);
    expect(suspectsOuterAuth(new Error('x'))).toBe(false);
  });
});

describe('probeVerdict — ce que dit `GET /api/auth/status`', () => {
  // FriRSS ne répond JAMAIS 401 ni 302 à `/api/auth/status` (route publique) : si
  // c'est le cas, quelqu'un devant lui refuse la requête.
  it('redirection opaque ou 401 : le proxy devant FriRSS demande une connexion', () => {
    expect(probeVerdict({ type: 'opaqueredirect', status: 0 })).toBe('outer');
    expect(probeVerdict({ type: 'basic', status: 401 })).toBe('outer');
  });

  it('200 : FriRSS répond, ce n’était pas le proxy', () => {
    expect(probeVerdict({ type: 'basic', status: 200 })).toBe('ok');
  });

  // Forme : FriRSS arrêté derrière son reverse proxy (502), base en panne
  // (503). Une connexion n'y changerait rien.
  it('5xx ou 403 : rien à faire', () => {
    for (const status of [403, 500, 502, 503, 504]) {
      expect(probeVerdict({ type: 'basic', status }), String(status)).toBe('ok');
    }
  });

  // Certains portails rendent leur page de connexion en 200 : FriRSS, lui, ne
  // répond jamais par une page à cette route.
  it('200 qui porte une page : le portail demande une connexion', async () => {
    const page = await readProbe(new Response('<!DOCTYPE html><html></html>', { status: 200 }));
    expect(page).toMatchObject({ status: 200, page: true });
    expect(probeVerdict(page)).toBe('outer');
  });

  it('200 de FriRSS, page d’erreur 502 du proxy inverse : pas le portail', async () => {
    const ok = await readProbe(new Response(JSON.stringify({ hasUsers: true, loginAnimation: '<html>' }), { status: 200 }));
    expect(probeVerdict(ok)).toBe('ok');
    const down = await readProbe(new Response('<html><h1>502 Bad Gateway</h1></html>', { status: 502 }));
    expect(probeVerdict(down)).toBe('ok');
  });

  it('pas de réponse (hors ligne) : injoignable', () => {
    expect(probeVerdict(null)).toBe('unreachable');
  });
});

/** Un garde câblé sur des doubles, pour observer navigations et bandeaux. */
function harness(opts: {
  probe?: ProbeResult | (() => Promise<ProbeResult>);
  online?: boolean;
  storage?: 'ok' | 'none';
  search?: string | (() => string);
} = {}) {
  const store = new Map<string, string>();
  let clock = 1_000_000;
  const probe = vi.fn(async (): Promise<ProbeResult> => {
    const p = opts.probe === undefined ? { type: 'basic', status: 401 } : opts.probe;
    return typeof p === 'function' ? p() : p;
  });
  const navigate = vi.fn();
  const notify = vi.fn();
  const deps: OuterAuthDeps = {
    probe,
    navigate,
    notify,
    online: () => opts.online ?? true,
    now: () => clock,
    search: () => (typeof opts.search === 'function' ? opts.search() : opts.search ?? ''),
    storage: opts.storage === 'none'
      ? null
      : {
          get: (k) => store.get(k) ?? null,
          set: (k, v) => { store.set(k, v); },
          remove: (k) => { store.delete(k); },
        },
  };
  const guard = createOuterAuthGuard(deps);
  return { guard, probe, navigate, notify, store, tick: (ms: number) => { clock += ms; } };
}

const foreign401 = () => httpError(401, '');

describe('createOuterAuthGuard — la reconnexion au proxy, une fois', () => {
  // L'anomalie : le proxy refuse, l'app doit quitter sa coque pour la page de
  // connexion du proxy (navigation de premier niveau, hors service worker).
  it('le proxy refuse : une navigation de premier niveau vers le point de rebond', async () => {
    const h = harness({ probe: { type: 'basic', status: 401 } });
    await h.guard.noteFailure(foreign401());
    expect(h.probe).toHaveBeenCalledTimes(1);
    expect(h.navigate).toHaveBeenCalledWith(REAUTH_PATH);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('302 vers la connexion (redirection opaque) : la même navigation', async () => {
    const h = harness({ probe: { type: 'opaqueredirect', status: 0 } });
    await h.guard.noteFailure(new AxiosError('x', 'ERR_NETWORK', { headers: new AxiosHeaders() }));
    expect(h.navigate).toHaveBeenCalledWith(REAUTH_PATH);
  });

  // Forme : un lien d'article ou `?local=1` ne doit pas se perdre en route.
  it('la requête de la page part avec la navigation (lien d’article, ?local=1)', async () => {
    const h = harness({ search: '?server=2&article=abc' });
    await h.guard.noteFailure(foreign401());
    expect(h.navigate).toHaveBeenCalledWith(`${REAUTH_PATH}?server=2&article=abc`);
    const l = harness({ search: '?local=1' });
    await l.guard.noteFailure(foreign401());
    expect(l.navigate).toHaveBeenCalledWith(`${REAUTH_PATH}?local=1`);
  });

  // Forme 2 : le 401 de FreshRSS relayé par `/api/proxy` (mot de passe d'API
  // faux) — FriRSS répond à la sonde : aucune navigation, aucun bandeau.
  it('le 401 de FreshRSS : la sonde répond 200, rien ne se passe', async () => {
    const h = harness({ probe: { type: 'basic', status: 200 } });
    await h.guard.noteFailure(httpError(401, 'Unauthorized!'));
    expect(h.probe).toHaveBeenCalledTimes(1);
    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });

  // Forme 3 : mauvais identifiants FriRSS, « mot de passe actuel incorrect ».
  it('un mauvais mot de passe FriRSS : rien ne se passe', async () => {
    const h = harness({ probe: { type: 'basic', status: 200 } });
    await h.guard.noteFailure(httpError(401, { error: 'Invalid credentials' }));
    await h.guard.noteFailure(httpError(401, { error: 'Current password is incorrect' }));
    expect(h.navigate).not.toHaveBeenCalled();
  });

  // Forme 1 bis : notre propre 401 ne sonde même pas.
  it('notre propre 401 : pas de sonde', async () => {
    const h = harness();
    await h.guard.noteFailure(httpError(401, { error: 'Session expired' }));
    expect(h.probe).not.toHaveBeenCalled();
    expect(h.navigate).not.toHaveBeenCalled();
  });

  // Forme 4 : hors ligne. La coque et la lecture hors ligne doivent continuer
  // sans le moindre rechargement.
  it('hors ligne : ni sonde ni navigation', async () => {
    const h = harness({ online: false });
    await h.guard.noteFailure(new AxiosError('x', 'ERR_NETWORK', { headers: new AxiosHeaders() }));
    expect(h.probe).not.toHaveBeenCalled();
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('en ligne mais injoignable (la sonde échoue) : rien', async () => {
    const h = harness({ probe: null });
    await h.guard.noteFailure(new AxiosError('x', 'ERR_NETWORK', { headers: new AxiosHeaders() }));
    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });

  // Forme 5 : une rafale d'échecs (toutes les requêtes du démarrage) ne fait
  // qu'une sonde, et pas plus d'une par période.
  it('une rafale d’échecs : une seule sonde, puis une pause', async () => {
    const h = harness({ probe: { type: 'basic', status: 200 } });
    await Promise.all([1, 2, 3, 4, 5].map(() => h.guard.noteFailure(foreign401())));
    expect(h.probe).toHaveBeenCalledTimes(1);
    await h.guard.noteFailure(foreign401());
    expect(h.probe).toHaveBeenCalledTimes(1);
    h.tick(PROBE_COOLDOWN_MS + 1);
    await h.guard.noteFailure(foreign401());
    expect(h.probe).toHaveBeenCalledTimes(2);
  });

  // Une page en 200 est un refus, pas une réponse saine : effacer la marque à
  // ce moment rouvrait une navigation à chaque chargement, sans fin.
  it('page de connexion en 200 : une navigation, puis le message, jamais de boucle', async () => {
    const h = harness({ probe: { type: 'basic', status: 200, page: true } });
    await h.guard.noteFailure(new AxiosError('x', 'ERR_NETWORK', { headers: new AxiosHeaders() }));
    expect(h.navigate).toHaveBeenCalledTimes(1);
    for (let load = 0; load < 3; load++) {
      const again = createOuterAuthGuard({ ...depsOf(h), navigate: h.navigate, notify: h.notify });
      await again.resume();
      await again.noteFailure(foreign401());
    }
    expect(h.navigate).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledTimes(3); // une fois par chargement
  });

  // Forme 6 : un proxy qui refuse encore après la connexion ne doit JAMAIS
  // faire recharger FriRSS sans fin. Une tentative, puis un bandeau clair.
  it('le proxy refuse encore au retour : pas de seconde navigation, un bandeau', async () => {
    const h = harness();
    await h.guard.noteFailure(foreign401());
    expect(h.navigate).toHaveBeenCalledTimes(1);
    // Retour sur la page (même onglet, même stockage de session) : nouveau garde.
    const again = createOuterAuthGuard({ ...depsOf(h), navigate: h.navigate, notify: h.notify });
    await again.resume();
    await again.noteFailure(foreign401());
    expect(h.navigate).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledTimes(1);
    // Le bouton du bandeau, lui, relance la connexion (geste volontaire).
    const signIn = h.notify.mock.calls[0][0] as () => void;
    signIn();
    expect(h.navigate).toHaveBeenCalledTimes(2);
    expect(h.navigate).toHaveBeenLastCalledWith(REAUTH_PATH);
  });

  it('le bandeau ne se répète pas à chaque échec', async () => {
    const h = harness({ storage: 'none' });
    await h.guard.noteFailure(foreign401());
    h.tick(PROBE_COOLDOWN_MS + 1);
    await h.guard.noteFailure(foreign401());
    expect(h.notify).toHaveBeenCalledTimes(1);
  });

  // Forme 7 : sans stockage de session (navigation privée stricte), aucune
  // garde contre une boucle : jamais de navigation automatique.
  it('sans stockage de session : bandeau seulement, aucune navigation automatique', async () => {
    const h = harness({ storage: 'none' });
    await h.guard.noteFailure(foreign401());
    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.notify).toHaveBeenCalledTimes(1);
  });

  // Forme 8 : après une reconnexion réussie, la prochaine expiration (des
  // jours plus tard, même onglet) doit retrouver la navigation automatique.
  it('retour réussi : la marque tombe, la prochaine expiration renavigue', async () => {
    const h = harness();
    await h.guard.noteFailure(foreign401());
    expect(h.navigate).toHaveBeenCalledTimes(1);
    const back = createOuterAuthGuard({ ...depsOf(h), probe: async () => ({ type: 'basic', status: 200 }) });
    await back.resume();
    expect(h.store.size).toBe(0);
    const later = createOuterAuthGuard(depsOf(h));
    await later.noteFailure(foreign401());
    expect(h.navigate).toHaveBeenCalledTimes(2);
  });

  it('au démarrage sans marque : aucune sonde', async () => {
    const h = harness();
    await h.guard.resume();
    expect(h.probe).not.toHaveBeenCalled();
  });

  it('un stockage qui lève (quota, navigation privée) ne casse rien', async () => {
    const h = harness();
    const throwing = {
      get: () => { throw new Error('denied'); },
      set: () => { throw new Error('denied'); },
      remove: () => { throw new Error('denied'); },
    };
    const g = createOuterAuthGuard({ ...depsOf(h), storage: throwing });
    await expect(g.resume()).resolves.toBeUndefined();
    await expect(g.noteFailure(foreign401())).resolves.toBeUndefined();
    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.notify).toHaveBeenCalledTimes(1);
  });

  it('une sonde qui lève est un échec réseau, jamais une exception', async () => {
    const h = harness({ probe: () => Promise.reject(new TypeError('Failed to fetch')) });
    await expect(h.guard.noteFailure(foreign401())).resolves.toBeUndefined();
    expect(h.navigate).not.toHaveBeenCalled();
  });
});

// Relecture, mineur 1 : un lien d'article dont l'ouverture échoue voit son
// adresse réécrite en `/` (`useArticleLink`, article nul) pendant que la sonde
// court, ou avant le geste sur le bouton du bandeau. La requête à garder se
// fige au premier échec, pas au moment de partir.
describe('createOuterAuthGuard — le lien d’article survit à la réécriture de l’adresse', () => {
  const deferred = () => {
    let resolve!: (r: ProbeResult) => void;
    const promise = new Promise<ProbeResult>((r) => { resolve = r; });
    return { promise, resolve };
  };

  it('chemin automatique : l’adresse passe à `/` avant la réponse de la sonde', async () => {
    let address = '?server=2&article=abc';
    const answer = deferred();
    const h = harness({ search: () => address, probe: () => answer.promise });
    const pending = h.guard.noteFailure(foreign401());
    address = '';
    answer.resolve({ type: 'basic', status: 401 });
    await pending;
    expect(h.navigate).toHaveBeenCalledWith(`${REAUTH_PATH}?server=2&article=abc`);
  });

  it('bouton du bandeau : l’adresse a été réécrite entre l’échec et le geste', async () => {
    let address = '?server=2&article=abc';
    const h = harness({ search: () => address, storage: 'none' });
    await h.guard.noteFailure(foreign401());
    expect(h.notify).toHaveBeenCalledTimes(1);
    address = '';
    (h.notify.mock.calls[0][0] as () => void)();
    expect(h.navigate).toHaveBeenCalledWith(`${REAUTH_PATH}?server=2&article=abc`);
  });

  it('au retour (démarrage), la requête du lien est gardée pour le bouton', async () => {
    let address = '?article=abc';
    const h = harness({ search: () => address });
    h.store.set('frirss_outerAuthReauth', '1');
    await h.guard.resume();
    expect(h.notify).toHaveBeenCalledTimes(1);
    address = '';
    (h.notify.mock.calls[0][0] as () => void)();
    expect(h.navigate).toHaveBeenCalledWith(`${REAUTH_PATH}?article=abc`);
  });

  it('une adresse plus récente avec sa propre requête l’emporte', async () => {
    let address = '?article=abc';
    const h = harness({ search: () => address, storage: 'none' });
    await h.guard.noteFailure(foreign401());
    address = '?article=def';
    h.tick(PROBE_COOLDOWN_MS + 1);
    await h.guard.noteFailure(foreign401());
    (h.notify.mock.calls[0][0] as () => void)();
    expect(h.navigate).toHaveBeenCalledWith(`${REAUTH_PATH}?article=def`);
  });

  it('après une sonde réussie, l’ancienne requête n’est plus reprise', async () => {
    let address = '?article=abc';
    let status = 200;
    const h = harness({ search: () => address, probe: async () => ({ type: 'basic', status }) });
    await h.guard.noteFailure(foreign401());
    address = '';
    status = 401;
    h.tick(PROBE_COOLDOWN_MS + 1);
    await h.guard.noteFailure(foreign401());
    expect(h.navigate).toHaveBeenCalledWith(REAUTH_PATH);
  });
});

// Relecture, mineur 3 : la marque anti-boucle ne tombe que sur une sonde
// RÉUSSIE (2xx). Un 403 ou un 5xx du bord du portail, entre deux refus, ne
// doit pas rouvrir une navigation automatique.
describe('createOuterAuthGuard — la marque ne tombe que sur une sonde réussie', () => {
  for (const status of [403, 500, 502, 503]) {
    it(`sonde ${status} au retour : la marque reste, pas de seconde navigation`, async () => {
      const h = harness();
      await h.guard.noteFailure(foreign401());
      expect(h.navigate).toHaveBeenCalledTimes(1);
      const back = createOuterAuthGuard({ ...depsOf(h), probe: async () => ({ type: 'basic', status }) });
      await back.resume();
      expect(h.store.size).toBe(1);
      const later = createOuterAuthGuard(depsOf(h));
      await later.noteFailure(foreign401());
      expect(h.navigate).toHaveBeenCalledTimes(1);
      expect(h.notify).toHaveBeenCalledTimes(1);
    });
  }

  it('sonde 204 : la marque tombe', async () => {
    const h = harness();
    await h.guard.noteFailure(foreign401());
    const back = createOuterAuthGuard({ ...depsOf(h), probe: async () => ({ type: 'basic', status: 204 }) });
    await back.resume();
    expect(h.store.size).toBe(0);
  });
});

/** Les dépendances d'un harnais, pour simuler un rechargement de la page. */
function depsOf(h: ReturnType<typeof harness>): OuterAuthDeps {
  return {
    probe: h.probe,
    navigate: h.navigate,
    notify: h.notify,
    online: () => true,
    now: () => 2_000_000,
    search: () => '',
    storage: {
      get: (k) => h.store.get(k) ?? null,
      set: (k, v) => { h.store.set(k, v); },
      remove: (k) => { h.store.delete(k); },
    },
  };
}
