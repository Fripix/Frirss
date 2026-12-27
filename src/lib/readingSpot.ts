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
interface Spot {
  id: string;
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
/** Le corps affiché (pas la vidéo d'en-tête, ni l'aperçu du balayage). */
const BODY = '.reading-body-enter';
const BLOCKS = `${BODY} :is(p, h1, h2, h3, h4, h5, h6, li, figure, pre, blockquote, table)`;
const GESTURES = ['touchstart', 'pointerdown', 'wheel', 'keydown'] as const;

let kept: Spot | null = null;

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

function findBlock(box: HTMLElement, spot: Spot): HTMLElement | null {
  if (spot.index < 0) return bodyOf(box);
  const blocks = blocksOf(box);
  const same = blocks[spot.index];
  if (same && textOf(same) === spot.text) return same;
  const moved = spot.text ? blocks.find((el) => textOf(el) === spot.text) : undefined;
  return moved ?? (blocks.length === spot.count ? same : null) ?? null;
}

function applySpot(box: HTMLElement, spot: Spot): void {
  const el = findBlock(box, spot);
  if (el) box.scrollTop = Math.max(0, topIn(box, el) + spot.read * el.offsetHeight - spot.gap);
}

/**
 * Suit le défilement de l'article `id` ; oublie l'endroit quand il se ferme.
 *
 * Un lecteur vidéo garde le volet en place quand l'appareil tourne
 * (`useBreakpoint`) : rien n'est recréé, donc rien n'est remis. Le texte
 * recomposé au-dessus emportait la vidéo hors de l'écran : elle y est ramenée
 * si on la regardait, sinon c'est la ligne lue qui l'est.
 */
export function trackReadingSpot(box: HTMLElement, id: string, stillOpen: () => boolean): () => void {
  let width = window.innerWidth;
  let saving: ReturnType<typeof setTimeout> | undefined;
  let resizing: ReturnType<typeof setTimeout> | undefined;
  // Vraie au départ : le lecteur naît du clic sur sa vignette.
  let watching = true;
  const save = () => {
    saving = undefined;
    // La fenêtre vient de changer de largeur : ce qu'on lirait là n'est plus
    // l'endroit du lecteur.
    if (window.innerWidth !== width) return;
    kept = readSpot(box, id);
    const player = playerIn(box);
    watching = !player || inView(box, player);
  };
  const keepPlace = () => {
    const player = playerIn(box);
    if (!player) return;
    if (watching) centre(box, player);
    else if (kept?.id === id) applySpot(box, kept);
  };
  const onScroll = () => { saving ??= setTimeout(save, SAVE_MS); };
  const onResize = () => {
    clearTimeout(resizing);
    resizing = setTimeout(() => {
      if (window.innerWidth === width) return;
      width = window.innerWidth;
      keepPlace();
      save();
    }, RESIZE_SETTLED_MS);
  };
  box.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onResize);
  return () => {
    clearTimeout(saving);
    clearTimeout(resizing);
    box.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onResize);
    if (!stillOpen()) kept = null;
  };
}

/**
 * Remet l'article `id` où il en était, s'il est resté ouvert. L'endroit est
 * tenu un court moment : l'article complet ou une image qui arrive au-dessus
 * déplace le texte. Le premier geste du lecteur y met fin.
 */
export function restoreReadingSpot(box: HTMLElement, id: string): (() => void) | undefined {
  const spot = kept;
  if (spot?.id !== id) return undefined;
  applySpot(box, spot);
  const content = box.firstElementChild;
  if (typeof ResizeObserver === 'undefined' || !content) return undefined;
  const observer = new ResizeObserver(() => applySpot(box, spot));
  observer.observe(content);
  const stop = () => {
    clearTimeout(timer);
    observer.disconnect();
    GESTURES.forEach((g) => window.removeEventListener(g, stop, true));
  };
  const timer = setTimeout(stop, HOLD_MS);
  GESTURES.forEach((g) => window.addEventListener(g, stop, { capture: true, passive: true }));
  return stop;
}

/** Tests seulement. */
export function forgetReadingSpot(): void {
  kept = null;
}
