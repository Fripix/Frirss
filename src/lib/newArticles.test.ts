import { describe, it, expect } from 'vitest';
import { countNewInView, viewFeedIds, arrivalsLeftAfterPage, type ViewDescriptor } from './newArticles';

const subs = [
  { id: 'feed/A', categories: [{ id: 'user/-/label/Tech' }] },
  { id: 'feed/B', categories: [{ id: 'user/-/label/News' }] },
  { id: 'feed/C' },
];

const view = (over: Partial<ViewDescriptor> = {}): ViewDescriptor => ({
  feedId: null,
  filter: 'all',
  searching: false,
  ...over,
});

describe('viewFeedIds', () => {
  it('home view, all or unread: every subscription', () => {
    expect(viewFeedIds(view(), subs)).toEqual(['feed/A', 'feed/B', 'feed/C']);
    expect(viewFeedIds(view({ filter: 'unread' }), subs)).toEqual(['feed/A', 'feed/B', 'feed/C']);
  });

  it('a feed: that feed only', () => {
    expect(viewFeedIds(view({ feedId: 'feed/B', filter: 'unread' }), subs)).toEqual(['feed/B']);
  });

  it('a category: the feeds filed under it', () => {
    expect(viewFeedIds(view({ feedId: 'user/-/label/Tech' }), subs)).toEqual(['feed/A']);
  });

  it('a label no feed is filed under: no pill', () => {
    expect(viewFeedIds(view({ feedId: 'user/-/label/Later' }), subs)).toBeNull();
  });

  it('favourites and read later: no pill, even with a feed selected', () => {
    for (const filter of ['starred', 'readlater'] as const) {
      expect(viewFeedIds(view({ filter }), subs)).toBeNull();
      expect(viewFeedIds(view({ filter, feedId: 'feed/A' }), subs)).toBeNull();
    }
  });

  it('a search: no pill', () => {
    expect(viewFeedIds(view({ searching: true }), subs)).toBeNull();
    expect(viewFeedIds(view({ searching: true, feedId: 'feed/A' }), subs)).toBeNull();
  });

  it('any other stream: no pill', () => {
    expect(viewFeedIds(view({ feedId: 'user/-/state/com.google/starred' }), subs)).toBeNull();
  });
});

describe('countNewInView', () => {
  it('adds the arrivals of the feeds in view and ignores the others', () => {
    expect(countNewInView({ 'feed/A': 2, 'feed/B': 5, 'feed/C': 1 }, ['feed/A', 'feed/C'])).toBe(3);
  });

  it('is zero without arrivals or without feeds', () => {
    expect(countNewInView({}, ['feed/A'])).toBe(0);
    expect(countNewInView({ 'feed/A': 2 }, [])).toBe(0);
  });
});

describe('viewFeedIds — visibilité FreshRSS', () => {
  it("sur l'accueil, écarte les flux limités à leur catégorie ou à leur propre vue", () => {
    const subs = [
      { id: 'feed/A', priority: 'main' as const },
      { id: 'feed/B', priority: 'category' as const },
      { id: 'feed/C', priority: 'feed' as const },
      { id: 'feed/D', priority: 'important' as const },
    ];
    expect(viewFeedIds({ feedId: null, filter: 'all', searching: false }, subs)).toEqual(['feed/A', 'feed/D']);
  });

  it('dans une catégorie, garde ses flux « catégorie seulement »', () => {
    const subs = [
      { id: 'feed/A', priority: 'main' as const, categories: [{ id: 'user/-/label/X' }] },
      { id: 'feed/B', priority: 'category' as const, categories: [{ id: 'user/-/label/X' }] },
    ];
    expect(viewFeedIds({ feedId: 'user/-/label/X', filter: 'all', searching: false }, subs)).toEqual(['feed/A', 'feed/B']);
  });
});

describe('arrivalsLeftAfterPage — « Plus anciens d’abord », la dernière page apporte les nouveautés (#44)', () => {
  it('la page qui finit la liste contient tout ce qui était arrivé à la demande : le bandeau s’éteint', () => {
    expect(arrivalsLeftAfterPage({ order: 'oldest', listEnded: true, now: 3, countedBefore: 3 })).toBe(0);
  });

  it('ce qui est arrivé pendant la lecture garde son bandeau', () => {
    expect(arrivalsLeftAfterPage({ order: 'oldest', listEnded: true, now: 4, countedBefore: 3 })).toBe(1);
  });

  it('une page qui ne finit pas la liste ne change rien : les nouveautés sont plus loin', () => {
    expect(arrivalsLeftAfterPage({ order: 'oldest', listEnded: false, now: 3, countedBefore: 3 })).toBe(3);
  });

  it('plus récents d’abord, ou triée par publication : les nouveautés sont en haut, le défilement n’y mène pas', () => {
    expect(arrivalsLeftAfterPage({ order: 'newest', listEnded: true, now: 3, countedBefore: 3 })).toBe(3);
    expect(arrivalsLeftAfterPage({ order: 'published', listEnded: true, now: 3, countedBefore: 3 })).toBe(3);
  });

  it('un bandeau fermé pendant la lecture ne repasse jamais sous zéro', () => {
    expect(arrivalsLeftAfterPage({ order: 'oldest', listEnded: true, now: 0, countedBefore: 3 })).toBe(0);
  });
});
