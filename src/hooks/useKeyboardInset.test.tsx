// @vitest-environment jsdom
//
// App installée sur iPhone : la page remontée par le clavier, les zones de toucher
// restaient 62 px trop haut jusqu'à la mise en page suivante.
import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act, screen } from '@testing-library/react';
import { useRef } from 'react';
import { useKeyboardInset } from './useKeyboardInset';

class Viewport extends EventTarget { height = 800; offsetTop = 0; scale = 1; }
let viewport: Viewport;
let layouts: string[];
const change = (next: Partial<Viewport>) => act(() => { Object.assign(viewport, next); viewport.dispatchEvent(new Event('resize')); });

function Layer() {
  const ref = useRef<HTMLDivElement>(null);
  useKeyboardInset(ref, true);
  return <div ref={ref} data-testid="layer"><input /></div>;
}

beforeEach(() => {
  vi.useFakeTimers();
  viewport = new Viewport();
  layouts = [];
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  // Chaque lecture de la hauteur force une mise en page : on note sous quel style.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    layouts.push(this.style.bottom);
    return 800;
  });
  render(<Layer />);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); delete (window as unknown as Record<string, unknown>).visualViewport; });

it('page remontée : une seule mise en page forcée, une fois la page posée, sans rien laisser', () => {
  screen.getByRole('textbox').focus();
  change({ height: 460, offsetTop: 100 });
  act(() => { vi.advanceTimersByTime(150); });
  change({ offsetTop: 340 });
  act(() => { vi.advanceTimersByTime(150); });
  expect(layouts).toEqual([]);
  act(() => { vi.advanceTimersByTime(100); });
  expect(layouts).toEqual(['1px']);
  expect(screen.getByTestId('layer').style.bottom).toBe('');
});

it('clavier par-dessus la page sans la remonter, champ sans focus, surface fermée : rien', () => {
  change({ height: 460, offsetTop: 340 });
  act(() => { vi.advanceTimersByTime(500); });
  screen.getByRole('textbox').focus();
  change({ height: 460, offsetTop: 0 });
  act(() => { vi.advanceTimersByTime(500); });
  change({ height: 460, offsetTop: 340 });
  cleanup();
  vi.advanceTimersByTime(500);
  expect(layouts).toEqual([]);
});
