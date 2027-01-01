// @vitest-environment jsdom
//
// Recherches enregistrées : du bouton de la recherche à la barre latérale.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, cleanup, fireEvent, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}), listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  clearOfflineViews: vi.fn(async () => {}), queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
}));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.hoisted(() => { Object.assign(globalThis, { __APP_DEV_VERSION__: '', __APP_VERSION__: '0.0.0' }); });

import Sidebar from './Sidebar';
import { ALL_LABELS_STREAM } from '../../lib/allLabelsStream';
import ArticleList from '../ArticleList/ArticleList';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { useAuthStore } from '../../stores/authStore';

const feed = { id: 'feed/1', title: 'Un', categories: [] };
const calls: string[] = [];
const selectView = vi.fn(() => { calls.push('vue'); }); const search = vi.fn(async () => { calls.push('recherche'); });

beforeEach(() => {
  vi.clearAllMocks(); calls.length = 0; localStorage.clear();
  useAuthStore.setState({ activeServerId: '1' } as never);
  useUiStore.setState({ savedSearches: [], collapsedCategories: {} } as never);
  useFeedStore.setState({ subscriptions: [feed], articles: [], unreadCounts: {}, labels: [], selectedFeed: null, filter: 'all', searchQuery: '', selectView, search } as never);
});
afterEach(cleanup);

const row = (name: RegExp) => screen.queryByRole('button', { name });

describe('recherche enregistrée', () => {
  it('le bouton de la recherche en cours l’enregistre avec sa vue, puis la retire', () => {
    useFeedStore.setState({ searchQuery: 'linux', selectedFeed: feed } as never);
    render(<ArticleList />);
    fireEvent.click(row(/articleList.saveSearch/)!);
    expect(useUiStore.getState().savedSearches).toEqual([{ q: 'linux', server: '1', view: { id: 'feed/1', title: 'Un' } }]);
    fireEvent.click(row(/articleList.unsaveSearch/)!);
    expect(useUiStore.getState().savedSearches).toEqual([]);
  });

  it('un clic dans la barre latérale ouvre sa vue, puis cherche', () => {
    useUiStore.setState({ savedSearches: [{ q: 'linux', server: '1', view: { id: 'feed/1', title: 'Un' } }, { q: 'ailleurs', server: '2' }] } as never);
    render(<Sidebar />);
    expect(row(/ailleurs/)).toBeNull();
    fireEvent.click(row(/linux/)!);
    expect(selectView).toHaveBeenCalledExactlyOnceWith(feed, undefined);
    expect(search).toHaveBeenCalledExactlyOnceWith('linux');
    expect(calls).toEqual(['vue', 'recherche']);
  });

  it('flux disparu depuis : cherche dans tous les flux ; favoris : garde leur filtre', () => {
    useUiStore.setState({ savedSearches: [{ q: 'linux', server: '1', view: { id: 'feed/99', title: 'Parti' } }, { q: 'ia', server: '1', filter: 'starred' }] } as never);
    render(<Sidebar />);
    fireEvent.click(row(/linux/)!);
    expect(selectView).toHaveBeenLastCalledWith(null, 'all');
    fireEvent.click(row(/^ia/)!);
    expect(selectView).toHaveBeenLastCalledWith(null, 'starred');
  });

  it('catégorie toute lue et masquée, ou « Toutes les étiquettes » : cherche bien dedans', () => {
    const inTech = { ...feed, categories: [{ id: 'user/-/label/Tech', label: 'Tech' }] };
    useFeedStore.setState({ subscriptions: [inTech] } as never);
    useUiStore.setState({ hideReadFeeds: true, savedSearches: [{ q: 'linux', server: '1', view: { id: 'user/-/label/Tech', title: 'Tech' } }, { q: 'ia', server: '1', view: { id: ALL_LABELS_STREAM, title: 'x' } }] } as never);
    render(<Sidebar />);
    fireEvent.click(row(/linux/)!);
    expect(selectView).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'user/-/label/Tech' }), undefined);
    fireEvent.click(row(/^ia/)!);
    expect(selectView).toHaveBeenLastCalledWith(expect.objectContaining({ id: ALL_LABELS_STREAM }), undefined);
    useUiStore.setState({ hideReadFeeds: false } as never);
  });

  // La recherche et sa vue étaient toutes deux marquées, avec deux `aria-current`.
  it('ouverte, elle est la seule ligne marquée : ni son flux, ni sa catégorie, ni son étiquette', () => {
    const tech = { id: 'user/-/label/Tech', label: 'Tech' };
    const tags = ['Perso', 'Groupe', 'Groupe/Un', 'Favoris/Lus'].map((n) => ({ id: `user/-/label/${n}`, name: n }));
    const marked = () => [...document.querySelectorAll('[aria-current]')].map((e) => e.textContent);
    for (const view of [{ id: 'feed/1', title: 'Un' }, { id: tech.id, title: 'Tech' }, { id: ALL_LABELS_STREAM, title: 'x' }, ...tags.map((x) => ({ id: x.id, title: x.name }))]) {
      useUiStore.setState({ savedSearches: [{ q: 'linux', server: '1', view }], savedCategoryNames: { Favoris: ['Lus'] } } as never);
      useFeedStore.setState({ subscriptions: [{ ...feed, categories: [tech] }], labels: tags, selectedFeed: view, searchQuery: '' } as never);
      render(<Sidebar />);
      // Sans recherche, puis avec une recherche qui n'est pas gardée : la vue reste marquée.
      expect(marked(), view.id).toHaveLength(1);
      act(() => useFeedStore.setState({ searchQuery: 'autre' } as never));
      expect(marked(), view.id).toHaveLength(1);
      expect(marked()[0]).not.toContain('linux');
      act(() => useFeedStore.setState({ searchQuery: 'linux' } as never));
      expect(marked(), view.id).toEqual([expect.stringContaining('linux')]);
      expect(document.querySelectorAll('.sidebar-feed-active'), view.id).toHaveLength(0);
      cleanup();
    }
  });

  it('flux renommé : la ligne porte son nouveau nom', () => {
    useUiStore.setState({ savedSearches: [{ q: 'linux', server: '1', view: { id: 'feed/1', title: 'Ancien' } }] } as never);
    render(<Sidebar />);
    expect(row(/^linux · Un/)).toBeTruthy();
  });

  it('catégorie ou étiquette renommée : ses recherches la suivent, sur ce serveur seulement', () => {
    const at = (server: string, id: string, title: string) => ({ q: 'linux', server, view: { id, title } });
    useUiStore.setState({ savedSearches: [at('1', 'user/-/label/A', 'A'), at('2', 'user/-/label/A', 'A')] } as never);
    useUiStore.getState().renameSavedSearches('1', 'user/-/label/A', 'user/-/label/B', 'B');
    expect(useUiStore.getState().savedSearches).toEqual([at('1', 'user/-/label/B', 'B'), at('2', 'user/-/label/A', 'A')]);
  });

  it('le menu de la ligne la supprime', () => {
    useUiStore.setState({ savedSearches: [{ q: 'linux', server: '1' }] } as never);
    render(<Sidebar />);
    fireEvent.contextMenu(row(/linux/)!);
    fireEvent.click(screen.getByText('articleList.unsaveSearch'));
    expect(useUiStore.getState().savedSearches).toEqual([]);
    expect(row(/linux/)).toBeNull();
  });

  // La ligne part avec sa recherche : le focus tombait sur la page, et Tab repartait du haut.
  it('retirée depuis son menu : le focus va à la recherche voisine, puis à la ligne qui suit', () => {
    useUiStore.setState({ savedSearches: [{ q: 'linux', server: '1' }, { q: 'ia', server: '1' }, { q: 'velo', server: '1' }] } as never);
    render(<Sidebar />);
    const remove = (name: RegExp) => {
      row(name)!.focus();
      fireEvent.contextMenu(row(name)!);
      fireEvent.click(screen.getByText('articleList.unsaveSearch'));
    };
    remove(/^ia/);
    expect(document.activeElement).toBe(row(/^velo/));
    remove(/^velo/);
    expect(document.activeElement).toBe(row(/^linux/));
    remove(/^linux/);
    expect(useUiStore.getState().savedSearches).toEqual([]);
    expect((document.activeElement as HTMLElement).dataset.viewId).toBeTruthy();
  });

  // La règle est dans `layoutGuards.test.ts` : sans cette classe, iOS sélectionnait tout l'écran par-dessus le menu.
  it('sa ligne porte la classe qui écarte la sélection de texte d’un appui long', () => {
    useUiStore.setState({ savedSearches: [{ q: 'linux', server: '1' }] } as never);
    render(<Sidebar />);
    expect(row(/^linux/)!.closest('.sidebar-filter-row')).toBeTruthy();
  });
});
