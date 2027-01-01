// @vitest-environment jsdom
//
// iPhone : le clavier recouvre le bas de la page sans la raccourcir. Ouvert sur
// une ligne du bas, le champ « Nouvelle catégorie » passait dessous.
import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act, screen, fireEvent } from '@testing-library/react';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import SavedCategoryPicker from './SavedCategoryPicker';

class Viewport extends EventTarget { height = 800; offsetTop = 0; scale = 1; }
let viewport: Viewport;
const onClose = vi.fn();
const change = (next: Partial<Viewport>) => act(() => { Object.assign(viewport, next); viewport.dispatchEvent(new Event('resize')); });
const menu = () => document.querySelector<HTMLElement>('[data-floating-surface]')!;
const article = { id: 'a1', title: 'T', labels: [] } as unknown as Article;

beforeEach(() => {
  onClose.mockClear();
  viewport = new Viewport();
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  vi.stubGlobal('innerHeight', 800);
  // Le sélecteur fait 150 px de haut, le calque qui le porte toute la page.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return (this.hasAttribute('data-floating-surface') ? { width: 210, height: 150 } : { top: 0, bottom: 800, height: 800 }) as unknown as DOMRect;
  });
  render(<SavedCategoryPicker prefix="Favoris" article={article} anchor={{ x: 200, y: 740 }} onClose={onClose} />);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); delete (window as unknown as Record<string, unknown>).visualViewport; });

it('le clavier s’ouvre pour le champ : le sélecteur remonte au-dessus, puis reprend sa place', () => {
  expect(menu().style.top).toBe('642px');
  screen.getByRole('textbox').focus();
  change({ height: 460 });
  expect(menu().style.top).toBe('302px'); // 460 - 150 - 8
  expect(menu().style.maxHeight).toBe('444px');
  change({ height: 800 });
  expect(menu().style.top).toBe('642px');
});

it('la page déjà remontée par le navigateur (Android) n’est pas comptée deux fois', () => {
  screen.getByRole('textbox').focus();
  change({ height: 460, offsetTop: 340 });
  expect(menu().style.top).toBe('642px');
});

/** La hauteur du calque, que le navigateur peut changer en ouvrant le clavier. */
const layer = (height: number) => Object.defineProperty(menu().parentElement!, 'offsetHeight', { configurable: true, value: height });

it('Safari iPhone : la page remontée, `innerHeight` réduit ne fait pas monter le sélecteur une seconde fois', () => {
  layer(800);
  screen.getByRole('textbox').focus();
  change({ height: 460 });
  expect(menu().style.top).toBe('302px');
  vi.stubGlobal('innerHeight', 460);
  change({ height: 460, offsetTop: 340 });
  expect(menu().style.top).toBe('642px');
});

it('app installée sur iPhone : le calque raccourci par le clavier fait remonter le sélecteur', () => {
  layer(800);
  screen.getByRole('textbox').focus();
  layer(738);
  change({ height: 404, offsetTop: 396 });
  expect(menu().style.top).toBe('580px'); // 738 - 150 - 8
});

it('un toucher à côté ferme, un toucher dedans non', () => {
  fireEvent.click(menu());
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(menu().previousElementSibling!);
  expect(onClose).toHaveBeenCalledOnce();
});

// Le navigateur donne alors le clic à l'ancêtre commun du champ et du voile.
it('sélectionner le nom tapé en relâchant la souris hors du menu ne le ferme pas', () => {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Lecture' } });
  fireEvent.click(menu().parentElement!);
  expect(onClose).not.toHaveBeenCalled();
});

it('aucun clic du sélecteur ne remonte à la ligne d’article qui le porte', () => {
  cleanup();
  const openRow = vi.fn();
  render(<div onClick={openRow}><SavedCategoryPicker prefix="Favoris" article={article} anchor={{ x: 200, y: 740 }} onClose={onClose} /></div>);
  for (const el of [menu(), menu().parentElement!, menu().previousElementSibling!]) fireEvent.click(el);
  expect(openRow).not.toHaveBeenCalled();
});
