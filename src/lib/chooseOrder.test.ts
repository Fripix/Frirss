// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

const feed = vi.hoisted(() => ({
  selectedFeed: null as { id: string } | null, randomView: false, loadArticles: vi.fn(async () => {}), reloadForSort: vi.fn(),
}));
vi.mock('../stores/feedStore', () => ({ useFeedStore: { getState: () => feed } }));

import { chooseOrder, chooseListOrder, chooseSort } from './chooseOrder';
import { feedOverride } from './feedOverride';
import { useUiStore } from '../stores/uiStore';
import { useAuthStore } from '../stores/authStore';

const ui = () => useUiStore.getState();
const own = (id: string) => feedOverride(ui().feedSettings, 1, id).order;

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  feed.selectedFeed = { id: 'feed/1' };
  feed.randomView = false;
  useAuthStore.setState({ activeServerId: 1 } as never);
  useUiStore.setState({ articleOrder: 'newest', articleSort: 'received', feedSettings: {} });
});

describe('chooseOrder : le réglage général', () => {
  it('range le choix et recharge la liste', () => {
    chooseOrder('oldest');
    expect(ui().articleOrder).toBe('oldest');
    expect(feed.loadArticles).toHaveBeenCalledTimes(1);
  });
  it('ne fait rien sur la valeur déjà choisie', () => {
    chooseOrder('newest');
    expect(feed.loadArticles).not.toHaveBeenCalled();
  });
  it('laisse un tirage en place', () => {
    feed.randomView = true;
    chooseOrder('oldest');
    expect(ui().articleOrder).toBe('oldest');
    expect(feed.loadArticles).not.toHaveBeenCalled();
  });
});

describe('chooseListOrder : depuis la liste', () => {
  it('sans ordre propre au flux, change le réglage général', () => {
    chooseListOrder('oldest');
    expect(ui().articleOrder).toBe('oldest');
    expect(own('feed/1')).toBeUndefined();
  });
  it('dans un flux qui a son ordre, change celui de ce flux, et rien d’autre', () => {
    ui().setFeedArticleOrder('feed/1', 'oldest');
    chooseListOrder('newest');
    expect(own('feed/1')).toBe('newest');
    expect(ui().articleOrder).toBe('newest');
    expect(feed.loadArticles).toHaveBeenCalledTimes(1);
    chooseListOrder('oldest');
    expect(own('feed/1')).toBe('oldest');
    expect(ui().articleOrder).toBe('newest');
    chooseListOrder('oldest');
    expect(feed.loadArticles).toHaveBeenCalledTimes(2);
  });
  it('sur l’accueil, change le réglage général', () => {
    feed.selectedFeed = null;
    chooseListOrder('oldest');
    expect(ui().articleOrder).toBe('oldest');
  });
});

describe('chooseSort', () => {
  it('range le critère et remet la liste à zéro, une seule fois', () => {
    chooseSort('published');
    chooseSort('published');
    expect(ui().articleSort).toBe('published');
    expect(feed.reloadForSort).toHaveBeenCalledTimes(1);
  });
});
