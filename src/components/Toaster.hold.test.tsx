// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

import Toaster from './Toaster';
import { useUiStore } from '../stores/uiStore';

/*
 * Un bandeau qui propose une action (« Annuler » après « Tout lu ») partait
 * au bout de 6,5 s, même pendant qu'on visait son bouton : au clavier ou au
 * lecteur d'écran, l'atteindre prend souvent plus, et le focus retombait sur
 * <body> — l'annulation était perdue (WCAG 2.2.1). Il attend désormais tant
 * que la souris le survole ou que le focus y est.
 */
describe('Toaster — un bandeau visé ne part pas', () => {
  beforeEach(() => { vi.useFakeTimers(); useUiStore.setState({ toasts: [] }); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  const push = () => act(() => { useUiStore.getState().pushToast('fait', { action: { label: 'Annuler', run: () => {} } }); });

  it('attend tant que la souris le survole', () => {
    const c = render(<Toaster />);
    push();
    fireEvent.pointerEnter(c.container.querySelector('.toast')!, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(useUiStore.getState().toasts).toHaveLength(1);
    fireEvent.pointerLeave(c.container.querySelector('.toast')!, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  // Au doigt, le navigateur simule l'entrée de la souris au toucher, et rien n'en
  // annonce la sortie : après « Annuler », le résultat restait jusqu'à la croix.
  it('part tout seul après un toucher', () => {
    const c = render(<Toaster />);
    push();
    const toast = c.container.querySelector('.toast')!;
    fireEvent.pointerEnter(toast, { pointerType: 'touch' });
    fireEvent.mouseEnter(toast);
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  it('attend tant que le focus est sur son bouton', () => {
    const c = render(<Toaster />);
    push();
    const btn = c.getByRole('button', { name: 'Annuler' });
    act(() => { btn.focus(); });
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(useUiStore.getState().toasts).toHaveLength(1);
    act(() => { btn.blur(); });
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  // « Annuler » au clavier : l'annulation retire le bouton du bandeau, qui
  // affiche son résultat. Un élément retiré sous le focus n'émet pas de blur :
  // le bandeau se croyait tenu et ne partait plus qu'à la croix.
  it('repart quand le bouton qui avait le focus disparaît', () => {
    const c = render(<Toaster />);
    push();
    const btn = c.getByRole('button', { name: 'Annuler' });
    act(() => { btn.focus(); });
    const id = useUiStore.getState().toasts[0].id;
    act(() => { useUiStore.getState().updateToast(id, { message: 'annulé', action: undefined }); });
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });
});
