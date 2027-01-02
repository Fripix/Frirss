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
import { useAuthStore } from '../../stores/authStore';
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
/** Largeur du volet quand elle ne suit pas la fenêtre. */
let paneWidth: number | null = null;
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
  clientWidth: () => paneWidth ?? window.innerWidth,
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
  paneWidth = null;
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
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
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

// iPad 13" (même disposition debout et couché), petits téléphones : le volet
// reste, et Safari ne rattrape pas le texte recomposé au-dessus de la ligne lue.
describe('Tourner l’appareil sans que le volet soit recréé', () => {
  async function turn(width: number) {
    window.innerWidth = width;
    fireEvent(window, new Event('resize'));
    await settle(600);
  }

  it('le paragraphe lu reste en haut, à l’aller et au retour', async () => {
    await scrollTo(HEAD + 1750);
    await turn(1376);
    expect(topBlock()).toBe('a 17');
    await turn(412);
    expect(topBlock()).toBe('a 17');
  });

  it('tout en haut, on reste tout en haut', async () => {
    await scrollTo(500);
    await scrollTo(0);
    await turn(1376);
    expect(box().scrollTop).toBe(0);
  });

  it('agrandir la page du doigt n’est pas tourner : le volet, de même largeur, ne bouge pas', async () => {
    await scrollTo(HEAD + 1010);
    paneWidth = 412;
    window.innerWidth = 300;
    await scrollTo(HEAD + 2510);
    fireEvent(window, new Event('resize'));
    await settle(600);
    expect(box().scrollTop).toBe(HEAD + 2510);
  });

  it('agrandie du doigt, lue plus loin, puis tournée : c’est la dernière ligne lue qui reste', async () => {
    await scrollTo(HEAD + 510);
    paneWidth = 412;
    window.innerWidth = 300;
    await scrollTo(HEAD + 2510);
    paneWidth = null;
    await turn(1376);
    expect(topBlock()).toBe('a 25');
  });

  it('défilé aussitôt tourné : on reste où le lecteur est allé, au retour aussi', async () => {
    await scrollTo(HEAD + 1750);
    window.innerWidth = 1376;
    fireEvent(window, new Event('resize'));
    await settle(200);
    fireEvent(box(), new Event('touchstart', { bubbles: true }));
    await scrollTo(HEAD + 1510, 600);
    expect(topBlock()).toBe('a 30');
    await turn(412);
    expect(topBlock()).toBe('a 30');
  });
});

// Une vidéo lancée garde le volet en place (`useBreakpoint`) : rien n'est
// recréé, mais le texte recomposé au-dessus l'emportait hors de l'écran.
describe('Tourner l’appareil pendant une vidéo : le volet reste', () => {
  const PLAYER = { width: 560, height: 200 };
  const frame = () => document.querySelector<HTMLElement>('.yt-facade__frame')!;
  const original = HTMLElement.prototype.getBoundingClientRect;
  /** Dix paragraphes, la vidéo, puis la suite. */
  async function play() {
    await show(art('film', `${paragraphs('avant', 10)}<p><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe></p>${paragraphs('après', 30)}`));
    const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 0, width: PLAYER.width, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this === box()) return rect(0, 652);
      if (this.classList.contains('reading-bottombar')) return rect(600, 52);
      if (this.classList.contains('yt-facade__frame')) return rect(HEAD + 10 * line() - box().scrollTop, PLAYER.height);
      return rect(0, 0);
    };
    fireEvent.click(document.querySelector('.yt-facade__play')!);
  }
  async function turn(width: number) {
    window.innerWidth = width;
    fireEvent(window, new Event('resize'));
    await settle(600);
  }
  afterEach(() => { HTMLElement.prototype.getBoundingClientRect = original; });

  it('regardée, elle revient au milieu du volet, à l’aller et au retour', async () => {
    await scrollTo(HEAD + 900);
    await play();
    await scrollTo(HEAD + 900);
    const player = frame();
    await turn(915);
    expect(frame()).toBe(player);
    expect(box().scrollTop).toBe(HEAD + 500 + 100 - 300);
    await turn(412);
    expect(box().scrollTop).toBe(HEAD + 1000 + 100 - 300);
  });

  it('écoutée en lisant plus bas, c’est la ligne lue qui reste', async () => {
    await play();
    await scrollTo(HEAD + 2510);
    const read = topBlock();
    expect(read).toMatch(/^après/);
    await turn(915);
    expect(topBlock()).toBe(read);
  });

  it('sans vidéo, un volet qui reste en place ne bouge pas tout seul', async () => {
    await scrollTo(HEAD + 1010);
    await turn(700);
    expect(box().scrollTop).toBe(HEAD + 1010);
  });
});

// 40 paragraphes de 50 px sous 200 px d'en-tête, dans un volet de 500 px.
describe('reprendre un long article', () => {
  const spots = () => useUiStore.getState().readingSpots;
  const say = vi.fn();
  beforeEach(() => {
    cleanup();
    forgetReadingSpot();
    window.innerWidth = 1200;
    saved.push(['clientHeight', Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')]);
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 500 });
    say.mockReset();
    useUiStore.setState({ readingSpots: {}, pushToast: say } as never);
    useAuthStore.setState({ activeServerId: '1' } as never);
    useFeedStore.setState({ selectedArticle: null } as never);
  });

  it('fermé au milieu puis rouvert, même sur un autre appareil : au même paragraphe, et le dit', async () => {
    render(<ReadingPane />);
    await show(art('a'));
    await scrollTo(HEAD + 1000);
    await show(null);
    expect(Object.keys(spots())).toEqual(['1|a']);
    forgetReadingSpot(); cleanup(); // l'autre appareil n'a que les réglages
    render(<ReadingPane />);
    await show(art('b'));
    expect(say).not.toHaveBeenCalled();
    await show(art('a'));
    expect(topBlock()).toBe('a 20');
    expect(say).toHaveBeenCalledTimes(1);
    act(() => say.mock.calls[0][1].action.run());
    expect(box().scrollTop).toBe(0);
  });

  it('l’extrait d’abord : reprend quand l’article complet arrive, et n’oublie rien d’ici là', async () => {
    useUiStore.setState({ readingSpots: { '1|a': { index: 20, count: 40, text: 'a 20', read: 0, gap: 0, at: 1 } } } as never);
    render(<ReadingPane />);
    await show(art('a', '<p>extrait</p>'));
    expect(say).not.toHaveBeenCalled();
    await scrollTo(10);
    await show(null);
    expect(spots()['1|a']).toBeTruthy();
    await show(art('a', '<p>extrait</p>'));
    await show(art('a'));
    act(() => resized.forEach((f) => f()));
    expect(topBlock()).toBe('a 20');
    expect(say).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['lu jusqu’au bout', HEAD + 2000 - 500],
    ['remonté au début', 0],
  ])('%s : oublié', async (_n, top) => {
    useUiStore.setState({ readingSpots: { '1|a': { index: 20, count: 40, text: 'a 20', read: 0, gap: 0, at: 1 } } } as never);
    render(<ReadingPane />);
    await show(art('a'));
    await scrollTo(top);
    await show(null);
    expect(spots()).toEqual({});
  });

  it('un article court, ou à peine entamé, n’est pas retenu', async () => {
    render(<ReadingPane />);
    await show(art('c', paragraphs('c', 20)));
    await scrollTo(HEAD + 300);
    await show(art('a'));
    await scrollTo(100);
    await show(null);
    expect(spots()).toEqual({});
  });

  it('l’application passe à l’arrière-plan : retenu aussitôt', async () => {
    render(<ReadingPane />);
    await show(art('a'));
    await scrollTo(HEAD + 1000);
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    expect(spots()['1|a']).toMatchObject({ index: 20, text: 'a 20' });
    hidden.mockRestore();
  });

  it('revenu au début puis appareil tourné : reste au début', async () => {
    useUiStore.setState({ readingSpots: { '1|a': { index: 20, count: 40, text: 'a 20', read: 0, gap: 0, at: 1 } } } as never);
    render(<ReadingPane />);
    await show(art('a'));
    await scrollTo(0);
    for (let i = 0; i < 2; i++) {
      cleanup();
      render(<ReadingPane />);
      expect(box().scrollTop).toBe(0);
    }
    expect(say).toHaveBeenCalledTimes(1);
  });

  it.each(['l’appareil se verrouille', 'l’article se ferme'])('lu plus loin sur un autre appareil : %s ici, son endroit reste', async (how) => {
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const lock = () => document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    render(<ReadingPane />);
    await show(art('a'));
    await scrollTo(HEAD + 1000);
    if (how.includes('verrouille')) lock();
    const further = { index: 30, count: 40, text: 'a 30', read: 0, gap: 0, at: Date.now() + 5000 };
    act(() => useUiStore.setState({ readingSpots: { '1|a': further } } as never));
    if (how.includes('verrouille')) lock(); else await show(null);
    expect(spots()['1|a']).toEqual(further);
    hidden.mockRestore();
  });

  it('repris dans un texte plus court que celui où l’endroit fut pris, puis lu jusqu’au bout : oublié', async () => {
    useUiStore.setState({ readingSpots: { '1|a': { ...{ index: 20, count: 40, text: 'a 20', read: 0, gap: 0, at: 1 }, count: 42 } } } as never);
    render(<ReadingPane />);
    await show(art('a'));
    expect(topBlock()).toBe('a 20');
    await scrollTo(HEAD + 2000 - 500);
    await show(null);
    expect(spots()).toEqual({});
  });

  it('l’article tient dans l’écran : rien n’a bougé, rien n’est dit', async () => {
    useUiStore.setState({ readingSpots: { '1|a': { index: 20, count: 40, text: 'a 20', read: 0, gap: 0, at: 1 } } } as never);
    render(<ReadingPane />);
    const still = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
    Object.defineProperty(Element.prototype, 'scrollTop', { configurable: true, get: () => 0, set: () => {} });
    await show(art('a'));
    Object.defineProperty(Element.prototype, 'scrollTop', still);
    expect(say).not.toHaveBeenCalled();
  });

  it('les trente plus récents seulement, et une valeur illisible ne casse rien', async () => {
    const old = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`1|o${i}`, { index: 1, count: 9, text: 'x', read: 0, gap: 0, at: i + 1 }]));
    useUiStore.setState({ readingSpots: { ...old, '1|b': 'cassé' } } as never);
    render(<ReadingPane />);
    await show(art('b'));
    await show(art('a'));
    await scrollTo(HEAD + 1000);
    await show(null);
    expect(Object.keys(spots())).toHaveLength(30);
    expect(spots()['1|a']).toBeTruthy();
    expect(spots()['1|o0']).toBeUndefined();
  });
});
