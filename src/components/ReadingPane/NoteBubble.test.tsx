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

describe('NoteBubble — image qui arrive après l’ouverture', () => {
  it('se replace dans l’écran et défile, sans reprendre le focus ni bouger sans raison', () => {
    let grew = () => {};
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { grew = cb; } observe() {} disconnect() {} });
    vi.stubGlobal('innerHeight', 800);
    let height = 50;
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => height);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return (this.tagName === 'A' ? { top: 600, bottom: 612, left: 400, right: 410, width: 10 } : { width: 120, height: Math.min(height, 50) }) as unknown as DOMRect;
    });
    render(<NoteBubble anchor={callInArticle()} html={'Voir <a href="https://x.example">lien</a>'} onClose={() => {}} />);
    const bubble = screen.getByRole('dialog');
    const link = screen.getByRole('link', { name: 'lien' });
    link.focus();
    expect(bubble.style.top).toBe('616px');
    height = 450;
    act(grew);
    expect(bubble.style.top).toBe('146px'); // au-dessus de l'appel : 600 - 4 - 450
    height = 900;
    act(grew);
    expect([bubble.style.top, bubble.style.maxHeight]).toEqual(['8px', '588px']);
    act(grew);
    expect([bubble.style.top, bubble.style.maxHeight]).toEqual(['8px', '588px']);
    expect(document.activeElement).toBe(link);
    vi.unstubAllGlobals();
  });

  // « Article complet » arrive pendant qu'on lit la note : l'appel quitte la page, et
  // son rectangle vaut zéro. La bulle sautait en haut à gauche de l'écran.
  it('garde sa place quand le texte complet remplace l’article dessous', () => {
    let grew = () => {};
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { grew = cb; } observe() {} disconnect() {} });
    vi.stubGlobal('innerHeight', 800);
    let height = 50;
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => height);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.tagName !== 'A') return { width: 120, height: 50 } as unknown as DOMRect;
      return (this.isConnected ? { top: 600, bottom: 612, left: 400, right: 410, width: 10 } : { top: 0, bottom: 0, left: 0, right: 0, width: 0 }) as unknown as DOMRect;
    });
    const call = callInArticle();
    render(<NoteBubble anchor={call} html="Une note" onClose={() => {}} />);
    const bubble = screen.getByRole('dialog');
    const { left } = bubble.style;
    call.remove();
    height = 450;
    act(grew);
    expect([bubble.style.left, bubble.style.top]).toEqual([left, '146px']);
    vi.unstubAllGlobals();
  });
});
