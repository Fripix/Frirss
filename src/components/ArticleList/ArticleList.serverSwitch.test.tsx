// @vitest-environment jsdom
//
// Position de la liste et changement de serveur FreshRSS, par le vrai chemin :
// `switchToServer` change le serveur actif (un rendu, la liste de l'ancien
// serveur encore affichée), puis l'effet d'`App` appelle `resetAndReload`
// (liste vidée, en chargement), puis la liste du serveur arrive.
//
// jsdom ne borne pas `scrollTop` et n'émet aucun `scroll` : un navigateur le
// borne à la hauteur du contenu (une liste vidée revient à 0) et émet
// `scroll` à l'image suivante. `frame()` joue ce rôle.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import type { GReaderItem } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));
vi.mock('../../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}), listEvictOlderThan: vi.fn(async () => {}),
  listsWithoutSource: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  clearOfflineViews: vi.fn(async () => {}), queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
}));
vi.mock('../../api/feeds', () => ({
  getSubscriptionList: vi.fn(async () => []), getUnreadCounts: vi.fn(async () => []),
  getStreamContents: vi.fn(),
  getStarredItems: vi.fn(async () => ({ items: [], continuation: null })),
  markAsRead: vi.fn(async () => {}), markAsUnread: vi.fn(async () => {}), markAsStarred: vi.fn(async () => {}), removeStarred: vi.fn(async () => {}),
  markAllAsRead: vi.fn(async () => {}), getUnreadItemIds: vi.fn(async () => ({ ids: [], complete: true })),
  fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(async () => []), getStreamItemCount: vi.fn(async () => 0), setArticleLabel: vi.fn(async () => {}),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), itemIdsNewerThanEntry: vi.fn(async () => []),
}));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn() }));

import ArticleList from './ArticleList';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { useAuthStore } from '../../stores/authStore';
import { switchToServer } from '../../lib/switchServer';
import * as feedsApi from '../../api/feeds';

/** Une ligne fait 100 px, la fenêtre 800 : la première page (50) va jusqu'à 4 200. */
const metrics = { rowHeight: 100, clientHeight: 800 };
const scroller = () => document.querySelector<HTMLElement>('[data-article-scroll]')!;
const contentHeight = () => document.querySelectorAll('[data-article-id]').length * metrics.rowHeight;
const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
const realRect = Element.prototype.getBoundingClientRect;

// Le `scrollTop` du conteneur, borné comme dans un navigateur.
let raw = 0;
let lastEmitted = 0;
const maxTop = () => Math.max(0, contentHeight() - metrics.clientHeight);
/** L'image suivante : un `scroll` si la position a changé depuis le dernier. */
const frame = () => {
  const now = scroller().scrollTop;
  if (now !== lastEmitted) {
    lastEmitted = now;
    fireEvent.scroll(scroller());
  }
};
/** Le lecteur défile. */
const scrollTo = (top: number) => {
  scroller().scrollTop = top;
  frame();
};
const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  frame();
};

/** Les articles de chaque serveur : des ids à eux, 100 au total, 50 par page. */
const items = (prefix: string, n = 100): GReaderItem[] => Array.from({ length: n }, (_, i) => ({
  id: `${prefix}${i}`, title: `Article ${prefix}${i}`, published: 1_700_000_000 - i, categories: [],
  origin: { streamId: 'feed/1', title: 'Src' }, summary: { content: 'S' },
}) as unknown as GReaderItem);
const SERVERS: Record<string, { prefix: string; count?: number }> = {};

const server = (id: number) => ({ id, url: `https://s${id}.example`, name: `S${id}` }) as never;
/**
 * La bascule telle que l'application la fait : le clic change le serveur
 * actif (rendu), l'effet d'`App` lance `resetAndReload` (rendu), puis la
 * liste arrive. `frameBetween` : une image passe entre les deux rendus (la
 * bascule faite après une attente, comme celle d'un lien d'article, #45).
 */
const switchTo = async (id: number, opts: { frameBetween?: boolean } = {}) => {
  act(() => {
    // La bascule après une attente (lien d'article, suppression du serveur
    // actif) passe par le store, comme `useArticleLink` et `ServerList`.
    if (opts.frameBetween) useAuthStore.getState().switchServer({ id, url: `https://s${id}.example` });
    else switchToServer(server(id));
  });
  if (opts.frameBetween) frame();
  act(() => { useFeedStore.getState().resetAndReload(); });
  frame();
  await settle();
};
const rowIds = () => [...document.querySelectorAll<HTMLElement>('[data-article-id]')].map((r) => r.dataset.articleId);

beforeEach(async () => {
  raw = 0;
  lastEmitted = 0;
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: contentHeight });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => metrics.clientHeight });
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) {
      if (!this.hasAttribute('data-article-scroll')) return 0;
      raw = Math.min(raw, maxTop());
      return raw;
    },
    set(this: HTMLElement, v: number) {
      if (this.hasAttribute('data-article-scroll')) raw = Math.max(0, Math.min(v, maxTop()));
    },
  });
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.hasAttribute('data-article-scroll')) return box(0, metrics.clientHeight);
    if (this.hasAttribute('data-article-id')) {
      const i = [...document.querySelectorAll('[data-article-id]')].indexOf(this);
      const top = i * metrics.rowHeight - raw;
      return box(top, top + metrics.rowHeight);
    }
    return box(0, 0);
  };
  vi.mocked(feedsApi.getStreamContents).mockImplementation(async (_stream, count = 50, continuation, _excludeTag, opts) => {
    if ((opts as { cacheOnly?: boolean } | undefined)?.cacheOnly) return null as never;
    const s = SERVERS[String(useAuthStore.getState().activeServerId)];
    const all = items(s.prefix, s.count);
    const start = continuation ? Number(continuation) : 0;
    const page = all.slice(start, start + count);
    return { items: page, continuation: start + count < all.length ? String(start + count) : null } as never;
  });
  localStorage.clear();
  useUiStore.setState({ panelLayout: '3', viewMode: 'preview', layoutMode: 'desktop', showDateSeparators: false, gridDateSeparators: false, markReadOnScroll: false } as never);
  useAuthStore.setState({ activeServerId: 1, serverUrl: 'https://s1.example' } as never);
  useFeedStore.setState({
    articles: [], selectedArticle: null, selectedFeed: null, filter: 'all',
    continuation: null, loading: false, loadingMore: false, revalidating: false, searchQuery: '', searchResults: [], listFailed: false,
    randomView: false,
  } as never);
});
afterEach(() => {
  cleanup();
  Element.prototype.getBoundingClientRect = realRect;
  delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop;
  useAuthStore.setState({ activeServerId: null } as never);
});

/** « Tous les flux » du serveur 1, chargé comme au démarrage. */
const openServer1 = async () => {
  render(<ArticleList />);
  await act(async () => { await useFeedStore.getState().loadArticles(); });
  await settle();
};

describe('changer de serveur FreshRSS garde la position de chaque serveur', () => {
  let n = 0;
  beforeEach(() => {
    // Les mémoires de position vivent dans le module : des serveurs neufs à chaque cas.
    n += 10;
    SERVERS[n + 1] = { prefix: `a${n}-` };
    SERVERS[n + 2] = { prefix: `b${n}-` };
    useAuthStore.setState({ activeServerId: n + 1 } as never);
  });
  const one = () => n + 1;
  const two = () => n + 2;

  it('revenir au premier serveur rouvre « Tous les flux » à sa position', async () => {
    await openServer1();
    scrollTo(3600);
    await switchTo(two());
    scrollTo(1500);
    await switchTo(one());
    expect(scroller().scrollTop).toBe(3600);
    expect(rowIds()[0]).toBe(`a${n}-0`);
  });

  it('puis revenir au second serveur rouvre la sienne', async () => {
    await openServer1();
    scrollTo(3600);
    await switchTo(two());
    scrollTo(1500);
    await switchTo(one());
    await switchTo(two());
    expect(scroller().scrollTop).toBe(1500);
  });

  it('un serveur jamais visité s’ouvre en haut, pas à la position de l’autre (anomalie 9)', async () => {
    await openServer1();
    scrollTo(3600);
    await switchTo(two());
    expect(scroller().scrollTop).toBe(0);
    expect(rowIds()[0]).toBe(`b${n}-0`);
  });

  it('une image entre le changement de serveur et le rechargement (lien d’article, #45) ne change rien', async () => {
    await openServer1();
    scrollTo(3600);
    await switchTo(two(), { frameBetween: true });
    expect(scroller().scrollTop).toBe(0);
    scrollTo(1500);
    await switchTo(one(), { frameBetween: true });
    expect(scroller().scrollTop).toBe(3600);
  });

  it('une image entre les deux rendus, ancien serveur plus court que la position visée : la position reste juste', async () => {
    // « Tous les flux » du premier serveur : 20 articles, bornée à 1 200 px.
    SERVERS[one()].count = 20;
    await openServer1();
    await switchTo(two(), { frameBetween: true });
    scrollTo(3600);
    // Lien d'article du premier serveur, puis du second.
    await switchTo(one(), { frameBetween: true });
    await switchTo(two(), { frameBetween: true });
    expect(scroller().scrollTop).toBe(3600);
    // La mémoire n'est pas faussée : une bascule ordinaire ensuite non plus.
    await switchTo(one());
    await switchTo(two());
    expect(scroller().scrollTop).toBe(3600);
  });

  it('suppression du serveur actif (bascule après une attente) : le serveur restant rouvre à sa position', async () => {
    SERVERS[one()].count = 20;
    await openServer1();
    await switchTo(two());
    scrollTo(3600);
    await switchTo(one());
    // Le serveur actif est supprimé : Préférences bascule vers l'autre après `reload()`.
    await switchTo(two(), { frameBetween: true });
    expect(scroller().scrollTop).toBe(3600);
  });

  it('défiler sur le second serveur n’écrit rien sous le premier', async () => {
    await openServer1();
    scrollTo(3600);
    await switchTo(two());
    scrollTo(200);
    scrollTo(900);
    await switchTo(one());
    expect(scroller().scrollTop).toBe(3600);
  });
});

describe('un seul serveur : rien ne change', () => {
  beforeEach(() => {
    SERVERS[99] = { prefix: 'solo-' };
    useAuthStore.setState({ activeServerId: 99 } as never);
  });

  it('changer de flux puis revenir retrouve la position, un flux jamais vu s’ouvre en haut', async () => {
    await openServer1();
    scrollTo(2500);
    act(() => useFeedStore.getState().selectView({ id: 'feed/solo-2', title: 'Deux' } as never, 'all'));
    frame();
    await settle();
    expect(scroller().scrollTop).toBe(0);
    act(() => useFeedStore.getState().selectView(null, 'all'));
    frame();
    await settle();
    expect(scroller().scrollTop).toBe(2500);
  });

  it('une liste vidée sur place (dernier non-lu lu, sans chargement) puis remplie ne saute pas à l’ancienne position', async () => {
    await openServer1();
    scrollTo(2000);
    // Le dernier non-lu lu : la liste se vide sans repartir en chargement.
    act(() => useFeedStore.setState({ articles: [] }));
    frame();
    expect(scroller().scrollTop).toBe(0);
    const arrivals = items('new-', 50).map((i) => ({
      id: i.id, title: 'N', summary: 'S', source: 'Src', sourceId: 'feed/1', content: '', author: '', url: '', published: 0,
      read: false, starred: false, labels: [], tags: [],
    }));
    act(() => useFeedStore.setState({ articles: arrivals }));
    frame();
    expect(scroller().scrollTop).toBe(0);
  });

  it('Non lus et Tous ont chacune leur position, la première visite de Non lus s’ouvre en haut', async () => {
    await openServer1();
    scrollTo(3000);
    // Sans cache, Non lus repart vide et en chargement.
    act(() => useFeedStore.getState().selectView(null, 'unread'));
    frame();
    await settle();
    expect(scroller().scrollTop).toBe(0);
    scrollTo(1200);
    act(() => useFeedStore.getState().selectView(null, 'all'));
    frame();
    await settle();
    expect(scroller().scrollTop).toBe(3000);
    act(() => useFeedStore.getState().selectView(null, 'unread'));
    frame();
    await settle();
    expect(scroller().scrollTop).toBe(1200);
  });

  it('la liste remontée (onglet mobile, Focus) retrouve sa position', async () => {
    await openServer1();
    scrollTo(2700);
    cleanup();
    raw = 0;
    lastEmitted = 0;
    render(<ArticleList />);
    frame();
    expect(scroller().scrollTop).toBe(2700);
  });
});

describe('« Non lus partout » allumé : changer de serveur garde le filtre et la position (N6)', () => {
  let n = 500;
  beforeEach(() => {
    n += 10;
    SERVERS[n + 1] = { prefix: `u${n}-` };
    SERVERS[n + 2] = { prefix: `v${n}-` };
    useAuthStore.setState({ activeServerId: n + 1 } as never);
    useUiStore.setState({ unreadOnlyScope: 'all', unreadOnlyAll: true, unreadOnlyByFeed: {} });
    useFeedStore.setState({ filter: 'unread' } as never);
  });
  afterEach(() => {
    useUiStore.setState({ unreadOnlyScope: 'feed', unreadOnlyAll: false, unreadOnlyByFeed: {} });
  });
  const one = () => n + 1;
  const two = () => n + 2;

  it('revenir au premier serveur rouvre ses non-lus à leur position', async () => {
    await openServer1();
    scrollTo(3600);
    await switchTo(two());
    expect(useFeedStore.getState().filter).toBe('unread');
    expect(scroller().scrollTop).toBe(0);
    scrollTo(1500);
    await switchTo(one());
    expect(useFeedStore.getState().filter).toBe('unread');
    expect(scroller().scrollTop).toBe(3600);
    expect(rowIds()[0]).toBe(`u${n}-0`);
    await switchTo(two());
    expect(scroller().scrollTop).toBe(1500);
  });

  it('lien d’article d’un autre serveur ou suppression du serveur actif (bascule après une attente) : filtre et position gardés', async () => {
    await openServer1();
    scrollTo(3600);
    await switchTo(two(), { frameBetween: true });
    expect(useFeedStore.getState().filter).toBe('unread');
    scrollTo(1500);
    await switchTo(one(), { frameBetween: true });
    expect(useFeedStore.getState().filter).toBe('unread');
    expect(scroller().scrollTop).toBe(3600);
  });

  it('« Non lus partout » éteint : chaque serveur rouvre « Tous » à sa position', async () => {
    useUiStore.setState({ unreadOnlyAll: false });
    useFeedStore.setState({ filter: 'all' } as never);
    await openServer1();
    scrollTo(3600);
    await switchTo(two());
    expect(useFeedStore.getState().filter).toBe('all');
    scrollTo(1500);
    await switchTo(one());
    expect(useFeedStore.getState().filter).toBe('all');
    expect(scroller().scrollTop).toBe(3600);
  });
});
