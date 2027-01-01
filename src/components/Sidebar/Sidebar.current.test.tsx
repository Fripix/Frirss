// @vitest-environment jsdom
//
// Point 72 : la vue ouverte n'était montrée que par la couleur de sa ligne ; un
// lecteur d'écran lisait vingt boutons pareils. Une seule barre pour les trois
// formats : le tiroir du téléphone la contient.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';

vi.hoisted(() => {
  Object.assign(globalThis, { __APP_DEV_VERSION__: '', __APP_VERSION__: '0.0.0' });
});
const bp = vi.hoisted(() => ({ value: 'desktop' }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => bp.value }));
vi.mock('../../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}), listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  clearOfflineViews: vi.fn(async () => {}), queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
}));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));

import Sidebar from './Sidebar';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { useAuthStore } from '../../stores/authStore';
import { ALL_LABELS_STREAM } from '../../lib/allLabelsStream';
import { STARRED_PREFIX, categoryLabelId } from '../../lib/savedCategories';

const L = (n: string) => `user/-/label/${n}`;
const current = () => screen.queryAllByRole('button', { current: true }).map((b) => b.textContent);

beforeEach(() => {
  localStorage.clear();
  bp.value = 'desktop';
  useAuthStore.setState({ activeServerId: '1' } as never);
  useUiStore.setState({
    collapsedCategories: {}, labelsCollapsed: false, collapsedLabelGroups: {}, savedCollapsed: {}, hideReadFeeds: false,
    showFavicons: false, savedCategoryNames: { [STARRED_PREFIX]: ['Recettes'] }, savedSearches: [{ q: 'linux', server: '1' }],
  } as never);
  useFeedStore.setState({
    subscriptions: [{ id: 'feed/1', title: 'Un', categories: [{ id: L('Tech'), label: 'Tech' }] }],
    labels: [{ id: L('Veille'), type: 'tag' }, { id: L('Web'), type: 'tag' }, { id: L('Web/CSS'), type: 'tag' }],
    categoryIds: [L('Tech')], folderIds: [], unreadCounts: {}, selectedFeed: null, filter: 'starred', searchQuery: '',
  } as never);
});
afterEach(cleanup);

describe.each(['desktop', 'mobile'])('barre latérale (%s) — la vue ouverte est dite', (format) => {
  it.each([
    ['Favoris', { selectedFeed: null, filter: 'starred' }, ['sidebar.starred']],
    ['À lire plus tard', { selectedFeed: null, filter: 'readlater' }, ['sidebar.readLater']],
    ['un flux', { selectedFeed: { id: 'feed/1', title: 'Un' }, filter: 'all' }, ['Un']],
    ['une catégorie', { selectedFeed: { id: L('Tech'), title: 'Tech' }, filter: 'all' }, ['Tech']],
    ['une étiquette', { selectedFeed: { id: L('Veille'), title: 'Veille' }, filter: 'all' }, ['Veille']],
    ['une étiquette parente', { selectedFeed: { id: L('Web'), title: 'Web' }, filter: 'all' }, ['Web']],
    ['une étiquette fille', { selectedFeed: { id: L('Web/CSS'), title: 'Web/CSS' }, filter: 'all' }, ['CSS']],
    ['toutes les étiquettes', { selectedFeed: { id: ALL_LABELS_STREAM, title: 'x' }, filter: 'all' }, ['sidebar.labels']],
    ['une catégorie de Favoris', { selectedFeed: { id: categoryLabelId(STARRED_PREFIX, 'Recettes'), title: 'Recettes' }, filter: 'all' }, ['Recettes']],
    ['une recherche enregistrée', { selectedFeed: null, filter: 'all', searchQuery: 'linux' }, ['linux']],
  ])('%s', (_name, view, names) => {
    bp.value = format;
    useFeedStore.setState(view as never);
    render(<Sidebar />);
    expect(current()).toEqual(names);
  });
});
