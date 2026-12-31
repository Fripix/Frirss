// @vitest-environment jsdom
//
// Entrée sur l'étoile, l'horloge ou la coche d'une ligne ouvrait l'article (et
// le marquait lu) au lieu d'agir sur le bouton. De même dans le champ
// « nouvelle catégorie », rendu ailleurs dans la page mais enfant de la ligne
// pour React : l'article s'ouvrait par-dessous.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { ArticleRow } from './ArticleList';
import ArticleCard from './ArticleCard';
import { DEFAULT_ROW_ACTIONS } from '../../lib/rowActions';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
afterEach(cleanup);

const article = {
  id: 'a1', title: 'Hello', summary: 'S', source: 'V', content: '<p>b</p>', url: 'https://example.com/1',
  published: Date.now(), read: false, starred: false, labels: [],
} as unknown as Article;
const noop = () => {};

describe.each(['compact', 'normal', 'preview', 'card'] as const)('Entrée dans une ligne « %s »', (kind) => {
  function setup() {
    const onSelect = vi.fn();
    const common = {
      article, showSource: true, rowActions: DEFAULT_ROW_ACTIONS, active: false,
      onSelect, onToggleStar: noop, onToggleRead: noop, onToggleReadLater: noop, onOpenSource: noop,
    };
    const { container } = kind === 'card'
      ? render(<ArticleCard {...common} />)
      : render(<ArticleRow {...common} viewMode={kind} />);
    return { onSelect, row: container.querySelector('[data-article-id]') as HTMLElement };
  }

  it('sur un bouton : le bouton seul agit', () => {
    const { onSelect, row } = setup();
    // « Ouvrir à la source » est un lien, pas un bouton.
    const buttons = [...within(row).getAllByRole('button'), ...row.querySelectorAll('a:not([data-row-link])')];
    expect(buttons.length).toBeGreaterThan(2);
    expect(row.querySelector('a:not([data-row-link])')).not.toBeNull();
    for (const b of buttons) fireEvent.keyDown(b, { key: 'Enter' });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('dans « nouvelle catégorie », ouvert depuis l’étoile : l’article ne s’ouvre pas', () => {
    const { onSelect, row } = setup();
    fireEvent.contextMenu(within(row).getByRole('button', { name: 'readingPane.star' }));
    fireEvent.keyDown(screen.getByLabelText('saved.newCategory'), { key: 'Enter' });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('sur la ligne elle-même : l’article s’ouvre', () => {
    const { onSelect, row } = setup();
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
