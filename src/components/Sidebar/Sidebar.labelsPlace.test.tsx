// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';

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

const cat = (name: string) => [{ id: `user/-/label/${name}`, label: name }];

beforeEach(() => {
  useUiStore.setState({
    collapsedCategories: {}, categoryOrder: [], feedOrder: {}, hideReadFeeds: false, organizeMode: false,
  } as never);
  useFeedStore.setState({
    subscriptions: [
      { id: 'feed/1', title: 'Un', categories: cat('Tech EN') },
      { id: 'feed/2', title: 'Deux', categories: cat('Actu / Monde "à part"') },
      { id: 'feed/3', title: 'Trois', categories: cat('عربي') },
    ],
    labels: [{ id: 'user/-/label/Tuto', type: 'tag' }], unreadCounts: {}, selectedFeed: null,
  } as never);
});
afterEach(cleanup);

describe('Sidebar — place des étiquettes', () => {
  const order = () => screen.getAllByRole('button').map((b) => b.textContent)
    .filter((x) => x === 'sidebar.labels' || x === 'Tech EN' || x === 'عربي');

  it('avant les catégories par défaut, après avec le réglage', () => {
    render(<Sidebar />);
    expect(order()[0]).toBe('sidebar.labels');
    cleanup();
    useUiStore.setState({ labelsAfterFeeds: true });
    render(<Sidebar />);
    expect(order().at(-1)).toBe('sidebar.labels');
    expect(order()).toHaveLength(3);
    useUiStore.setState({ labelsAfterFeeds: false });
  });
});
