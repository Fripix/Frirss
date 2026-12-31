// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { followInPageAnchor } from './inPageAnchor';
import { HistoryLayers, type Layer } from './historyLayers';

// Relecture, campagne 1.12.0-r2 : l'article complet rend ses ancres `#…`
// dans la page. Laissé au navigateur, toucher un lien `#…` ajoutait une entrée
// d'historique et un `popstate` sans état (mesuré dans Chromium) : sur
// Android, la couche de l'article le prenait pour un retour et fermait
// l'article.

let body: HTMLElement;
let scroller: HTMLElement;
let detach: (() => void) | null = null;

/** Le volet : un défileur, et dedans le corps de l'article. */
function pane(inner: string) {
  document.body.innerHTML = `<div id="root"><p id="main">Élément de l'app</p><div class="scroller"><div class="article-content">${inner}</div></div></div>`;
  scroller = document.querySelector('.scroller') as HTMLElement;
  body = document.querySelector('.article-content') as HTMLElement;
  scroller.getBoundingClientRect = () => ({ top: 100 } as DOMRect);
  const handler = (e: MouseEvent) => { followInPageAnchor(e, body, scroller, 'https://example.com/billet?x=1'); };
  body.addEventListener('click', handler);
  detach = () => body.removeEventListener('click', handler);
}

function click(selector: string, init: MouseEventInit = {}) {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
  document.querySelector(selector)!.dispatchEvent(event);
  return event;
}

beforeEach(() => { history.replaceState(null, '', '/'); });
afterEach(() => { detach?.(); detach = null; vi.restoreAllMocks(); document.body.innerHTML = ''; });

describe('followInPageAnchor — un lien `#…` du corps de l’article', () => {
  it('fait défiler le volet jusqu’à la cible du corps, sans toucher l’adresse ni l’historique', () => {
    pane('<p><a href="#suite">Aller à la suite</a></p><h2 id="suite">La suite</h2>');
    (document.getElementById('suite') as HTMLElement).getBoundingClientRect = () => ({ top: 700 } as DOMRect);
    const popstate = vi.fn();
    window.addEventListener('popstate', popstate);
    const before = history.length;
    const event = click('a[href="#suite"]');
    window.removeEventListener('popstate', popstate);
    expect(event.defaultPrevented).toBe(true);
    expect(scroller.scrollTop).toBe(700 - 100 - 12);
    expect(location.hash).toBe('');
    expect(history.length).toBe(before);
    expect(popstate).not.toHaveBeenCalled();
  });

  it('texte du flux : le lien rendu absolu et l’ancre renommée par FreshRSS', () => {
    pane('<p><a href="https://example.com/billet#suite">Suite</a> <a href="https://example.com/billet#perdue">?</a> <a href="https://example.com/autre#suite">Autre page</a></p><h2 data-sanitized-id="suite">La suite</h2>');
    (document.querySelector('h2') as HTMLElement).getBoundingClientRect = () => ({ top: 700 } as DOMRect);
    expect(click('a[href$="billet#suite"]').defaultPrevented).toBe(true);
    expect(scroller.scrollTop).toBe(700 - 100 - 12);
    expect(click('a[href$="#perdue"]').defaultPrevented).toBe(false);
    expect(click('a[href$="autre#suite"]').defaultPrevented).toBe(false);
    document.querySelector('a[href$="autre#suite"]')!.setAttribute('href', 'https://example.com/billet?x=2#suite');
    expect(click('a[href*="x=2"]').defaultPrevented).toBe(false);
  });

  it('trouve une ancre `<a name>` (Home Assistant)', () => {
    pane('<p><a href="#welcome">Welcome</a></p><h2>Welcome <a name="welcome"></a></h2>');
    (document.querySelector('a[name]') as HTMLElement).getBoundingClientRect = () => ({ top: 400 } as DOMRect);
    expect(click('a[href="#welcome"]').defaultPrevented).toBe(true);
    expect(scroller.scrollTop).toBe(400 - 100 - 12);
  });

  it('sur Android, la couche de l’article reste ouverte (registre des couches réel)', async () => {
    pane('<p><a href="#suite">Aller à la suite</a></p><h2 id="suite">La suite</h2>');
    const closed: Layer[] = [];
    const layers = new HistoryLayers({
      push: (depth) => history.pushState({ frirssDepth: depth }, ''),
      go: (delta) => history.go(delta),
      close: (layer) => { closed.push(layer); },
      schedule: (fn) => queueMicrotask(fn),
    });
    const onPop = (e: PopStateEvent) => layers.onPop((e.state as { frirssDepth?: number } | null)?.frirssDepth);
    window.addEventListener('popstate', onPop);
    try {
      layers.sync({ article: true });
      await Promise.resolve();
      click('a[href="#suite"]');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(closed).toEqual([]);
      // Ce qu'émettait le saut de fragment du navigateur (Chromium) : un `popstate` sans état, qui fermait l'article.
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
      expect(closed).toEqual(['article']);
    } finally {
      window.removeEventListener('popstate', onPop);
    }
  });

  it('cherche la cible dans le corps seul : un `#main` de l’app n’est pas visé', () => {
    pane('<p><a href="#main">Le contenu principal</a></p><p>Texte</p>');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    expect(click('a[href="#main"]').defaultPrevented).toBe(true);
    expect(scroller.scrollTop).toBe(0);
    expect(open).toHaveBeenCalledWith('https://example.com/billet?x=1#main', '_blank', 'noopener,noreferrer');
  });

  it('sans cible dans l’article, ouvre la source à cette ancre dans un nouvel onglet', () => {
    pane('<p><a href="#commentaires">Les commentaires</a></p>');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    expect(click('a[href="#commentaires"]').defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledWith('https://example.com/billet?x=1#commentaires', '_blank', 'noopener,noreferrer');
  });

  // Formes qui pourraient casser : ce qui reste au navigateur.
  it('un lien vers une autre page, un clic avec une touche de modification ou du bouton du milieu restent au navigateur', () => {
    pane('<p><a href="https://example.org/x" target="_blank">Ailleurs</a> <a href="#suite">Suite</a></p><h2 id="suite">La suite</h2>');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const away = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    document.querySelector('a[target]')!.addEventListener('click', (e) => e.preventDefault(), { once: true });
    expect(followInPageAnchor(away, body, scroller, 'https://example.com/billet')).toBe(false);
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
      Object.defineProperty(event, 'target', { value: document.querySelector('a[href="#suite"]') });
      expect(followInPageAnchor(event, body, scroller, 'https://example.com/billet'), JSON.stringify(init)).toBe(false);
    }
    expect(open).not.toHaveBeenCalled();
  });

  // `<a href="">` rechargeait FriRSS (article complet et position perdus) ;
  // `<a href="#">` fermait l'article sur Android, comme `#ancre` avant lui.
  it.each(['', '#', ' ', ' # '])('un lien vide (« %s ») ne fait rien : ni rechargement, ni saut, ni défilement', (href) => {
    pane(`<p><a href="${href}" id="vide"><span>Haut</span></a></p>`);
    scroller.scrollTop = 300;
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const event = click('#vide span');
    expect(event.defaultPrevented).toBe(true);
    expect(scroller.scrollTop).toBe(300);
    expect(open).not.toHaveBeenCalled();
  });

  it('un lien vide laisse la suite du clic : une vidéo posée dedans se lance encore', () => {
    pane('<a href="#"><button class="yt-facade">Lire</button></a>');
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    Object.defineProperty(event, 'target', { value: document.querySelector('button') });
    expect(followInPageAnchor(event, body, scroller, 'https://example.com/billet')).toBe(false);
    expect(event.defaultPrevented).toBe(true);
  });

  it('un lien vide avec une touche de modification, une ancre sans `href` : au navigateur', () => {
    pane('<p><a href="#" class="vide">Haut</a> <a name="ici">Ici</a></p>');
    for (const [sel, init] of [['.vide', { ctrlKey: true }], ['a[name]', {}]] as const) {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
      Object.defineProperty(event, 'target', { value: document.querySelector(sel) });
      expect(followInPageAnchor(event, body, scroller, 'https://example.com/billet')).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    }
  });

  it('une zone d’image (`<area>`) suit la même règle : ancre interne, lien vide, autre page', () => {
    pane('<map name="m"><area id="z1" href="#suite"><area id="z2" href="#"><area id="z3" href="https://example.org/x" target="_blank"></map><h2 id="suite">La suite</h2>');
    (document.getElementById('suite') as HTMLElement).getBoundingClientRect = () => ({ top: 700 } as DOMRect);
    expect(click('#z2').defaultPrevented).toBe(true);
    expect(scroller.scrollTop).toBe(0);
    expect(click('#z1').defaultPrevented).toBe(true);
    expect(scroller.scrollTop).toBe(700 - 100 - 12);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    Object.defineProperty(event, 'target', { value: document.querySelector('#z3') });
    expect(followInPageAnchor(event, body, scroller, 'https://example.com/billet')).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });

  it('un lien hors du corps de l’article n’est pas pris en charge', () => {
    pane('<h2 id="suite">La suite</h2>');
    const outside = document.createElement('a');
    outside.setAttribute('href', '#suite');
    document.body.appendChild(outside);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    Object.defineProperty(event, 'target', { value: outside });
    expect(followInPageAnchor(event, body, scroller, 'https://example.com/billet')).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });
});

// Campagne 1.12.0-r3 : une image sans dimensions, chargée juste après le saut,
// poussait la note de coryzue 512 px plus bas. jsdom ne met rien en page : la
// hauteur au-dessus de la cible est donnée ici, et le navigateur est joué.
describe('followInPageAnchor — la cible tient en place quand une image se charge après le saut', () => {
  let above = 0;
  let resized: (() => void) | null = null;
  let observers = 0;
  const top = () => document.getElementById('note')!.getBoundingClientRect().top;

  beforeEach(() => {
    vi.useFakeTimers();
    above = 3000;
    resized = null;
    observers = 0;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private run: () => void) {}
      observe() { observers++; resized = this.run; }
      disconnect() { observers--; resized = null; }
    });
  });
  afterEach(() => { vi.runOnlyPendingTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  function jump() {
    pane('<p><a href="#note">1</a> <a href="#autre">2</a></p><p id="note">La note</p><p id="autre">L’autre</p>');
    for (const [id, more] of [['note', 0], ['autre', 400]] as const) {
      const el = document.getElementById(id)!;
      el.getBoundingClientRect = () => ({ top: el.isConnected ? 100 + above + more - scroller.scrollTop : 0 } as DOMRect);
    }
    click('a[href="#note"]');
  }
  /** Une image se charge au-dessus ; `native` : ce que le navigateur a déjà compensé. */
  const grow = (px: number, native = 0) => { above += px; scroller.scrollTop += native; resized?.(); };

  it('remet la cible à sa place, image après image, puis rend la main', () => {
    jump();
    expect(top()).toBe(112);
    expect(scroller.style.overflowAnchor).toBe('none');
    grow(512);
    expect(top()).toBe(112);
    grow(-200);
    expect(top()).toBe(112);
    vi.advanceTimersByTime(10_000);
    expect(observers).toBe(0);
    expect(scroller.style.overflowAnchor).toBe('');
  });

  it('ne corrige pas une seconde fois ce que le navigateur a compensé', () => {
    jump();
    grow(512, 512);
    expect(top()).toBe(112);
  });

  for (const gesture of ['wheel', 'touchstart', 'pointerdown', 'mousedown', 'keydown']) {
    it(`s’arrête au premier geste du lecteur (${gesture})`, () => {
      jump();
      scroller.dispatchEvent(new Event(gesture, { bubbles: true }));
      grow(512);
      expect(top()).toBe(112 + 512);
      expect(observers).toBe(0);
      expect(scroller.style.overflowAnchor).toBe('');
    });
  }

  it('s’arrête à un défilement venu d’ailleurs, pas au sien', () => {
    jump();
    scroller.dispatchEvent(new Event('scroll'));
    grow(512);
    scroller.dispatchEvent(new Event('scroll'));
    expect(observers).toBe(1);
    scroller.scrollTop -= 150;
    scroller.dispatchEvent(new Event('scroll'));
    const left = scroller.scrollTop;
    grow(512);
    expect(scroller.scrollTop).toBe(left);
  });

  it('un second saut (retour de note) remplace le premier', () => {
    jump();
    click('a[href="#autre"]');
    expect(observers).toBe(1);
    grow(512);
    expect(top()).toBe(112 - 400);
    vi.advanceTimersByTime(10_000);
    expect(scroller.style.overflowAnchor).toBe('');
  });

  it('ne bouge plus rien quand la cible a quitté la page (autre article, article complet)', () => {
    jump();
    body.innerHTML = '<p>Un autre article</p>';
    scroller.scrollTop = 0;
    resized?.();
    expect(scroller.scrollTop).toBe(0);
    expect(observers).toBe(0);
  });

  it('sans ResizeObserver, le saut se fait comme avant', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    jump();
    expect(top()).toBe(112);
    expect(scroller.style.overflowAnchor).toBe('');
  });
});
