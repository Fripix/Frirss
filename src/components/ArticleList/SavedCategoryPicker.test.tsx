// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import SavedCategoryPicker from './SavedCategoryPicker';
import { useUiStore } from '../../stores/uiStore';

afterEach(cleanup);

const article = { id: 'a1', title: 'T', labels: [] } as unknown as Article;

describe('SavedCategoryPicker — clavier', () => {
  it('se ferme à Échap, sans laisser l\'événement continuer', () => {
    // La garde de `useKeyboardNav` se tait tant que le sélecteur est ouvert :
    // sans son propre Échap, le clavier restait mort jusqu'à un clic.
    const onClose = vi.fn();
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    render(<SavedCategoryPicker prefix="saved/" article={article} anchor={{ x: 10, y: 10 }} onClose={onClose} />);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    document.removeEventListener('keydown', outside);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(outside).not.toHaveBeenCalled();
  });
});

// Placé d'après une hauteur supposée de 260 px : avec beaucoup de catégories, la
// fin de la liste et le champ « nouvelle catégorie » passaient sous l'écran.
describe('SavedCategoryPicker — beaucoup de catégories', () => {
  const many = Array.from({ length: 40 }, (_, i) => `Cat ${String(i).padStart(2, '0')}`);
  const open = (height: number, y: number) => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ width: 210, height, left: 0, top: 0, right: 210, bottom: height, x: 0, y: 0, toJSON: () => ({}) });
    useUiStore.setState({ savedCategoryNames: { Favoris: many } });
    render(<SavedCategoryPicker prefix="Favoris" article={{ ...article, labels: ['user/-/label/Favoris/Cat 03'] }} anchor={{ x: 400, y }} onClose={() => {}} />);
    rect.mockRestore();
    return document.querySelector('[data-floating-surface]') as HTMLElement;
  };

  it('reste entier dans la fenêtre, et défile', () => {
    const menu = open(window.innerHeight - 16, window.innerHeight - 40);
    expect(menu.style.top).toBe('8px');
    expect(menu.style.overflowY).toBe('auto');
    expect(menu.style.maxHeight).toContain('16px');
  });

  it('remonte de sa vraie hauteur près du bas de l’écran', () => {
    const menu = open(400, window.innerHeight - 40);
    expect(menu.style.top).toBe(`${window.innerHeight - 400 - 8}px`);
  });

  it('dit quelle catégorie est choisie autrement que par une coche', () => {
    open(400, 10);
    expect(screen.getByRole('button', { name: /Cat 03/, pressed: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Cat 04/, pressed: false })).toBeTruthy();
  });
});

// Depuis la barre du bas d'un article : dessous, il n'y a que le bord de l'écran.
describe('SavedCategoryPicker — au-dessus de son bouton', () => {
  const open = (height: number) => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ width: 210, height, left: 0, top: 0, right: 210, bottom: height, x: 0, y: 0, toJSON: () => ({}) });
    render(<SavedCategoryPicker prefix="saved/" article={article} anchor={{ x: 20, y: 760, above: 700 }} onClose={() => {}} />);
    rect.mockRestore();
    return document.querySelector('[data-floating-surface]') as HTMLElement;
  };

  it('se pose juste au-dessus, sans sortir par le côté', () => {
    const menu = open(150);
    expect(menu.style.top).toBe('544px');
    expect(menu.style.left).toBe('8px');
  });

  it('ne dépasse pas la place qu’il y a au-dessus : il défile', () => {
    expect(open(150).style.maxHeight).toContain('694px');
  });
});
