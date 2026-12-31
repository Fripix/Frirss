// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { installImeKeys, takenByIme } from './imeKeys';
import CommandPalette from '../components/CommandPalette';
import { useUiStore } from '../stores/uiStore';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

const key = (init: KeyboardEventInit & { keyCode?: number }) => new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });

// Ce que les navigateurs envoient réellement pour Entrée.
const IME_ENTER = [
  ['Chrome sur Mac, en cours de saisie', { key: 'Enter', keyCode: 229, isComposing: true }],
  ['Safari, saisie qui vient de finir', { key: 'Enter', keyCode: 229, isComposing: false }],
  ['souris seule, sans la marque 229', { key: 'Enter', keyCode: 13, isComposing: true }],
] as const;

describe('takenByIme', () => {
  it.each(IME_ENTER)('à la saisie : %s', (_name, init) => {
    expect(takenByIme(key(init), false)).toBe(true);
  });

  it('à la saisie aussi : Échap, Tab et les flèches', () => {
    for (const k of ['Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
      expect(takenByIme(key({ key: k, keyCode: 229, isComposing: true })), k).toBe(true);
    }
  });

  it('à l’application : la même touche juste après, et sans saisie', () => {
    expect(takenByIme(key({ key: 'Enter', keyCode: 13 }))).toBe(false);
    expect(takenByIme(key({ key: 'Escape', keyCode: 27 }))).toBe(false);
  });

  // Gboard : Entrée arrive avec le code 13, le dernier mot parfois encore souligné.
  it('à l’application : Entrée sur Android, mot encore souligné compris', () => {
    expect(takenByIme(key({ key: 'Enter', keyCode: 13, isComposing: true }), true)).toBe(false);
    expect(takenByIme(key({ key: 'Enter', keyCode: 13, isComposing: false }), true)).toBe(false);
  });

  it('les autres touches passent, même marquées 229', () => {
    for (const k of ['Unidentified', 'Process', 'a', 'k', '新']) {
      expect(takenByIme(key({ key: k, keyCode: 229, isComposing: true })), k).toBe(false);
    }
  });
});

describe('installImeKeys — les écouteurs de l’application', () => {
  let remove = () => {};
  beforeEach(() => { remove = installImeKeys(); });
  afterEach(() => { remove(); cleanup(); });

  it('ni un champ, ni `document` en capture ne voient la touche ; la saisie la garde', () => {
    const field = vi.fn(); const doc = vi.fn();
    document.addEventListener('keydown', doc, true);
    try {
      const { getByRole } = render(<input onKeyDown={field} />);
      const input = getByRole('textbox');
      const enter = key({ key: 'Enter', keyCode: 229, isComposing: true });
      expect(input.dispatchEvent(enter)).toBe(true);
      expect(enter.defaultPrevented).toBe(false);
      expect(field).not.toHaveBeenCalled();
      expect(doc).not.toHaveBeenCalled();
      input.dispatchEvent(key({ key: 'Enter', keyCode: 13 }));
      expect(field).toHaveBeenCalledTimes(1);
      expect(doc).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('keydown', doc, true);
    }
  });

  it('palette : Entrée et Échap de la saisie ne lancent rien et ne ferment rien, les suivantes si', () => {
    Element.prototype.scrollIntoView = vi.fn();
    useUiStore.setState({ commandPaletteOpen: true });
    const { getByRole } = render(<CommandPalette />);
    const input = getByRole('combobox');
    for (const [, init] of IME_ENTER) fireEvent(input, key(init));
    fireEvent(input, key({ key: 'Escape', keyCode: 229, isComposing: true }));
    expect(useUiStore.getState().commandPaletteOpen).toBe(true);
    fireEvent(input, key({ key: 'Escape', keyCode: 27 }));
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
  });

  it('est posé avant le rendu de l’application', () => {
    const main = fs.readFileSync(path.join(process.cwd(), 'src/main.tsx'), 'utf8');
    const at = main.search(/^installImeKeys\(\);/m);
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(main.indexOf('loadLanguage(resolveInitialLanguage())'));
  });
});
