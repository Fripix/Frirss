import { useEffect, useRef } from 'react';
import { androidBackGesture, HistoryLayers, type Layer, type OverlayClose } from '../lib/historyLayers';

/**
 * Lets Android's back gesture close the surface on top instead of leaving
 * the app. See `src/lib/historyLayers.ts` for the rules; this file only wires
 * them to `window.history` and `popstate`, through ONE registry shared by the
 * fixed layers (`useAndroidBack`, in `App.tsx`) and every floating
 * surface (`useBackLayer`). A no-op off Android, so iOS and desktops behave
 * exactly as before.
 */

let layers: HistoryLayers | null = null;
let onPop: ((e: PopStateEvent) => void) | null = null;
let closeFixed: Record<Layer, () => void> | null = null;
let fixedOpen: Partial<Record<Layer, boolean>> = {};
let closeSearchBar: (() => void) | null = null; // the bar on screen, empty or not

function depthOf(state: unknown): number | undefined {
  const d = (state as { frirssDepth?: unknown } | null)?.frirssDepth;
  return typeof d === 'number' ? d : undefined;
}

function registry(): HistoryLayers | null {
  if (typeof navigator === 'undefined' || !androidBackGesture(navigator.userAgent, navigator.maxTouchPoints ?? 0)) return null;
  if (layers) return layers;
  // A page rebuilt or reloaded with layers open starts on one of our entries.
  // Those under it are taken over — if they are there: an entry alone in its
  // tab has nothing to go back to.
  const found = depthOf(window.history.state) ?? 0;
  const stored = window.history.length > found ? found : 0;
  const created = new HistoryLayers({
    push: (depth) => window.history.pushState({ frirssDepth: depth }, ''),
    go: (delta) => window.history.go(delta),
    close: (layer) => (layer === 'search' && closeSearchBar ? closeSearchBar() : closeFixed?.[layer]()),
    schedule: (fn) => queueMicrotask(fn),
    wait: (fn, ms) => { const id = setTimeout(fn, ms); return () => clearTimeout(id); },
    depthNow: () => depthOf(window.history.state),
  }, found - stored, stored);
  onPop = (e) => { created.onPop(depthOf(e.state)); };
  window.addEventListener('popstate', onPop);
  layers = created;
  return created;
}

/** An article link is about to be followed: the entries already there wait for it. */
export function holdBackLayers(): void {
  registry()?.hold();
}

/** Once the article of the address is open (or will not be): the entries kept
 * for it and taken over by nothing are given back. */
export function releaseBackLayers(): void {
  registry()?.release();
}

/** What the last back was (`HistoryLayers.lastPop`), for a `popstate` listener
 * added after ours. Off Android there is no registry: always `none`. */
export function lastBack(): HistoryLayers['lastPop'] {
  return layers?.lastPop ?? 'none';
}

/**
 * Runs `fn` once the entries due for this render are pushed (the registry's
 * microtask, scheduled by `useAndroidBack` before the caller's effect), so
 * that the address of an article is written on its own entry and the list's
 * keeps its own. Off Android nothing is pushed: `fn` runs at once.
 */
export function afterBackLayers(fn: () => void): void {
  if (registry()) queueMicrotask(fn);
  else fn();
}

/** Tests only: forget the registry and its listener. */
export function resetBackLayers(): void {
  if (onPop) window.removeEventListener('popstate', onPop);
  layers = null; onPop = null; closeFixed = null; fixedOpen = {}; closeSearchBar = null;
}

/** The search is one layer: its bar on screen, its results, or both. */
function syncFixed(): void {
  registry()?.sync({ ...fixedOpen, search: fixedOpen.search || closeSearchBar !== null });
}

/** The fixed layers: the search, the article, Reading Focus, the feed drawer, the preferences (`fixedBackLayers`). */
export function useAndroidBack(
  open: Record<Layer, boolean>,
  close: Record<Layer, () => void>,
): void {
  useEffect(() => { closeFixed = close; });
  useEffect(() => {
    fixedOpen = open;
    syncFixed();
  }, [open.search, open.article, open.focus, open.drawer, open.prefs]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * The search bar, open before anything is searched: the list's own state, so
 * the list says it. Submitting it, or leaving the list for an article with the
 * search running, writes nothing: the layer is the same one.
 */
export function useSearchBarBack(open: boolean, onClose: () => void): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const close = () => closeRef.current();
    closeSearchBar = close;
    syncFixed();
    return () => {
      if (closeSearchBar === close) closeSearchBar = null;
      syncFixed();
    };
  }, [open]);
}

/**
 * A floating surface (bottom sheet, confirmation, context menu, popover,
 * dialog): while `open`, it owns one history entry and Android's back closes
 * it — it alone. Closed any other way (finger, Escape, button, unmount), its
 * entry is taken back without closing anything else. `onClose` may return
 * `false` to refuse (a confirmation at work): it then keeps its entry.
 */
export function useBackLayer(open: boolean, onClose: OverlayClose): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const reg = registry();
    if (!reg) return;
    const token = reg.openOverlay(() => closeRef.current());
    return () => reg.closeOverlay(token);
  }, [open]);
}
