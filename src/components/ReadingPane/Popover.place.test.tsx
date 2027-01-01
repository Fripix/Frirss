// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import Popover from './Popover';
import BottomSheet from '../BottomSheet';

/**
 * Le menu ne recouvre jamais le bouton qui l'ouvre, et le second clic d'un
 * double-clic sur ce bouton n'y choisit rien. Près du bas de l'écran, le menu
 * remontait PAR-DESSUS son bouton : un double-clic changeait le réglage sans
 * rien montrer (« Par flux et catégorie », relecture de la 1.12.1).
 */
const MENU = { width: 200, height: 110 };
let anchorRect = { top: 0, height: 32 };
let menuHeight = MENU.height;
const rect = (x: number, y: number, width: number, height: number) =>
  ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height }) as DOMRect;

beforeEach(() => {
  menuHeight = MENU.height;
  vi.stubGlobal('innerWidth', 1280);
  vi.stubGlobal('innerHeight', 900);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.dataset.anchor !== undefined
      ? rect(900, anchorRect.top, 120, anchorRect.height)
      : rect(0, 0, MENU.width, menuHeight);
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function Bench({ onPick, sheet = false, header = false }: { onPick: () => void; sheet?: boolean; header?: boolean }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const rows = <button type="button" role="menuitem" onClick={onPick}>Oui</button>;
  return (
    <>
      <button type="button" data-anchor onClick={(e) => setAnchor(e.currentTarget)}>ouvrir</button>
      {anchor && (sheet
        ? <BottomSheet open onClose={() => setAnchor(null)} title="menu">{rows}</BottomSheet>
        : createPortal(<Popover anchor={anchor} onClose={() => setAnchor(null)} label="menu" header={header ? <input aria-label="filtre" /> : undefined}>{rows}</Popover>, document.body))}
    </>
  );
}
const box = () => document.querySelector<HTMLElement>('[data-floating-surface]')!;
const openAt = (top: number, height = 32) => {
  anchorRect = { top, height };
  render(<Bench onPick={() => {}} />);
  fireEvent.click(screen.getByText('ouvrir'));
  const y = parseFloat(box().style.top);
  const shown = Math.min(menuHeight, parseFloat(box().style.maxHeight) || Infinity);
  return { y, bottom: y + shown, shown };
};

describe('Popover — à côté de son bouton, jamais dessus', () => {
  it('opens under its button when there is room, as before', () => {
    expect(openAt(300).y).toBe(336);
  });

  it.each([760, 800, 830, 860])('opens above when there is no room below (button at %i px)', (top) => {
    const m = openAt(top);
    expect(m.bottom).toBe(top - 4);
    expect(m.y).toBeGreaterThanOrEqual(8);
    expect(m.shown).toBe(MENU.height);
  });

  it.each([[90, 'below'], [120, 'above']])('takes the larger side of a screen too small for either, and scrolls (button at %i px: %s)', (top, side) => {
    vi.stubGlobal('innerHeight', 240);
    menuHeight = 180;
    const m = openAt(top as number);
    if (side === 'below') expect(m.y).toBe((top as number) + 36);
    else expect(m.bottom).toBe((top as number) - 4);
    expect(m.y).toBeGreaterThanOrEqual(8);
    expect(m.bottom).toBeLessThanOrEqual(232);
    expect(screen.getByRole('menu').classList).toContain('overflow-y-auto');
  });

  it('keeps the filter field in view: only the list under it scrolls', () => {
    vi.stubGlobal('innerHeight', 240);
    menuHeight = 400;
    anchorRect = { top: 10, height: 32 };
    render(<Bench header onPick={() => {}} />);
    fireEvent.click(screen.getByText('ouvrir'));
    expect(box().classList).not.toContain('overflow-y-auto');
    expect(screen.getByRole('menu').classList).toContain('overflow-y-auto');
    expect(screen.getByRole('menu').contains(screen.getByLabelText('filtre'))).toBe(false);
  });
});

describe.each([['popover', false], ['feuille du bas', true]])('Second clic du double-clic qui ouvre — %s', (_name, sheet) => {
  const open = (onPick: () => void) => {
    anchorRect = { top: 300, height: 32 };
    render(<Bench sheet={sheet} onPick={onPick} />);
    fireEvent.click(screen.getByText('ouvrir'), { detail: 1, clientX: 950, clientY: 310 });
  };

  /** Un clic au même endroit, tant de millisecondes après celui qui a ouvert. */
  const clickAfterOpening = () => {
    const opened = new MouseEvent('click').timeStamp;
    return (detail: number, ms: number) => {
      const e = new MouseEvent('click', { bubbles: true, cancelable: true, detail, clientX: 950, clientY: 310 });
      Object.defineProperty(e, 'timeStamp', { value: opened + ms });
      fireEvent(screen.getByText('Oui'), e);
    };
  };

  it('chooses nothing, wherever the menu landed, and leaves it open', () => {
    const onPick = vi.fn();
    open(onPick);
    fireEvent.click(screen.getByText('Oui'), { detail: 2, clientX: 951, clientY: 310 });
    // iOS compte chaque toucher pour un premier clic : c'est l'endroit qui parle.
    fireEvent.click(screen.getByText('Oui'), { detail: 1, clientX: 952, clientY: 312 });
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.queryByText('Oui')).not.toBeNull();
  });

  it('does not close the menu it has just opened', () => {
    open(() => {});
    const veil = sheet ? document.querySelector('.bottom-sheet__backdrop')! : box().previousElementSibling!;
    fireEvent.click(veil, { detail: 2, clientX: 951, clientY: 310 });
    expect(screen.queryByText('Oui')).not.toBeNull();
  });

  // « Agrandir le texte » se touche plusieurs fois de suite, là où était « … ».
  it('counts every click of a quick series once the opening double click is over', () => {
    const onPick = vi.fn();
    open(onPick);
    const at = clickAfterOpening();
    at(1, 2500); at(2, 2650); at(3, 2800); at(4, 2950);
    expect(onPick).toHaveBeenCalledTimes(4);
  });

  it('gives in to a series started right after opening', () => {
    const onPick = vi.fn();
    open(onPick);
    const at = clickAfterOpening();
    at(2, 300); at(3, 700); at(4, 900);
    expect(onPick).toHaveBeenCalledTimes(2);
  });

  it('lets a quick click elsewhere, a double click on the row and the keyboard choose', () => {
    const onPick = vi.fn();
    open(onPick);
    fireEvent.click(screen.getByText('Oui'), { detail: 1, clientX: 950, clientY: 350 });
    expect(onPick).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Oui'), { detail: 0 });
    expect(onPick).toHaveBeenCalledTimes(2);
  });
});
