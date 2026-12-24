// @vitest-environment jsdom
//
// Un titre arabe ou persan qui commence par un mot latin (« Meta », « Huawei »)
// s'affichait de gauche à droite : `dir="auto"` suit le premier caractère fort.
// 6 titres sur 50 dans un flux tech arabe. Le sens suit maintenant la
// majorité des lettres ; à défaut de majorité de droite à gauche, rien ne
// change (`auto`).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { ArticleRow } from './ArticleList';
import ArticleCard from './ArticleCard';
import { DEFAULT_ROW_ACTIONS } from '../../lib/rowActions';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

const AR_TITLE = 'Meta Muse متاح الآن في السعودية والإمارات.. ما مزاياه وكيف تستخدمه؟';
const AR_SUMMARY = 'Huawei تقدم 3 أساور ذكية جديدة في السوق السعودي';
const base: Article = {
  id: 'a1', title: AR_TITLE, summary: AR_SUMMARY, source: 'عالم التقنية',
  content: '<p>body</p>', url: 'https://example.com/1', published: Date.now(),
  read: false, starred: false, labels: [],
} as unknown as Article;
const noop = () => {};
const handlers = { onSelect: noop, onToggleStar: noop, onToggleRead: noop, onToggleReadLater: noop, onOpenSource: noop };

function row(over: Partial<Article>, viewMode: 'compact' | 'normal' = 'normal') {
  return render(<ArticleRow article={{ ...base, ...over }} viewMode={viewMode} showSource rowActions={DEFAULT_ROW_ACTIONS} active={false} {...handlers} />);
}
const titleOf = (c: HTMLElement) => c.querySelector('.article-title') as HTMLElement;

describe('sens d’écriture des titres et résumés de la liste', () => {
  it('ligne : titre et résumé arabes commençant par un mot latin, de droite à gauche', () => {
    const { container } = row({});
    expect(titleOf(container).getAttribute('dir')).toBe('rtl');
    expect(container.querySelector('p[data-theme="list-summary"]')?.getAttribute('dir')).toBe('rtl');
  });

  it('ligne compacte : même chose', () => {
    const { container } = row({}, 'compact');
    expect(titleOf(container).getAttribute('dir')).toBe('rtl');
  });

  it('un titre français ou anglais reste en `auto`, même avec un nom arabe dedans', () => {
    for (const title of ['Hello World', 'Le ministre محمد a parlé hier soir à la presse', 'محمد says the deal is done for the season']) {
      const { container } = row({ title, summary: 'A short summary' });
      expect([title, titleOf(container).getAttribute('dir')]).toEqual([title, 'auto']);
      cleanup();
    }
  });

  it('un titre arabe qui commence en arabe reste de droite à gauche', () => {
    const { container } = row({ title: 'سامسونج تطلق هاتف Galaxy الجديد' });
    expect(titleOf(container).getAttribute('dir')).toBe('rtl');
  });

  it('carte de grille : titre et résumé', () => {
    const { container } = render(<ArticleCard article={base} showSource rowActions={DEFAULT_ROW_ACTIONS} active={false} {...handlers} />);
    expect(container.querySelector('.article-card__title')?.getAttribute('dir')).toBe('rtl');
    expect(container.querySelector('.article-card__summary')?.getAttribute('dir')).toBe('rtl');
  });
});
