/** Texte du 403 de `POST /api/auth/login` pour un compte désactivé. */
export const LOGIN_DISABLED_MESSAGE = 'Account disabled';

/**
 * Clé i18n décrivant un échec de connexion.
 *
 * L'écran affirmait « identifiants incorrects » pour TOUTE panne : un 429, un
 * 500 ou une coupure réseau donnaient le même message qu'un mot de passe
 * erroné. Le message accusait une cause qu'il n'avait pas vérifiée, et envoyait
 * l'utilisateur retaper indéfiniment un mot de passe pourtant juste.
 *
 * Seul un 401 dit réellement « ces identifiants ne conviennent pas ».
 */
export function loginErrorKey(err: unknown): string {
  const res = (err as { response?: { status?: number; data?: unknown } })?.response;
  const status = res?.status;
  // Le serveur ne l'émet qu'après le bon mot de passe : accuser « identifiants
  // incorrects » renvoyait retaper un mot de passe juste.
  if (status === 403 && bodyText(res?.data).includes(LOGIN_DISABLED_MESSAGE)) return 'login.errorDisabled';
  if (status === 401 || status === 403) return 'login.errorLogin';
  if (status === 429) return 'login.errorTooMany';
  return 'login.errorUnavailable';
}

/**
 * Refus de `POST /api/auth/register` (`server/routes/auth.ts`), reconnus à
 * leur texte. Le formulaire affichait ce texte ANGLAIS tel quel, dans les dix
 * langues. Un test vérifie que le serveur les envoie toujours.
 */
export const REGISTER_ERROR_MESSAGES = {
  usernameShort: 'Username must be at least 3 characters',
  passwordShort: 'Password must be at least 6 characters',
  emailInvalid: 'A valid email is required',
} as const;

/** Clé i18n de l'échec d'une inscription. */
export function registerErrorKey(err: unknown): string {
  const res = (err as { response?: { status?: number; data?: { error?: unknown; code?: unknown } } })?.response;
  const status = res?.status;
  if (!status) return 'login.errorUnavailable';
  if (status === 409) return 'login.errorUsernameTaken';
  if (status === 403) return 'login.errorRegistrationClosed';
  // Plafond des inscriptions réussies, sur une heure : « quelques minutes »
  // faisait réessayer pour le même refus.
  if (status === 429) return res?.data?.code === 'too_many_accounts' ? 'login.errorTooManyAccounts' : 'login.errorTooMany';
  const msg = res?.data?.error;
  if (msg === REGISTER_ERROR_MESSAGES.usernameShort) return 'login.errorUsernameShort';
  if (msg === REGISTER_ERROR_MESSAGES.passwordShort) return 'login.errorPasswordShort';
  if (msg === REGISTER_ERROR_MESSAGES.emailInvalid) return 'login.errorEmailInvalid';
  return 'login.errorRegister';
}

/**
 * Marqueur renvoyé par la garde anti-SSRF du proxy quand elle refuse une
 * cible (`server/routes/proxy.ts`). Le corps est notre propre JSON, jamais
 * celui de FreshRSS : c'est ce qui permet de distinguer notre refus d'un 403
 * relayé depuis l'amont, puisque le proxy transmet le statut amont tel quel.
 */
export const BLOCKED_TARGET_MARKER = 'Target host not allowed';

/**
 * Marqueur du 503 émis quand le RÉSOLVEUR n'a pas répondu — panne de
 * disponibilité, pas refus de cible (`UnresolvedTargetError`, même fichier).
 *
 * Les deux se répondaient à l'identique jusqu'au 2026-09-04, et l'écran
 * annonçait donc « cette adresse pointe à l'intérieur de votre réseau, FriRSS
 * l'a bloquée » pour un simple hoquet DNS pendant l'installation — avec la
 * marche à suivre de `PROXY_INTERNAL_HOSTS`, envoyant chercher le défaut là où
 * il n'est pas. Un paquet perdu suffit : sous musl, une seule tentative de
 * résolution dure déjà cinq secondes, le plafond du backend.
 */
export const UNRESOLVED_TARGET_MARKER = 'Target host unresolved';

/** Marqueur du 403 d'une adresse illisible : une espace, un port impossible (`UnreadableTargetError`, même fichier). */
export const UNREADABLE_TARGET_MARKER = 'Target address unreadable';

/**
 * Messages des 401 émis par NOTRE middleware d'authentification
 * (`server/middleware/auth.ts`), avant que la requête n'atteigne FreshRSS.
 *
 * Le tri des 401 se fait par exclusion — voir `serverConnectErrorKey`.
 */
export const BACKEND_AUTH_MARKERS = ['Token required', 'Session expired', 'Invalid token'];

/**
 * Ce 401 est-il le NÔTRE, c'est-à-dire celui de `server/middleware/auth.ts` ?
 *
 * FriRSS a deux couches d'authentification sans rapport : le compte FriRSS (un
 * JWT qui protège `/api/*`) et le serveur FreshRSS rattaché (API Google
 * Reader). Le proxy relaie le **statut amont tel quel**, donc un 401 de
 * FreshRSS — session expirée là-bas, mot de passe d'API changé — arrive avec
 * le même statut que l'expiration de notre JWT. L'intercepteur de
 * `src/api/client.ts` déconnectait sur les deux : une panne d'une couche
 * fermait la session de l'autre.
 *
 * Seuls nos propres messages font foi. Un corps illisible (`responseType`
 * binaire des images et des favicons) ou inconnu n'est PAS attribué à FriRSS :
 * ne rien affirmer coûte une requête en erreur, se tromper coûte la session.
 */
export function isBackendAuthFailure(err: unknown): boolean {
  const res = (err as { response?: { status?: number; data?: unknown } })?.response;
  if (res?.status !== 401) return false;
  const body = bodyText(res.data);
  return BACKEND_AUTH_MARKERS.some((m) => body.includes(m));
}

/** `server/middleware/auth.ts` : la base en panne, la session n'a pas pu être vérifiée. */
export const SESSION_CHECK_MARKER = 'Session check failed';

/** FriRSS n'a pas pu vérifier la session : la demande n'a pas été essayée. */
export function couldNotCheckSession(res: { status?: number; data?: unknown }): boolean {
  return res.status === 503 && bodyText(res.data).includes(SESSION_CHECK_MARKER);
}

/**
 * Notre 401, ET pour la session en place : le jeton envoyé avec la requête
 * est celui du store au moment de la réponse. Une requête partie avec le jeton
 * de A peut répondre après qu'un autre a été posé (retour SSO pendant les
 * réessais de `getMe`, jeton renouvelé) : ce 401 parle de A, pas de la
 * session ouverte depuis, qu'il ne doit pas fermer.
 */
export function endsCurrentSession(err: unknown, currentToken: string | null): boolean {
  return isBackendAuthFailure(err) && sentToken(err) === currentToken;
}

/** Le jeton porté par l'en-tête `Authorization` de la requête, ou `null`. */
function sentToken(err: unknown): string | null {
  const headers = (err as { config?: { headers?: unknown } })?.config?.headers as
    { get?: (name: string) => unknown; Authorization?: unknown } | undefined;
  const value = typeof headers?.get === 'function' ? headers.get('Authorization') : headers?.Authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7) : null;
}

/** Corps de réponse rendu en texte, que axios l'ait parsé ou non. */
function bodyText(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data && typeof data === 'object') {
    const err = (data as { error?: unknown }).error;
    if (typeof err === 'string') return err;
  }
  return '';
}

/**
 * Clé i18n décrivant l'échec d'un rattachement de serveur FreshRSS.
 *
 * L'écran affichait « connexion au serveur impossible » pour toute panne, y
 * compris celle que le backend savait nommer précisément : héberger FreshRSS
 * sur une IP privée fait refuser la cible par la garde anti-SSRF, et rien ne
 * disait que `PROXY_INTERNAL_HOSTS` existait. Le cas majoritaire de
 * l'auto-hébergement produisait le message le moins exploitable.
 *
 * Seul notre propre refus est nommé. Tout le reste — 401 de FreshRSS, hôte
 * injoignable, coupure réseau — garde le message générique : mieux vaut ne
 * rien affirmer que d'accuser une cause non vérifiée.
 */
export function serverConnectErrorKey(err: unknown): string {
  const res = (err as { response?: { status?: number; data?: unknown } })?.response;
  if (res?.status === 403 && bodyText(res.data).includes(BLOCKED_TARGET_MARKER)) {
    return 'login.errorServerBlocked';
  }
  if (res?.status === 403 && bodyText(res.data).includes(UNREADABLE_TARGET_MARKER)) {
    return 'login.errorServerAddress';
  }
  // Le résolveur n'a pas répondu : c'est une panne, et le dire évite d'accuser
  // l'adresse saisie d'un refus qui n'a pas eu lieu.
  if (res?.status === 503 && bodyText(res.data).includes(UNRESOLVED_TARGET_MARKER)) {
    return 'login.errorServerUnresolved';
  }
  // Un 401 vient soit de FreshRSS (greader.php répond « Unauthorized! » pour un
  // mot de passe d'API faux **comme** pour un mot de passe jamais défini), soit
  // de notre propre middleware si le JWT FriRSS a expiré. Le second cas est
  // écarté par ses marqueurs plutôt que le premier reconnu par les siens : les
  // nôtres sont dans ce dépôt, donc vérifiables contre la dérive, alors qu'une
  // reformulation côté FreshRSS nous échapperait — et se tromper de sens ferait
  // accuser le mot de passe de l'utilisateur quand c'est sa session qui a fondu.
  if (res?.status === 401) {
    const body = bodyText(res.data);
    if (!BACKEND_AUTH_MARKERS.some((m) => body.includes(m))) {
      return 'login.errorServerCredentials';
    }
  }
  return 'login.errorServer';
}
