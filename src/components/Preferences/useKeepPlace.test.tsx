// @vitest-environment jsdom
//
// Téléphone tourné : le réglage lu reste à sa hauteur dans le volet.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useRef } from 'react';
import { render, cleanup, act } from '@testing-library/react';
import { useKeepPlace } from './useKeepPlace';

let resized = () => {};
let observed: Element[] = [];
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
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb; } observe(el: Element) { observed.push(el); } disconnect() { observed = []; } });
  Object.defineProperty(HTMLDivElement.prototype, 'clientWidth', { configurable: true, get: () => width });
  render(<Pane />);
  const line = pane().querySelector('p')!;
  pane().getBoundingClientRect = () => ({ top: 100, left: 0, width, height: 600 }) as DOMRect;
  line.getBoundingClientRect = () => ({ top: 100 + lineAt - pane().scrollTop, left: 0, width, height: 20 }) as DOMRect;
  document.elementFromPoint = () => line;
});
afterEach(() => { cleanup(); document.documentElement.style.fontSize = ''; delete (HTMLDivElement.prototype as { clientWidth?: unknown }).clientWidth; vi.useRealTimers(); vi.unstubAllGlobals(); delete (document as { elementFromPoint?: unknown }).elementFromPoint; });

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

  // Texte à 150 % : marges et titres grandissent avec lui. Cherchée aux mêmes
  // points, la ligne tombait dans la marge, et la place était perdue.
  it('texte agrandi : la ligne se cherche plus bas et plus à droite d’autant', () => {
    document.documentElement.style.fontSize = '24px';
    const line = pane().querySelector('p')!;
    line.getBoundingClientRect = () => ({ top: 100 + lineAt - pane().scrollTop, left: 0, width, height: 200 }) as DOMRect;
    document.elementFromPoint = (x, y) => (x >= 55 && y >= 400 ? line : pane());
    scrollTo(430);
    turn(844, 300);
    expect(pane().scrollTop).toBe(230);
  });

  // App installée sur iPhone : la disposition suit la largeur d'un temps, les
  // lignes changent de hauteur sans que le volet change de taille.
  it('le contenu change encore de hauteur juste après : la ligne est remise ; plus tard, non', () => {
    scrollTo(430);
    turn(844, 300);
    expect(observed).toEqual([pane(), pane().querySelector('p')]);
    turn(844, 380);
    expect(pane().scrollTop).toBe(310);
    act(() => { vi.advanceTimersByTime(600); });
    turn(844, 420);
    expect(pane().scrollTop).toBe(310);
  });

  it('le lecteur défile aussitôt tourné : rien ne le ramène, et sa nouvelle ligne compte', () => {
    scrollTo(430);
    turn(844, 300);
    act(() => { pane().dispatchEvent(new Event('touchstart', { bubbles: true })); });
    scrollTo(180);
    turn(844, 340);
    expect(pane().scrollTop).toBe(180);
    turn(390, 500);
    expect(pane().scrollTop).toBe(380); // lue à 120 px du haut
  });

  // Tout en bas, la page devenue plus courte fait défiler toute seule : le
  // repère repris à ce moment-là remplaçait la ligne lue.
  it('défilement causé par la rotation : la ligne lue reste le repère', () => {
    scrollTo(430);
    act(() => { width = 844; lineAt = 300; pane().scrollTop = 250; pane().dispatchEvent(new Event('scroll')); resized(); });
    expect(pane().scrollTop).toBe(230);
    act(() => { pane().scrollTop = 200; vi.advanceTimersByTime(200); });
    turn(480, 380);
    expect(pane().scrollTop).toBe(310);
  });

  // Entre deux titres, sous une grande carte : sans repère, la page partait de 300 px.
  it('aucune ligne courte sous les yeux : le plus petit bloc sert de repère', () => {
    const block = pane().querySelector('p')!;
    block.getBoundingClientRect = () => ({ top: 100 + lineAt - pane().scrollTop, left: 0, width, height: 298 }) as DOMRect;
    const big = document.createElement('div');
    pane().append(big);
    big.getBoundingClientRect = () => ({ top: 100 - pane().scrollTop, left: 0, width, height: 2264 }) as DOMRect;
    document.elementFromPoint = (_x, y) => (y > 300 ? block : big);
    scrollTo(430);
    turn(844, 300);
    expect(pane().scrollTop).toBe(230);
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
