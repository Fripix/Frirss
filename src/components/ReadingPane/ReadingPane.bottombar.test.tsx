// @vitest-environment jsdom
//
// Barre du bas d'un article (téléphone, tablette) : maintenir Favori ou À lire
// plus tard range l'article, comme dans la liste et dans la barre du haut.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';
import type { Article } from '../../types';
import { LONG_PRESS_MS } from '../../hooks/useLongPress';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
}));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'mobile', useRawBreakpoint: () => 'mobile' }));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn(), getAiConfig: vi.fn(), requestAiSummary: vi.fn() }));
vi.mock('../../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
}));
vi.mock('../../lib/extractStore', () => ({
  dbGet: vi.fn(async () => undefined), dbPut: vi.fn(async () => {}), dbRecent: vi.fn(async () => []),
  dbEvictOlderThan: vi.fn(async () => {}), dbSetPinned: vi.fn(async () => {}),
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));

import ReadingPane from './ReadingPane';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { READ_LATER_PREFIX, STARRED_PREFIX } from '../../lib/savedCategories';

const article = { id: 'b1', title: 'Titre', summary: 's', source: 'Le Flux', sourceId: 'feed/1', url: 'https://example.com/a', published: 1, read: true, starred: false, labels: [], content: '<p>corps</p>' } as unknown as Article;
const toggleStar = vi.fn(async () => {});
const toggleReadLater = vi.fn(async () => {});
const picker = () => document.querySelector<HTMLElement>('[data-floating-surface]');

async function open() {
  useFeedStore.setState({ selectedArticle: article, articles: [article], labels: [], toggleStar, toggleReadLater } as never);
  useUiStore.setState({ savedCategoryNames: { [STARRED_PREFIX]: ['Cuisine'], [READ_LATER_PREFIX]: ['Trajet'] } } as never);
  const c = render(<ReadingPane showBack />);
  await act(async () => { await Promise.resolve(); });
  const bar = c.container.querySelector<HTMLElement>('.reading-bottombar')!;
  return (name: string) => bar.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
}
const touch = { touches: [{ clientX: 10, clientY: 10 }] };

beforeEach(() => vi.clearAllMocks());
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('barre du bas — maintenir pour ranger', () => {
  it.each([
    ['readingPane.star', 'Cuisine', toggleStar],
    ['readingPane.readLater', 'Trajet', toggleReadLater],
  ])('%s : maintenir ouvre ses catégories sans basculer', async (name, category, toggle) => {
    const btn = (await open())(name);
    vi.useFakeTimers();
    fireEvent.touchStart(btn, touch);
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS); });
    expect(picker()?.textContent).toContain(category);
    // Le clic qui termine l'appui n'a pas lieu, et ne bascule pas s'il a lieu.
    expect(fireEvent.touchEnd(btn)).toBe(false);
    fireEvent.click(btn);
    expect(toggle).not.toHaveBeenCalled();
    expect(picker()).not.toBeNull();
  });

  it.each([['readingPane.star', toggleStar], ['readingPane.readLater', toggleReadLater]])('%s : une tape garde son effet', async (name, toggle) => {
    const btn = (await open())(name);
    fireEvent.touchStart(btn, touch);
    fireEvent.touchEnd(btn);
    fireEvent.click(btn);
    expect(toggle).toHaveBeenCalledExactlyOnceWith(article);
    expect(picker()).toBeNull();
  });

  it('s’ouvre au-dessus de la barre, pas sur le bouton', async () => {
    const btn = (await open())('readingPane.star');
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const [top, height] = this === btn ? [700, 40] : [0, 150];
      return { top, height, bottom: top + height, left: 40, right: 80, width: 40, x: 40, y: top } as DOMRect;
    });
    fireEvent.contextMenu(btn);
    expect(picker()!.style.top).toBe(`${700 - 6 - 150}px`);
  });

  it('dit le geste en infobulle, sans changer le nom lu', async () => {
    const btn = await open();
    for (const name of ['readingPane.star', 'readingPane.readLater']) expect(btn(name).title).toBe(`${name} — saved.holdHint`);
  });
});
