// @vitest-environment jsdom
//
// « Ouvrir directement le site » : un réglage du flux.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}), listEvictOlderThan: vi.fn(async () => {}),
  subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}), queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
}));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));
vi.mock('../../lib/openExternal', () => ({ openExternal: vi.fn() }));
const net = vi.hoisted(() => ({ offline: false }));
vi.mock('../../lib/network', async (orig) => ({ ...await orig<typeof import('../../lib/network')>(), isOffline: () => net.offline }));

import ArticleList from './ArticleList';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { useAuthStore } from '../../stores/authStore';
import { openExternal } from '../../lib/openExternal';

const art = (n: number, over = {}) => ({ id: `a${n}`, title: `T${n}`, sourceId: `feed/${n}`, source: 'S', url: `https://ex.org/${n}`, published: Date.now(), read: true, starred: false, labels: [], tags: [], content: '', summary: '', author: '', ...over }) as unknown as Article;
const selectArticle = vi.fn();
function show(articles: Article[]) {
  useFeedStore.setState({ articles, filter: 'all', selectedFeed: null, searchQuery: '', randomView: false, loading: false, revalidating: false, continuation: null, listFailed: false, selectArticle } as never);
  const c = render(<ArticleList />);
  return (n: number) => fireEvent.click(c.container.querySelector(`[data-article-id="a${n}"]`)!);
}

beforeEach(() => {
  vi.clearAllMocks(); net.offline = false; localStorage.clear();
  useAuthStore.setState({ activeServerId: '1' } as never);
  useUiStore.setState({ feedSettings: {} } as never);
  useUiStore.getState().setFeedOpenSite('feed/1', true);
});
afterEach(cleanup);

describe('un flux réglé sur « Ouvrir directement le site »', () => {
  it('le clic ouvre la page du site ; les autres flux s’ouvrent dans FriRSS', () => {
    const click = show([art(1), art(2)]);
    click(1);
    expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://ex.org/1');
    click(2);
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(selectArticle).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'a2' }));
  });

  it('hors ligne, ou sans adresse : dans FriRSS', () => {
    show([art(1, { url: '' })])(1);
    net.offline = true; cleanup();
    show([art(1)])(1);
    expect(openExternal).not.toHaveBeenCalled();
    expect(selectArticle).toHaveBeenCalledTimes(2);
  });

  it('ne vaut que sur son serveur : l’autre a aussi un « feed/1 »', () => {
    useAuthStore.setState({ activeServerId: '2' } as never);
    show([art(1)])(1);
    expect(openExternal).not.toHaveBeenCalled();
  });
});
