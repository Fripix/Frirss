// @vitest-environment jsdom
//
// iPad : le toucher qui ferme un menu ouvrait aussi l'article dessous, et le
// marquait lu.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { absorbOutsideTap } from './outsideTap';

let row: HTMLButtonElement;
const opened = vi.fn();
const pointer = (type: string, pointerType: string) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'pointerType', { value: pointerType });
  return e as PointerEvent;
};
const click = (detail = 1) => row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));

beforeEach(() => {
  opened.mockClear();
  row = document.createElement('button');
  row.addEventListener('click', opened);
  document.body.append(row);
});
afterEach(() => { row.dispatchEvent(pointer('pointerdown', 'mouse')); row.remove(); });

describe('absorbOutsideTap', () => {
  it('au doigt, le clic du toucher qui a fermé le menu n’atteint pas la ligne ; le suivant, si', () => {
    absorbOutsideTap(pointer('pointerdown', 'touch'));
    click();
    expect(opened).not.toHaveBeenCalled();
    click();
    expect(opened).toHaveBeenCalledOnce();
  });

  it('à la souris, le clic passe', () => {
    absorbOutsideTap(pointer('pointerdown', 'mouse'));
    click();
    expect(opened).toHaveBeenCalledOnce();
  });

  it('un défilement ou un appui long, sans clic, ne fait pas perdre le toucher suivant', () => {
    absorbOutsideTap(pointer('pointerdown', 'touch'));
    row.dispatchEvent(pointer('pointercancel', 'touch'));
    click();
    expect(opened).toHaveBeenCalledTimes(1);
    absorbOutsideTap(pointer('pointerdown', 'touch'));
    row.dispatchEvent(pointer('pointerdown', 'touch'));
    click();
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it('Entrée au clavier (`detail` 0) n’est jamais avalée', () => {
    absorbOutsideTap(pointer('pointerdown', 'touch'));
    click(0);
    expect(opened).toHaveBeenCalledOnce();
  });
});
