// @vitest-environment jsdom
//
// L'ordre et le tri depuis la liste : un bouton et son menu sur ordinateur et
// tablette, deux rangées de la feuille « Options » au téléphone.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, within, act } from '@testing-library/react';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { label?: string; value?: string }) => (o?.label ? `${o.label}=${o.value}` : k) }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}), listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  clearOfflineViews: vi.fn(async () => {}), queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
}));
vi.mock('../../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []),
  getStreamContents: vi.fn(async () => ({ items: [], continuation: null })),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  getTagList: vi.fn(async () => []), clearWriteToken: vi.fn(),
}));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
const bp = vi.hoisted(() => ({ value: 'desktop' as 'desktop' | 'tablet' | 'mobile' }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => bp.value }));

import * as api from '../../api/feeds';
import ArticleList from './ArticleList';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { useAuthStore } from '../../stores/authStore';
import { feedOverride } from '../../lib/feedOverride';
import { probeToolbarCommands, runToolbarCommand } from '../../lib/toolbarCommands';
import { DEFAULT_TOOLBAR_VISIBILITY } from '../../lib/toolbarItems';

const FEED = { id: 'feed/1', title: 'Flux' };
const article = {
  id: 'a1', title: 'Article', summary: 'S', source: 'Src', sourceId: 'feed/1', content: '', author: '',
  url: 'https://example.com/1', published: 1_700_000_000_000, read: false, starred: false, labels: [], tags: [],
} as unknown as Article;
const P = 'preferences.general.';
const ORDER = `${P}articleOrder`;
const OWN = 'sidebar.feedOrderThisFeed';

function show(state: Record<string, unknown> = {}, ui: Record<string, unknown> = {}) {
  useUiStore.setState({
    panelLayout: '3', toolbarVisibility: DEFAULT_TOOLBAR_VISIBILITY, sidebarVisible: true,
    articleOrder: 'newest', articleSort: 'received', feedSettings: {}, ...ui,
  } as never);
  useFeedStore.setState({
    articles: [article], filter: 'all', selectedFeed: FEED, subscriptions: [FEED], unreadCounts: {},
    searchQuery: '', randomView: false, loading: false, revalidating: false, continuation: null, listFailed: false, ...state,
  } as never);
  return render(<ArticleList />);
}
const button = (name = ORDER) => screen.queryByRole('button', { name });
const item = (name: string) => screen.getByRole('menuitemradio', { name });
const openMenu = (name = ORDER) => fireEvent.click(button(name)!);
const orders = () => vi.mocked(api.getStreamContents).mock.calls.map((c) => c[4]?.order);

beforeEach(() => {
  vi.clearAllMocks();
  bp.value = 'desktop';
  localStorage.clear();
  useAuthStore.setState({ activeServerId: 1 } as never);
});
afterEach(cleanup);

describe('ordinateur : le bouton et son menu', () => {
  it.each(['2', '3', 'grid'])('ferme la piste d’options, en disposition %s', (panelLayout) => {
    const c = show({}, { panelLayout });
    expect(c.container.querySelector('.option-track')!.lastElementChild).toBe(button());
  });

  it('montre les deux choix, cochés sur la valeur en cours', () => {
    show({}, { articleSort: 'published' });
    openMenu();
    expect(button()!.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('menuitemradio').map((b) => [b.textContent, b.getAttribute('aria-checked')])).toEqual([
      [`${P}articleOrderNewest`, 'true'], [`${P}articleOrderOldest`, 'false'],
      [`${P}articleSortReceived`, 'false'], [`${P}articleSortPublished`, 'true'],
    ]);
    // Hors de la colonne, qui rogne ce qui la dépasse.
    expect(screen.getByRole('menu').parentElement).toBe(document.body);
  });

  it('un choix change le réglage général, recharge et ferme', async () => {
    show();
    openMenu();
    await act(async () => { fireEvent.click(item(`${P}articleOrderOldest`)); });
    expect(useUiStore.getState().articleOrder).toBe('oldest');
    expect(orders()).toContain('oldest');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('trier par publication', async () => {
    show();
    openMenu();
    await act(async () => { fireEvent.click(item(`${P}articleSortPublished`)); });
    expect(useUiStore.getState().articleSort).toBe('published');
    expect(orders()).toContain('published');
  });

  it('un flux qui a son ordre : le menu le dit, et ne change que lui', async () => {
    show({}, { feedSettings: { '1|feed/1': { order: 'oldest' } } });
    expect(button()).toBeNull();
    openMenu(OWN);
    expect(item(`${P}articleOrderOldest`).getAttribute('aria-checked')).toBe('true');
    await act(async () => { fireEvent.click(item(`${P}articleOrderNewest`)); });
    const ui = useUiStore.getState();
    expect(feedOverride(ui.feedSettings, 1, 'feed/1').order).toBe('newest');
    expect(ui.articleOrder).toBe('newest');
    expect(api.getStreamContents).toHaveBeenCalled();
  });

  it('anciens d’abord : « Trier par » est inerte, il ne changerait rien', () => {
    show({}, { articleOrder: 'oldest' });
    openMenu();
    const published = item(`${P}articleSortPublished`);
    expect(published.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(published);
    expect(useUiStore.getState().articleSort).toBe('received');
    expect(screen.queryByRole('menu')).not.toBeNull();
  });

  it('Échap ferme', () => {
    show();
    openMenu();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it.each([['un tirage', { randomView: true }], ['une recherche', { searchQuery: 'lune' }]])('absent pendant %s, commandes comprises', (_n, state) => {
    show(state);
    expect(button()).toBeNull();
    expect(probeToolbarCommands().filter((o) => o.item === 'optOrder')).toEqual([]);
  });

  it.each(['starred', 'readlater', 'unread'])('présent sous %s : FreshRSS y suit l’ordre', (filter) => {
    show({ filter, selectedFeed: null });
    expect(button()).not.toBeNull();
  });

  it('se masque, et la piste part avec son dernier bouton', () => {
    const only = { ...DEFAULT_TOOLBAR_VISIBILITY, optSource: false, optFavicons: false, optDateSeparators: false, optServerBar: false };
    const c = show({}, { toolbarVisibility: only });
    expect(c.container.querySelectorAll('.option-track > button')).toHaveLength(1);
    act(() => useUiStore.setState({ toolbarVisibility: { ...only, optOrder: false } } as never));
    expect(c.container.querySelector('.option-track')).toBeNull();
  });
});

describe('palette', () => {
  const offers = () => probeToolbarCommands().filter((o) => o.item === 'optOrder').map((o) => [o.command, o.label]);

  it('propose l’autre ordre et l’autre tri, et les applique', async () => {
    show();
    expect(offers()).toEqual([
      ['order:oldest', `${ORDER}=${P}articleOrderOldest`],
      ['sort:published', `${P}articleSort=${P}articleSortPublished`],
    ]);
    await act(async () => { runToolbarCommand('sort:published'); });
    expect(useUiStore.getState().articleSort).toBe('published');
    await act(async () => { runToolbarCommand('order:oldest'); });
    expect(useUiStore.getState().articleOrder).toBe('oldest');
    // Anciens d'abord : le tri ne changerait rien, il n'est plus proposé.
    expect(offers()).toEqual([['order:newest', `${ORDER}=${P}articleOrderNewest`]]);
  });
});

describe('téléphone : deux rangées dans « Options »', () => {
  const openOptions = () => {
    fireEvent.click(screen.getByRole('button', { name: 'articleList.viewOptions' }));
    return within(screen.getByRole('dialog'));
  };
  beforeEach(() => { bp.value = 'mobile'; });

  it('montre et change l’ordre, feuille ouverte', async () => {
    show();
    const sheet = openOptions();
    expect(sheet.getByRole('radio', { name: `${P}articleOrderNewest` }).getAttribute('aria-checked')).toBe('true');
    await act(async () => { fireEvent.click(sheet.getByRole('radio', { name: `${P}articleOrderOldest` })); });
    expect(useUiStore.getState().articleOrder).toBe('oldest');
    expect(screen.queryByRole('dialog')).not.toBeNull();
    // `fieldset` inerte : ses boutons ne répondent plus.
    expect(sheet.getByRole('radio', { name: `${P}articleSortPublished` }).matches(':disabled')).toBe(true);
  });

  it('le bouton dit qu’il ouvre une boîte, et qu’elle est ouverte', () => {
    show();
    const trigger = screen.getByRole('button', { name: 'articleList.viewOptions' });
    expect([trigger.getAttribute('aria-haspopup'), trigger.getAttribute('aria-expanded')]).toEqual(['dialog', 'false']);
    openOptions();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  });

  it('pas de rangée pendant un tirage', () => {
    show({ randomView: true });
    expect(openOptions().queryAllByRole('radio')).toEqual([]);
  });
});
