// @vitest-environment jsdom
//
// Téléphone tourné : le réglage lu reste à sa hauteur dans le volet.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useRef } from 'react';
import { render, cleanup, act } from '@testing-library/react';
import { useKeepPlace } from './useKeepPlace';

let resized = () => {};
let width = 390;
/** Hauteur de la ligne lue dans la page : elle dépend de la largeur. */
let lineAt = 500;
function Pane() {
  const ref = useRef<HTMLDivElement>(null);
  useKeepPlace(ref);
  return <div ref={ref} data-testid="pane"><p>ligne</p></div>;
}
const pane = () => document.querySelector<HTMLElement>('[data-testid="pane"]')!;
const scrollTo = (top: number) => act(() => { pane().scrollTop = top; pane().dispatchEvent(new Event('scroll')); vi.advanceTimersByTime(200); });
const turn = (to: number, line: number) => act(() => { width = to; lineAt = line; resized(); });

beforeEach(() => {
  vi.useFakeTimers();
  width = 390; lineAt = 500;
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb; } observe() {} disconnect() {} });
  Object.defineProperty(HTMLDivElement.prototype, 'clientWidth', { configurable: true, get: () => width });
  render(<Pane />);
  const line = pane().querySelector('p')!;
  pane().getBoundingClientRect = () => ({ top: 100, left: 0, width, height: 600 }) as DOMRect;
  line.getBoundingClientRect = () => ({ top: 100 + lineAt - pane().scrollTop, left: 0, width, height: 20 }) as DOMRect;
  document.elementFromPoint = () => line;
});
afterEach(() => { cleanup(); delete (HTMLDivElement.prototype as { clientWidth?: unknown }).clientWidth; vi.useRealTimers(); vi.unstubAllGlobals(); delete (document as { elementFromPoint?: unknown }).elementFromPoint; });

describe('useKeepPlace', () => {
  it('la ligne lue garde sa hauteur, à l’aller comme au retour', () => {
    scrollTo(430); // la ligne est à 70 px du haut
    turn(844, 300);
    expect(pane().scrollTop).toBe(230);
    turn(390, 500);
    expect(pane().scrollTop).toBe(430);
  });

  // La disposition change en deux temps : le volet, d'abord très étroit, retrouve
  // sa largeur ensuite. Un repère repris entre les deux y serait faux.
  it('une largeur de passage ne remplace pas le repère', () => {
    const line = pane().querySelector('p')!;
    scrollTo(430);
    turn(118, 1400);
    document.elementFromPoint = () => null;
    act(() => { pane().dispatchEvent(new Event('scroll')); vi.advanceTimersByTime(150); });
    document.elementFromPoint = () => line;
    turn(390, 500);
    expect(pane().scrollTop).toBe(430);
  });

  it('un titre collé en haut ne sert pas de repère : la ligne dessous, si', () => {
    const [title, line] = [document.createElement('h3'), pane().querySelector('p')!];
    title.style.position = 'sticky';
    title.getBoundingClientRect = () => ({ top: 140, left: 0, width, height: 40 }) as DOMRect;
    pane().prepend(title);
    document.elementFromPoint = (_x, y) => (y < 180 ? title : line);
    scrollTo(380);
    turn(844, 300);
    expect(pane().scrollTop).toBe(180);
  });

  it('en haut de la page, ou quand seule la hauteur change (clavier), rien ne bouge', () => {
    turn(844, 300);
    expect(pane().scrollTop).toBe(0);
    scrollTo(230);
    turn(844, 250);
    expect(pane().scrollTop).toBe(230);
  });
});
