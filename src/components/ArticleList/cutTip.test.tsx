// @vitest-environment jsdom
//
// Liste compacte : le titre entier au survol, quand la ligne le coupe.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, createEvent } from '@testing-library/react';
import { ArticleRow } from './ArticleList';
import HoverTip from '../HoverTip';
import { DEFAULT_ROW_ACTIONS } from '../../lib/rowActions';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const TITLE = 'Un titre bien trop long pour sa ligne';
const article = {
  id: 'a1', title: TITLE, summary: 'S', source: 'The Verge', content: '', url: 'https://example.com/1',
  published: 1_700_000_000_000, read: false, starred: false, labels: [],
} as unknown as Article;
const noop = () => {};

function show(cut: boolean, viewMode = 'compact') {
  const wide = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(cut ? 300 : 100);
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(100);
  const c = render(
    <>
      <ArticleRow article={article} viewMode={viewMode} showSource rowActions={DEFAULT_ROW_ACTIONS} active={false} searchTerms={['titre']}
        onSelect={noop} onToggleStar={noop} onToggleRead={noop} onToggleReadLater={noop} onOpenSource={noop} />
      <HoverTip />
    </>,
  );
  const title = c.container.querySelector('.article-title')!;
  return { c, title, wide };
}
/** La souris arrive sur le lien du titre, comme dans un navigateur. */
function hover(el: Element, pointerType = 'mouse') {
  const over = createEvent.pointerOver(el);
  Object.defineProperty(over, 'pointerType', { value: pointerType });
  fireEvent(el, over);
  fireEvent.mouseOver(el);
}
const tip = () => document.querySelector('.hover-tip')?.textContent ?? null;

describe('titre coupé d’une ligne compacte', () => {
  it('montre le titre entier, mots de la recherche compris', () => {
    const { title } = show(true);
    hover(title.querySelector('a')!);
    expect(tip()).toBe(TITLE);
  });
  it('ne montre rien quand le titre tient', () => {
    const { title } = show(false);
    hover(title.querySelector('a')!);
    expect(tip()).toBeNull();
  });
  it('remesure à chaque survol : colonne élargie, plus de bulle', () => {
    const { title, wide } = show(true);
    hover(title);
    fireEvent.pointerOut(title, { relatedTarget: document.body });
    fireEvent.mouseOut(title, { relatedTarget: document.body });
    wide.mockReturnValue(100);
    hover(title);
    expect(tip()).toBeNull();
  });
  it('rien au doigt', () => {
    const { title } = show(true);
    hover(title, 'touch');
    expect(title.hasAttribute('data-tip')).toBe(false);
  });
  it('ne mesure rien au rendu', () => {
    const { wide } = show(true);
    expect(wide).not.toHaveBeenCalled();
  });
  it('le nom du flux coupé aussi ; l’heure garde sa bulle', () => {
    const { c } = show(true);
    hover(c.container.querySelector('[data-theme="list-source"]')!);
    expect(tip()).toBe('The Verge');
    const time = c.container.querySelector('[data-theme="list-time"]')!;
    hover(time);
    expect(tip()).toBe(time.getAttribute('data-tip'));
  });
  it('les autres densités ne coupent pas le titre : pas de bulle', () => {
    const { title } = show(true, 'simple');
    hover(title);
    expect(tip()).toBeNull();
  });
});
