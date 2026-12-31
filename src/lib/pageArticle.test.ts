// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { pageArticle } from './pageArticle';

function box(scrollTop: number, clientHeight = 800, scrollHeight = 3000) {
  const el = document.createElement('div');
  Object.defineProperties(el, { clientHeight: { value: clientHeight }, scrollHeight: { value: scrollHeight } });
  el.scrollTop = scrollTop;
  el.scrollBy = vi.fn() as never;
  return el;
}

describe('pageArticle — la barre d’espace dans un article', () => {
  it('descend d’un écran, avec un peu de recouvrement', () => {
    const el = box(0);
    expect(pageArticle(el, false)).toBe(true);
    const { top } = vi.mocked(el.scrollBy).mock.calls[0][0] as unknown as ScrollToOptions;
    expect(top).toBeGreaterThan(600);
    expect(top).toBeLessThan(800);
  });

  it('au bout, ou article plus court que l’écran : rien à descendre', () => {
    for (const el of [box(2200), box(2199), box(0, 800, 500)]) {
      expect(pageArticle(el, false)).toBe(false);
      expect(el.scrollBy).not.toHaveBeenCalled();
    }
  });

  it('avec Maj, remonte ; tout en haut, rien', () => {
    const el = box(900);
    expect(pageArticle(el, true)).toBe(true);
    expect((vi.mocked(el.scrollBy).mock.calls[0][0] as unknown as ScrollToOptions).top).toBeLessThan(0);
    expect(pageArticle(box(0), true)).toBe(false);
  });
});
