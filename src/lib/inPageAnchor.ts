import { openExternal } from './openExternal';

/**
 * Un lien `#…` du corps de l'article, touché ou cliqué dans le volet
 * (relecture, campagne 1.12.0-r2). Laissé au navigateur, le saut de fragment
 * ajoutait une entrée d'historique et émettait un `popstate` sans état : sur
 * Android, la couche de l'article (`historyLayers.ts`) le prenait pour un
 * retour et FERMAIT l'article ; ailleurs, un « Retour » ne faisait rien de
 * visible. Et un `#main` ou un `#root` de l'article visait un élément de l'app.
 *
 * Ici : la cible est cherchée dans le corps seul (`id`, ou `a[name]`), et le
 * volet (`scroller`) défile jusqu'à elle — sans `scrollIntoView`, qui ferait
 * aussi défiler la coquille de l'app sur iOS —, sans écrire l'historique ni
 * l'adresse. Sans cible dans l'article, la source s'ouvre à cette ancre dans
 * un nouvel onglet, comme les autres liens du corps. Un clic avec une touche
 * de modification, ou d'un autre bouton, reste au navigateur. Une zone d'image
 * (`<area>`) est un lien comme un autre.
 *
 * Un lien vide (`href=""` ou `#`) ne mène nulle part : le navigateur rechargeait
 * FriRSS, ou faisait le même saut de fragment. Annulé, sans prendre la suite du
 * clic (`false`) : une vidéo posée dans un tel lien doit encore se lancer.
 *
 * Rend `true` quand le clic a été pris en charge.
 */
export function followInPageAnchor(event: MouseEvent, body: Element, scroller: HTMLElement | null, pageUrl: string | null | undefined): boolean {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const link = (event.target as Element | null)?.closest?.('a[href], area[href]');
  if (!link || !body.contains(link)) return false;
  const href = (link.getAttribute('href') || '').trim();
  const here = !href || href[0] === '#';
  // Dans le texte d'un flux, FreshRSS rend le lien absolu : pris si sa cible est là.
  const target = here || fromHere(href, pageUrl) ? anchorOf(href, body) : null;
  if (!here && !target) return false;
  event.preventDefault();
  if (href.length < 2) return false;
  if (target) {
    if (scroller) {
      stopHolding?.();
      scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - ANCHOR_MARGIN;
      holdInPlace(target, scroller);
    }
    return true;
  }
  if (pageUrl) {
    try {
      openExternal(new URL(href, pageUrl).href);
    } catch {
      // Une adresse d'article invalide : rien à ouvrir.
    }
  }
  return true;
}

/** L'écart laissé au-dessus de la cible, en pixels. */
const ANCHOR_MARGIN = 12;

/** Au-delà, une image qui arrive ne fait plus tenir la cible : le navigateur reprend la main. */
const HOLD_MS = 10_000;
const GESTURES = ['touchstart', 'pointerdown', 'mousedown', 'wheel', 'keydown'] as const;
let stopHolding: (() => void) | null = null;

/**
 * Tient la cible là où le saut l'a posée, le temps que les images voisines se
 * chargent (note de coryzue, 512 px sous l'écran, campagne 1.12.0-r3). La
 * plupart n'ont pas de dimensions : une image chargée après le saut poussait
 * la cible. Safari ne compense rien avant sa version 27 ; ailleurs, le
 * navigateur tient ce qui est en HAUT du volet, donc pas la note d'une fin
 * d'article, posée plus bas, quand l'image est entre les deux.
 *
 * Une seule main à la fois : la compensation du navigateur est coupée pendant
 * ce temps (`overflow-anchor`), sinon l'image compterait deux fois. Tout
 * s'arrête au premier geste, à tout défilement qui n'est pas d'ici, ou quand la
 * cible quitte la page (autre article, article complet, pivotement).
 */
function holdInPlace(target: Element, scroller: HTMLElement): void {
  const content = scroller.firstElementChild;
  if (typeof ResizeObserver === 'undefined' || !content) return;
  const offset = () => target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const landed = offset();
  let own = scroller.scrollTop;
  const keep = () => {
    if (!target.isConnected) return stop();
    const moved = offset() - landed;
    if (Math.abs(moved) >= 1) scroller.scrollTop += moved;
    own = scroller.scrollTop;
  };
  const onScroll = () => { if (Math.abs(scroller.scrollTop - own) > 1) stop(); };
  const observer = new ResizeObserver(keep);
  const anchoring = scroller.style.overflowAnchor;
  const stop = () => {
    clearTimeout(timer);
    observer.disconnect();
    scroller.removeEventListener('scroll', onScroll);
    GESTURES.forEach((g) => window.removeEventListener(g, stop, true));
    scroller.style.overflowAnchor = anchoring;
    if (stopHolding === stop) stopHolding = null;
  };
  const timer = setTimeout(stop, HOLD_MS);
  scroller.style.overflowAnchor = 'none';
  observer.observe(content);
  scroller.addEventListener('scroll', onScroll, { passive: true });
  GESTURES.forEach((g) => window.addEventListener(g, stop, { capture: true, passive: true }));
  stopHolding = stop;
}

/**
 * Un `#…` de l'article, rendu absolu par FreshRSS : sur l'adresse de l'article,
 * ou sur celle du site qui la contient. Une autre page du site n'en est pas un.
 */
export function fromHere(href: string, pageUrl: string | null | undefined): boolean {
  try {
    const a = new URL(href);
    const b = new URL(pageUrl || '');
    if (a.host !== b.host || (a.search && a.search !== b.search)) return false;
    return a.pathname === b.pathname || (a.pathname.endsWith('/') && b.pathname.startsWith(a.pathname));
  } catch {
    return false;
  }
}

/** L'ancre du corps que nomme la fin (`#…`) de cette adresse. */
export function anchorOf(href: string, body: Element): Element | null {
  const at = href.indexOf('#');
  const id = at < 0 ? '' : href.slice(at + 1);
  if (!id) return null;
  try {
    return targetIn(body, decodeURIComponent(id));
  } catch {
    return targetIn(body, id); // Une ancre mal codée se compare telle quelle.
  }
}

/** Ce qui peut porter une ancre ; FreshRSS renomme les `id` du texte d'un flux. */
export const ANCHORS = '[id], a[name], [data-sanitized-id]';

/** L'élément du corps qui porte cet `id`, ou une ancre `<a name>` de ce nom. */
function targetIn(body: Element, id: string): Element | null {
  for (const el of Array.from(body.querySelectorAll(ANCHORS))) {
    if (el.getAttribute('id') === id || el.getAttribute('data-sanitized-id') === id || (el.tagName === 'A' && el.getAttribute('name') === id)) return el;
  }
  return null;
}
