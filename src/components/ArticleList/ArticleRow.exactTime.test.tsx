// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { ArticleRow } from './ArticleList';
import ArticleCard from './ArticleCard';
import { DEFAULT_ROW_ACTIONS } from '../../lib/rowActions';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { date?: string }) => (o?.date ? `${k}|${o.date}` : k) }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

/*
 * L'heure d'une ligne dit « il y a 2 h » ; la date exacte et le moment de
 * réception se lisent dans la bulle maison. Le `title` du navigateur ferait
 * doublon avec elle : l'élément porte `data-tip`, jamais les deux.
 */
const article = {
  id: '1700000000000000', title: 'T', summary: 's', source: 'Src', sourceId: 'feed/1',
  content: '<p>corps</p>', url: 'https://example.com/1', published: 1699996400000,
  read: false, starred: false, labels: [],
} as unknown as Article;
const noop = () => {};

function expectTip(el: Element | null) {
  expect(el).not.toBeNull();
  const tip = el!.getAttribute('data-tip') ?? '';
  expect(tip.split('\n')).toHaveLength(2);
  expect(tip).toContain('articleList.publishedAt|');
  expect(tip).toContain('articleList.receivedAt|');
  expect(el!.hasAttribute('title')).toBe(false);
  expect(el!.hasAttribute('aria-label')).toBe(false);
  // Aucun ancêtre ne porte une seconde bulle.
  for (let p = el!.parentElement; p; p = p.parentElement) {
    expect(p.hasAttribute('title') || p.hasAttribute('data-tip')).toBe(false);
  }
}

describe('heure exacte au survol de l’heure d’une ligne', () => {
  it.each(['preview', 'standard', 'compact'] as const)('ligne (%s)', (viewMode) => {
    const { container } = render(
      <ArticleRow article={article} viewMode={viewMode} showSource rowActions={DEFAULT_ROW_ACTIONS} active={false}
        onSelect={noop} onToggleStar={noop} onToggleRead={noop} onToggleReadLater={noop} onOpenSource={noop} />,
    );
    expectTip(container.querySelector('[data-theme="list-time"]'));
  });

  it('carte', () => {
    const { container } = render(
      <ArticleCard article={article} showSource rowActions={DEFAULT_ROW_ACTIONS} active={false}
        onSelect={noop} onToggleStar={noop} onToggleRead={noop} onToggleReadLater={noop} onOpenSource={noop} />,
    );
    expectTip(container.querySelector('.article-card__time'));
  });

  it('identifiant illisible : la publication seule', () => {
    const { container } = render(
      <ArticleRow article={{ ...article, id: 'xyz' }} viewMode="standard" showSource rowActions={DEFAULT_ROW_ACTIONS} active={false}
        onSelect={noop} onToggleStar={noop} onToggleRead={noop} onToggleReadLater={noop} onOpenSource={noop} />,
    );
    const tip = container.querySelector('[data-theme="list-time"]')!.getAttribute('data-tip')!;
    expect(tip.startsWith('articleList.publishedAt|')).toBe(true);
    expect(tip).not.toContain('\n');
  });
});

/*
 * Une ligne gardée hors ligne avant le correctif peut porter une date que
 * `Date` ne sait pas porter (au-delà de l'an 275 760) : son rendu levait
 * `RangeError: Invalid time value`, et toute l'application tombait sur
 * « Something went wrong », à chaque rechargement. La ligne se rend, sans
 * heure ; la bulle garde la réception.
 */
describe('une ligne dont la date est hors limites se rend', () => {
  const bad = [8_640_009_504_000_000, Number.NaN, 8.64e15 + 1];

  it.each(['preview', 'standard', 'compact'] as const)('ligne (%s)', (viewMode) => {
    for (const published of bad) {
      const { container, unmount } = render(
        <ArticleRow article={{ ...article, published }} viewMode={viewMode} showSource rowActions={DEFAULT_ROW_ACTIONS} active={false}
          onSelect={noop} onToggleStar={noop} onToggleRead={noop} onToggleReadLater={noop} onOpenSource={noop} />,
      );
      const time = container.querySelector('[data-theme="list-time"]')!;
      expect(time.textContent).toBe('');
      expect(time.getAttribute('data-tip')).toMatch(/^articleList\.receivedAt\|/);
      unmount();
    }
  });

  it('carte', () => {
    for (const published of bad) {
      const { container, unmount } = render(
        <ArticleCard article={{ ...article, published }} showSource rowActions={DEFAULT_ROW_ACTIONS} active={false}
          onSelect={noop} onToggleStar={noop} onToggleRead={noop} onToggleReadLater={noop} onOpenSource={noop} />,
      );
      expect(container.querySelector('.article-card__time')!.getAttribute('data-tip')).toMatch(/^articleList\.receivedAt\|/);
      unmount();
    }
  });

  it('identifiant géant : la réception hors limites est omise', () => {
    const { container } = render(
      <ArticleRow article={{ ...article, id: 'tag:google.com,2005:reader/item/ffffffffffffffff' }} viewMode="standard" showSource rowActions={DEFAULT_ROW_ACTIONS} active={false}
        onSelect={noop} onToggleStar={noop} onToggleRead={noop} onToggleReadLater={noop} onOpenSource={noop} />,
    );
    const tip = container.querySelector('[data-theme="list-time"]')!.getAttribute('data-tip')!;
    expect(tip).toMatch(/^articleList\.publishedAt\|/);
    expect(tip).not.toContain('\n');
  });
});
