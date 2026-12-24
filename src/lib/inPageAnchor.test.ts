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
  it('un lien vers une autre page, un clic avec une touche de modification ou du bouton du milieu, un `#` seul restent au navigateur', () => {
    pane('<p><a href="https://example.org/x" target="_blank">Ailleurs</a> <a href="#suite">Suite</a> <a href="#">Haut</a></p><h2 id="suite">La suite</h2>');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const away = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    document.querySelector('a[target]')!.addEventListener('click', (e) => e.preventDefault(), { once: true });
    expect(followInPageAnchor(away, body, scroller, 'https://example.com/billet')).toBe(false);
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
      Object.defineProperty(event, 'target', { value: document.querySelector('a[href="#suite"]') });
      expect(followInPageAnchor(event, body, scroller, 'https://example.com/billet'), JSON.stringify(init)).toBe(false);
    }
    const bare = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    Object.defineProperty(bare, 'target', { value: document.querySelector('a[href="#"]') });
    expect(followInPageAnchor(bare, body, scroller, 'https://example.com/billet')).toBe(false);
    expect(open).not.toHaveBeenCalled();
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
