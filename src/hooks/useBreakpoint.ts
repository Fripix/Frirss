import { useState, useEffect } from 'react';
import { useUiStore } from '../stores/uiStore';
import { PLAYER_FRAME } from '../lib/youtube';

export type Breakpoint = 'mobile' | 'tablet' | 'desktop';

function widthBreakpoint(): Breakpoint {
  const w = window.innerWidth;
  if (w < 768) return 'mobile';
  if (w < 1024) return 'tablet';
  return 'desktop';
}

/**
 * A video player on screen holds the layout. `App` has one tree per layout:
 * changing it rebuilds the reading pane, and an `<iframe>` rebuilt — or merely
 * moved — starts over, so turning the phone stopped the video. The layout in
 * place when the player appeared stays until the player is gone; `App` drops
 * the list when that layout no longer fits (`useSqueezedTo`).
 */
let settled: Breakpoint | null = null;
const playerShown = () => !!document.querySelector(PLAYER_FRAME);

function getBreakpoint(): Breakpoint {
  if (settled && playerShown()) return settled;
  settled = widthBreakpoint();
  return settled;
}

// One observer for every hook instance, only while a layout is held.
const waiting = new Set<() => void>();
let watcher: MutationObserver | null = null;
function whenPlayerGone(fn: () => void): () => void {
  waiting.add(fn);
  watcher ??= new MutationObserver(() => {
    if (playerShown()) return;
    release();
    const due = [...waiting];
    waiting.clear();
    due.forEach((f) => f());
  });
  watcher.observe(document.body, { childList: true, subtree: true });
  return () => {
    waiting.delete(fn);
    if (!waiting.size) release();
  };
}
function release() {
  watcher?.disconnect();
  watcher = null;
}

/** Width-derived breakpoints, ignoring any manual layout override: the one in effect, and the screen's own. */
function useRawBreakpoint(): { bp: Breakpoint; screen: Breakpoint } {
  const [bp, setBp] = useState<Breakpoint>(getBreakpoint);
  const [screen, setScreen] = useState<Breakpoint>(widthBreakpoint);

  useEffect(() => {
    let tid: ReturnType<typeof setTimeout>;
    let stopWaiting: (() => void) | undefined;
    function update() {
      stopWaiting?.();
      stopWaiting = undefined;
      const next = getBreakpoint();
      setBp(next);
      setScreen(widthBreakpoint());
      if (next !== widthBreakpoint()) stopWaiting = whenPlayerGone(update);
    }
    function handleResize() {
      clearTimeout(tid);
      tid = setTimeout(update, 100);
    }
    // Mounted while a layout is held (a panel opened over the video).
    if (getBreakpoint() !== widthBreakpoint()) update();
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      clearTimeout(tid);
      stopWaiting?.();
    };
  }, []);

  return { bp, screen };
}

/**
 * Effective breakpoint that drives the layout. Follows the screen width unless
 * the user forced a layout (uiStore.layoutMode) — used on tablets to pick
 * between the desktop experience and the mobile (gesture-first) experience.
 */
export function useBreakpoint(): Breakpoint {
  const { bp: raw } = useRawBreakpoint();
  const layoutMode = useUiStore((s) => s.layoutMode);
  if (layoutMode === 'desktop') return 'desktop';
  if (layoutMode === 'mobile') return 'mobile';
  return raw;
}

const RANK: Record<Breakpoint, number> = { mobile: 0, tablet: 1, desktop: 2 };

/**
 * The screen's own breakpoint when a playing video keeps a wider layout than
 * it (phone turned upright), `null` otherwise. `App` then gives the article the
 * whole width.
 */
export function useSqueezedTo(): Breakpoint | null {
  const { bp, screen } = useRawBreakpoint();
  const auto = useUiStore((s) => s.layoutMode === 'auto');
  return auto && RANK[screen] < RANK[bp] ? screen : null;
}
