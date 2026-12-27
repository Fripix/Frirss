/**
 * Browser-history layers for Android's back gesture (discussion #19, M-08).
 *
 * Every surface laid over the screen — the article (at every size since
 * issue #48: beside the list on a tablet too), the search under it, Focus mode, the feed drawer, the preferences, and every floating surface (bottom sheet,
 * confirmation, context menu, popover) — owns one history entry; a pop closes
 * the topmost open layer, and nothing else. Before 1.9.0 only the article, the
 * drawer and the preferences did: Back with a sheet open left the app, closed the article under the
 * « More » sheet, or closed the drawer and left a feed's menu on screen.
 *
 * Entries are anonymous: what matters is how many there are. Each pushed
 * entry records its depth in its state, so a `popstate` says how many layers
 * may stay open. A pop the app asked for itself (a layer closed by a finger,
 * Escape or a button) is recognised by the depth it lands on and closes
 * nothing; any other pop closes layers from the top until the rest fit.
 *
 * Changes are reconciled once per microtask: a sheet entry that opens a
 * confirmation, StrictMode's open-close-open, or a sheet closed together
 * with its article cost one history write (or none), never a push racing a
 * back. While a back the app asked for is in flight, pushes wait for its
 * `popstate`.
 *
 * Android only (`androidBackGesture`: Chrome Android, also when it asks for
 * the desktop site), by platform and not by screen width: iOS paints its own
 * back semantics (edge swipe, no system button) and the owner asked that
 * nothing change there; desktops keep the browser's own Back.
 */
export type Layer = 'search' | 'article' | 'focus' | 'drawer' | 'prefs';

/** Z-order of the fixed layers: the last one is on top. Floating surfaces
 * sit above them all, the last opened on top. The search is under the article
 * whatever opened first: Back goes from a result to the results, then closes
 * the search. */
const ORDER: readonly Layer[] = ['search', 'article', 'focus', 'drawer', 'prefs'];

export function isAndroid(userAgent: string): boolean {
  return /\bAndroid\b/i.test(userAgent);
}

/**
 * Does Android's back gesture reach this page? Android, or Chrome on an
 * Android tablet asking for the desktop site: on premium tablets (10", 8 GB)
 * it does so by default, and its user agent then reads `X11; Linux x86_64`
 * with no « Android » — on a Galaxy Tab S9 the gesture left the app (issue
 * #48). A Linux agent with a touch screen is taken for one (a touch-screen
 * Linux PC or a Steam Deck too: Back closes the article first there); a
 * Linux desktop without touch, ChromeOS (`CrOS`, no « Linux »), Windows,
 * macOS and iOS (an iPad says Macintosh) keep the browser's own Back.
 */
export function androidBackGesture(userAgent: string, maxTouchPoints: number): boolean {
  if (isAndroid(userAgent)) return true;
  return maxTouchPoints > 0 && /\bLinux\b/.test(userAgent);
}

/**
 * Which fixed layers are open, by layout. The article is a layer at every
 * size: beside the list on a tablet too, Back closes it and the list stays
 * (issue #48 — before, Back left the app there). The preferences too. The
 * drawer only below the desktop layout: there the sidebar is not a drawer.
 * Reading Focus, off a phone (a phone shows no Focus), is a layer above the
 * article: Back leaves Focus first, as Escape does, then closes the article.
 * Closing the article in Focus left an empty reading pane with no list and
 * no toolbar, which only Escape on a keyboard could leave (review of #48).
 * Its entry is pushed when Focus is turned on, by a tap or a key: Chrome
 * skips on Back an entry pushed without a user gesture (measured: one pushed
 * back after a refused close was skipped, and Back left the app). Closing
 * the article leaves Focus (`leaveFocusWithArticle` in the feed store), so a
 * Focus left on through the phone layout does not come back without an
 * article — and push its entry with no gesture — when the window grows
 * again. The layer is not
 * tied to the article: changing view in Focus empties it until the view's
 * first article opens, and the layer keeps its entry meanwhile. The search is a
 * layer at every size, from its results on (`searching`); the bar still empty
 * is the list's own state (`useSearchBarBack`).
 */
export function fixedBackLayers(
  breakpoint: 'mobile' | 'tablet' | 'desktop',
  state: { searching: boolean; article: boolean; readingFocus: boolean; sidebarVisible: boolean; preferencesOpen: boolean },
): Record<Layer, boolean> {
  return {
    search: state.searching,
    article: state.article,
    focus: breakpoint !== 'mobile' && state.readingFocus,
    drawer: breakpoint !== 'desktop' && state.sidebarVisible,
    prefs: state.preferencesOpen,
  };
}

export interface HistoryLayersIO {
  /** `history.pushState` of an entry recording `depth`. */
  push: (depth: number) => void;
  /** `history.go(delta)`: back (delta < 0), or forward to undo a refused back. */
  go: (delta: number) => void;
  /** Closes a fixed layer. */
  close: (layer: Layer) => void;
  /** Runs `fn` once the current render has settled (`queueMicrotask`). */
  schedule: (fn: () => void) => void;
  /** Runs `fn` after `ms` (`setTimeout`); returns its cancel. Optional: the
   * fallback of a traversal whose `popstate` never comes. */
  wait?: (fn: () => void, ms: number) => () => void;
  /** The depth recorded in the entry now current (`history.state`). */
  depthNow?: () => number | undefined;
}

/** How long a traversal the app asked for may wait for its `popstate`. */
export const TRAVERSAL_TIMEOUT_MS = 3000;

/** A floating surface's close; `false` means it refuses (busy) and stays. */
export type OverlayClose = () => boolean | void;

interface Open { rank: number; close: () => boolean | void }

export class HistoryLayers {
  private open = new Map<string, Open>();
  private depth = 0;          // our entries below the current one, as written
  private inFlight: number | null = null; // depth a back we asked for lands on
  private scheduled = false;
  private seq = 0;
  private cancelWait: (() => void) | null = null;
  private held: boolean;      // entries kept for the article of the address: not given back yet
  /** The last pop, for whoever waits for a back of the reader: `app`, one the
   * app asked for; `layer`, it found a layer open to close; `out`, it left our
   * last entry with nothing open on it; `none`, anything else. */
  lastPop: 'app' | 'layer' | 'out' | 'none' = 'none';

  /**
   * `stored`: how many of our entries lie under the current one at start (the
   * page was rebuilt or reloaded with layers open). They are taken over: the
   * article its address reopens finds its entry instead of pushing one —
   * pushed at start without a gesture, Chrome skips it, and one back left the
   * app. Those nobody takes over are given back at `release()`.
   * `base`: a depth recorded in the current entry whose entries are not there
   * to be taken over; new entries go on from it.
   */
  constructor(private io: HistoryLayersIO, private base = 0, stored = 0) {
    this.depth = stored;
    this.held = stored > 0;
  }

  /** The article of the address is about to be opened again (start, or a new
   * session after an expired one): keep the entries, it takes its own back.
   * Given back and pushed again without a gesture, Chrome would skip it. */
  hold(): void {
    if (this.depth > 0) this.held = true;
  }

  /** What the page reopens is known: give back the entries left over. */
  release(): void {
    if (!this.held) return;
    this.held = false;
    this.reconcile();
  }

  /** Call on every change of the fixed layers (a missing one is closed). */
  sync(state: Partial<Record<Layer, boolean>>): void {
    ORDER.forEach((layer, rank) => {
      if (state[layer] && !this.open.has(layer)) {
        this.open.set(layer, { rank, close: () => this.io.close(layer) });
      } else if (!state[layer]) {
        this.open.delete(layer);
      }
    });
    this.reconcile();
  }

  /** A floating surface opens; returns the token that closes it. */
  openOverlay(close: OverlayClose): string {
    const token = `overlay:${++this.seq}`;
    this.open.set(token, { rank: ORDER.length + this.seq, close });
    this.reconcile();
    return token;
  }

  /** A floating surface closed by the app (finger, Escape, button, unmount).
   * A no-op if a pop already closed it. */
  closeOverlay(token: string): void {
    if (this.open.delete(token)) this.reconcile();
  }

  /** Call on `popstate`, with the depth recorded in the entry now current
   * (`event.state?.frirssDepth`, missing = the page's own entry). True when
   * the back found a layer open to close. `lastPop` says more. */
  onPop(stateDepth: number | undefined): boolean {
    this.cancelWait?.(); this.cancelWait = null;
    const landed = Math.max(0, (stateDepth ?? 0) - this.base);
    const ours = this.inFlight === landed;
    const left = this.depth; // our entries before this pop: those above `landed` are still there, ahead
    this.inFlight = null;
    this.depth = landed;
    // Our own back: layers opened meanwhile are not pushed yet, nothing closes.
    if (ours) { this.lastPop = 'app'; this.reconcile(); return false; }
    const covered = this.open.size > this.depth;
    this.lastPop = covered ? 'layer' : left > 0 && landed === 0 ? 'out' : 'none';
    // Close from the top until what is open fits in the entries left.
    while (this.open.size > this.depth) {
      const [key, top] = [...this.open.entries()].reduce((a, b) => (b[1].rank > a[1].rank ? b : a));
      this.open.delete(key);
      if (top.close() === false) {
        // Refused (a confirmation at work): it stays, and goes forward again
        // to the entries the back left — pushed under the gesture that opened
        // them. Pushing a new one instead is done without a gesture: Chrome
        // then skips on Back the entry under it, and the next back left the
        // app (two backs during « Mark all as read? » at work, emulator).
        this.open.set(key, top);
        const ahead = Math.min(this.open.size, left) - landed;
        if (ahead > 0) {
          this.depth = landed + ahead;
          this.traverse(ahead);
        }
        break;
      }
    }
    this.reconcile();
    return covered;
  }

  private reconcile(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    this.io.schedule(() => { this.scheduled = false; this.flush(); });
  }

  private flush(): void {
    if (this.inFlight !== null) return; // resumed by the pop
    const want = this.open.size;
    if (want > this.depth) {
      while (this.depth < want) this.io.push(this.base + ++this.depth);
    } else if (want < this.depth && !this.held) {
      const delta = want - this.depth;
      this.depth = want;
      this.inFlight = want;
      // One step later: the address of the article just closed is written in
      // between (`afterBackLayers`), on the entry being left.
      this.io.schedule(() => this.traverse(delta));
    }
  }

  /**
   * Asks the browser to move `delta` entries; pushes wait for its `popstate`.
   * Should it never come (a `go(1)` the browser ignores: Chrome's behaviour
   * there is still to be checked on a real device), the registry would wait
   * for ever and write nothing more. After `TRAVERSAL_TIMEOUT_MS` it takes
   * the depth of the entry actually current and stops waiting — without
   * pushing: a push now would carry no gesture (the entry under it would be
   * skipped by Chrome); the next change, from a gesture, writes what is due.
   */
  private traverse(delta: number): void {
    this.inFlight = this.depth;
    this.io.go(delta);
    this.cancelWait?.();
    this.cancelWait = this.io.wait?.(() => {
      this.cancelWait = null;
      if (this.inFlight === null) return;
      this.inFlight = null;
      this.depth = Math.max(0, (this.io.depthNow?.() ?? 0) - this.base);
    }, TRAVERSAL_TIMEOUT_MS) ?? null;
  }
}
