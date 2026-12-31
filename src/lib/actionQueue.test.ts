import { describe, it, expect } from 'vitest';
import {
  actionKey, mergeAction, isNetworkFailure, shouldRetry, MAX_ATTEMPTS,
  type QueuedAction, hadNoAnswer } from './actionQueue';

const act = (over: Partial<QueuedAction> = {}): QueuedAction => ({
  key: actionKey(over.articleId ?? 'a1', over.type ?? 'read', over.labelId),
  articleId: 'a1', type: 'read', value: true, at: 1, attempts: 0, ...over,
});

describe('actionKey', () => {
  it('separates the action types of one article', () => {
    expect(actionKey('a1', 'read')).not.toBe(actionKey('a1', 'star'));
  });
  it('separates two labels on the same article', () => {
    expect(actionKey('a1', 'label', 'l1')).not.toBe(actionKey('a1', 'label', 'l2'));
  });
});

describe('mergeAction', () => {
  // Lu puis non lu hors ligne : une seule action « non lu », et l'état d'avant
  // le premier geste n'est plus son contraire.
  it('garde l’état d’avant le premier geste', () => {
    let q = mergeAction([], act({ value: true, at: 1 }));
    expect(q[0].before).toBeUndefined();
    q = mergeAction(q, act({ value: false, at: 2 }));
    expect(q[0].before).toBe(false);
    q = mergeAction(q, act({ value: true, at: 3 }));
    expect(q[0].before).toBe(false);
  });

  it('adds an action to an empty queue', () => {
    expect(mergeAction([], act()).length).toBe(1);
  });

  it('collapses repeated toggles of the same article into the final state', () => {
    let q = mergeAction([], act({ value: true, at: 1 }));
    q = mergeAction(q, act({ value: false, at: 2 }));
    q = mergeAction(q, act({ value: true, at: 3 }));
    expect(q).toHaveLength(1);
    expect(q[0].value).toBe(true);
    expect(q[0].at).toBe(3);
  });

  it('resets the attempts when an action is superseded', () => {
    const q = mergeAction([act({ attempts: 2 })], act({ value: false, at: 5 }));
    expect(q[0].attempts).toBe(0);
  });

  it('keeps different action types side by side', () => {
    let q = mergeAction([], act({ type: 'read' }));
    q = mergeAction(q, act({ type: 'star', key: actionKey('a1', 'star') }));
    expect(q).toHaveLength(2);
  });

  it('keeps different articles side by side', () => {
    let q = mergeAction([], act({ articleId: 'a1' }));
    q = mergeAction(q, act({ articleId: 'a2', key: actionKey('a2', 'read') }));
    expect(q).toHaveLength(2);
  });

  it('preserves queue order, replacing in place', () => {
    let q = mergeAction([], act({ articleId: 'a1' }));
    q = mergeAction(q, act({ articleId: 'a2', key: actionKey('a2', 'read') }));
    q = mergeAction(q, act({ articleId: 'a1', value: false, at: 9 }));
    expect(q.map((a) => a.articleId)).toEqual(['a1', 'a2']);
    expect(q[0].value).toBe(false);
  });

  // Un geste ancien qui échoue tard (503 au bout de 10 s) arrivait après un
  // geste plus récent déjà en file (503 en 1 s) et l'écrasait.
  it('never replaces a queued action with one from an older gesture', () => {
    const q = mergeAction([act({ value: false, seq: 2 })], act({ value: true, seq: 1, at: 9 }));
    expect(q).toHaveLength(1);
    expect(q[0].value).toBe(false);
  });

  it('replaces one from a newer gesture, or one read back from storage (no number)', () => {
    expect(mergeAction([act({ value: false, seq: 1 })], act({ value: true, seq: 2 }))[0].value).toBe(true);
    expect(mergeAction([act({ value: false })], act({ value: true, seq: 1 }))[0].value).toBe(true);
  });

  // Poser puis retirer « À lire plus tard » hors ligne : rien n'est parti, rien
  // n'a changé. Gardée, l'action nulle était rejouée au retour et effaçait ce
  // qu'un autre appareil avait posé entre-temps.
  describe('aller-retour jamais parti', () => {
    const later = (over: Partial<QueuedAction> = {}) => act({ type: 'readLater', key: actionKey('a1', 'readLater'), ...over });

    it('deux gestes hors ligne qui reviennent à l’état d’avant : plus rien en file', () => {
      let q = mergeAction([], later({ value: true, unsent: true, seq: 1 }));
      q = mergeAction(q, later({ value: false, unsent: true, seq: 2, at: 2 }));
      expect(q).toEqual([]);
    });

    it('le premier envoi a pu arriver (5xx, délai) : l’action nulle reste', () => {
      let q = mergeAction([], later({ value: true, seq: 1 }));
      q = mergeAction(q, later({ value: false, unsent: true, seq: 2, at: 2 }));
      expect(q).toHaveLength(1);
      expect(q[0]).toMatchObject({ value: false, before: false });
    });

    it('le second envoi a pu arriver : l’action nulle reste', () => {
      let q = mergeAction([], later({ value: true, unsent: true, seq: 1 }));
      q = mergeAction(q, later({ value: false, seq: 2, at: 2 }));
      expect(q).toHaveLength(1);
      expect(q[0].unsent).toBeFalsy();
    });

    it('action relue d’une file d’avant (sans la marque) : reste', () => {
      let q = mergeAction([], later({ value: true }));
      q = mergeAction(q, later({ value: false, unsent: true, seq: 2, at: 2 }));
      expect(q).toHaveLength(1);
    });

    it('trois gestes hors ligne : le troisième entre seul, avec son contraire pour état d’avant', () => {
      let q = mergeAction([], later({ value: true, unsent: true, seq: 1 }));
      q = mergeAction(q, later({ value: false, unsent: true, seq: 2, at: 2 }));
      q = mergeAction(q, later({ value: true, unsent: true, seq: 3, at: 3 }));
      expect(q).toHaveLength(1);
      expect(q[0]).toMatchObject({ value: true, unsent: true });
      expect(q[0].before).toBeUndefined();
    });

    it('lu → non lu → lu hors ligne, l’état d’avant étant « non lu » : une action « lu » reste', () => {
      let q = mergeAction([], act({ value: true, unsent: true, seq: 1 }));
      q = mergeAction(q, act({ value: false, unsent: true, seq: 2, at: 2 }));
      expect(q).toEqual([]);
      q = mergeAction(q, act({ value: true, unsent: true, seq: 3, at: 3 }));
      expect(q.map((a) => a.value)).toEqual([true]);
    });

    it('un autre article et une autre étiquette ne sont pas touchés', () => {
      let q = mergeAction([], later({ value: true, unsent: true, seq: 1 }));
      q = mergeAction(q, act({ articleId: 'a2', key: actionKey('a2', 'readLater'), type: 'readLater', value: true, unsent: true, seq: 2 }));
      q = mergeAction(q, act({ type: 'label', labelId: 'l1', key: actionKey('a1', 'label', 'l1'), value: true, unsent: true, seq: 3 }));
      q = mergeAction(q, later({ value: false, unsent: true, seq: 4, at: 4 }));
      expect(q.map((a) => a.key)).toEqual([actionKey('a2', 'readLater'), actionKey('a1', 'label', 'l1')]);
    });

    it('un geste plus ancien qui échoue tard ne retire pas le plus récent', () => {
      const q = mergeAction([later({ value: true, unsent: true, seq: 2 })], later({ value: false, unsent: true, seq: 1, at: 9 }));
      expect(q).toHaveLength(1);
      expect(q[0].value).toBe(true);
    });
  });

  it('does not mutate the queue it is given', () => {
    const original = [act()];
    const copy = [...original];
    mergeAction(original, act({ articleId: 'a2', key: actionKey('a2', 'read') }));
    expect(original).toEqual(copy);
  });
});

describe('isNetworkFailure', () => {
  it('treats an axios error without a response as a network failure', () => {
    expect(isNetworkFailure({ message: 'Network Error', code: 'ERR_NETWORK' })).toBe(true);
  });
  it('treats a plain TypeError as a network failure', () => {
    expect(isNetworkFailure(new TypeError('Load failed'))).toBe(true);
  });
  it('does NOT queue a server refusal', () => {
    expect(isNetworkFailure({ response: { status: 403 } })).toBe(false);
    expect(isNetworkFailure({ response: { status: 400 } })).toBe(false);
  });
  it('treats a server error as a network-ish failure worth retrying', () => {
    expect(isNetworkFailure({ response: { status: 502 } })).toBe(true);
  });
  it('handles null', () => {
    expect(isNetworkFailure(null)).toBe(true);
  });
});

describe('shouldRetry', () => {
  it('retries below the limit', () => {
    expect(shouldRetry(0)).toBe(true);
    expect(shouldRetry(MAX_ATTEMPTS - 1)).toBe(true);
  });
  it('gives up at the limit', () => {
    expect(shouldRetry(MAX_ATTEMPTS)).toBe(false);
  });
});

// La base de FriRSS en panne (disque plein) : le serveur n'a pas pu vérifier la
// session, l'action n'a pas été essayée. Compté comme un essai, trois ouvertures
// jetaient toute la file.
describe('hadNoAnswer — session que FriRSS n’a pas pu vérifier', () => {
  const answer = (error: string) => ({ response: { status: 503, data: { error }, headers: { 'x-frirss-upstream': '0' } } });
  it('ne compte pas contre l’action, au contraire d’un autre 503 de FriRSS', () => {
    expect(hadNoAnswer(answer('Session check failed'))).toBe(true);
    expect(hadNoAnswer(answer('Service unavailable'))).toBe(false);
  });
});
