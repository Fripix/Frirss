// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import Popover from './Popover';

/*
 * Un menu ancré se ferme quand la fenêtre change de taille : sa position ne
 * vaut plus. Mais sur une tablette Android tenue à l'horizontale (disposition
 * bureau), le menu de traduction met le focus dans son champ de filtre, le
 * clavier virtuel s'ouvre et raccourcit la fenêtre : le menu se refermait
 * aussitôt ouvert (mesuré sur l'émulateur, `resize` à 133 ms). Le clavier ne
 * change que la hauteur.
 */
const W = window.innerWidth;
const H = window.innerHeight;
function resizeTo(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
  act(() => { window.dispatchEvent(new Event('resize')); });
}
/** Un écran tactile (tablette Android) : pointeur grossier, clavier virtuel. */
function touchDevice() {
  window.matchMedia = ((q: string) => ({ matches: q === '(pointer: coarse)', media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
}
const realMatchMedia = window.matchMedia;
afterEach(() => {
  cleanup();
  window.matchMedia = realMatchMedia;
  Object.defineProperty(window, 'innerWidth', { value: W, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: H, configurable: true });
});

function setup({ filter = true } = {}) {
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  const onClose = vi.fn();
  const utils = render(
    <Popover anchor={anchor} onClose={onClose} label="menu"
      header={filter ? <input aria-label="filtre" /> : undefined}>
      <button role="menuitem">Allemand</button>
      <button role="menuitem">Anglais</button>
    </Popover>,
  );
  return { ...utils, onClose };
}

describe('Popover — redimensionnement', () => {
  it('le champ de filtre a le focus à l’ouverture (témoin)', () => {
    const { getByLabelText } = setup();
    expect(document.activeElement).toBe(getByLabelText('filtre'));
  });

  it('le clavier virtuel qui raccourcit la fenêtre pour le champ de filtre ne ferme pas le menu', () => {
    touchDevice();
    const { onClose } = setup();
    resizeTo(W, H - 300);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('le clavier qui se referme (hauteur rendue) ne le ferme pas non plus', () => {
    touchDevice();
    const { onClose } = setup();
    resizeTo(W, H - 300);
    resizeTo(W, H);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('une fenêtre d’ordinateur redimensionnée en hauteur seule ferme le menu, champ focalisé ou non', () => {
    const { onClose } = setup();
    resizeTo(W, H - 300);
    expect(onClose).toHaveBeenCalled();
  });

  it('une fenêtre d’ordinateur redimensionnée en largeur ferme le menu', () => {
    const { onClose } = setup();
    resizeTo(W - 200, H);
    expect(onClose).toHaveBeenCalled();
  });

  it('une rotation (largeur et hauteur) ferme le menu, même champ focalisé', () => {
    touchDevice();
    const { onClose } = setup();
    resizeTo(H, W);
    expect(onClose).toHaveBeenCalled();
  });

  it('un menu sans champ de saisie se ferme à tout redimensionnement, comme avant', () => {
    touchDevice();
    const { onClose } = setup({ filter: false });
    resizeTo(W, H - 300);
    expect(onClose).toHaveBeenCalled();
  });

  it('le focus passé dans la liste (Flèche bas) : plus de clavier, un redimensionnement ferme', () => {
    touchDevice();
    const { onClose } = setup();
    fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowDown' });
    expect((document.activeElement as HTMLElement).getAttribute('role')).toBe('menuitem');
    resizeTo(W, H - 300);
    expect(onClose).toHaveBeenCalled();
  });

  it('Échap et le clic à l’extérieur ferment toujours', () => {
    const { onClose, container } = setup();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(container.querySelector('[aria-hidden="true"]') as Element);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
