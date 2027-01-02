// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, it, expect, afterEach } from 'vitest';
import { useRef, type ReactElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { useToolbarFold } from './useToolbarFold';

// jsdom ne mesure rien : on simule la barre en dictant `scrollWidth` selon
// l'étage de repli déjà posé sur l'élément (comme le ferait le CSS).
function Bar({ widths, deps = [] }: { widths: Record<string, number>; deps?: unknown[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const setRef = (el: HTMLDivElement | null) => {
    (ref as { current: HTMLDivElement | null }).current = el;
    if (el && !Object.getOwnPropertyDescriptor(el, 'scrollWidth')) {
      Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => 500 });
      Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => widths[el.dataset.fold ?? '0'] ?? 0 });
    }
  };
  useToolbarFold(ref, deps);
  return <div ref={setRef} data-testid="bar" />;
}

describe('useToolbarFold', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('laisse data-fold à 0 quand tout tient', () => {
    const { getByTestId } = render(<Bar widths={{ '0': 480 }} />);
    expect(getByTestId('bar').dataset.fold).toBe('0');
  });
  it('replie les libellés secondaires (1) quand cela suffit', () => {
    const { getByTestId } = render(<Bar widths={{ '0': 700, '1': 480 }} />);
    expect(getByTestId('bar').dataset.fold).toBe('1');
  });
  it('replie tous les libellés (2) quand le premier palier ne suffit pas', () => {
    const { getByTestId } = render(<Bar widths={{ '0': 900, '1': 700, '2': 400 }} />);
    expect(getByTestId('bar').dataset.fold).toBe('2');
  });
  it('mesure de nouveau quand les dépendances changent, en repartant de 0', () => {
    const widths: Record<string, number> = { '0': 900, '1': 700, '2': 400 };
    const { getByTestId, rerender } = render(<Bar widths={widths} deps={['a']} />);
    expect(getByTestId('bar').dataset.fold).toBe('2');
    widths['0'] = 450;
    rerender(<Bar widths={widths} deps={['b']} />);
    expect(getByTestId('bar').dataset.fold).toBe('0');
  });
  it('ne plante pas sans ResizeObserver (jsdom)', () => {
    expect(typeof ResizeObserver).toBe('undefined');
    expect(() => render(<Bar widths={{ '0': 100 }} />)).not.toThrow();
  });
  // L-11 : replié sur deux lignes, le trait après le titre restait seul au
  // bout de la première. La mesure qui choisit le repli marque aussi les
  // traits orphelins ; le CSS les rend invisibles sans changer la mise en page.
  it('marque le trait resté seul en bout de ligne après le repli (L-11)', () => {
    const rect = (top: number, h: number) => () => ({ top, bottom: top + h, left: 0, right: 10, width: 10, height: h, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    function Wrapped() {
      const ref = useRef<HTMLDivElement>(null);
      useToolbarFold(ref, []);
      return (
        <div ref={ref} data-testid="bar">
          <div ref={(el) => { if (el) el.getBoundingClientRect = rect(0, 28); }} />
          <div data-testid="sep" data-toolbar-sep="" ref={(el) => { if (el) el.getBoundingClientRect = rect(6, 16); }} />
          <div ref={(el) => { if (el) el.getBoundingClientRect = rect(34, 28); }} />
        </div>
      );
    }
    const { getByTestId } = render(<Wrapped />);
    expect(getByTestId('sep').hasAttribute('data-orphan')).toBe(true);
  });
  it('ne plante pas quand la ref est vide', () => {
    function Empty() {
      const ref = useRef<HTMLElement>(null);
      useToolbarFold(ref, []);
      return null;
    }
    expect(() => render(<Empty />)).not.toThrow();
  });
});

/*
 * Liste seule, tablette debout : « Tous les flux » se coupait (« Tous le… ») alors
 * qu'un mot de bouton pouvait céder. Un titre COURT coupé compte comme un
 * débordement ; un long nom de flux garde la barre d'avant, il serait coupé
 * de toute façon.
 */
describe('useToolbarFold — un titre court dans la barre', () => {
  /** `room` : la place du titre à chaque palier ; `need` : ce qu'il lui faut. */
  function Titled({ room, need, widths = {}, size = 16 }: { room: Record<string, number>; need: number; widths?: Record<string, number>; size?: number }) {
    const ref = useRef<HTMLDivElement>(null);
    const fold = () => ref.current?.dataset.fold ?? '0';
    const bar = (el: HTMLDivElement | null) => {
      (ref as { current: HTMLDivElement | null }).current = el;
      if (!el) return;
      Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => 500 });
      Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => widths[fold()] ?? 500 });
    };
    const title = (el: HTMLElement | null) => {
      if (!el) return;
      Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => Math.min(need, room[fold()]) });
      Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => need });
    };
    useToolbarFold(ref, []);
    return <div ref={bar} data-testid="bar"><h2 ref={title} data-fold-title="" style={{ fontSize: `${size}px` }}>t</h2></div>;
  }
  const foldOf = (ui: ReactElement) => render(ui).getByTestId('bar').dataset.fold;
  afterEach(cleanup);

  it('entier d’emblée : tous les mots restent', () => {
    expect(foldOf(<Titled need={96} room={{ 0: 120, 1: 180, 2: 230 }} />)).toBe('0');
  });
  it('coupé : un mot cède, pas plus qu’il n’en faut', () => {
    expect(foldOf(<Titled need={96} room={{ 0: 77, 1: 139, 2: 190 }} />)).toBe('1');
    cleanup();
    expect(foldOf(<Titled need={136} room={{ 0: 62, 1: 102, 2: 152 }} />)).toBe('2');
  });
  it('un long nom de flux garde les mots des boutons, même si une seconde ligne le montrerait entier', () => {
    expect(foldOf(<Titled need={330} room={{ 0: 84, 1: 146, 2: 700 }} />)).toBe('0');
    cleanup();
    // La barre, elle, débordait : même palier que sans titre.
    expect(foldOf(<Titled need={330} room={{ 0: 62, 1: 69, 2: 700 }} widths={{ 0: 540 }} />)).toBe('1');
  });
  it('coupé quoi qu’on fasse : les mots ne cèdent pas pour rien', () => {
    expect(foldOf(<Titled need={140} room={{ 0: 60, 1: 80, 2: 90 }} />)).toBe('0');
  });
  it('« court » suit la taille du texte', () => {
    expect(foldOf(<Titled need={204} size={24} room={{ 0: 90, 1: 210, 2: 300 }} />)).toBe('1');
    cleanup();
    expect(foldOf(<Titled need={204} size={16} room={{ 0: 90, 1: 210, 2: 300 }} />)).toBe('0');
  });
});

describe('la barre de lecture se mesure à sa taille finale', () => {
  // iPad tourné de portrait à paysage : le rembourrage des boutons passait de 3
  // à 12 px en 200 ms (`transition-all`), la mesure lisait 3 px, et la barre
  // gardait des libellés qui poussaient « + » hors de l'écran.
  it("n'anime aucune propriété qui change la largeur d'un bouton", () => {
    const css = readFileSync('src/styles/index.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = /(?:^|\n)\.reading-toolbar \.action-btn \{([^}]*)\}/.exec(css)?.[1] ?? '';
    const animated = (/transition-property:([^;]*);/.exec(rule)?.[1] ?? 'all').split(',').map((p) => p.trim());
    expect(animated).toContain('background-color');
    expect(animated.filter((p) => /^(all|padding|margin|gap|width|min-width|max-width|font|border-width|border$|inline-size|flex)/.test(p))).toEqual([]);
  });
});
