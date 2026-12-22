import { describe, it, expect } from 'vitest';
import { normalizeUnreadScope, switchUnreadScope, unreadOnlyFor, type UnreadPrefs } from './unreadScope';
import { homeEntryActive, unreadChoiceKey, type HomeEntry } from './unreadScope';

const prefs = (over: Partial<UnreadPrefs> = {}): UnreadPrefs => ({
  scope: 'feed',
  all: false,
  byFeed: {},
  ...over,
});

describe('unreadOnlyFor', () => {
  it('per feed, global mode never used: identical to the legacy expression', () => {
    const byFeed: Record<string, boolean> = { 'feed/on': true, 'feed/off': false };
    for (const key of ['feed/on', 'feed/off', 'feed/unset', '']) {
      // Legacy expression, as it stood in feedStore/App: `unreadOnlyByFeed[key] ? 'unread' : 'all'`
      expect(unreadOnlyFor(key, prefs({ byFeed }))).toBe(!!byFeed[key]);
    }
  });

  it('per feed: a stored null (bad sync payload) reads like the legacy expression', () => {
    const byFeed = { 'feed/null': null } as unknown as Record<string, boolean>;
    expect(unreadOnlyFor('feed/null', prefs({ byFeed }))).toBe(false);
  });

  it('per feed after global use: a feed without a choice inherits, a feed with one keeps it', () => {
    const p = prefs({ all: true, byFeed: { 'feed/off': false } });
    expect(unreadOnlyFor('feed/unset', p)).toBe(true);
    expect(unreadOnlyFor('feed/off', p)).toBe(false);
  });

  it('all feeds: the per-feed table is ignored', () => {
    expect(unreadOnlyFor('feed/off', prefs({ scope: 'all', all: true, byFeed: { 'feed/off': false } }))).toBe(true);
    expect(unreadOnlyFor('', prefs({ scope: 'all', all: true }))).toBe(true);
    expect(unreadOnlyFor('feed/on', prefs({ scope: 'all', all: false, byFeed: { 'feed/on': true } }))).toBe(false);
  });
});

describe('switchUnreadScope', () => {
  it('to all feeds: takes the choice of the view on screen, keeps the table', () => {
    const byFeed = { 'feed/A': true, 'feed/B': false };
    expect(switchUnreadScope(prefs({ byFeed }), 'all', 'feed/A')).toEqual({ scope: 'all', all: true, byFeed });
    expect(switchUnreadScope(prefs({ byFeed }), 'all', 'feed/B').all).toBe(false);
    expect(switchUnreadScope(prefs({ byFeed }), 'all', 'feed/unset').all).toBe(false);
  });

  it('back to per feed: keeps the last state and clears the table', () => {
    const next = switchUnreadScope(prefs({ scope: 'all', all: true, byFeed: { 'feed/B': false } }), 'feed', 'feed/A');
    expect(next).toEqual({ scope: 'feed', all: true, byFeed: {} });
    // The old per-feed choice of feed/B does not come back.
    expect(unreadOnlyFor('feed/B', next)).toBe(true);
  });

  it('choosing the active scope returns the very same object', () => {
    const p = prefs({ byFeed: { 'feed/A': true } });
    expect(switchUnreadScope(p, 'feed', 'feed/A')).toBe(p);
    const q = prefs({ scope: 'all', all: true });
    expect(switchUnreadScope(q, 'all', 'feed/A')).toBe(q);
  });
});

describe('normalizeUnreadScope', () => {
  it('keeps the two known values and falls back to per feed', () => {
    expect(normalizeUnreadScope('all')).toBe('all');
    expect(normalizeUnreadScope('feed')).toBe('feed');
    expect(normalizeUnreadScope('everything')).toBe('feed');
    expect(normalizeUnreadScope(undefined)).toBe('feed');
    expect(normalizeUnreadScope(null)).toBe('feed');
  });
});

describe('homeEntryActive', () => {
  const view = (over: Partial<{ hasFeed: boolean; filter: string; scope: 'feed' | 'all'; homeEntry: HomeEntry }> = {}) => ({
    hasFeed: false, filter: 'all', scope: 'feed' as const, homeEntry: 'all' as HomeEntry, ...over,
  });

  it('per feed: exactly the legacy rule — the highlighted entry follows the filter', () => {
    for (const homeEntry of ['all', 'unread'] as HomeEntry[]) {
      expect(homeEntryActive('all', view({ filter: 'all', homeEntry }))).toBe(true);
      expect(homeEntryActive('unread', view({ filter: 'all', homeEntry }))).toBe(false);
      expect(homeEntryActive('all', view({ filter: 'unread', homeEntry }))).toBe(false);
      expect(homeEntryActive('unread', view({ filter: 'unread', homeEntry }))).toBe(true);
    }
  });

  it('all feeds: « Tous les flux » stays highlighted while the global filter shows unread only', () => {
    const v = view({ scope: 'all', filter: 'unread', homeEntry: 'all' });
    expect(homeEntryActive('all', v)).toBe(true);
    expect(homeEntryActive('unread', v)).toBe(false);
  });

  it('all feeds: « Non lus » is highlighted when it was the entry chosen', () => {
    const v = view({ scope: 'all', filter: 'unread', homeEntry: 'unread' });
    expect(homeEntryActive('unread', v)).toBe(true);
    expect(homeEntryActive('all', v)).toBe(false);
  });

  it('no home entry is highlighted on a feed, or on favourites and read later', () => {
    for (const scope of ['feed', 'all'] as const) {
      expect(homeEntryActive('all', view({ scope, hasFeed: true, filter: 'unread' }))).toBe(false);
      expect(homeEntryActive('unread', view({ scope, hasFeed: true, filter: 'unread', homeEntry: 'unread' }))).toBe(false);
      expect(homeEntryActive('all', view({ scope, filter: 'starred' }))).toBe(false);
      expect(homeEntryActive('unread', view({ scope, filter: 'readlater', homeEntry: 'unread' }))).toBe(false);
    }
  });
});

// Les identifiants de flux recommencent à 1 sur chaque serveur FreshRSS :
// `feed/1` du serveur 1 n'est pas `feed/1` du serveur 2.
describe('unreadOnlyFor — par serveur', () => {
  it('a choice made on server 1 does not open the same feed id filtered on server 2', () => {
    const p = prefs({ byFeed: { [unreadChoiceKey('feed/1', '1')]: true } });
    expect(unreadOnlyFor('feed/1', p, '1')).toBe(true);
    expect(unreadOnlyFor('feed/1', p, '2')).toBe(false);
    // Une catégorie ou une étiquette de même nom, pareil.
    const q = prefs({ byFeed: { [unreadChoiceKey('user/-/label/Tech', 1)]: true } });
    expect(unreadOnlyFor('user/-/label/Tech', q, 1)).toBe(true);
    expect(unreadOnlyFor('user/-/label/Tech', q, 2)).toBe(false);
  });

  it('a numeric and a string server id name the same server', () => {
    const p = prefs({ byFeed: { [unreadChoiceKey('feed/1', 3)]: true } });
    expect(unreadOnlyFor('feed/1', p, '3')).toBe(true);
  });

  it('an existing choice stored without a server is still read on every server until the view is touched', () => {
    const p = prefs({ byFeed: { 'feed/1': true, 'feed/2': false } });
    for (const server of ['1', '2', 7]) {
      expect(unreadOnlyFor('feed/1', p, server)).toBe(true);
      expect(unreadOnlyFor('feed/2', p, server)).toBe(false);
    }
    // Touché sur le serveur 1 : son choix passe devant, l'autre serveur garde l'ancien.
    const touched = prefs({ byFeed: { 'feed/1': true, [unreadChoiceKey('feed/1', '1')]: false } });
    expect(unreadOnlyFor('feed/1', touched, '1')).toBe(false);
    expect(unreadOnlyFor('feed/1', touched, '2')).toBe(true);
  });

  it('the home view keeps one choice shared by every server', () => {
    expect(unreadChoiceKey('', '1')).toBe('');
    expect(unreadChoiceKey('', 2)).toBe('');
    const p = prefs({ byFeed: { '': true } });
    expect(unreadOnlyFor('', p, '1')).toBe(true);
    expect(unreadOnlyFor('', p, '2')).toBe(true);
  });

  it('without an active server, the key is the bare view id, as before', () => {
    for (const none of [null, undefined, '']) expect(unreadChoiceKey('feed/1', none)).toBe('feed/1');
    expect(unreadOnlyFor('feed/1', prefs({ byFeed: { 'feed/1': true } }), null)).toBe(true);
    expect(unreadOnlyFor('feed/1', prefs({ byFeed: { 'feed/1': true } }))).toBe(true);
  });

  it('a stored null under the server key falls back like an absent one', () => {
    const byFeed = { [unreadChoiceKey('feed/1', '1')]: null, 'feed/1': true } as unknown as Record<string, boolean>;
    expect(unreadOnlyFor('feed/1', prefs({ byFeed }), '1')).toBe(true);
    const bare = { [unreadChoiceKey('feed/1', '1')]: null } as unknown as Record<string, boolean>;
    expect(unreadOnlyFor('feed/1', prefs({ byFeed: bare, all: true }), '1')).toBe(true);
  });

  it('all feeds scope: one state for every server, the per-server table is ignored', () => {
    const byFeed = { [unreadChoiceKey('feed/1', '1')]: false, 'feed/2': true };
    for (const server of ['1', '2', null]) {
      expect(unreadOnlyFor('feed/1', prefs({ scope: 'all', all: true, byFeed }), server)).toBe(true);
      expect(unreadOnlyFor('feed/2', prefs({ scope: 'all', all: false, byFeed }), server)).toBe(false);
    }
  });

  it('switching to all feeds takes the choice of the view on screen on the active server', () => {
    const byFeed = { [unreadChoiceKey('feed/1', '1')]: true };
    expect(switchUnreadScope(prefs({ byFeed }), 'all', 'feed/1', '1').all).toBe(true);
    expect(switchUnreadScope(prefs({ byFeed }), 'all', 'feed/1', '2').all).toBe(false);
  });

  it('back to per feed clears the choices of every server and the old bare ones', () => {
    const byFeed = { [unreadChoiceKey('feed/1', '1')]: false, 'feed/2': false };
    const next = switchUnreadScope(prefs({ scope: 'all', all: true, byFeed }), 'feed', 'feed/1', '1');
    expect(next.byFeed).toEqual({});
    expect(unreadOnlyFor('feed/1', next, '1')).toBe(true);
  });
});
