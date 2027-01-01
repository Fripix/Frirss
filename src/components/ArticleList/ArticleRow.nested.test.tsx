// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { ArticleRow } from './ArticleList';
import ArticleCard from './ArticleCard';
import { DEFAULT_ROW_ACTIONS } from '../../lib/rowActions';
import { nestedInteractive } from '../../test/nestedInteractive';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

/*
 * L-26 : une ligne et une carte d'article étaient des `role="button"` qui
 * contenaient de vrais boutons (étoile, à lire plus tard, ✓) et deux liens
 * (« ouvrir à la source », le titre). Un bouton a des enfants présentationnels :
 * un lecteur d'écran n'annonce pas ce qu'il contient, et axe le classe
 * critique (`nested-interactive`). Le conteneur devient un `article`
 * focalisable, nommé par le titre ; ses gestes ne bougent pas.
 */

const base: Article = {
  id: 'a1', title: 'Hello World', summary: 'A short summary', source: 'The Verge',
  content: '<p>body</p>', url: 'https://example.com/1', published: Date.now(),
  read: false, starred: false, labels: [],
} as unknown as Article;

const noop = () => {};

const cases = [
  ['ligne compacte', 'compact'],
  ['ligne normale', 'normal'],
  ['ligne aperçu', 'preview'],
  ['carte de la grille', 'card'],
] as const;

type Kind = (typeof cases)[number][1];

function element(kind: Kind, onSelect = noop, over: Partial<Article> = {}) {
  const common = {
    article: { ...base, ...over }, showSource: true, rowActions: DEFAULT_ROW_ACTIONS, active: false,
    onSelect, onToggleStar: noop, onToggleRead: noop, onToggleReadLater: noop, onOpenSource: noop,
  };
  return kind === 'card' ? <ArticleCard {...common} /> : <ArticleRow {...common} viewMode={kind} />;
}

function renderOne(...args: Parameters<typeof element>) {
  const c = render(element(...args));
  return { ...c, row: c.container.querySelector('[data-article-id="a1"]') as HTMLElement };
}

describe.each(cases)('%s — aucun contrôle imbriqué (L-26)', (_name, kind) => {
  it('aucun bouton ni lien dans un élément à enfants présentationnels', () => {
    const { container } = renderOne(kind);
    expect(nestedInteractive(container)).toEqual([]);
  });

  it("le conteneur reste un arrêt de tabulation, annoncé comme un article nommé par son titre", () => {
    const { getByRole, row } = renderOne(kind, noop, { read: true });
    expect(getByRole('article', { name: 'Hello World' })).toBe(row);
    expect(row.tabIndex).toBe(0);
  });

  // Point 72 : le non-lu n'était que couleur, graisse ou pastille. La ligne le
  // dit (focus, lecture du conteneur), et son titre aussi : VoiceOver sur iPhone
  // passe d'un contenu à l'autre, sans annoncer le conteneur.
  it('non lu, la ligne et son titre le disent ; lu, plus rien', () => {
    const { getByRole, row, rerender } = renderOne(kind);
    const name = 'articleRow.unread, Hello World';
    expect(getByRole('article', { name })).toBe(row);
    expect(getByRole('link', { name }).textContent).toBe('Hello World');
    rerender(element(kind, noop, { read: true }));
    expect(getByRole('article', { name: 'Hello World' })).toBe(row);
    expect(getByRole('link', { name: 'Hello World' })).toBeTruthy();
  });

  it('clic et Entrée sélectionnent toujours', () => {
    const onSelect = vi.fn();
    const { row } = renderOne(kind, onSelect);
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(2);
  });
});
