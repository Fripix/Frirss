// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react';

vi.hoisted(() => {
  // Constantes injectées par Vite au build.
  Object.assign(globalThis, { __APP_DEV_VERSION__: '', __APP_VERSION__: '0.0.0' });
  Object.defineProperty(window, 'matchMedia', { writable: true, value: (q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) });
});
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
}));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'mobile' }));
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
import { STARRED_PREFIX, categoryLabelId } from '../../lib/savedCategories';

/*
 * Sur téléphone et tablette, toucher dans le tiroir la vue déjà affichée ne
 * faisait rien : il ne se fermait que si la vue changeait.
 */
const FILED = { id: categoryLabelId(STARRED_PREFIX, 'Recettes') };
const cat = { id: 'user/-/label/News', label: 'News' };
const A = { id: 'feed/1', title: 'Le Flux', categories: [cat] } as never;
const real = useFeedStore.getState();
const selectView = vi.fn();
const selectHomeAll = vi.fn();
const selectCategory = vi.fn();
const drawerOpen = () => useUiStore.getState().sidebarVisible;
const row = (id: string) => document.querySelector(`[data-view-id="${id}"]`) as HTMLElement;

function setup(over: Record<string, unknown> = {}) {
  localStorage.setItem('frirss_sidebarVisible', 'true');
  useUiStore.setState({
    sidebarVisible: true, sidebarIsPreference: false, organizeMode: false,
    collapsedCategories: {}, categoryOrder: [], feedOrder: {}, savedCollapsed: {}, hideReadFeeds: false, ...over,
  } as never);
  useFeedStore.setState({
    subscriptions: [A], unreadCounts: { 'feed/1': 2 }, selectedFeed: A, filter: 'all',
    labels: [{ id: 'user/-/label/Lecture' }, { id: FILED.id }],
    selectView, selectHomeAll, selectCategory,
  } as never);
  render(<Sidebar />);
}

beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useFeedStore.setState({ selectView: real.selectView, selectHomeAll: real.selectHomeAll, selectCategory: real.selectCategory });
});

describe('Tiroir : choisir une vue le ferme', () => {
  it.each([
    ['le flux déjà affiché', () => row('feed/1'), selectView],
    ['une catégorie', () => row(cat.id), selectCategory],
    ['« Tous les flux »', () => screen.getByText('sidebar.allFeeds'), selectHomeAll],
    ['« Non lus »', () => screen.getByText('sidebar.unread'), selectView],
    ['les Favoris', () => screen.getByText('sidebar.starred'), selectView],
    ['« À lire plus tard »', () => screen.getByText('sidebar.readLater'), selectView],
    ['une étiquette', () => screen.getByText('Lecture'), selectView],
    ['une catégorie de Favoris', () => screen.getByText('Recettes'), selectView],
  ])('%s', (_name, target, chosen) => {
    setup();
    fireEvent.click(target());
    expect(chosen).toHaveBeenCalledTimes(1);
    expect(drawerOpen()).toBe(false);
    // La préférence de la barre latérale de l'ordinateur ne bouge pas.
    expect(localStorage.getItem('frirss_sidebarVisible')).toBe('true');
  });
});

describe('Tiroir : ce qui ne choisit pas une vue le laisse ouvert', () => {
  it('le chevron d’une catégorie', () => {
    setup();
    fireEvent.click(row(cat.id).previousElementSibling!);
    expect(useUiStore.getState().collapsedCategories[cat.id]).toBe(true);
    expect(drawerOpen()).toBe(true);
  });

  it('en mode réorganisation, un flux et une catégorie se déplacent, ils ne s’ouvrent pas', () => {
    setup({ organizeMode: true });
    fireEvent.click(row('feed/1'));
    fireEvent.click(row(cat.id));
    expect(selectView).not.toHaveBeenCalled();
    expect(selectCategory).not.toHaveBeenCalled();
    expect(drawerOpen()).toBe(true);
  });

  it('l’appui long sur un flux ouvre son menu', () => {
    setup();
    const feed = row('feed/1');
    fireEvent.touchStart(feed, { touches: [{ clientX: 10, clientY: 10 }] });
    act(() => { vi.advanceTimersByTime(700); });
    fireEvent.touchEnd(feed, { touches: [] });
    fireEvent.click(feed);
    expect(selectView).not.toHaveBeenCalled();
    expect(screen.getByText('sidebar.unsubscribe')).toBeTruthy();
    expect(drawerOpen()).toBe(true);
  });
});

describe('Ordinateur : la barre latérale n’est pas un tiroir', () => {
  it('choisir une vue ne la masque pas, ni maintenant ni au rechargement', () => {
    setup({ sidebarIsPreference: true });
    fireEvent.click(row('feed/1'));
    fireEvent.click(screen.getByText('sidebar.allFeeds'));
    fireEvent.click(screen.getByText('Recettes'));
    expect(selectView).toHaveBeenCalledTimes(2);
    expect(drawerOpen()).toBe(true);
    expect(localStorage.getItem('frirss_sidebarVisible')).toBe('true');
  });
});
