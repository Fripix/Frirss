// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';
import type { Article } from '../../types';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));

import { LabelMenu } from './LabelMenu';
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

// Point 72 : le bouton dit que la liste est ouverte ; sur téléphone et
// tablette, qu'il ouvre une boîte de dialogue (la feuille du bas).
describe('LabelMenu — le bouton dit ce qu’il ouvre', () => {
  it.each([[undefined, null], ['bar', 'dialog']])('variante %s', (variant, popup) => {
    useFeedStore.setState({ labels: [], loadLabels: vi.fn() } as never);
    render(<LabelMenu article={article} variant={variant} />);
    const trigger = screen.getByTitle('readingPane.labels');
    expect(trigger.getAttribute('aria-haspopup')).toBe(popup);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('LabelMenu — focus à l’ouverture, à la souris', () => {
  it('dans le champ, prêt à écrire ; Échap le rend au bouton', () => {
    useFeedStore.setState({ labels: [{ id: 'user/-/label/Lire' }], loadLabels: vi.fn() } as never);
    render(<LabelMenu article={article} />);
    const trigger = screen.getByTitle('readingPane.labels');
    trigger.focus();
    fireEvent.click(trigger);
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
  });
});

// Le champ n'y prend pas le focus : le clavier virtuel s'ouvrirait.
describe('LabelMenu — focus à l’ouverture, au doigt', () => {
  beforeEach(() => { vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('coarse'), addEventListener() {}, removeEventListener() {} })); });
  afterEach(() => { vi.unstubAllGlobals(); });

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
    expect(tabbables[0]?.getAttribute('aria-label')).toBe('readingPane.findLabel');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
  });

  // Revue du lot : le focus tombait sur une boîte sans nom ni repère visible.
  it('la liste qui reçoit le focus est nommée pour un lecteur d’écran et garde un repère visible au clavier', () => {
    useFeedStore.setState({ labels: [], loadLabels: vi.fn() } as never);
    render(<LabelMenu article={article} />);
    fireEvent.click(screen.getByTitle('readingPane.labels'));
    const menu = document.activeElement as HTMLElement;
    expect(menu.getAttribute('role')).toBe('group');
    expect(menu.getAttribute('aria-label')).toBe('readingPane.labels');
    expect(menu.classList.contains('outline-none')).toBe(false);
    expect(menu.classList.contains('label-menu')).toBe(true);
    const css = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8');
    expect(css).toMatch(/\.label-menu:focus-visible\s*\{[^}]*outline:\s*2px solid/);
  });

  it('avec une étiquette : le focus va sur elle', () => {
    useFeedStore.setState({ labels: [{ id: 'user/-/label/Lire' }], loadLabels: vi.fn() } as never);
    render(<LabelMenu article={article} />);
    fireEvent.click(screen.getByTitle('readingPane.labels'));
    expect((document.activeElement as HTMLElement).textContent).toContain('Lire');
  });
});

// Une étiquette supprimée sur un autre appareil restait proposée dans le menu
// d'un appareil resté affiché (la liste n'était relue qu'au démarrage et au
// retour sur l'onglet) ; la cocher la recréait sur FreshRSS.
describe('LabelMenu — liste relue à chaque ouverture', () => {
  it('ouvert avec des étiquettes déjà connues, il relit la liste (sans recompter chaque étiquette)', () => {
    const loadLabels = vi.fn();
    useFeedStore.setState({ labels: [{ id: 'user/-/label/Vieille' }], loadLabels } as never);
    render(<LabelMenu article={article} />);
    expect(loadLabels).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTitle('readingPane.labels'));
    expect(loadLabels).toHaveBeenCalledTimes(1);
    expect(loadLabels).toHaveBeenCalledWith({ newCountsOnly: true });
    // La liste connue reste affichée pendant la relecture.
    expect(screen.getByText('Vieille')).toBeTruthy();
  });

  it('chaque ouverture relit, une seule fois', () => {
    const loadLabels = vi.fn();
    useFeedStore.setState({ labels: [{ id: 'user/-/label/A' }], loadLabels } as never);
    render(<LabelMenu article={article} />);
    const trigger = screen.getByTitle('readingPane.labels');
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    expect(loadLabels).toHaveBeenCalledTimes(2);
  });

  it('la réponse retire l’étiquette supprimée du menu ouvert', () => {
    const loadLabels = vi.fn(() => { useFeedStore.setState({ labels: [{ id: 'user/-/label/Gardée' }] } as never); });
    useFeedStore.setState({ labels: [{ id: 'user/-/label/Gardée' }, { id: 'user/-/label/Supprimée' }], loadLabels } as never);
    render(<LabelMenu article={article} />);
    fireEvent.click(screen.getByTitle('readingPane.labels'));
    expect(screen.queryByText('Supprimée')).toBeNull();
    expect(screen.getByText('Gardée')).toBeTruthy();
  });
});
