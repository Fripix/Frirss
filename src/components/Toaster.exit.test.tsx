// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { render, cleanup, act } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

import Toaster from './Toaster';
import { useUiStore } from '../stores/uiStore';

/*
 * Un message arrivait en glissant et partait d'un coup : retiré du magasin, il
 * quittait l'écran dans la même image. Une copie finit maintenant de s'effacer
 * à sa place (même procédé que la feuille du bas) — hors de la région
 * `aria-live`, pour ne pas être relue, et sans prendre ni clic ni focus.
 */
describe('Toaster — un message s’efface au lieu de disparaître', () => {
  let finish: () => void = () => {};
  const frames: Array<{ opacity?: number | string }[]> = [];
  function withAnimations() {
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value(keyframes: { opacity?: number | string }[]) {
        frames.push(keyframes);
        return { finished: new Promise<void>((resolve) => { finish = resolve; }) };
      },
    });
  }
  beforeEach(() => { useUiStore.setState({ toasts: [] }); });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
    frames.length = 0;
    document.querySelectorAll('[data-leaving]').forEach((n) => n.remove());
  });

  const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
  const ghost = () => document.querySelector<HTMLElement>('.toast[data-leaving]');
  const push = () => act(() => { useUiStore.getState().pushToast('Article envoyé'); });
  const dismiss = () => act(() => { useUiStore.getState().dismissToast(useUiStore.getState().toasts[0].id); });

  it('retiré, une copie finit de s’effacer, puis s’en va', async () => {
    withAnimations();
    render(<Toaster />);
    push();
    dismiss();
    await settle();
    expect(ghost()).not.toBeNull();
    expect(ghost()!.textContent).toContain('Article envoyé');
    expect(Number(frames[0][frames[0].length - 1].opacity)).toBe(0);
    finish();
    await settle();
    expect(ghost()).toBeNull();
  });

  it('la copie n’est ni relue, ni cliquable, ni dans la région d’annonce', async () => {
    withAnimations();
    const view = render(<Toaster />);
    push();
    dismiss();
    await settle();
    expect(ghost()?.getAttribute('aria-hidden')).toBe('true');
    expect(ghost()?.hasAttribute('inert')).toBe(true);
    expect(view.container.querySelector('.toaster')!.contains(ghost())).toBe(false);
    expect(view.container.querySelector('.toaster .toast')).toBeNull();
  });

  it('elle reste où était le message', async () => {
    withAnimations();
    const view = render(<Toaster />);
    push();
    const row = view.container.querySelector<HTMLElement>('.toast')!;
    row.getBoundingClientRect = () => ({ left: 40, top: 500, width: 320, height: 44, right: 360, bottom: 544, x: 40, y: 500, toJSON() {} });
    dismiss();
    await settle();
    expect(ghost()!.style.left).toBe('40px');
    expect(ghost()!.style.top).toBe('500px');
    expect(ghost()!.style.width).toBe('320px');
  });

  /* Campagne 1.11.2, m6 : chaque disposition (téléphone, tablette, bureau)
   * monte son propre `<Toaster/>`. Une rotation démontait l'ancien, dont la
   * copie s'effaçait pendant que le nouveau montrait le même message : deux
   * messages pendant ~170 ms. */
  it('changement de disposition : le message n’est pas retiré, pas de copie', async () => {
    withAnimations();
    const before = render(<Toaster />);
    push();
    before.unmount();
    render(<Toaster />);
    await settle();
    expect(ghost()).toBeNull();
    expect(document.querySelectorAll('.toast:not([data-leaving])')).toHaveLength(1);
  });

  it('retiré pendant que la disposition change : la copie s’efface quand même', async () => {
    withAnimations();
    const before = render(<Toaster />);
    push();
    act(() => { useUiStore.getState().dismissToast(useUiStore.getState().toasts[0].id); before.unmount(); });
    await settle();
    expect(ghost()).not.toBeNull();
  });

  it('deux messages, un seul retiré : une seule copie', async () => {
    withAnimations();
    render(<Toaster />);
    push();
    act(() => { useUiStore.getState().pushToast('Deuxième'); });
    dismiss();
    await settle();
    expect(document.querySelectorAll('.toast[data-leaving]')).toHaveLength(1);
    expect(ghost()!.textContent).toContain('Article envoyé');
  });

  it('mouvement réduit : il disparaît tout de suite', async () => {
    withAnimations();
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: /reduced-motion/.test(q), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    render(<Toaster />);
    push();
    dismiss();
    await settle();
    expect(ghost()).toBeNull();
  });

  it('sans animation possible, il disparaît tout de suite', async () => {
    render(<Toaster />);
    push();
    dismiss();
    await settle();
    expect(ghost()).toBeNull();
  });

  // La copie garde la classe `.toast` : sans cette règle elle rejouerait
  // l'entrée (`toast-in`) au lieu de s'effacer.
  it('la copie ne rejoue pas l’entrée', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../styles/index.css'), 'utf8');
    const rule = css.match(/\.toast\[data-leaving\]\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/animation:\s*none/);
    expect(rule).toMatch(/position:\s*fixed/);
    expect(rule).toMatch(/pointer-events:\s*none/);
  });
});

/*
 * « Gérer les étiquettes » laissait 74 px au texte à 320 px de large. Seul le
 * message qui le demande passe ses boutons dessous, et sous 464 px seulement.
 */
describe('Toaster — boutons sous le texte, sur demande', () => {
  it('un message ordinaire, « Annuler » compris, garde sa mise en page', () => {
    useUiStore.setState({ toasts: [] });
    const view = render(<Toaster />);
    act(() => {
      const { pushToast } = useUiStore.getState();
      pushToast('12 articles marqués', { action: { label: 'Annuler', run: () => {} }, keep: true });
      pushToast('Une phrase longue', { action: { label: 'Gérer les étiquettes', run: () => {} }, stack: true });
    });
    expect([...view.container.querySelectorAll('.toast')].map((t) => t.hasAttribute('data-stack'))).toEqual([false, true]);
    const css = fs.readFileSync(path.resolve('src/styles/index.css'), 'utf8');
    expect(css).toMatch(/@media \(max-width: 463px\) \{\s*\.toast\[data-stack\] \{ flex-wrap: wrap; \}/);
    cleanup();
  });
});
