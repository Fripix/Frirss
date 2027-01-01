// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import NoteBubble from './NoteBubble';

afterEach(() => { cleanup(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

function callInArticle() {
  const call = document.createElement('a');
  call.href = '#fn1';
  call.textContent = '1';
  document.body.append(call);
  call.focus();
  return call;
}

describe('NoteBubble — clavier', () => {
  // Un navigateur refuse le focus à un élément caché, jsdom l'accepte : ce que
  // l'on vérifie est donc que la bulle n'est pas cachée quand elle le demande.
  it('est visible au moment où elle prend le focus', () => {
    const seen: string[] = [];
    const focus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, o?: FocusOptions) {
      if (this.getAttribute('role') === 'dialog') seen.push(getComputedStyle(this).visibility);
      focus.call(this, o);
    });
    render(<NoteBubble anchor={callInArticle()} html="Une note" onClose={() => {}} />);
    expect(seen).toEqual(['visible']);
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
  });

  it('Tab va au lien de la note et y reste, même sans lien : jamais derrière la bulle', () => {
    const { rerender } = render(<NoteBubble anchor={callInArticle()} html={'Voir <a href="https://x.example">lien</a>'} onClose={() => {}} />);
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'lien' }));
    expect(fireEvent.keyDown(document.activeElement!, { key: 'Tab' })).toBe(false);
    rerender(<NoteBubble anchor={document.querySelector('a')!} html="Sans lien" onClose={() => {}} />);
    expect(fireEvent.keyDown(document.body, { key: 'Tab' })).toBe(false);
  });

  it('Échap la ferme, et le focus revient à l’appel', async () => {
    const call = callInArticle();
    const onClose = vi.fn();
    const { unmount } = render(<NoteBubble anchor={call} html="Une note" onClose={onClose} />);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    unmount();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(document.activeElement).toBe(call);
  });
});
