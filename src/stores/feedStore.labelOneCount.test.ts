// @vitest-environment jsdom
//
// Poser une étiquette sur un article recomptait TOUTES les étiquettes : une
// demande par étiquette à chaque geste, alors qu'un seul nombre change.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Article } from '../types';

vi.mock('../api/feeds', async () => ({
  ...await vi.importActual<typeof import('../api/feeds')>('../api/feeds'),
  setArticleLabel: vi.fn(async () => {}), getTagList: vi.fn(), getUnreadCounts: vi.fn(async () => []), getStreamItemCount: vi.fn(),
}));
vi.mock('../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  labelsGet: vi.fn(async () => undefined), labelsPut: vi.fn(async () => {}), listsWithoutSource: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}), clearOfflineViews: vi.fn(async () => {}),
}));
vi.mock('../i18n', () => ({ default: { t: (k: string) => k } }));

import { getStreamItemCount, getTagList } from '../api/feeds';
import { useFeedStore } from './feedStore';
import { useAuthStore } from './authStore';
import { useUiStore } from './uiStore';

const id = (n: string) => `user/-/label/${n}`;
const [A, B, C] = ['A', 'B', 'C'].map(id);
const article = { id: 'a1', title: 'A', labels: [], read: true, starred: false, sourceId: 'feed/1' } as unknown as Article;
const S = () => useFeedStore.getState();
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };
const counted = () => vi.mocked(getStreamItemCount).mock.calls.map((c) => c[0]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getTagList).mockResolvedValue([A, B, C].map((l) => ({ id: l, type: 'tag' })) as never);
  vi.mocked(getStreamItemCount).mockResolvedValue(6);
  useAuthStore.setState({ backendToken: 'jwt', backendUser: { id: 7 } as never, activeServerId: '1', serverUrl: 'https://a.example', isAuthenticated: true });
  useUiStore.setState({ showLabelCounts: true });
  useFeedStore.setState({
    selectedFeed: null, filter: 'all', articles: [article], selectedArticle: null, searchQuery: '', randomView: false,
    labels: [A, B, C].map((l) => ({ id: l, label: l })), labelCounts: { [A]: 5, [B]: 2, [C]: 3 },
  } as never);
});

describe('étiquette posée : un seul nombre se recompte', () => {
  it('le sien, les autres restent', async () => {
    await S().toggleArticleLabel(article, A);
    await settle();
    expect(counted()).toEqual([A]);
    expect(S().labelCounts).toEqual({ [A]: 6, [B]: 2, [C]: 3 });
  });

  it('étiquette neuve : listée et comptée', async () => {
    const N = id('Neuve');
    vi.mocked(getTagList).mockResolvedValue([A, B, C, N].map((l) => ({ id: l, type: 'tag' })) as never);
    vi.mocked(getStreamItemCount).mockResolvedValue(1);
    await S().toggleArticleLabel(article, N);
    await settle();
    expect(S().labels.map((l) => l.id)).toContain(N);
    expect(counted()).toEqual([N]);
    expect(S().labelCounts[N]).toBe(1);
  });

  it('deux étiquettes à la suite : les deux nombres sont justes', async () => {
    const answers: Record<string, (n: number) => void> = {};
    vi.mocked(getStreamItemCount).mockImplementation((l) => new Promise((r) => { answers[l] = r; }));
    await S().toggleArticleLabel(article, A);
    await S().toggleArticleLabel(article, B);
    await settle();
    answers[B](9); await settle();
    answers[A](8); await settle();
    expect(S().labelCounts).toEqual({ [A]: 8, [B]: 9, [C]: 3 });
  });

  it('un relevé complet parti avant ne remet pas l’ancien nombre', async () => {
    let server = 5; let end = () => {};
    const D = id('D');
    useFeedStore.setState({ labels: [A, B, C, D].map((l) => ({ id: l, label: l })) } as never);
    vi.mocked(getTagList).mockResolvedValue([A, B, C, D].map((l) => ({ id: l, type: 'tag' })) as never);
    vi.mocked(getStreamItemCount).mockImplementation((l) => (l === D ? new Promise((r) => { end = () => r(1); }) : Promise.resolve(l === A ? server : 2)));
    void S().loadLabelCounts(); await settle();
    server = 6;
    await S().toggleArticleLabel(article, A); await settle();
    end(); await settle();
    expect(S().labelCounts).toEqual({ [A]: 6, [B]: 2, [C]: 2, [D]: 1 });
  });

  it('posée pendant la lecture du démarrage : les autres sont comptées quand même', async () => {
    const answers: ((v: never) => void)[] = [];
    vi.mocked(getTagList).mockImplementation(() => new Promise((r) => { answers.push(r as never); }));
    useFeedStore.setState({ labelCounts: {} });
    void S().loadLabels(); await settle();
    await S().toggleArticleLabel(article, A); await settle();
    answers.forEach((r) => r([A, B, C].map((l) => ({ id: l, type: 'tag' })) as never)); await settle();
    expect(S().labelCounts).toEqual({ [A]: 6, [B]: 6, [C]: 6 });
  });

  it('nombres masqués : rien n’est demandé', async () => {
    useUiStore.setState({ showLabelCounts: false });
    await S().toggleArticleLabel(article, A);
    await settle();
    expect(counted()).toEqual([]);
  });

  it('lecture complète des étiquettes : toutes se comptent, comme avant', async () => {
    await S().loadLabels();
    await settle();
    expect(counted()).toEqual([A, B, C]);
  });
});
