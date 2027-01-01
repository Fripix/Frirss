// @vitest-environment jsdom
//
// Les mots-clés d'un article sur une ligne. jsdom ne met rien en page : chaque
// pastille reçoit une largeur d'après son texte, et la ligne celle du test.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}${JSON.stringify(o)}` : k), i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import ArticleTags from './ArticleTags';

let rowWidth = 300;
let resized: (() => void)[] = [];
/** 10 px par lettre, 20 px de marges. */
const pillWidth = (el: Element) => (el.textContent ?? '').length * 10 + 20;

beforeEach(() => {
  rowWidth = 300; resized = [];
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized.push(cb); } observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const box = (left: number, width: number) => ({ left, width, right: left + width, top: 0, bottom: 27, height: 27, x: left, y: 0 }) as DOMRect;
    if (this.classList.contains('article-tags')) return box(0, rowWidth);
    if (this.classList.contains('summarize-pill')) return box(0, 90);
    if (this.dataset.labelId) {
      let left = 0;
      for (let p = this.previousElementSibling; p; p = p.previousElementSibling) left += pillWidth(p) + 6;
      return box(left, pillWidth(this));
    }
    return box(0, pillWidth(this));
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const label = (name: string) => ({ id: `user/-/label/${name}`, name, color: 'red', ink: 'white' });
const tags = (n: number) => Array.from({ length: n }, (_, i) => `mot${String(i).padStart(2, '0')}`); // 70 px chacun
const noop = () => {};
const visible = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-keyword]')].filter((el) => !el.hidden).map((el) => el.textContent);
const more = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('button[aria-expanded]');

describe('ArticleTags — mots-clés sur une ligne', () => {
  it('sans étiquette, mot-clé ni « Résumer » : rien', () => {
    expect(render(<ArticleTags labels={[]} tags={[]} onKeyword={noop} />).container.innerHTML).toBe('');
  });

  it('tous quand ils tiennent, sans « +N »', () => {
    const c = render(<ArticleTags labels={[]} tags={tags(1)} onKeyword={noop} />).container;
    expect(visible(c)).toEqual(['mot00']);
    expect(more(c)).toBeNull();
  });

  it('autant que la largeur le permet, puis le nombre de ceux qui restent', () => {
    // 3 × 70 + 2 × 6 + 6 + « +40 » (50) = 278.
    const c = render(<ArticleTags labels={[]} tags={tags(40)} onKeyword={noop} />).container;
    expect(visible(c)).toEqual(['mot00', 'mot01', 'mot02']);
    expect(more(c)!.textContent).toBe('+37');
    expect(more(c)!.getAttribute('aria-expanded')).toBe('false');
    expect(more(c)!.getAttribute('aria-label')).toBe('readingPane.moreKeywords{"count":37}');
  });

  it('se remesure quand la largeur change', () => {
    const c = render(<ArticleTags labels={[]} tags={tags(40)} onKeyword={noop} />).container;
    rowWidth = 600;
    act(() => { resized.forEach((cb) => cb()); });
    expect(visible(c)).toHaveLength(7);
    expect(more(c)!.textContent).toBe('+33');
  });

  it('« +N » montre tout, disparaît, et le focus passe au premier mot-clé révélé', () => {
    const c = render(<ArticleTags labels={[]} tags={tags(40)} onKeyword={noop} />).container;
    more(c)!.focus();
    fireEvent.click(more(c)!);
    expect(visible(c)).toHaveLength(40);
    expect(more(c)).toBeNull();
    expect(document.activeElement?.textContent).toBe('mot03');
    // Un redimensionnement ne replie pas ce que le lecteur a déplié.
    act(() => { resized.forEach((cb) => cb()); });
    expect(visible(c)).toHaveLength(40);
  });

  it('un autre article repart replié', () => {
    const c = render(<ArticleTags key="a" labels={[]} tags={tags(40)} onKeyword={noop} />);
    fireEvent.click(more(c.container)!);
    c.rerender(<ArticleTags key="b" labels={[]} tags={tags(9)} onKeyword={noop} />);
    expect(visible(c.container)).toHaveLength(3);
  });

  it('les étiquettes du lecteur et « Résumer » restent, et prennent leur part de la ligne', () => {
    rowWidth = 420;
    const c = render(<ArticleTags labels={[label('Tech')]} tags={tags(9)} onKeyword={noop} summarize={{ onClick: noop }} />).container;
    // 420 − 96 (Résumer) − 66 (Tech) = 258 : deux mots-clés et « +7 ».
    expect(c.querySelectorAll('[data-label-id]')).toHaveLength(1);
    expect(visible(c)).toEqual(['mot00', 'mot01']);
    expect(c.querySelector('.summarize-pill')).not.toBeNull();
  });

  it('un mot-clé trop long est coupé ; de droite à gauche, par sa fin à lui', () => {
    const long = 'كلمة'.repeat(40);
    const c = render(<ArticleTags labels={[]} tags={[long, 'mot', 'autre']} onKeyword={noop} />).container;
    expect(visible(c)).toEqual([long]);
    const text = c.querySelector('[data-keyword] > span')!;
    expect(text.getAttribute('dir')).toBe('auto');
    expect(text.classList.contains('truncate')).toBe(true);
    expect(c.querySelector<HTMLElement>('.keyword-group')!.style.maxWidth).toBe('299.5px');
    expect(more(c)!.textContent).toBe('+2');
  });

  it('un mot-clé touché se cherche', () => {
    const onKeyword = vi.fn();
    const c = render(<ArticleTags labels={[]} tags={['Web']} onKeyword={onKeyword} />);
    fireEvent.click(c.getByRole('button', { name: 'Web' }));
    expect(onKeyword).toHaveBeenCalledExactlyOnceWith('Web');
  });

  it('la feuille de style cache vraiment une pastille `hidden` (`inline-flex` l’emporterait)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8');
    expect(css).toMatch(/\.keyword-pill\[hidden\]\s*\{\s*display:\s*none/);
    expect(css).toMatch(/\.keyword-group\[data-measuring\] > \.keyword-pill\s*\{[^}]*display:\s*inline-flex/);
  });
});
