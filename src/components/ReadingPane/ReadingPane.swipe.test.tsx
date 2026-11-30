// @vitest-environment jsdom
//
// Volet de lecture : le geste qui passe d'un article à l'autre, au doigt.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';
import type { Article } from '../../types';

const extractMock = vi.hoisted(() => ({ fn: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr', t: (k: string) => k } }),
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
vi.mock('../../utils/extractContent', async (orig) => ({
  ...(await orig<typeof import('../../utils/extractContent')>()),
  extractFullContent: (...args: unknown[]) => extractMock.fn(...args),
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));

import ReadingPane from './ReadingPane';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';


const base = {
  title: 'Titre', summary: 's', source: 'Src', sourceId: 'feed/1',
  published: Date.now(), read: false, starred: false, labels: [],
};
const article = (id: string) => ({ ...base, id, url: `https://example.com/${id}`, content: `<p>corps ${id}</p>` } as unknown as Article);
const A = [article('a1'), article('a2'), article('a3')];
const WIDTH = 375;

let now = 0;
let innerWidth: number;

async function open(selected: Article) {
  useFeedStore.setState({ selectedArticle: selected, articles: A } as never);
  const view = render(<ReadingPane />);
  await act(async () => { await Promise.resolve(); });
  const scroller = view.container.querySelector<HTMLElement>('.overflow-y-auto[tabindex="-1"]')!;
  const target = view.container.querySelector<HTMLElement>('.article-content p')!;
  return { ...view, scroller, target };
}
/** Un geste : positions du doigt en x, chacune à son instant (ms). */
function drag(target: HTMLElement, points: Array<[x: number, t: number]>) {
  const [[x0, t0], ...rest] = points;
  now = t0;
  fireEvent.touchStart(target, { touches: [{ clientX: x0, clientY: 100 }] });
  for (const [x, t] of rest) {
    now = t;
    fireEvent.touchMove(target, { touches: [{ clientX: x, clientY: 101 }] });
  }
}
// `performance.now` reste le nôtre (`now`) : c'est l'horloge du geste.
const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame'] });
const lift = (target: HTMLElement, t: number) => { now = t; fireEvent.touchEnd(target); };
const shift = (el: HTMLElement) => Number(el.style.transform.match(/translateX\((-?[\d.]+)px\)/)?.[1] ?? NaN);

beforeEach(() => {
  localStorage.clear();
  extractMock.fn.mockReset();
  now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  innerWidth = window.innerWidth;
  window.innerWidth = WIDTH;
  useUiStore.setState({ feedSettings: {}, autoExtractDefault: false, inlineVideos: true, layoutMode: 'auto' } as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.innerWidth = innerWidth;
});

/*
 * Passer d'un article à l'autre en glissant, sur téléphone. Le geste ne lisait
 * que la distance (20 % de la largeur), animait toujours en 300 ms, et au
 * premier comme au dernier article la page suivait le doigt dans le vide.
 */
describe('ReadingPane — glisser d’un article à l’autre', () => {
  it('le contenu part de sa place : pas de saut quand le sens du geste est décidé', async () => {
    const { scroller, target } = await open(A[1]);
    drag(target, [[200, 0], [186, 20]]);
    expect(shift(scroller)).toBe(0);
    now = 40;
    fireEvent.touchMove(target, { touches: [{ clientX: 176, clientY: 101 }] });
    expect(shift(scroller)).toBe(-10);
  });

  it('un coup de pouce vif mais court passe à l’article suivant', async () => {
    fakeTimers();
    const { scroller, target } = await open(A[1]);
    drag(target, [[200, 0], [186, 10], [155, 30], [130, 50]]);  // 56 px en 40 ms, sous les 20 % de la largeur
    lift(target, 55);
    expect(shift(scroller)).toBe(-WIDTH);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(useFeedStore.getState().selectedArticle?.id).toBe('a3');
  });

  it('le même trajet fait lentement revient en place', async () => {
    const { scroller, target } = await open(A[1]);
    drag(target, [[200, 0], [186, 300], [150, 700], [120, 1100]]);
    lift(target, 1150);
    expect(shift(scroller)).toBe(0);
    expect(useFeedStore.getState().selectedArticle?.id).toBe('a2');
  });

  it('un lancer rapide finit plus vite qu’un geste lent', async () => {
    fakeTimers();
    const fast = await open(A[1]);
    drag(fast.target, [[200, 0], [186, 10], [155, 30], [130, 50]]);
    lift(fast.target, 55);
    const quick = Number(fast.scroller.style.transition.match(/(\d+)ms/)?.[1]);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    cleanup();

    const slow = await open(A[1]);
    drag(slow.target, [[300, 0], [286, 400], [200, 1200], [150, 1900]]);  // 136 px, lentement
    lift(slow.target, 1950);
    const calm = Number(slow.scroller.style.transition.match(/(\d+)ms/)?.[1]);
    expect(quick).toBeLessThan(calm);
    expect(calm).toBeLessThanOrEqual(300);
    expect(quick).toBeGreaterThanOrEqual(160);
  });

  // Deux balayages d'affilée : le doigt se repose avant la fin du premier
  // glissement. Ce contact était ignoré, et tout le second geste avec lui.
  it('un doigt posé pendant le glissement précédent n’est pas perdu', async () => {
    fakeTimers();
    const { scroller, target } = await open(A[0]);
    drag(target, [[200, 0], [186, 10], [155, 30], [130, 50]]);
    lift(target, 55);
    now = 60;
    fireEvent.touchStart(scroller, { touches: [{ clientX: 220, clientY: 100 }] });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(useFeedStore.getState().selectedArticle?.id).toBe('a2');
    for (const [x, t] of [[200, 500], [170, 520], [140, 540]]) {
      now = t;
      fireEvent.touchMove(scroller, { touches: [{ clientX: x, clientY: 101 }] });
    }
    expect(shift(scroller)).toBeLessThan(0);
  });

  it('au dernier article, la page résiste au lieu de partir dans le vide', async () => {
    const { scroller, target } = await open(A[2]);
    drag(target, [[300, 0], [286, 20], [186, 60]]);  // 100 px de plus vers la gauche
    expect(shift(scroller)).toBeLessThan(0);
    expect(shift(scroller)).toBeGreaterThan(-60);
  });

  it('au premier article aussi, dans l’autre sens', async () => {
    const { scroller, target } = await open(A[0]);
    drag(target, [[100, 0], [114, 20], [214, 60]]);
    expect(shift(scroller)).toBeGreaterThan(0);
    expect(shift(scroller)).toBeLessThan(60);
  });

  // Deux doigts, c'est un zoom : le premier doigt ne doit pas emmener l'article.
  it('un second doigt rend le geste au zoom', async () => {
    const { scroller, target } = await open(A[1]);
    drag(target, [[200, 0], [186, 20], [150, 40]]);
    expect(shift(scroller)).toBeLessThan(0);
    now = 60;
    const free = fireEvent.touchMove(target, { touches: [{ clientX: 150, clientY: 101 }, { clientX: 220, clientY: 140 }] });
    expect(free).toBe(true);
    expect(shift(scroller)).toBe(0);
  });

  it('le volet laisse le zoom à deux doigts au navigateur', async () => {
    const { scroller } = await open(A[1]);
    expect(scroller.style.touchAction).toBe('pan-y pinch-zoom');
  });

  it('mouvement réduit : l’article change sans glisser', async () => {
    fakeTimers();
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: /reduced-motion/.test(q), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    try {
      const { scroller, target } = await open(A[1]);
      drag(target, [[300, 0], [286, 20], [150, 60]]);
      lift(target, 70);
      expect(scroller.style.transition).toBe('none');
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(useFeedStore.getState().selectedArticle?.id).toBe('a3');
    } finally { vi.unstubAllGlobals(); }
  });
});

/*
 * Ouvrir un article le marque lu. Sur téléphone, rien dans l'article ne
 * permettait de le remettre non lu : il fallait revenir à la liste et
 * retrouver sa ligne.
 */
describe('ReadingPane — téléphone : lu / non lu depuis l’article', () => {
  it('la feuille « Plus » propose de remettre l’article non lu, et se ferme', async () => {
    const toggleRead = vi.fn(async () => {});
    useFeedStore.setState({ toggleRead } as never);
    const read = { ...A[1], read: true } as Article;
    useFeedStore.setState({ selectedArticle: read, articles: [A[0], read, A[2]] } as never);
    const view = render(<ReadingPane />);
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(view.getByRole('button', { name: 'readingPane.more' }));
    fireEvent.click(view.getByRole('button', { name: 'readingPane.markUnread' }));
    expect(toggleRead).toHaveBeenCalledWith(read);
    expect(view.queryByRole('dialog')).toBeNull();
  });

  it('et de le marquer lu quand il ne l’est pas', async () => {
    useFeedStore.setState({ selectedArticle: A[1], articles: A } as never);
    const view = render(<ReadingPane />);
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(view.getByRole('button', { name: 'readingPane.more' }));
    expect(view.getByRole('button', { name: 'readingPane.markRead' })).toBeTruthy();
  });
});
