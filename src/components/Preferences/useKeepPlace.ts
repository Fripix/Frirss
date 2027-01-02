import { useEffect, type RefObject } from 'react';

/** Depuis le haut du volet, où chercher la première ligne qu'on lit. */
const PROBES = [40, 60, 80, 100, 120, 140, 160, 190, 220];

/** La disposition suit en deux temps, par une largeur de passage : le repère d'avant y sert jusqu'au bout. */
const SETTLE_MS = 500;

/** Une barre ou un titre collé en haut reste à sa place, et ne dit rien de la page. */
function isStuck(el: Element, pane: Element): boolean {
  for (let e: Element | null = el; e && e !== pane; e = e.parentElement) {
    if (getComputedStyle(e).position === 'sticky') return true;
  }
  return false;
}

/**
 * Le volet garde la ligne lue quand sa LARGEUR change (téléphone tourné,
 * fenêtre élargie) : les textes passent à la ligne autrement, et la même
 * hauteur de défilement montrait un autre réglage. Le clavier, lui, ne change
 * que la hauteur : il ne déplace rien.
 */
export function useKeepPlace(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const sc = ref.current;
    if (!sc || typeof ResizeObserver === 'undefined') return;
    let line: { el: Element; top: number } | null = null;
    let width = sc.clientWidth;
    let timer = 0;
    let turning = 0;
    const offset = (el: Element) => el.getBoundingClientRect().top - sc.getBoundingClientRect().top;
    const note = () => {
      timer = 0;
      if (sc.clientWidth !== width) return;
      line = null;
      if (sc.scrollTop <= 0) return;
      const box = sc.getBoundingClientRect();
      for (const y of PROBES) {
        const el = document.elementFromPoint(box.left + Math.min(40, box.width / 2), box.top + y);
        // Un conteneur ne dit pas quelle ligne on lit.
        if (!el || el === sc || !sc.contains(el) || el.getBoundingClientRect().height > 160 || isStuck(el, sc)) continue;
        line = { el, top: offset(el) };
        return;
      }
    };
    const onScroll = () => {
      if (turning) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(note, 80);
    };
    const watch = new ResizeObserver(() => {
      if (sc.clientWidth === width || sc.clientWidth === 0) return;
      width = sc.clientWidth;
      window.clearTimeout(turning);
      turning = window.setTimeout(() => { turning = 0; }, SETTLE_MS);
      if (line?.el.isConnected && line.el.getBoundingClientRect().height) sc.scrollTop += offset(line.el) - line.top;
    });
    sc.addEventListener('scroll', onScroll, { passive: true });
    watch.observe(sc);
    return () => { window.clearTimeout(timer); window.clearTimeout(turning); sc.removeEventListener('scroll', onScroll); watch.disconnect(); };
  }, [ref]);
}
