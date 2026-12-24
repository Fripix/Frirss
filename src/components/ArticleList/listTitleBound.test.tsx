// @vitest-environment jsdom
//
// Un titre de 2 000 caractères n'était borné nulle part : la ligne faisait
// 1 117 px de haut à 320 px (iPhone SE). La ligne et la carte bornent le
// titre affiché ; le volet garde le titre entier.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { ArticleRow } from './ArticleList';
import ArticleCard from './ArticleCard';
import { DEFAULT_ROW_ACTIONS } from '../../lib/rowActions';
import type { Article } from '../../types';
import { LIST_TITLE_MAX } from '../../lib/articleTitle';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

const base: Article = {
  id: 'a1', title: 'T', summary: 'S', source: 'Src',
  content: '<p>body</p>', url: 'https://example.com/1', published: Date.now(),
  read: false, starred: false, labels: [],
} as unknown as Article;
const noop = () => {};
const handlers = { onSelect: noop, onToggleStar: noop, onToggleRead: noop, onToggleReadLater: noop, onOpenSource: noop };
const HUGE = 'Titre démesuré '.repeat(140);

describe('titre borné dans la liste', () => {
  for (const viewMode of ['normal', 'compact'] as const) {
    it(`ligne ${viewMode} : un titre de 2 000 caractères est borné, son libellé accessible aussi`, () => {
      const { container } = render(<ArticleRow article={{ ...base, title: HUGE }} viewMode={viewMode} showSource rowActions={DEFAULT_ROW_ACTIONS} active={false} {...handlers} />);
      const title = container.querySelector('.article-title') as HTMLElement;
      expect(title.textContent!.length).toBeLessThanOrEqual(LIST_TITLE_MAX + 1);
      expect(title.textContent!.endsWith('…')).toBe(true);
      const labelled = container.querySelector('[aria-label]') as HTMLElement;
      expect(labelled.getAttribute('aria-label')!.length).toBeLessThanOrEqual(LIST_TITLE_MAX + 1);
    });
  }

  it('un titre ordinaire reste entier', () => {
    const title = 'Il trouve l’avocat trop cher et prépare le procès de sa femme avec ChatGPT, voici ce qui s’est passé ensuite au tribunal';
    const { container } = render(<ArticleRow article={{ ...base, title }} viewMode="normal" showSource rowActions={DEFAULT_ROW_ACTIONS} active={false} {...handlers} />);
    expect(container.querySelector('.article-title')?.textContent).toBe(title);
  });

  it('un terme cherché dans le début du titre reste surligné', () => {
    const { container } = render(<ArticleRow article={{ ...base, title: 'Rust ' + HUGE }} viewMode="normal" showSource rowActions={DEFAULT_ROW_ACTIONS} active={false} searchTerms={['rust']} {...handlers} />);
    expect(container.querySelector('.article-title mark')?.textContent?.toLowerCase()).toBe('rust');
  });

  it('carte de grille : même borne', () => {
    const { container } = render(<ArticleCard article={{ ...base, title: HUGE }} showSource rowActions={DEFAULT_ROW_ACTIONS} active={false} {...handlers} />);
    expect(container.querySelector('.article-card__title')!.textContent!.length).toBeLessThanOrEqual(LIST_TITLE_MAX + 1);
  });
});
