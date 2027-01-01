// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import HoverTip from './HoverTip';

afterEach(cleanup);

const tip = () => document.querySelector('.hover-tip');

function setup() {
  return render(
    <>
      <button data-tip="Vue compacte" aria-label="Vue compacte"><svg /></button>
      <button aria-label="Sans bulle">x</button>
      <HoverTip />
    </>,
  );
}

/*
 * Les icônes de la barre de la liste n'avaient que l'infobulle du navigateur :
 * une seconde d'attente, puis un petit texte gris. Onze commandes sans nom
 * visible, dont deux paires qui se ressemblent. La bulle maison s'affiche dès
 * que la souris arrive sur l'icône.
 */
describe('HoverTip — nom d’une icône au survol', () => {
  it('affiche le nom dès que la souris arrive sur l’élément', () => {
    const c = setup();
    fireEvent.mouseOver(c.getByLabelText('Vue compacte'));
    expect(tip()?.textContent).toBe('Vue compacte');
  });

  it('vaut aussi pour le dessin à l’intérieur du bouton', () => {
    const c = setup();
    fireEvent.mouseOver(c.getByLabelText('Vue compacte').querySelector('svg')!);
    expect(tip()?.textContent).toBe('Vue compacte');
  });

  it('disparaît quand la souris quitte l’élément', () => {
    const c = setup();
    const btn = c.getByLabelText('Vue compacte');
    fireEvent.mouseOver(btn);
    fireEvent.mouseOut(btn, { relatedTarget: document.body });
    expect(tip()).toBeNull();
  });

  it('disparaît au clic : l’action a eu lieu, le nom ne sert plus', () => {
    const c = setup();
    const btn = c.getByLabelText('Vue compacte');
    fireEvent.mouseOver(btn);
    fireEvent.mouseDown(btn);
    expect(tip()).toBeNull();
  });

  it('ne montre rien sur un élément sans nom à afficher', () => {
    const c = setup();
    fireEvent.mouseOver(c.getByLabelText('Sans bulle'));
    expect(tip()).toBeNull();
  });

  // Un toucher émet aussi un `mouseover` : sans cette garde, la bulle restait
  // affichée après une tape, comme un survol collé.
  it('ne s’affiche pas après un toucher', () => {
    const c = setup();
    const btn = c.getByLabelText('Vue compacte');
    fireEvent.touchStart(btn);
    fireEvent.mouseOver(btn);
    expect(tip()).toBeNull();
  });

  it('n’est pas lue une seconde fois par un lecteur d’écran', () => {
    const c = setup();
    fireEvent.mouseOver(c.getByLabelText('Vue compacte'));
    expect(tip()?.getAttribute('aria-hidden')).toBe('true');
  });

  // Un titre entier a besoin de ses 320 px : mesurée à la place de la bulle
  // d'avant (l'heure, au bord droit), elle se pliait en colonne étroite.
  it('passée d’un élément à l’autre, se mesure depuis la gauche', () => {
    const c = setup();
    const [first, second] = [c.getByLabelText('Vue compacte'), c.getByLabelText('Sans bulle')];
    second.setAttribute('data-tip', 'Un titre entier');
    first.getBoundingClientRect = () => ({ left: 900, width: 20, top: 0, bottom: 20 }) as DOMRect;
    fireEvent.mouseOver(first);
    const lefts: string[] = [];
    const real = Element.prototype.getBoundingClientRect;
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.className === 'hover-tip') lefts.push((this as HTMLElement).style.left);
      return real.call(this);
    });
    // Un navigateur émet les deux dans la même tâche : un seul rendu.
    act(() => {
      first.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: second }));
      second.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    spy.mockRestore();
    expect(tip()?.textContent).toBe('Un titre entier');
    expect(lefts[0]).toBe('0px');
  });

  it('un mot sans fin se coupe dans la bulle', () => {
    expect(readFileSync('src/styles/index.css', 'utf8')).toMatch(/\.hover-tip \{[^}]*overflow-wrap: anywhere/);
  });

  // Deux lignes (heure exacte d'une ligne de la liste) : le texte garde son
  // saut de ligne, et la feuille de style le rend (`pre-line`).
  it('garde le saut de ligne d’un texte sur deux lignes', () => {
    render(<><span data-tip={'Publié le A\nReçu le B'}>12 h</span><HoverTip /></>);
    fireEvent.mouseOver(document.querySelector('span')!);
    expect(tip()?.textContent).toBe('Publié le A\nReçu le B');
    const css = readFileSync('src/styles/index.css', 'utf8');
    expect(css).toMatch(/\.hover-tip \{[^}]*white-space: pre-line/);
  });
});
