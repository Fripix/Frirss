// @vitest-environment jsdom
//
// Issue #46 : une image très haute se réduisait sous le plafond de 80vh à une
// bande illisible. Le volet classe chaque image d'après ses dimensions
// naturelles quand elle arrive (`watchTallImages`), différée comprise, sans
// réécrire le corps.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
}));
vi.mock('../../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(), getStreamContents: vi.fn(),
  getStarredItems: vi.fn(), markAsRead: vi.fn(() => Promise.resolve()),
  markAsUnread: vi.fn(() => Promise.resolve()), markAsStarred: vi.fn(() => Promise.resolve()),
  removeStarred: vi.fn(() => Promise.resolve()), markAllAsRead: vi.fn(() => Promise.resolve()),
  fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(), getStreamItemCount: vi.fn(), setArticleLabel: vi.fn(),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(),
}));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn(), getAiConfig: vi.fn(), requestAiSummary: vi.fn() }));
vi.mock('../../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(() => Promise.resolve(undefined)), listPut: vi.fn(() => Promise.resolve()),
  listEvictOlderThan: vi.fn(() => Promise.resolve()), subsGet: vi.fn(() => Promise.resolve(undefined)),
  subsPut: vi.fn(() => Promise.resolve()), queueGet: vi.fn(() => Promise.resolve([])),
  queuePut: vi.fn(() => Promise.resolve()),
}));
vi.mock('../../lib/extractStore', () => ({
  dbGet: vi.fn(() => Promise.resolve(undefined)), dbPut: vi.fn(() => Promise.resolve()),
  dbRecent: vi.fn(() => Promise.resolve([])), dbEvictOlderThan: vi.fn(() => Promise.resolve()),
  dbSetPinned: vi.fn(() => Promise.resolve()),
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));

import ReadingPane from './ReadingPane';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';

const BODY_SELECTOR = '.reading-body-enter';

const article = {
  id: 't1', title: 'Titre', summary: 's', source: 'Src', sourceId: 'feed/1',
  content: '<p>Une infographie.</p><img src="https://example.com/info.png"><p>Suite.</p><img src="https://example.com/photo.jpg">',
  url: 'https://example.com/1', published: Date.now(), read: false, starred: false, labels: [],
} as unknown as Article;

function loaded(img: HTMLImageElement, width: number, height: number): HTMLImageElement {
  Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: height, configurable: true });
  Object.defineProperty(img, 'complete', { value: true, configurable: true });
  return img;
}

/** Compte les écritures de `innerHTML` sur le corps de l'article. */
function spyOnBodyWrites(): { writes: string[]; restore: () => void } {
  const writes: string[] = [];
  const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!;
  Object.defineProperty(Element.prototype, 'innerHTML', {
    ...desc,
    set(this: Element, value: string) {
      if (this.classList?.contains('reading-body-enter')) writes.push(value);
      desc.set!.call(this, value);
    },
  });
  return { writes, restore: () => Object.defineProperty(Element.prototype, 'innerHTML', desc) };
}

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
  useUiStore.setState({ feedSettings: {}, inlineVideos: false } as never);
});

describe('ReadingPane — image très haute (issue #46)', () => {
  it('une image sans attributs, haute une fois chargée, perd le plafond ; la photo le garde ; le corps n’est pas réécrit', async () => {
    useFeedStore.setState({ selectedArticle: article, articles: [article] } as never);
    const { container } = render(<ReadingPane />);
    await act(async () => { await Promise.resolve(); });
    const [info, photo] = Array.from(container.querySelectorAll<HTMLImageElement>(`${BODY_SELECTOR} img`));
    expect(info.classList.contains('tall-image')).toBe(false);

    const spy = spyOnBodyWrites();
    await act(async () => {
      loaded(info, 300, 5000).dispatchEvent(new Event('load'));
      loaded(photo, 1000, 1500).dispatchEvent(new Event('load'));
      await Promise.resolve();
    });
    spy.restore();
    expect(info.classList.contains('tall-image')).toBe(true);
    expect(photo.classList.contains('tall-image')).toBe(false);
    // Même nœud, aucune réécriture : la marque ne relance rien.
    expect(container.querySelector(`${BODY_SELECTOR} img`)).toBe(info);
    expect(spy.writes).toEqual([]);
  });

  it('le corps change (autre article) : les nouvelles images sont classées, déjà chargées comprises', async () => {
    useFeedStore.setState({ selectedArticle: article, articles: [article] } as never);
    const { container } = render(<ReadingPane />);
    await act(async () => { await Promise.resolve(); });

    // L'image du nouvel article sort du cache : `complete` dès sa création.
    const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'complete');
    const nw = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'naturalWidth');
    const nh = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'naturalHeight');
    Object.defineProperty(HTMLImageElement.prototype, 'complete', { get: () => true, configurable: true });
    Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', { get: () => 600, configurable: true });
    Object.defineProperty(HTMLImageElement.prototype, 'naturalHeight', { get: () => 4000, configurable: true });
    try {
      const next = { ...article, id: 't2', content: '<p>Autre.</p><img src="https://example.com/long.png">' } as Article;
      await act(async () => { useFeedStore.setState({ selectedArticle: next, articles: [next] } as never); await Promise.resolve(); });
      const img = container.querySelector<HTMLImageElement>(`${BODY_SELECTOR} img`)!;
      expect(img.getAttribute('src')).toBe('https://example.com/long.png');
      expect(img.classList.contains('tall-image')).toBe(true);
    } finally {
      if (desc) Object.defineProperty(HTMLImageElement.prototype, 'complete', desc);
      if (nw) Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', nw);
      if (nh) Object.defineProperty(HTMLImageElement.prototype, 'naturalHeight', nh);
    }
  });
});
