// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import { render, cleanup } from '@testing-library/react';
import { ArticleRow } from './ArticleList';
import { DEFAULT_ROW_ACTIONS } from '../../lib/rowActions';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

/*
 * L'article ouvert est marqué lu aussitôt : son titre passait au gris des
 * articles lus, sur le fond de la ligne choisie. Le plus pâle de la liste était
 * celui qu'on lisait.
 */
function title(viewMode: string, read: boolean, active: boolean) {
  const noop = () => {};
  const article = {
    id: 'a1', title: 'Le lac', summary: 'Résumé', source: 'Orbite', content: '<p>x</p>', url: 'https://example.com/1',
    published: Date.now(), read, starred: false, labels: [],
  } as unknown as Article;
  const c = render(
    <ArticleRow article={article} viewMode={viewMode} showSource rowActions={DEFAULT_ROW_ACTIONS} active={active}
      onSelect={noop} onToggleStar={noop} onToggleRead={noop} onToggleReadLater={noop} onOpenSource={noop} />,
  );
  return c.container.querySelector<HTMLElement>('.article-title')!;
}

describe('titre de l’article ouvert dans la liste', () => {
  it.each(['preview', 'simple', 'compact'])('densité %s : foncé même lu, et toujours en maigre', (viewMode) => {
    const open = title(viewMode, true, true);
    expect(open.style.color).toBe('var(--list-title)');
    expect(open.className).toContain('font-normal');
    cleanup();
    expect(title(viewMode, true, false).style.color).toBe('var(--list-title-read)');
    cleanup();
    expect(title(viewMode, false, false).style.color).toBe('var(--list-title)');
  });

  it('grille : ni gris ni estompage sur la carte ouverte', () => {
    const root = postcss.parse(fs.readFileSync(path.resolve(__dirname, '../../styles/index.css'), 'utf8'));
    const dimming: string[] = [];
    root.walkRules(/article-card--read/, (rule) => {
      rule.walkDecls(/^(opacity|color)$/, () => { dimming.push(...rule.selectors); });
    });
    expect(dimming.length).toBeGreaterThan(0);
    expect(dimming.filter((s) => !s.includes('.article-card--read:not(.article-card--active)'))).toEqual([]);
  });
});
