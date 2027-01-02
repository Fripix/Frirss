// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';
import { PrefFold } from './prefsUi';
import { revealFolds } from './prefsFold';

afterEach(cleanup);
const toggle = () => screen.getByRole('button', { name: /Jeton/ });

describe('PrefFold — une partie repliée des Préférences', () => {
  it('fermée au départ : son contenu existe, caché, et le bouton dit son état', () => {
    render(<PrefFold label="Jeton maître" value="enregistré"><input aria-label="champ" /></PrefFold>);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    const body = document.getElementById(toggle().getAttribute('aria-controls')!)!;
    expect(body.hidden).toBe(true);
    expect(body.querySelector('input')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  // Le cadre rogne ce qui dépasse : au clavier, l'anneau ne se voyait plus.
  it('l’anneau de focus reste à l’intérieur de son cadre', () => {
    render(<PrefFold label="Jeton maître"><input aria-label="champ" /></PrefFold>);
    expect(toggle().style.outlineOffset).toBe('-2px');
  });

  it('s’ouvre et se referme au clic, et le dit à son parent', () => {
    const onToggle = vi.fn();
    render(<PrefFold label="Jeton maître" onToggle={onToggle}><input aria-label="champ" /></PrefFold>);
    fireEvent.click(toggle());
    expect(screen.getByRole('textbox')).toBeTruthy();
    fireEvent.click(toggle());
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(onToggle.mock.calls).toEqual([[true], [false]]);
  });

  // La recherche d'un réglage mesure la page juste après : l'ouverture ne peut
  // pas attendre le rendu suivant.
  it('un réglage cherché dedans l’ouvre tout de suite, et le bouton suit', () => {
    render(<PrefFold label="Jeton maître"><PrefFold label="Dedans"><input aria-label="champ" /></PrefFold></PrefFold>);
    const field = document.querySelector('input')!;
    act(() => {
      revealFolds(field);
      expect(field.closest('[hidden]')).toBeNull();
    });
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('textbox')).toBeTruthy();
    fireEvent.click(toggle());
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
