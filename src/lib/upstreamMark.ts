import { writeLocal } from './localStore';
import { isBackendAuthFailure } from './loginErrors';

/**
 * Qui a refusé : FreshRSS, ou un proxy d'accès placé devant FriRSS ?
 *
 * `/api/proxy` relaie le statut de FreshRSS tel quel. Un portail (Cloudflare
 * Access…) dont la session a expiré répond aussi 401, sur la même adresse, et
 * l'app conseillait alors de changer un mot de passe d'API qui était bon. Le
 * serveur marque donc chaque réponse de `/api/proxy` : `1`, elle vient de
 * FreshRSS ; `0`, de FriRSS lui-même. Sans marque : elle n'a pas atteint
 * FriRSS… ou ce serveur est plus ancien, ou un proxy inverse retire l'en-tête.
 * D'où la mémoire : un 401 sans marque n'innocente FreshRSS que si ce serveur
 * a déjà marqué ses réponses. Sinon, le comportement d'avant.
 *
 * Gardée dans le navigateur : le second refus d'un portail arrive juste après
 * le rechargement qui suit le premier, avant toute réponse marquée.
 */
export const UPSTREAM_MARK_HEADER = 'x-frirss-upstream';
const MEMORY_KEY = 'frirss_upstreamMark';

/** Pour quand le stockage est bloqué : la session s'en souvient au moins. */
let known: boolean | null = null;

function serverMarks(): boolean {
  if (known !== null) return known;
  try { return localStorage.getItem(MEMORY_KEY) === '1'; } catch { return false; }
}

function remember(marks: boolean): void {
  if (serverMarks() === marks) return;
  known = marks;
  writeLocal(MEMORY_KEY, marks ? '1' : '0'); // stockage bloqué : `known` suffit à la session
}

interface Answer { status?: number; headers?: unknown; data?: unknown }

function markOf(answer: Answer | undefined): string | null {
  const headers = answer?.headers as { get?: (name: string) => unknown; [name: string]: unknown } | undefined;
  const value = typeof headers?.get === 'function' ? headers.get(UPSTREAM_MARK_HEADER) : headers?.[UPSTREAM_MARK_HEADER];
  return typeof value === 'string' && value ? value : null;
}

/** Cette réponse de `/api/proxy` est-elle passée par FriRSS ? Faux sans marque : on n'en sait rien. */
export const hasUpstreamMark = (answer: Answer | undefined): boolean => markOf(answer) !== null;

/** Une réponse de `/api/proxy` qui n'est pas passée par FriRSS, alors qu'il marque les siennes. */
export const cameFromOutside = (answer: Answer): boolean => !hasUpstreamMark(answer) && serverMarks();

/** Pareil, ou relayée par FriRSS sans être de lui (`1`). */
export const notFromFrirss = (answer: Answer): boolean => markOf(answer) !== '0' && serverMarks();

/** Du JSON, qu'axios a déjà lu : ni une page HTML, ni un texte. */
const isData = (answer: Answer): boolean => typeof answer.data === 'object' && answer.data !== null && !(answer.data instanceof Blob) && !(answer.data instanceof ArrayBuffer);

/**
 * Une réponse de `/api/proxy` vient d'arriver. Marquée : ce serveur marque.
 * Des données (JSON) sans marque : il ne marque pas, ou plus. Un échec sans
 * marque ne dit rien, une page non plus : c'est peut-être le portail, qui rend
 * parfois sa connexion en 200.
 */
export function noteProxyAnswer(answer: Answer | undefined): void {
  if (markOf(answer) !== null) remember(true);
  else if (typeof answer?.status === 'number' && answer.status >= 200 && answer.status < 300 && isData(answer)) remember(false);
}

/** Un 401 qui vient de FreshRSS lui-même : son mot de passe d'API est à revoir. */
export function isFreshrssRefusal(err: unknown): boolean {
  const answer = (err as { response?: Answer } | null)?.response;
  if (answer?.status !== 401 || isBackendAuthFailure(err)) return false;
  return markOf(answer) === '1' || !serverMarks();
}

/** Un 401 qui n'a pas atteint FriRSS : rien n'a été demandé à FreshRSS. */
export function isOuterRefusal(err: unknown): boolean {
  const answer = (err as { response?: Answer } | null)?.response;
  return answer?.status === 401 && !isBackendAuthFailure(err) && markOf(answer) === null && serverMarks();
}

/** Pour les tests. */
export function __resetUpstreamMarkForTests(): void { known = null; }
