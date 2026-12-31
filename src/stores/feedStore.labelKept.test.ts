// @vitest-environment jsdom
//
// Une étiquette posée depuis une catégorie n'allait pas dans la liste gardée
// pour le hors ligne, au contraire d'un favori ou d'« À lire plus tard ».
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Article, Subscription } from '../types';

vi.mock('../api/feeds', async () => ({
  ...await vi.importActual<typeof import('../api/feeds')>('../api/feeds'),
  setArticleLabel: vi.fn(async () => {}), getTagList: vi.fn(async () => []), getUnreadCounts: vi.fn(async () => []),
}));
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  labelsGet: vi.fn(async () => undefined), labelsPut: vi.fn(async () => {}), listsWithoutSource: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}), clearOfflineViews: vi.fn(async () => {}),
}));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { setArticleLabel } from '../api/feeds';
import { listPut } from '../lib/offlineStore';
import { useFeedStore } from './feedStore';
import { useAuthStore } from './authStore';

const LABEL = 'user/-/label/Lire';
const category = { id: 'user/-/label/Tech', title: 'Tech' } as Subscription;
const article = { id: 'a1', title: 'A', labels: [], read: true, starred: false, sourceId: 'feed/1' } as unknown as Article;
const kept = () => (vi.mocked(listPut).mock.lastCall?.[1] as Article[] | undefined)?.[0].labels;

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 } as never, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true });
  useFeedStore.setState({ selectedFeed: category, filter: 'all', articles: [article], selectedArticle: null, searchQuery: '', randomView: false, loading: false, continuation: null });
});

describe('étiquette posée depuis une catégorie', () => {
  it('entre dans la liste gardée tout de suite', async () => {
    const done = useFeedStore.getState().toggleArticleLabel(article, LABEL);
    expect(kept()).toEqual([LABEL]);
    await done;
  });

  it('refusée par le serveur : elle en ressort', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(setArticleLabel).mockRejectedValueOnce({ response: { status: 400 } });
    await useFeedStore.getState().toggleArticleLabel(article, LABEL);
    expect(kept()).toEqual([]);
  });
});
