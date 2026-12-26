// @vitest-environment jsdom
//
// Tourner le téléphone ou la tablette ramenait au début de l'article : `App` a
// un arbre par disposition, et le volet est recréé. Ici, « tourner » = changer
// la largeur de la fenêtre, démonter le volet et en monter un autre.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';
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
import { putExtract } from '../../lib/extractCache';
import { forgetReadingSpot } from '../../lib/readingSpot';

const paragraphs = (name: string, n: number) => Array.from({ length: n }, (_, i) => `<p>${name} ${i}</p>`).join('');
const art = (id: string, content = paragraphs(id, 40)) => ({
  id, title: 'Titre', summary: 's', source: 'Src', sourceId: 'feed/1', content,
  url: `https://example.com/${id}`, published: 1_700_000_000_000, read: true, starred: false, labels: [],
}) as unknown as Article;

// La mise en page que jsdom ne fait pas : 200 px d'en-tête, puis un bloc par
// `<p>`, haut de 100 px (debout) ou 50 px (couché). Une image prend 300 px.
const HEAD = 200;
let imageHeight = 0;
const line = () => (window.innerWidth < 768 ? 100 : 50);
const isBody = (el: Element) => el.classList.contains('reading-body-enter');
const inBody = (el: Element) => !!el.parentElement && isBody(el.parentElement);
const heightOf = (el: Element): number => {
  if (isBody(el)) return [...el.children].reduce((h, c) => h + heightOf(c), 0);
  if (!inBody(el)) return 0;
  return el.tagName === 'FIGURE' ? imageHeight : line();
};
const props = {
  offsetTop: (el: Element) => {
    if (isBody(el)) return HEAD;
    if (!inBody(el)) return 0;
    let top = 0;
    for (let p = el.previousElementSibling; p; p = p.previousElementSibling) top += heightOf(p);
    return top;
  },
  offsetHeight: heightOf,
  offsetParent: (el: Element) => (inBody(el) ? el.parentElement : null),
};
const saved: [string, PropertyDescriptor | undefined][] = [];
let resized: (() => void)[] = [];

const box = () => document.querySelector('.nice-scroll') as HTMLElement;
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** Le bloc qui touche le bord haut du volet. */
const topBlock = () => {
  const body = document.querySelector('.reading-body-enter')!;
  return [...body.children].find((el) => HEAD + props.offsetTop(el) + heightOf(el) > box().scrollTop)?.textContent;
};
async function scrollTo(top: number, wait = 200) {
  box().scrollTop = top;
  fireEvent.scroll(box());
  await settle(wait);
}
async function show(article: Article | null) {
  act(() => useFeedStore.setState({ selectedArticle: article } as never));
  await settle();
}
async function rotate(width: number, between: () => void = () => {}) {
  window.innerWidth = width;
  fireEvent(window, new Event('resize'));
  await settle(100);
  between();
  cleanup();
  render(<ReadingPane />);
  await settle();
}

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  forgetReadingSpot();
  imageHeight = 0;
  resized = [];
  for (const [name, get] of Object.entries(props)) {
    saved.push([name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)]);
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get(this: Element) { return get(this); } });
  }
  vi.stubGlobal('ResizeObserver', class {
    fn: () => void;
    constructor(fn: () => void) { this.fn = fn; }
    observe(el: Element) { if (el.tagName === 'ARTICLE') resized.push(this.fn); }
    unobserve() {}
    disconnect() { resized = resized.filter((f) => f !== this.fn); }
  });
  window.innerWidth = 412;
  useUiStore.setState({ feedSettings: {}, autoExtractDefault: false } as never);
  useFeedStore.setState({ selectedArticle: art('a'), articles: [art('a'), art('b')] } as never);
  render(<ReadingPane />);
  await settle();
});
afterEach(() => {
  cleanup();
  for (const [name, d] of saved.splice(0)) {
    if (d) Object.defineProperty(HTMLElement.prototype, name, d);
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Tourner l’appareil garde l’endroit de lecture', () => {
  it('le paragraphe lu reste en haut, à l’aller et au retour', async () => {
    await scrollTo(HEAD + 1750);
    expect(topBlock()).toBe('a 17');
    await rotate(915);
    expect(topBlock()).toBe('a 17');
    await settle(4000);
    await rotate(412);
    expect(topBlock()).toBe('a 17');
  });

  it('tout en haut, on reste tout en haut', async () => {
    await scrollTo(500);
    await scrollTo(0);
    await rotate(915);
    expect(box().scrollTop).toBe(0);
  });

  it('l’en-tête encore visible le reste', async () => {
    await scrollTo(60);
    await rotate(915);
    expect(box().scrollTop).toBe(60);
  });

  it('tourné pendant l’élan : l’endroit suit le défilement, et rien n’est noté à la nouvelle largeur', async () => {
    for (const top of [400, 800, 1200, 1600]) await scrollTo(HEAD + top + 10, 60);
    await settle(100);
    // Le texte recomposé fait défiler tout seul, avant que le volet soit recréé.
    await rotate(915, () => { box().scrollTop = 90; fireEvent.scroll(box()); });
    expect(topBlock()).toBe('a 16');
  });

  it('un téléphone étroit qui garde sa disposition : l’endroit d’après compte, au changement suivant', async () => {
    await scrollTo(HEAD + 1010);
    window.innerWidth = 700;
    fireEvent(window, new Event('resize'));
    await settle(600);
    await scrollTo(HEAD + 2510);
    await rotate(915);
    expect(topBlock()).toBe('a 25');
  });
});

describe('Tourner l’appareil : ce qui repart du haut', () => {
  it('l’article fermé puis rouvert', async () => {
    await scrollTo(HEAD + 1010);
    await show(null);
    await show(art('a'));
    expect(box().scrollTop).toBe(0);
    await rotate(915);
    expect(box().scrollTop).toBe(0);
  });

  it('fermé après avoir tourné, puis rouvert', async () => {
    await scrollTo(HEAD + 1010);
    await rotate(915);
    expect(topBlock()).toBe('a 10');
    await show(null);
    cleanup();
    await show(art('a'));
    render(<ReadingPane />);
    await settle();
    expect(box().scrollTop).toBe(0);
  });

  it('l’article suivant, et le précédent quand on y revient', async () => {
    await scrollTo(HEAD + 1010);
    await show(art('b'));
    expect(box().scrollTop).toBe(0);
    await rotate(915);
    expect(box().scrollTop).toBe(0);
    await show(art('a'));
    expect(box().scrollTop).toBe(0);
  });
});

describe('Tourner l’appareil : le texte bouge encore après', () => {
  it('l’article complet, relu du cache après le texte du flux : le même paragraphe', async () => {
    await putExtract('x', { title: 'T', content: paragraphs('complet', 40), excerpt: '', byline: '', siteName: '', length: 10 } as never);
    await show(art('x', '<p>court 0</p><p>court 1</p>'));
    expect(document.querySelector('.reading-body-enter')!.textContent).toContain('complet 30');
    await scrollTo(HEAD + 2010);
    await rotate(915);
    act(() => resized.forEach((f) => f()));
    expect(topBlock()).toBe('complet 20');
  });

  it('une image qui arrive au-dessus : le paragraphe reste, jusqu’au premier geste', async () => {
    await show(art('img', `<figure><img src="https://example.com/i.jpg"></figure>${paragraphs('img', 40)}`));
    await scrollTo(HEAD + 1010);
    await rotate(915);
    expect(topBlock()).toBe('img 10');
    imageHeight = 300;
    act(() => resized.forEach((f) => f()));
    expect(topBlock()).toBe('img 10');
    // Le lecteur reprend la main : plus rien ne bouge sous son doigt.
    fireEvent.touchStart(box(), { touches: [{ clientX: 1, clientY: 1 }] });
    await scrollTo(0);
    imageHeight = 900;
    act(() => resized.forEach((f) => f()));
    expect(box().scrollTop).toBe(0);
  });

  it('texte traduit (mêmes paragraphes, autres mots) : le même rang', async () => {
    await scrollTo(HEAD + 1010);
    await rotate(915, () => useFeedStore.setState({ selectedArticle: art('a', paragraphs('traduit', 40)) } as never));
    expect(topBlock()).toBe('traduit 10');
  });

  it('texte sans aucun paragraphe : la même part du texte', async () => {
    await show(art('brut', 'ligne<br>'.repeat(20)));
    expect(document.querySelector('.reading-body-enter p')).toBeNull();
    const h = heightOf(document.querySelector('.reading-body-enter')!);
    await scrollTo(HEAD + h / 2);
    await rotate(915);
    expect(box().scrollTop).toBeCloseTo(HEAD + heightOf(document.querySelector('.reading-body-enter')!) / 2, 0);
  });
});
