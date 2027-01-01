// @vitest-environment jsdom
//
// « Étiquettes… » et « Partager… » du menu d'un article de la liste.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act, within } from '@testing-library/react';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}), listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  clearOfflineViews: vi.fn(async () => {}), queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
}));
const LABEL = 'user/-/label/Tech';
vi.mock('../../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []),
  getStreamContents: vi.fn(async () => ({ items: [], continuation: null })),
  getTagList: vi.fn(async () => [{ id: 'user/-/label/Tech', type: 'tag' }]), setArticleLabel: vi.fn(async () => {}),
  getStreamItemCount: vi.fn(async () => 0), clearWriteToken: vi.fn(),
}));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
const bp = vi.hoisted(() => ({ value: 'desktop' as 'desktop' | 'tablet' | 'mobile' }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => bp.value }));

import * as api from '../../api/feeds';
import ArticleList from './ArticleList';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { resetBackLayers } from '../../hooks/useAndroidBack';

const art = (id: string): Article => ({
  id, title: `Article ${id}`, summary: 'S', source: 'Src', sourceId: 'feed/1', content: '', author: '',
  url: `https://example.com/${id}`, published: 1_700_000_000_000, read: false, starred: false, labels: [], tags: [],
}) as unknown as Article;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
const row = (id: string) => document.querySelector<HTMLElement>(`[data-article-id="${id}"]`)!;
const openMenu = (id = 'a1') => { row(id).focus(); fireEvent.contextMenu(row(id), { clientX: 120, clientY: 90 }); };
const entry = (name: string) => screen.getByRole('button', { name });
const setShare = (share: unknown) => Object.defineProperty(navigator, 'share', { configurable: true, value: share });

beforeEach(() => {
  vi.clearAllMocks();
  bp.value = 'desktop';
  useUiStore.setState({ panelLayout: '3', viewMode: 'simple', sidebarVisible: true } as never);
  useFeedStore.setState({
    articles: [art('a1'), art('a2')], selectedArticle: null, filter: 'all', selectedFeed: null, subscriptions: [], unreadCounts: {},
    labels: [{ id: LABEL }], categoryIds: [], folderIds: [], searchQuery: '', randomView: false, loading: false, revalidating: false, continuation: null, listFailed: false,
  } as never);
});
afterEach(() => { cleanup(); setShare(undefined); vi.restoreAllMocks(); });

describe('« Étiquettes… »', () => {
  it('ordinateur : la liste prend la place du menu, suit l’article courant et le coche', async () => {
    render(<ArticleList />);
    openMenu();
    fireEvent.click(entry('articleRow.labels'));
    await settle();
    expect(screen.queryByRole('button', { name: 'articleRow.copyLink' })).toBeNull();
    const list = screen.getByRole('group', { name: 'readingPane.labels' });
    expect(list.style.left).toBe('120px');
    expect(list.style.top).toBe('90px');
    fireEvent.click(within(list).getByRole('button', { name: 'Tech' }));
    await settle();
    expect(api.setArticleLabel).toHaveBeenCalledWith('a1', LABEL, true);
    expect(within(list).getByRole('button', { name: 'Tech' }).getAttribute('aria-pressed')).toBe('true');
    // Échap ferme et rend le focus à la ligne d'où tout est parti.
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await settle();
    expect(screen.queryByRole('group', { name: 'readingPane.labels' })).toBeNull();
    expect(document.activeElement).toBe(row('a1'));
  });

  // La liste s'ouvre là où était le menu : le second clic tombait sur une étiquette.
  it('le second clic d’un double-clic sur l’entrée ne coche rien', async () => {
    render(<ArticleList />);
    openMenu();
    const at = { clientX: 130, clientY: 100 };
    fireEvent.click(entry('articleRow.labels'), { ...at, detail: 1 });
    fireEvent.click(entry('Tech'), { ...at, detail: 2 });
    await settle();
    expect(api.setArticleLabel).not.toHaveBeenCalled();
    fireEvent.click(entry('Tech'), { clientX: 130, clientY: 180, detail: 1 });
    await settle();
    expect(api.setArticleLabel).toHaveBeenCalledTimes(1);
  });

  it('ni ne referme la liste, quand il tombe à côté d’elle ; un clic ailleurs la ferme', async () => {
    render(<ArticleList />);
    openMenu();
    const press = (clientX: number) => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX, clientY: 400 }));
    const list = () => screen.queryByRole('group', { name: 'readingPane.labels' });
    fireEvent.click(entry('articleRow.labels'), { clientX: 130, clientY: 400, detail: 1 });
    await settle();
    act(() => { press(130); });
    expect(list()).not.toBeNull();
    act(() => { press(600); });
    expect(list()).toBeNull();
  });

  it('l’article quitte la liste : la liste d’étiquettes se ferme, et ne revient pas avec lui', async () => {
    render(<ArticleList />);
    openMenu();
    fireEvent.click(entry('articleRow.labels'));
    await settle();
    act(() => useFeedStore.setState({ articles: [art('a2')] } as never));
    expect(screen.queryByRole('group', { name: 'readingPane.labels' })).toBeNull();
    act(() => useFeedStore.setState({ articles: [art('a1'), art('a2')] } as never));
    expect(screen.queryByRole('group', { name: 'readingPane.labels' })).toBeNull();
  });

  describe('téléphone Android : une feuille en remplace une autre', () => {
    let depth = 0;
    beforeEach(() => {
      bp.value = 'mobile';
      resetBackLayers();
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 17; Pixel) AppleWebKit/537.36 Chrome/145.0 Mobile Safari/537.36');
      depth = 0;
      vi.spyOn(window.history, 'pushState').mockImplementation((s) => { depth = (s as { frirssDepth: number }).frirssDepth; });
      vi.spyOn(window.history, 'state', 'get').mockImplementation(() => (depth ? { frirssDepth: depth } : null));
      vi.spyOn(window.history, 'go').mockImplementation((d = 0) => {
        depth += d;
        window.dispatchEvent(new PopStateEvent('popstate', { state: depth ? { frirssDepth: depth } : null }));
      });
    });
    afterEach(() => resetBackLayers());

    it('le retour ferme la seconde seule, le défilement et le focus reviennent', async () => {
      render(<ArticleList />);
      openMenu();
      await settle();
      expect(depth).toBe(1);
      fireEvent.click(entry('articleRow.labels'));
      await settle();
      const dialogs = screen.getAllByRole('dialog');
      expect(dialogs.map((d) => d.getAttribute('aria-label'))).toEqual(['readingPane.labels']);
      expect(depth).toBe(1); // une seule couche, celle de la feuille à l'écran
      expect(document.body.style.overflow).toBe('hidden');
      await act(async () => { window.history.go(-1); });
      await settle();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(depth).toBe(0);
      expect(document.body.style.overflow).toBe('');
      expect(document.activeElement).toBe(row('a1'));
    });
  });
});

describe('« Partager… »', () => {
  it('appelle le partage du système dans le clic même, puis ferme', () => {
    const share = vi.fn(async () => {});
    setShare(share);
    render(<ArticleList />);
    openMenu();
    fireEvent.click(entry('articleRow.share'));
    expect(share).toHaveBeenCalledWith({ title: 'Article a1', url: 'https://example.com/a1' });
    expect(screen.queryByRole('button', { name: 'articleRow.share' })).toBeNull();
  });

  it('absent là où le système ne sait pas partager', () => {
    render(<ArticleList />);
    openMenu();
    expect(screen.queryByRole('button', { name: 'articleRow.share' })).toBeNull();
    expect(entry('articleRow.copyLink')).toBeTruthy();
  });
});
