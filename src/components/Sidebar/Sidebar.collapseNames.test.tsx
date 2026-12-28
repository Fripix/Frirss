// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';

vi.hoisted(() => {
  // Constantes injectées par Vite au build.
  Object.assign(globalThis, { __APP_DEV_VERSION__: '', __APP_VERSION__: '0.0.0' });
  Object.defineProperty(window, 'matchMedia', { writable: true, value: (q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) });
});
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
}));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));
vi.mock('../../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []), getStreamContents: vi.fn(),
  getStarredItems: vi.fn(), markAsRead: vi.fn(), markAsUnread: vi.fn(), markAsStarred: vi.fn(),
  removeStarred: vi.fn(), markAllAsRead: vi.fn(), fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(),
  editFeed: vi.fn(), unsubscribeFeed: vi.fn(), getTagList: vi.fn(), setArticleLabel: vi.fn(),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), getStreamItemCount: vi.fn(async () => 0),
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));

import Sidebar from './Sidebar';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { READ_LATER_PREFIX, STARRED_PREFIX } from '../../lib/savedCategories';

const cat = (name: string) => [{ id: `user/-/label/${name}`, label: name }];

beforeEach(() => {
  useUiStore.setState({
    collapsedCategories: {}, categoryOrder: [], feedOrder: {}, hideReadFeeds: false, organizeMode: false,
    // Sans catégorie rangée, ces deux lignes n'ont rien à replier ni chevron.
    savedCategoryNames: { [STARRED_PREFIX]: ['Recettes'], [READ_LATER_PREFIX]: ['Week-end'] },
  } as never);
  useFeedStore.setState({
    subscriptions: [
      { id: 'feed/1', title: 'Un', categories: cat('Tech EN') },
      { id: 'feed/2', title: 'Deux', categories: cat('Actu / Monde "à part"') },
      { id: 'feed/3', title: 'Trois', categories: cat('عربي') },
    ],
    unreadCounts: {}, selectedFeed: null,
  } as never);
});
afterEach(cleanup);

// Campagne r3, I2 : onze boutons « Replier la catégorie » dans la barre, sans
// dire laquelle ; au lecteur d'écran, le nom ne venait qu'avec le bouton
// suivant. Même solution que les groupes d'étiquettes (`aria-labelledby`).
describe('Sidebar — les chevrons de catégorie disent laquelle', () => {
  it('chaque chevron de catégorie porte le nom de sa catégorie', () => {
    render(<Sidebar />);
    expect(screen.getByRole('button', { name: 'sidebar.collapseCategory Tech EN' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'sidebar.collapseCategory Actu / Monde "à part"' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'sidebar.collapseCategory عربي' })).toBeTruthy();
  });

  it('replié, il dit « Déplier » + le nom, et aria-expanded suit', () => {
    render(<Sidebar />);
    const chevron = screen.getByRole('button', { name: 'sidebar.collapseCategory Tech EN' });
    expect(chevron.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(chevron);
    const again = screen.getByRole('button', { name: 'sidebar.expandCategory Tech EN' });
    expect(again.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Un')).toBeNull();
  });

  it('le bouton du nom garde son nom seul (il ouvre la vue de la catégorie)', () => {
    render(<Sidebar />);
    const name = screen.getByRole('button', { name: 'Tech EN' });
    expect(name.getAttribute('data-view-id')).toBe('user/-/label/Tech EN');
  });

  it('les chevrons de Favoris et d’À lire plus tard disent aussi leur ligne', () => {
    render(<Sidebar />);
    expect(screen.getByRole('button', { name: 'sidebar.collapseCategory sidebar.starred' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'sidebar.collapseCategory sidebar.readLater' })).toBeTruthy();
  });

  it('un chevron par ligne repliable, chacun sous un nom à lui (getByRole refuse un doublon)', () => {
    render(<Sidebar />);
    expect(screen.getAllByRole('button', { name: /^sidebar\.(collapse|expand)Category / })).toHaveLength(5);
    for (const name of ['Tech EN', 'Actu / Monde "à part"', 'عربي', 'sidebar.starred', 'sidebar.readLater']) {
      expect(screen.getByRole('button', { name: `sidebar.collapseCategory ${name}` })).toBeTruthy();
    }
  });
});
