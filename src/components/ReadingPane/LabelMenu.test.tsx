// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));

import { LabelMenu } from './ReadingPane';
import { useFeedStore } from '../../stores/feedStore';

afterEach(cleanup);

const article = { id: 'a1', title: 'T', labels: [] } as unknown as Article;

// La liste d'étiquettes est une surface flottante : elle coupe les raccourcis
// (`data-floating-surface`), donc Échap doit pouvoir la fermer — avant, rien
// ne l'écoutait, et Échap quittait seulement le mode lecture derrière elle.
describe("LabelMenu — liste d'étiquettes sur bureau", () => {
  it('se ferme à Échap', () => {
    useFeedStore.setState({ labels: [], loadLabels: vi.fn() } as never);
    render(<LabelMenu article={article} />);
    fireEvent.click(screen.getByTitle('readingPane.labels'));
    expect(document.querySelector('[data-floating-surface]')).not.toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.querySelector('[data-floating-surface]')).toBeNull();
  });

  it("n'abandonne pas l'événement : Échap ne quitte pas aussi le mode Focus", () => {
    useFeedStore.setState({ labels: [], loadLabels: vi.fn() } as never);
    const outside = vi.fn();
    render(<LabelMenu article={article} />);
    fireEvent.click(screen.getByTitle('readingPane.labels'));
    document.addEventListener('keydown', outside);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    document.removeEventListener('keydown', outside);
    expect(outside).not.toHaveBeenCalled();
  });

  // iOS n'émet pas `mousedown` pour un tap hors d'un élément cliquable : à
  // l'écoute de `mousedown`, taper à côté laissait le menu ouvert sur iPad.
  it('se ferme sur un appui à côté (pointerdown, comme un tap)', () => {
    useFeedStore.setState({ labels: [], loadLabels: vi.fn() } as never);
    render(<LabelMenu article={article} />);
    fireEvent.click(screen.getByTitle('readingPane.labels'));
    fireEvent.pointerDown(document.body);
    expect(document.querySelector('[data-floating-surface]')).toBeNull();
  });
});

describe('LabelMenu — focus à l’ouverture', () => {
  it('sans étiquette : le focus entre dans la liste (le champ suit au premier Tab), Échap le rend au bouton', () => {
    useFeedStore.setState({ labels: [], loadLabels: vi.fn() } as never);
    render(<LabelMenu article={article} />);
    const trigger = screen.getByTitle('readingPane.labels');
    trigger.focus();
    fireEvent.click(trigger);
    const menu = document.querySelector('[data-floating-surface]') as HTMLElement;
    expect(document.activeElement).toBe(menu);
    // Le champ est le premier arrêt de tabulation dans la liste.
    const tabbables = Array.from(menu.querySelectorAll<HTMLElement>('input, button:not(:disabled)'));
    expect(tabbables[0]?.getAttribute('aria-label')).toBe('readingPane.newLabel');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
  });

  it('avec une étiquette : le focus va sur elle, comme avant', () => {
    useFeedStore.setState({ labels: [{ id: 'user/-/label/Lire' }], loadLabels: vi.fn() } as never);
    render(<LabelMenu article={article} />);
    fireEvent.click(screen.getByTitle('readingPane.labels'));
    expect((document.activeElement as HTMLElement).textContent).toContain('Lire');
  });
});
