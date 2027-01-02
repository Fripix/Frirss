// @vitest-environment jsdom
//
// Code couleur en saisie, téléphone tourné : le champ passait sous le clavier.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useRef } from 'react';
import { render, cleanup, screen } from '@testing-library/react';
import { useFieldInView } from './useFieldInView';

let viewport: EventTarget & { width: number; height: number; pageTop: number; scale: number };
let fieldAt = 0;
const scrolled = vi.fn();
function Pane() {
  const ref = useRef<HTMLDivElement>(null);
  useFieldInView(ref);
  return <div ref={ref} data-testid="pane"><input aria-label="champ" /><input type="range" aria-label="curseur" /></div>;
}
const pane = () => screen.getByTestId('pane');
const resize = (height: number, wait = 1000) => { viewport.height = height; viewport.dispatchEvent(new Event('resize')); vi.advanceTimersByTime(wait); };

beforeEach(() => {
  vi.useFakeTimers();
  viewport = Object.assign(new EventTarget(), { width: 390, height: 400, pageTop: 0, scale: 1 });
  vi.stubGlobal('visualViewport', viewport);
  scrolled.mockClear();
  vi.stubGlobal('scrollTo', scrolled);
  render(<Pane />);
  fieldAt = 500;
  pane().getBoundingClientRect = () => ({ top: 50, bottom: 390 }) as DOMRect;
  for (const el of pane().querySelectorAll('input')) el.getBoundingClientRect = () => ({ top: fieldAt - pane().scrollTop, bottom: fieldAt + 20 - pane().scrollTop }) as DOMRect;
  pane().scrollTop = 300; // le champ est à 200 px
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('un champ en saisie dans les Préférences, l’écran tourné', () => {
  it('passé sous le clavier : il revient au milieu du volet, et la page remonte de ce qui manque', () => {
    screen.getByLabelText('champ').focus();
    resize(180);
    expect(pane().scrollTop).toBe(500 + 10 - 220);
    expect(scrolled).toHaveBeenCalledWith(0, 220 - 90);
  });
  it('le volet suffit : la page ne remonte pas', () => {
    screen.getByLabelText('champ').focus();
    pane().scrollTop = 0; // le champ est à 500 px, sous le volet
    resize(300);
    expect(pane().scrollTop).toBe(290);
    expect(scrolled).not.toHaveBeenCalled();
  });
  it('clavier fermé, champ toujours actif, page défilée à la main : elle reste là', () => {
    screen.getByLabelText('champ').focus();
    resize(300);
    pane().scrollTop = 0;
    resize(400);
    expect(pane().scrollTop).toBe(0);
  });
  it('encore visible : rien ne bouge', () => {
    screen.getByLabelText('champ').focus();
    resize(300);
    expect(pane().scrollTop).toBe(300);
  });
  it('un curseur, ou rien en saisie : rien ne bouge', () => {
    resize(180);
    screen.getByLabelText('curseur').focus();
    resize(170);
    expect(pane().scrollTop).toBe(300);
  });
  it('page agrandie au pincement : rien ne bouge', () => {
    screen.getByLabelText('champ').focus();
    viewport.scale = 2;
    resize(180);
    expect(pane().scrollTop).toBe(300);
  });
});
