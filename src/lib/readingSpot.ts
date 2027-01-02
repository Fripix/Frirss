import { PLAYER_FRAME } from './youtube';

/**
 * L'endroit de lecture, retenu quand la disposition change (téléphone ou
 * tablette qu'on tourne). `App` a un arbre par disposition : le volet est
 * recréé, article toujours ouvert, et repartait du début.
 *
 * Le repère est un bloc du texte (paragraphe, titre, image…) et la part déjà
 * lue de ce bloc : une position en pixels ne vaut plus rien une fois le texte
 * recomposé à une autre largeur. Il est pris pendant le défilement, jamais au
 * démontage, où la fenêtre a déjà changé de largeur.
 */
interface Spot extends SpotMark {
  id: string;
}

/** Le repère sans son article : ce qui se garde pour plus tard (`uiStore.readingSpots`). */
export interface SpotMark {
  /** Rang du bloc ; -1 : le corps entier (texte sans paragraphe, ou fin dépassée). */
  index: number;
  /** Nombre de blocs du corps : le même corps, si le texte a changé (traduction). */
  count: number;
  /** Début du texte du bloc : le reconnaît si un autre corps s'affiche d'abord. */
  text: string;
  /** Part du bloc passée au-dessus du bord (0 à 1). */
  read: number;
  /** Distance entre le bord et un bloc qui commence plus bas (en-tête visible). */
  gap: number;
}

const SAVE_MS = 150;
/** Bien après le délai de `useBreakpoint` : le volet encore là garde sa disposition. */
const RESIZE_SETTLED_MS = 400;
const HOLD_MS = 3000;
/** Repris d'une lecture passée : l'article complet peut encore être en route. */
const RESUME_HOLD_MS = 20_000;
/** Le corps affiché (pas la vidéo d'en-tête, ni l'aperçu du balayage). */
const BODY = '.reading-body-enter';
const BLOCKS = `${BODY} :is(p, h1, h2, h3, h4, h5, h6, li, figure, pre, blockquote, table)`;
export const GESTURES = ['touchstart', 'pointerdown', 'wheel', 'keydown'] as const;

let kept: Spot | null = null;
/** L'article dont `kept` dit l'endroit, même « au début » (`null`) : le repère d'une lecture passée ne compte plus. */
let placed: string | null = null;
/** Lâche l'endroit repris : un autre article s'ouvre. */
let stopResuming: (() => void) | null = null;

/** Le lecteur vidéo du volet, et s'il touche la partie visible. */
const playerIn = (box: HTMLElement) => box.querySelector<HTMLElement>(PLAYER_FRAME);
/** Haut et bas de ce qu'on voit du volet : la barre du bas en couvre une bande. */
function viewOf(box: HTMLElement): { top: number; bottom: number } {
  const { top, bottom } = box.getBoundingClientRect();
  const bar = box.closest('.reading-pane')?.querySelector('.reading-bottombar');
  return { top, bottom: bar ? Math.min(bottom, bar.getBoundingClientRect().top) : bottom };
}
function inView(box: HTMLElement, el: HTMLElement): boolean {
  const view = viewOf(box);
  const at = el.getBoundingClientRect();
  return at.bottom > view.top && at.top < view.bottom;
}
/** Amène le milieu du lecteur au milieu de ce qu'on voit du volet. */
function centre(box: HTMLElement, el: HTMLElement): void {
  const view = viewOf(box);
  const at = el.getBoundingClientRect();
  box.scrollTop += (at.top + at.bottom - view.top - view.bottom) / 2;
}

const blocksOf = (box: HTMLElement) => Array.from(box.querySelectorAll<HTMLElement>(BLOCKS));
const bodyOf = (box: HTMLElement) => box.querySelector<HTMLElement>(BODY);
const textOf = (el: HTMLElement) => (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);

/** Haut de l'élément dans le contenu défilé, sans les translations d'entrée. */
function topIn(box: HTMLElement, el: HTMLElement): number {
  let top = 0;
  for (let at: HTMLElement | null = el; at && at !== box; at = at.offsetParent as HTMLElement | null) top += at.offsetTop;
  return top;
}

function readSpot(box: HTMLElement, id: string): Spot | null {
  const { scrollTop } = box;
  if (scrollTop <= 0) return null;
  const blocks = blocksOf(box);
  const index = blocks.findIndex((el) => topIn(box, el) + el.offsetHeight > scrollTop);
  const el = blocks[index] ?? bodyOf(box);
  if (!el) return null;
  const past = scrollTop - topIn(box, el);
  return {
    id, index, count: blocks.length,
    text: index < 0 ? '' : textOf(el),
    read: past > 0 && el.offsetHeight > 0 ? Math.min(1, past / el.offsetHeight) : 0,
    gap: Math.max(0, -past),
  };
}

function findBlock(box: HTMLElement, spot: SpotMark): HTMLElement | null {
  if (spot.index < 0) return bodyOf(box);
  const blocks = blocksOf(box);
  const same = blocks[spot.index];
  if (same && textOf(same) === spot.text) return same;
  const moved = spot.text ? blocks.find((el) => textOf(el) === spot.text) : undefined;
  return moved ?? (blocks.length === spot.count ? same : null) ?? null;
}

function applySpot(box: HTMLElement, spot: SpotMark): boolean {
  const el = findBlock(box, spot);
  if (el) box.scrollTop = Math.max(0, topIn(box, el) + spot.read * el.offsetHeight - spot.gap);
  return !!el;
}

/** En hauteurs de volet : plus court, l'article ne se reprend pas, il se relit. */
const LONG = 3;

/**
 * Ce qu'il faut retenir pour une prochaine ouverture : l'endroit, `null` s'il
 * n'y a rien à reprendre (à peine entamé, ou lu jusqu'au bout), `undefined` si
 * on n'en sait rien (article court, ou extrait affiché avant le texte où
 * `known` avait été pris).
 */
function markToKeep(box: HTMLElement, spot: Spot | null, known: SpotMark | undefined): SpotMark | null | undefined {
  const body = bodyOf(box);
  if (!body || !box.clientHeight) return undefined;
  const short = body.offsetHeight < LONG * box.clientHeight;
  if (known ? blocksOf(box).length < known.count && (short || !findBlock(box, known)) : short) return undefined;
  const left = topIn(box, body) + body.offsetHeight - box.scrollTop - box.clientHeight;
  if (!spot || box.scrollTop < box.clientHeight / 2 || left < box.clientHeight / 4) return null;
  const { index, count, text, read, gap } = spot;
  return { index, count, text, read, gap };
}

/**
 * Suit le défilement de l'article `id` ; oublie l'endroit quand il se ferme.
 *
 * Le volet reste parfois en place quand l'appareil tourne : même disposition
 * (iPad 13", petit téléphone), ou lecteur vidéo ouvert (`useBreakpoint`). Rien
 * n'est recréé, donc rien n'est remis, et Safari ne rattrape pas le texte
 * recomposé au-dessus. La vidéo qu'on regardait est ramenée à l'écran, sinon
 * c'est la ligne lue qui l'est.
 */
export function trackReadingSpot(
  box: HTMLElement, id: string, stillOpen: () => boolean,
  resume?: { known: () => (SpotMark & { at?: number }) | undefined; keep: (mark: SpotMark | null) => void },
): () => void {
  // Pas `innerWidth` : agrandir la page du doigt la change, sans rien recomposer.
  const pageWidth = () => document.documentElement.clientWidth;
  let width = pageWidth();
  let saving: ReturnType<typeof setTimeout> | undefined;
  let resizing: ReturnType<typeof setTimeout> | undefined;
  // Le lecteur a repris la main avant que l'endroit soit remis.
  let moved = false;
  // Vraie au départ : le lecteur naît du clic sur sa vignette.
  let watching = true;
  // Pris au défilement, comme `kept` : à la fermeture, le texte est déjà parti.
  let mark: SpotMark | null | undefined;
  let markedAt = 0;
  // Une seule fois, et jamais par-dessus une lecture plus récente d'un autre appareil.
  const keepMark = () => {
    if (mark !== undefined && !((resume?.known()?.at ?? 0) > markedAt)) resume?.keep(mark);
    mark = undefined;
  };
  // Écran éteint ou application quittée : l'article reste ouvert ici, mais
  // peut se reprendre ailleurs. En capture : avant l'envoi des réglages (`prefsSync`).
  const onHide = () => { if (document.visibilityState === 'hidden') { if (saving) { clearTimeout(saving); save(); } keepMark(); } };
  const save = () => {
    saving = undefined;
    // La fenêtre vient de changer de largeur : ce qu'on lirait là n'est plus
    // l'endroit du lecteur.
    if (pageWidth() !== width) return;
    kept = readSpot(box, id);
    placed = id;
    if (resume) mark = markToKeep(box, kept, resume.known());
    markedAt = Date.now();
    const player = playerIn(box);
    watching = !player || inView(box, player);
  };
  const keepPlace = () => {
    const player = playerIn(box);
    if (player && watching) centre(box, player);
    else if (kept?.id === id) applySpot(box, kept);
  };
  const onScroll = () => { saving ??= setTimeout(save, SAVE_MS); };
  const onResize = () => {
    clearTimeout(resizing);
    resizing = setTimeout(() => {
      resizing = undefined;
      const left = moved;
      moved = false;
      if (pageWidth() === width) return;
      width = pageWidth();
      if (!left) keepPlace();
      save();
    }, RESIZE_SETTLED_MS);
  };
  const onGesture = () => { if (resizing) moved = true; };
  box.addEventListener('scroll', onScroll, { passive: true });
  GESTURES.forEach((g) => window.addEventListener(g, onGesture, { capture: true, passive: true }));
  window.addEventListener('resize', onResize);
  window.addEventListener('visibilitychange', onHide, true);
  return () => {
    stopResuming?.();
    clearTimeout(saving);
    clearTimeout(resizing);
    box.removeEventListener('scroll', onScroll);
    GESTURES.forEach((g) => window.removeEventListener(g, onGesture, true));
    window.removeEventListener('resize', onResize);
    window.removeEventListener('visibilitychange', onHide, true);
    if (!stillOpen()) {
      kept = null;
      placed = null;
      keepMark();
    }
  };
}

/**
 * Remet l'article `id` où il en était, s'il est resté ouvert, sinon à l'endroit
 * `past` d'une lecture passée (`onResumed`, une fois posé). L'endroit est
 * tenu un court moment : l'article complet ou une image qui arrive au-dessus
 * déplace le texte. Le premier geste du lecteur y met fin.
 */
export function restoreReadingSpot(box: HTMLElement, id: string, past?: SpotMark, onResumed?: () => void): (() => void) | undefined {
  stopResuming?.();
  const open = placed === id;
  const spot = open ? kept : past;
  if (!spot) return undefined;
  let said = open;
  const apply = () => {
    // Tout tient dans l'écran : rien n'a bougé, rien à dire.
    if (!applySpot(box, spot) || said || !box.scrollTop) return;
    said = true;
    onResumed?.();
  };
  apply();
  const content = box.firstElementChild;
  if (typeof ResizeObserver === 'undefined' || !content) return undefined;
  const observer = new ResizeObserver(apply);
  observer.observe(content);
  const stop = () => {
    clearTimeout(timer);
    observer.disconnect();
    GESTURES.forEach((g) => window.removeEventListener(g, stop, true));
    if (stopResuming === stop) stopResuming = null;
  };
  stopResuming = stop;
  const timer = setTimeout(stop, open ? HOLD_MS : RESUME_HOLD_MS);
  GESTURES.forEach((g) => window.addEventListener(g, stop, { capture: true, passive: true }));
  return stop;
}

/** Tests seulement. */
export function forgetReadingSpot(): void {
  kept = null;
  placed = null;
}
