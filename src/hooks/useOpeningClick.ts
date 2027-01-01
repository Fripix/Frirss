import { useLayoutEffect, useRef, type MouseEvent } from 'react';

/** Délai et distance en deçà desquels un clic répète celui qui a ouvert la surface. */
const ECHO_MS = 500;
const ECHO_PX = 24;

type Click = { x: number; y: number; at: number };

/** Le dernier clic de souris ou de doigt (`detail` vaut 0 au clavier), un seul écouteur pour tous. */
let last: Click | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    if (e.detail > 0) last = { x: e.clientX, y: e.clientY, at: e.timeStamp };
  }, true);
}

/** Un appui à l'endroit du dernier clic, aussitôt après : le second d'un double-clic. */
export function repeatsLastClick({ clientX, clientY, timeStamp }: { clientX: number; clientY: number; timeStamp: number }): boolean {
  return !!last && timeStamp - last.at < ECHO_MS && Math.hypot(clientX - last.x, clientY - last.y) <= ECHO_PX;
}

/**
 * Le second clic d'un double-clic sur un bouton qui ouvre un menu : il tombe
 * sur ce qui vient de s'ouvrir sous le pointeur, et y choisissait une ligne
 * que personne n'avait lue, ou refermait le menu aussitôt.
 *
 * Rend les gestionnaires à poser sur la surface : un clic au même endroit que
 * celui qui l'a ouverte est ignoré s'il est le second d'un double-clic
 * (`detail`, au délai réglé dans le système) ou s'il suit de près — iOS compte
 * chaque toucher pour un premier clic. Un clic ailleurs, si rapide soit-il, et
 * le clavier passent toujours. Dès qu'un clic a été accepté, la garde s'efface :
 * « Agrandir le texte » se touche plusieurs fois de suite, là même où était le
 * bouton qui a ouvert la feuille. `content` : ce que la surface montre ; la
 * garde se repose quand il change sous le pointeur (« Renommer »).
 */
export function useOpeningClick(open = true, content?: unknown) {
  const opener = useRef<Click | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    opener.current = last && performance.now() - last.at < ECHO_MS ? last : null;
  }, [open, content]);
  const drop = (e: MouseEvent) => {
    const from = opener.current;
    const { detail, clientX, clientY, timeStamp } = e.nativeEvent;
    if (!from || detail < 1) return;
    const samePlace = Math.hypot(clientX - from.x, clientY - from.y) <= ECHO_PX;
    if (!samePlace || (detail !== 2 && timeStamp - from.at > ECHO_MS)) {
      opener.current = null;
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  };
  // `mousedown` aussi : appuyer sur le voile retirait le focus au menu.
  // Et `dblclick`, qui suit le second clic : il remontait au volet de lecture, qui
  // allumait le mode Focus derrière le menu.
  return { onClickCapture: drop, onMouseDownCapture: drop, onDoubleClickCapture: drop };
}
