import { couldNotCheckSession } from './loginErrors';
import { cameFromOutside, notFromFrirss } from './upstreamMark';

/** Article-level actions that survive being made offline. */
export type QueuedActionType = 'read' | 'star' | 'readLater' | 'label';

export interface QueuedAction {
  /** articleId + type (+ label), so repeats collapse onto one another. */
  key: string;
  articleId: string;
  type: QueuedActionType;
  /** Target state, e.g. read = true. */
  value: boolean;
  labelId?: string;
  at: number;
  attempts: number;
  /** Account and server it was made under (`user@server`), taken at the
   *  gesture, not at its failure: replayed only there — an article number
   *  names another article on another server. Absent on actions queued
   *  before 1.8.0: they adopt the first active scope at replay (one account
   *  is the common case, and FreshRSS article ids are microsecond stamps);
   *  those no scope adopted yet go at the next logout. */
  scope?: string;
  /** The article's feed, to find its kept lists if the action is dropped.
   *  Absent on actions queued before 1.8.0. */
  sourceId?: string;
  /** State before the first gesture, once a second one merged onto it: `value`
   *  alone no longer says what to go back to. Absent = `!value`. */
  before?: boolean;
  /** Order of the gesture within this session (`feedStore`), in memory
   *  only: dropped when the queue is read back from storage, where every
   *  action is older than any gesture of the new session. */
  seq?: number;
  /** Every gesture merged here was made while the browser said it was
   *  offline: no request of it ever left. Absent = one may have reached
   *  FreshRSS (a 5xx, a timeout, a replay attempt), or unknown. In memory
   *  only, like `seq`: dropped when the queue is read back from storage,
   *  which is written only once a replay ends (an app killed mid-send). */
  unsent?: boolean;
  /** Times it got no answer at all (`hadNoAnswer`), the gesture itself
   *  included. Not an attempt against it: it sends the action behind the others
   *  (`replayOrder`), and back out as soon as FreshRSS answers a counters
   *  reading (`resumeReplay`). Stored, because the queue is read back sorted by
   *  key. Absent = none, or the last try got an answer. */
  unanswered?: number;
  /** Label to add: FreshRSS had it when the gesture was made. Gone at the replay,
   *  it was deleted or renamed elsewhere, and sending recreates it: said once
   *  done. Absent = a label created by the gesture itself, or unknown. */
  listed?: boolean;
}

/** For an action that got an answer (a 5xx): past this, it is given up. */
export const MAX_ATTEMPTS = 3;
/** Requests left without an answer, in a row, that end a replay. */
export const MAX_UNANSWERED_IN_A_ROW = 3;

export function actionKey(articleId: string, type: QueuedActionType, labelId?: string): string {
  return labelId ? `${articleId}|${type}|${labelId}` : `${articleId}|${type}`;
}

/**
 * Add an action, collapsing it onto any pending one for the same article and
 * type: only the final state matters. Without this a long offline session would
 * replay hundreds of calls that cancel each other out.
 */
export function mergeAction(queue: QueuedAction[], action: QueuedAction): QueuedAction[] {
  const i = queue.findIndex((a) => a.key === action.key);
  if (i === -1) return [...queue, action];
  // An older gesture failing late (a 503 after 10 s) arrived after a newer
  // one already queued (a 503 after 1 s) and overwrote it. An action read
  // back from storage carries no number: older than anything of this session.
  if ((queue[i].seq ?? 0) > (action.seq ?? 0)) return queue;
  // Back to the state before the first gesture, and nothing of either ever
  // left: there is nothing to send. Kept, the net-null action was replayed
  // and undid what another device had set meanwhile. Not when a request may
  // have landed (a 5xx or a timeout also queues): FreshRSS may hold the
  // first value, and only the replay of the second puts it back.
  const before = queue[i].before ?? !queue[i].value;
  if (queue[i].unsent && action.unsent && action.value === before) return queue.filter((_, j) => j !== i);
  const next = [...queue];
  // Superseded: the previous attempts counted against a state we no longer want.
  // Unsent only while both are: one that may have landed taints the whole.
  const { unsent: _unsent, ...rest } = action;
  next[i] = { ...rest, attempts: 0, before, ...(queue[i].unsent && action.unsent ? { unsent: true } : {}) };
  return next;
}

/**
 * Did this fail for lack of network (→ queue it) or because the server refused
 * it (→ roll back)? A gesture answered with a 4xx is undone and said so, never
 * queued; a 5xx is the server having a bad moment, worth retrying. In a replay,
 * `hadNoAnswer` is asked first.
 */
export function isNetworkFailure(error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  if (typeof status !== 'number') return true; // no response at all = no network
  return status >= 500;
}

/**
 * No answer at all: network down, an access portal redirecting to another
 * host (blocked by the browser), a mute server. It says nothing against the
 * action, unlike a 5xx, which the action itself may cause every time.
 *
 * A 5xx that did not come from FriRSS (stopped or restarting, its reverse proxy
 * answers for it) is no answer either. Only known when this server marks its
 * answers (`upstreamMark.ts`); otherwise it counts like any 5xx. Same for a
 * 404: no route to a container being recreated (Traefik), FriRSS's or, relayed,
 * FreshRSS's, whose API never answers 404. FriRSS's own 404 is a refusal.
 *
 * Nor is a session FriRSS could not check (its database failing): the action was
 * never tried.
 *
 * A 429 says "slower", never "no", whoever sends it: FriRSS allows 600 requests
 * a minute, and a long offline session has more actions than that.
 */
export function hadNoAnswer(error: unknown): boolean {
  const e = error as { code?: unknown; response?: { status?: number } } | null;
  if (e?.response) {
    const status = e.response.status ?? 0;
    return status === 429 || couldNotCheckSession(e.response) || (status >= 500 && cameFromOutside(e.response)) || (status === 404 && notFromFrirss(e.response));
  }
  return e?.code === 'ERR_NETWORK' || e?.code === 'ECONNABORTED' || e?.code === 'ETIMEDOUT';
}

/**
 * The actions left without an answer go last. A replay stops after three in a
 * row: without this, three actions that can never leave, first in the queue,
 * would keep all the others for ever. The order between actions carries no
 * meaning: there is one per article and state.
 */
export function replayOrder(queue: QueuedAction[]): QueuedAction[] {
  return [...queue].sort((a, b) => (a.unanswered ?? 0) - (b.unanswered ?? 0));
}

export function shouldRetry(attempts: number): boolean {
  return attempts < MAX_ATTEMPTS;
}
