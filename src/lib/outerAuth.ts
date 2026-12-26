import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { isBackendAuthFailure } from './loginErrors';

/**
 * Un proxy d'accès placé DEVANT FriRSS (Cloudflare Access, Authelia,
 * oauth2-proxy…) dont la session a expiré (issue #47).
 *
 * La PWA s'ouvre sur sa coque en cache : le proxy ne voit jamais le document
 * et ne peut pas montrer sa page de connexion. Seuls les appels `/api`
 * l'atteignent, et il les refuse : un 302 vers son hôte de connexion (bloqué
 * par la CSP, erreur réseau sans réponse) ou, avec `X-Requested-With`, un 401.
 * Ni l'un ni l'autre ne se distingue à coup sûr d'une coupure ou d'un 401 de
 * FreshRSS relayé par `/api/proxy`. D'où une sonde : `GET /api/auth/status`,
 * route publique que FriRSS ne refuse ni ne redirige jamais (et que l'écran de
 * connexion appelle déjà : un portail ne l'exempte pas, contrairement à
 * `/api/health` qu'on laisse souvent ouvert aux sondes de supervision). Si
 * elle reçoit un 401, une redirection ou une page (certains portails rendent
 * leur connexion en 200), c'est le proxy : on quitte la coque
 * par une navigation de premier niveau vers `/api/reauth` (hors service
 * worker, et sous `/api/` pour passer par le proxy même s'il ne garde que
 * l'API), qui ramène dans l'app après la connexion.
 *
 * Une seule tentative automatique par onglet tant qu'aucune sonde n'a réussi :
 * un proxy qui refuse encore ne fait jamais recharger FriRSS en boucle. Au-delà,
 * un bandeau le dit, avec un bouton pour relancer la connexion.
 */

/** Cloudflare Access répond alors 401 au lieu d'une redirection (recommandation de Cloudflare). */
export const XHR_HEADERS = { 'X-Requested-With': 'XMLHttpRequest' } as const;
export const PROBE_PATH = '/api/auth/status';
export const REAUTH_PATH = '/api/reauth';
/** Au plus une sonde par période : une rafale d'échecs n'en fait qu'une. */
export const PROBE_COOLDOWN_MS = 30_000;
/** Marque de la tentative en cours, dans le stockage de session de l'onglet. */
export const REAUTH_MARK_KEY = 'frirss_outerAuthReauth';

/**
 * Une page là où l'app attend des données ou le « OK » de FreshRSS ? Le corps
 * seul le dit : PHP annonce son « OK » en `text/html`. `<br` ouvre un
 * avertissement PHP affiché avant une vraie réponse, pas une page.
 */
export function isHtmlPage(data: unknown): boolean {
  if (typeof Blob !== 'undefined' && data instanceof Blob) return /^text\/html\b/i.test(data.type);
  return typeof data === 'string' && /^\uFEFF?\s*<(?!br\b)/i.test(data);
}

/**
 * Un 2xx d'`/api` qui porte une page : la connexion d'un portail, FriRSS n'a
 * rien reçu. La même forme que la redirection bloquée d'un portail (échec
 * réseau sans réponse) : le garde sonde, les copies hors ligne servent, un
 * geste reste en attente.
 */
export class PortalPageError extends AxiosError {
  constructor(config?: InternalAxiosRequestConfig) {
    super('A sign-in page answered instead of FriRSS', AxiosError.ERR_NETWORK, config);
    this.name = 'PortalPageError';
  }
}

/**
 * Cet échec d'appel `/api` peut-il venir d'un proxy placé devant FriRSS ?
 * Une erreur réseau sans réponse (redirection bloquée par la CSP ou CORS) ou
 * un 401 qui n'est pas celui de notre middleware. Notre propre 401 mène à
 * l'écran de connexion de FriRSS (`endsCurrentSession`) : pas ici.
 */
export function suspectsOuterAuth(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; response?: { status?: unknown } };
  if (!e.response) return e.code === 'ERR_NETWORK';
  return e.response.status === 401 && !isBackendAuthFailure(err);
}

/** Ce que la sonde a reçu : `null` quand `fetch` a échoué (hors ligne, hôte injoignable). */
/** `page` : un 2xx qui porte une page, pas l'état de FriRSS. */
export type ProbeResult = { type: string; status: number; page?: boolean } | null;
export type ProbeVerdict = 'outer' | 'ok' | 'unreachable';

const isSuccess = (status: number): boolean => status >= 200 && status < 300;

/** Ce que la réponse à la sonde dit du portail. */
export async function readProbe(res: Response): Promise<ProbeResult> {
  return { type: res.type, status: res.status, page: isSuccess(res.status) && isHtmlPage(await res.text()) };
}

/** 401, redirection ou page = le proxy demande une connexion ; tout le reste n'en relève pas. */
export function probeVerdict(res: ProbeResult): ProbeVerdict {
  if (!res) return 'unreachable';
  if (res.type === 'opaqueredirect' || res.status === 401 || res.page) return 'outer';
  return 'ok';
}

export interface OuterAuthStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export interface OuterAuthDeps {
  probe(): Promise<ProbeResult>;
  /** Navigation de premier niveau. */
  navigate(url: string): void;
  /** Le bandeau « reconnectez-vous », avec son bouton. */
  notify(signIn: () => void): void;
  online(): boolean;
  now(): number;
  /** `location.search` de la page. */
  search(): string;
  /** Stockage de session de l'onglet, `null` s'il n'existe pas. */
  storage: OuterAuthStorage | null;
}

export interface OuterAuthGuard {
  /** Un appel `/api` a échoué : sonder si l'échec peut venir du proxy. */
  noteFailure(err: unknown): Promise<void>;
  /** Au démarrage : de retour d'une tentative, la sonde dit si elle a réussi. */
  resume(): Promise<void>;
}

export function createOuterAuthGuard(deps: OuterAuthDeps): OuterAuthGuard {
  let inFlight: Promise<void> | null = null;
  let lastProbeAt = -Infinity;
  let notified = false;
  // La requête de la page à reprendre au retour (lien d'article, `?local=1`),
  // figée au départ de chaque sonde : un lien dont l'ouverture échoue voit son
  // adresse réécrite en `/` pendant que la sonde court ou avant le geste sur le
  // bouton du bandeau. Une adresse plus récente qui porte sa propre requête la
  // remplace ; une sonde réussie l'oublie.
  let kept = '';

  // `undefined` : stockage illisible ou absent — aucune garde contre une
  // boucle n'est alors possible, donc aucune navigation automatique.
  const readMark = (): string | null | undefined => {
    if (!deps.storage) return undefined;
    try { return deps.storage.get(REAUTH_MARK_KEY); } catch { return undefined; }
  };
  const writeMark = (): boolean => {
    if (!deps.storage) return false;
    try { deps.storage.set(REAUTH_MARK_KEY, String(deps.now())); return true; } catch { return false; }
  };
  const clearMark = () => {
    try { deps.storage?.remove(REAUTH_MARK_KEY); } catch { /* sans gravité */ }
  };

  const signIn = () => {
    writeMark();
    deps.navigate(REAUTH_PATH + kept);
  };

  const onOuter = () => {
    // Pas encore tenté dans cet onglet, et la tentative peut être retenue.
    if (readMark() === null && writeMark()) {
      deps.navigate(REAUTH_PATH + kept);
      return;
    }
    if (notified) return;
    notified = true;
    deps.notify(signIn);
  };

  const probeOnce = async (): Promise<ProbeVerdict> => {
    lastProbeAt = deps.now();
    kept = deps.search() || kept;
    let res: ProbeResult;
    try { res = await deps.probe(); } catch { res = null; }
    const verdict = probeVerdict(res);
    // La garde anti-boucle ne tombe que sur une réponse RÉUSSIE de FriRSS :
    // un 403, un 5xx ou une page du portail entre deux refus ne rouvre pas une
    // navigation automatique.
    if (res && verdict === 'ok' && isSuccess(res.status)) {
      clearMark();
      kept = '';
    }
    return verdict;
  };

  const run = (): Promise<void> => {
    if (!inFlight) {
      inFlight = probeOnce()
        .then((verdict) => { if (verdict === 'outer') onOuter(); })
        .finally(() => { inFlight = null; });
    }
    return inFlight;
  };

  return {
    async noteFailure(err) {
      if (!suspectsOuterAuth(err) || !deps.online()) return;
      if (inFlight) return inFlight;
      if (deps.now() - lastProbeAt < PROBE_COOLDOWN_MS) return;
      return run();
    },
    async resume() {
      const mark = readMark();
      if (mark === null || mark === undefined) return;
      return run();
    },
  };
}
