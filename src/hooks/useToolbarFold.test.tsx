// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, it, expect, afterEach } from 'vitest';
import { useRef } from 'react';
import { render } from '@testing-library/react';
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
