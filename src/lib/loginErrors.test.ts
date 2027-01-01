import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { LOGIN_DISABLED_MESSAGE, loginErrorKey, registerErrorKey, REGISTER_ERROR_MESSAGES, serverConnectErrorKey, isBackendAuthFailure, BLOCKED_TARGET_MARKER, UNRESOLVED_TARGET_MARKER, UNREADABLE_TARGET_MARKER, BACKEND_AUTH_MARKERS } from './loginErrors';

const httpError = (status: number) => ({ response: { status } });

describe('loginErrorKey', () => {
  it('n’accuse les identifiants que sur un 401', () => {
    expect(loginErrorKey(httpError(401))).toBe('login.errorLogin');
  });

  it('traite un compte désactivé (403) comme un refus d’identifiants', () => {
    expect(loginErrorKey(httpError(403))).toBe('login.errorLogin');
  });

  // Le serveur ne dit « compte désactivé » qu'après le BON mot de passe
  // (`server/routes/auth.ts`) : le dire ici n'apprend rien à qui devine.
  it('un compte désactivé (403 « Account disabled ») le dit, au lieu d’accuser le mot de passe', () => {
    const err = { response: { status: 403, data: { error: LOGIN_DISABLED_MESSAGE } } };
    expect(loginErrorKey(err)).toBe('login.errorDisabled');
  });

  it('le serveur envoie toujours ce texte pour un compte désactivé', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'server/routes/auth.ts'), 'utf8');
    expect(src).toContain(`res.status(403).json({ error: '${LOGIN_DISABLED_MESSAGE}' })`);
  });

  it('un 403 sans ce texte reste un refus d’identifiants', () => {
    expect(loginErrorKey({ response: { status: 403, data: '<html>Forbidden</html>' } })).toBe('login.errorLogin');
    expect(loginErrorKey({ response: { status: 403, data: { error: 'Registration is disabled' } } })).toBe('login.errorLogin');
  });

  it('un 401 garde « identifiants incorrects », même avec un corps étranger', () => {
    expect(loginErrorKey({ response: { status: 401, data: { error: LOGIN_DISABLED_MESSAGE } } })).toBe('login.errorLogin');
  });

  it('reconnaît le texte quand le corps est resté une chaîne', () => {
    expect(loginErrorKey({ response: { status: 403, data: '{"error":"Account disabled"}' } })).toBe('login.errorDisabled');
  });

  it('distingue la limitation de cadence', () => {
    expect(loginErrorKey(httpError(429))).toBe('login.errorTooMany');
  });

  it('n’accuse pas les identifiants sur une erreur serveur', () => {
    expect(loginErrorKey(httpError(500))).toBe('login.errorUnavailable');
    expect(loginErrorKey(httpError(502))).toBe('login.errorUnavailable');
  });

  it('n’accuse pas les identifiants quand le serveur n’a pas répondu', () => {
    expect(loginErrorKey(new Error('Network Error'))).toBe('login.errorUnavailable');
    expect(loginErrorKey(null)).toBe('login.errorUnavailable');
  });

  it('rend des clés qui existent réellement dans les traductions', () => {
    const fr = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'src/locales/fr.json'), 'utf8'));
    const resolves = (key: string) => key.split('.').reduce<unknown>((d, p) => (d as Record<string, unknown>)?.[p], fr);
    for (const k of ['login.errorLogin', 'login.errorDisabled', 'login.errorTooMany', 'login.errorUnavailable']) {
      expect(typeof resolves(k), k).toBe('string');
    }
  });
});

const proxyError = (status: number, data: unknown) => ({ response: { status, data } });

describe('serverConnectErrorKey', () => {
  it('nomme la garde anti-SSRF quand elle a bloqué la cible', () => {
    // Le cas de l’issue #8 : FreshRSS sur une IP privée, PROXY_INTERNAL_HOSTS
    // non défini. Le backend sait pourquoi ; l’écran doit le dire.
    expect(serverConnectErrorKey(proxyError(403, { error: 'Target host not allowed' })))
      .toBe('login.errorServerBlocked');
  });

  it('reconnaît le refus même quand le corps est resté du texte', () => {
    // Selon le responseType, axios rend l’objet JSON ou la chaîne brute.
    expect(serverConnectErrorKey(proxyError(403, '{"error":"Target host not allowed"}')))
      .toBe('login.errorServerBlocked');
  });

  it('n’accuse pas la garde pour un 403 venu de FreshRSS lui-même', () => {
    // Le proxy relaie le statut amont tel quel : un 403 de FreshRSS n’est pas
    // un blocage de la garde, et lui envoyer l’utilisateur régler
    // PROXY_INTERNAL_HOSTS serait la même faute qu’avant, déplacée.
    expect(serverConnectErrorKey(proxyError(403, '<html>Forbidden</html>')))
      .toBe('login.errorServer');
  });

  // ── Panne de résolveur ≠ hôte refusé ──────────────────────────────
  // Les deux se répondaient à l'identique jusqu'au 2026-09-04, et l'écran
  // annonçait donc « cette adresse pointe à l'intérieur de votre réseau » pour
  // un simple paquet DNS perdu pendant l'installation — avec la marche à
  // suivre de PROXY_INTERNAL_HOSTS en prime. Sous musl, une seule tentative de
  // résolution dure déjà les 5 s du plafond du backend : il n'en faut pas plus.
  it('nomme la panne de résolution sans accuser l’hôte', () => {
    expect(serverConnectErrorKey(proxyError(503, { error: 'Target host unresolved' })))
      .toBe('login.errorServerUnresolved');
    expect(serverConnectErrorKey(proxyError(503, '{"error":"Target host unresolved"}')))
      .toBe('login.errorServerUnresolved');
  });

  it('garde le générique pour un 503 qui ne vient pas de la garde', () => {
    // Un 503 relayé depuis FreshRSS (maintenance, amont saturé) n'est pas une
    // panne de résolution : ne rien affirmer vaut mieux que se tromper.
    expect(serverConnectErrorKey(proxyError(503, '<html>Service Unavailable</html>')))
      .toBe('login.errorServer');
  });

  it('laisse le message générique aux causes qu’il n’a pas vérifiées', () => {
    expect(serverConnectErrorKey(proxyError(502, { error: 'Upstream request failed' }))).toBe('login.errorServer');
    expect(serverConnectErrorKey(new Error('Network Error'))).toBe('login.errorServer');
    expect(serverConnectErrorKey(null)).toBe('login.errorServer');
  });

  it('rend une clé qui existe réellement dans les traductions', () => {
    const fr = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'src/locales/fr.json'), 'utf8'));
    const resolves = (key: string) => key.split('.').reduce<unknown>((d, p) => (d as Record<string, unknown>)?.[p], fr);
    for (const k of ['login.errorServer', 'login.errorServerBlocked', 'login.errorServerUnresolved']) {
      expect(typeof resolves(k), k).toBe('string');
    }
  });
});

describe('BLOCKED_TARGET_MARKER', () => {
  it('correspond encore au corps que le backend renvoie', () => {
    // Le front reconnaît le refus de la garde à cette phrase. Elle est écrite
    // des deux côtés d'une frontière que le typage ne traverse pas : si le
    // backend la reformule, l'écran repasse silencieusement au message
    // générique, sans qu'aucun test de comportement ne rougisse.
    const proxy = fs.readFileSync(path.join(process.cwd(), 'server/routes/proxy.ts'), 'utf8');
    expect(proxy).toContain(`{ error: '${BLOCKED_TARGET_MARKER}' }`);
  });
});

// Une espace dans le nom, un port impossible : le message parlait du réseau
// interne et de PROXY_INTERNAL_HOSTS, qui n'y peuvent rien.
describe('UNREADABLE_TARGET_MARKER', () => {
  it('nomme l’adresse, pas le réseau', () => {
    expect(serverConnectErrorKey(proxyError(403, { error: UNREADABLE_TARGET_MARKER }))).toBe('login.errorServerAddress');
    expect(serverConnectErrorKey(proxyError(403, { error: BLOCKED_TARGET_MARKER }))).toBe('login.errorServerBlocked');
  });
  it('correspond encore au corps que le backend renvoie', () => {
    const proxy = fs.readFileSync(path.join(process.cwd(), 'server/routes/proxy.ts'), 'utf8');
    expect(proxy).toContain(`{ error: '${UNREADABLE_TARGET_MARKER}' }`);
  });
});

describe('UNRESOLVED_TARGET_MARKER', () => {
  it('correspond encore au corps que le backend renvoie', () => {
    // Même frontière non typée que ci-dessus : si le backend reformule ce
    // corps, l'écran retombe en silence sur le message générique.
    const proxy = fs.readFileSync(path.join(process.cwd(), 'server/routes/proxy.ts'), 'utf8');
    expect(proxy).toContain(`{ error: '${UNRESOLVED_TARGET_MARKER}' }`);
  });
});

describe('serverConnectErrorKey — identifiants refusés par FreshRSS', () => {
  it('nomme le refus quand FreshRSS a répondu 401', () => {
    // greader.php répond 401 « Unauthorized! » en text/plain, aussi bien pour
    // un mot de passe d'API faux que pour un mot de passe d'API jamais défini.
    expect(serverConnectErrorKey(proxyError(401, 'Unauthorized!')))
      .toBe('login.errorServerCredentials');
  });

  it('n’accuse pas les identifiants quand c’est NOTRE session qui a expiré', () => {
    // /api/proxy répond 401 avant même de joindre FreshRSS si le JWT FriRSS
    // ne vaut plus rien. Envoyer l'utilisateur retaper son mot de passe API
    // serait exactement la faute que ce module existe pour éviter.
    for (const marker of BACKEND_AUTH_MARKERS) {
      expect(serverConnectErrorKey(proxyError(401, { error: marker })), marker)
        .toBe('login.errorServer');
    }
  });

  it('garde le générique pour un nom d’utilisateur inconnu (400)', () => {
    // FreshRSS répond 400 « Bad Request! » — mais notre proxy répond aussi 400
    // pour une cible absente. Deux causes, un statut : on n'en nomme aucune.
    expect(serverConnectErrorKey(proxyError(400, 'Bad Request!'))).toBe('login.errorServer');
  });

  it('rend une clé qui existe réellement dans les traductions', () => {
    const fr = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'src/locales/fr.json'), 'utf8'));
    const resolves = (key: string) => key.split('.').reduce<unknown>((d, p) => (d as Record<string, unknown>)?.[p], fr);
    expect(typeof resolves('login.errorServerCredentials')).toBe('string');
  });
});

describe('BACKEND_AUTH_MARKERS', () => {
  it('couvre encore TOUS les 401 du middleware d’authentification', () => {
    // Le tri se fait par exclusion : un 401 qui n'est pas l'un des nôtres est
    // attribué à FreshRSS. Un quatrième message ajouté dans le middleware sans
    // être listé ici ferait donc accuser les identifiants de l'utilisateur à
    // tort. Ce test est la seule chose qui l'empêche.
    const src = fs.readFileSync(path.join(process.cwd(), 'server/middleware/auth.ts'), 'utf8');
    const found = [...src.matchAll(/status\(401\)\.json\(\{ error: '([^']+)' \}\)/g)].map((m) => m[1]);
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found)).toEqual(new Set(BACKEND_AUTH_MARKERS));
  });
});

describe('isBackendAuthFailure', () => {
  // Deux couches d'authentification sans rapport : le compte FriRSS (JWT sur
  // `/api/*`) et le serveur FreshRSS rattaché. Le proxy relaie le statut amont
  // TEL QUEL, donc un 401 de FreshRSS — session expirée là-bas, mot de passe
  // d'API changé — arrive avec le même statut que l'expiration de NOTRE JWT.
  // Réagir aux deux de la même façon déconnectait de FriRSS pour une panne qui
  // ne le concernait pas.
  it('reconnaît chacun des 401 de notre middleware', () => {
    for (const marker of BACKEND_AUTH_MARKERS) {
      expect(isBackendAuthFailure(proxyError(401, { error: marker })), marker).toBe(true);
      // Selon le `responseType`, axios rend l'objet JSON ou la chaîne brute.
      expect(isBackendAuthFailure(proxyError(401, `{"error":"${marker}"}`)), marker).toBe(true);
    }
  });

  it('n’attribue pas à FriRSS le 401 de FreshRSS', () => {
    expect(isBackendAuthFailure(proxyError(401, 'Unauthorized!'))).toBe(false);
    expect(isBackendAuthFailure(proxyError(401, '<html>401</html>'))).toBe(false);
  });

  it('reste muet sur un corps illisible plutôt que de deviner', () => {
    // `responseType: 'blob'`/`'arraybuffer'` (images, favicons) : le corps
    // n'est pas du texte. Ne rien affirmer ne coûte qu'une requête en erreur ;
    // se tromper coûte la session de l'utilisateur.
    expect(isBackendAuthFailure(proxyError(401, new ArrayBuffer(8)))).toBe(false);
    expect(isBackendAuthFailure(proxyError(401, undefined))).toBe(false);
  });

  it('ignore tout ce qui n’est pas un 401', () => {
    expect(isBackendAuthFailure(proxyError(403, { error: 'Account disabled' }))).toBe(false);
    expect(isBackendAuthFailure(proxyError(500, { error: 'Token required' }))).toBe(false);
    expect(isBackendAuthFailure(new Error('Network Error'))).toBe(false);
    expect(isBackendAuthFailure(null)).toBe(false);
  });
});

// L'inscription affichait le message ANGLAIS du serveur dans les dix langues.
describe('registerErrorKey', () => {
  const http = (status: number, error?: string) => ({ response: { status, data: error ? { error } : {} } });
  it('traduit chaque refus connu du serveur', () => {
    expect(registerErrorKey(http(409, 'Username already taken'))).toBe('login.errorUsernameTaken');
    expect(registerErrorKey(http(403, 'Registration is disabled'))).toBe('login.errorRegistrationClosed');
    expect(registerErrorKey(http(429))).toBe('login.errorTooMany');
    expect(registerErrorKey(http(400, 'Username must be at least 3 characters'))).toBe('login.errorUsernameShort');
    expect(registerErrorKey(http(400, 'Password must be at least 6 characters'))).toBe('login.errorPasswordShort');
    expect(registerErrorKey(http(400, 'A valid email is required'))).toBe('login.errorEmailInvalid');
  });
  it('ne met pas le formulaire en cause sans réponse du serveur', () => {
    expect(registerErrorKey(new Error('Network Error'))).toBe('login.errorUnavailable');
  });
  // Les refus se reconnaissent à leur texte : s'il change côté serveur, le
  // message traduit retomberait en silence sur le générique.
  it('reconnaît des textes que le serveur envoie vraiment', () => {
    // Dans la route d'inscription elle-même : « Password must be at least 6
    // characters » figure aussi dans le changement de mot de passe.
    const src = fs.readFileSync(path.join(__dirname, '../../server/routes/auth.ts'), 'utf8');
    const start = src.indexOf("router.post('/register'");
    const end = src.indexOf('router.', start + 10);
    expect(start).toBeGreaterThan(-1);
    const register = src.slice(start, end);
    for (const m of Object.values(REGISTER_ERROR_MESSAGES)) expect(register).toContain(`'${m}'`);
  });
  it('garde le message générique pour le reste', () => {
    expect(registerErrorKey(http(500, 'Internal server error'))).toBe('login.errorRegister');
    expect(registerErrorKey(http(400, 'Username and password required'))).toBe('login.errorRegister');
  });
});

describe('registerErrorKey — plafond des inscriptions', () => {
  it('distingue le plafond d’une heure de la limite d’essais', () => {
    expect(registerErrorKey({ response: { status: 429, data: { code: 'too_many_accounts' } } })).toBe('login.errorTooManyAccounts');
    expect(registerErrorKey({ response: { status: 429 } })).toBe('login.errorTooMany');
  });
});
