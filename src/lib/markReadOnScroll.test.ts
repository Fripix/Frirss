import { describe, it, expect } from 'vitest';
import { scrolledPastTop, shouldMark, MARK_READ_DELAY_MS, leftThroughTop, markReadScope, seenAt, scrolledPast, seenAfterMove } from './markReadOnScroll';
import type { Article } from '../types';

const article = (over: Partial<Article> = {}): Article => ({
  id: 'a1',
  title: 't',
  summary: '',
  content: '',
  url: '',
  source: 's',
  sourceId: 'feed/1',
  published: 0,
  read: false,
  starred: false,
  ...over,
} as Article);

describe('scrolledPastTop', () => {
  it('is true when the row sits entirely above the viewport top', () => {
    expect(scrolledPastTop({ bottom: 40 }, { top: 100 })).toBe(true);
  });

  it('is false when the row is only partly above', () => {
    expect(scrolledPastTop({ bottom: 140 }, { top: 100 })).toBe(false);
  });

  it('is false when the row left downwards', () => {
    // Scrolling up pushes rows off the BOTTOM. Those must not be marked read:
    // they have not been passed, they are about to be reached.
    expect(scrolledPastTop({ bottom: 900 }, { top: 100 })).toBe(false);
  });

  it('is false without a root rectangle rather than guessing', () => {
    expect(scrolledPastTop({ bottom: 40 }, null)).toBe(false);
  });
});

describe('shouldMark', () => {
  const seen = new Set(['a1']);

  it('marks an unread row that was seen and has scrolled past', () => {
    expect(shouldMark(article(), true, seen)).toBe(true);
  });

  it('never marks a row that was never visible', () => {
    // The observer reports the state of every row on its first callback, so a
    // list restored mid-scroll would otherwise mark everything above as read.
    expect(shouldMark(article(), true, new Set())).toBe(false);
  });

  it('never marks a row that has not scrolled past', () => {
    expect(shouldMark(article(), false, seen)).toBe(false);
  });

  it('never touches an article that is already read', () => {
    // The write goes through toggleRead, which would flip a read article back
    // to unread — the opposite of what the setting promises.
    expect(shouldMark(article({ read: true }), true, seen)).toBe(false);
  });
});

describe('MARK_READ_DELAY_MS', () => {
  it('leaves time to scroll back', () => {
    expect(MARK_READ_DELAY_MS).toBeGreaterThanOrEqual(600);
  });
});

describe('leftThroughTop — seule une ligne encore dans la liste peut être dépassée', () => {
  const root = { top: 100, bottom: 900 };
  const above = { top: -60, bottom: 40 };

  it('une ligne à l’écran sortie par le haut : oui', () => {
    expect(leftThroughTop({ rect: above, rootRect: root, attached: true })).toBe(true);
  });

  it('une ligne démontée (passage en grille) : son rectangle nul ne veut pas dire « dépassée »', () => {
    // Le navigateur rapporte une ligne retirée du DOM avec un rectangle nul :
    // 0 ≤ 100, elle passait pour sortie par le haut.
    expect(leftThroughTop({ rect: { top: 0, bottom: 0 }, rootRect: root, attached: false })).toBe(false);
  });

  it('une ligne retirée, même rapportée avec son dernier rectangle : non', () => {
    expect(leftThroughTop({ rect: above, rootRect: root, attached: false })).toBe(false);
  });

  it('une liste cachée (display: none, derrière le volet de lecture) : rien n’est dépassé', () => {
    expect(leftThroughTop({ rect: { top: 0, bottom: 0 }, rootRect: { top: 0, bottom: 0 }, attached: true })).toBe(false);
    expect(leftThroughTop({ rect: { top: 0, bottom: 0 }, rootRect: root, attached: true })).toBe(false);
  });

  it('sortie par le bas (on remonte) ou à moitié visible : non', () => {
    expect(leftThroughTop({ rect: { top: 950, bottom: 1050 }, rootRect: root, attached: true })).toBe(false);
    expect(leftThroughTop({ rect: { top: 60, bottom: 160 }, rootRect: root, attached: true })).toBe(false);
  });

  it('sans rectangle de la liste : non, plutôt que deviner', () => {
    expect(leftThroughTop({ rect: above, rootRect: null, attached: true })).toBe(false);
  });
});

describe('markReadScope — ce qui remet à zéro les lignes « vues »', () => {
  const base = { view: 'feed/1:unread::newest', layout: '3', density: 'preview', dateBands: false };

  it('une autre vue, un autre ordre ou un autre tri (portés par la clé de vue)', () => {
    expect(markReadScope({ ...base, view: 'feed/2:unread::newest' })).not.toBe(markReadScope(base));
    expect(markReadScope({ ...base, view: 'feed/1:unread::oldest' })).not.toBe(markReadScope(base));
  });

  it('une autre disposition : les lignes changent de place sans qu’on ait défilé', () => {
    expect(markReadScope({ ...base, layout: 'grid' })).not.toBe(markReadScope(base));
    expect(markReadScope({ ...base, layout: '2' })).not.toBe(markReadScope(base));
  });

  it('une autre densité ou les séparateurs de date basculés : idem', () => {
    expect(markReadScope({ ...base, density: 'compact' })).not.toBe(markReadScope(base));
    expect(markReadScope({ ...base, dateBands: true })).not.toBe(markReadScope(base));
  });

  it('rien de tout cela : même portée, les lignes vues le restent', () => {
    expect(markReadScope({ ...base })).toBe(markReadScope(base));
  });
});

describe('seenAt / scrolledPast — seul le défilement fait dépasser une ligne', () => {
  // Vue à 400 px du haut de la liste (bas de la ligne), liste défilée de 1 000 px.
  const seen = seenAt({ bottom: 500 }, { top: 100 }, 1000);

  it('retient le défilement et la distance du bas de la ligne au haut de la liste', () => {
    expect(seen).toEqual({ scrollTop: 1000, bottom: 400 });
  });

  it('défilée d’au moins cette distance : la ligne a été dépassée', () => {
    expect(scrolledPast(seen, 1400)).toBe(true);
    expect(scrolledPast(seen, 2600)).toBe(true); // défilement rapide, rapport tardif
  });

  it('aucun défilement (liste remplacée, réordonnée, élargie) : non', () => {
    expect(scrolledPast(seen, 1000)).toBe(false);
  });

  it('un rien de défilement ne suffit pas à expliquer un grand saut', () => {
    expect(scrolledPast(seen, 1010)).toBe(false);
  });

  it('la liste remontée (ancrage du défilement, contenu retiré au-dessus) : non', () => {
    expect(scrolledPast(seen, 400)).toBe(false);
  });

  it('une ligne jamais vue : non', () => {
    expect(scrolledPast(undefined, 5000)).toBe(false);
  });

  it('une ligne vue tout en haut, à peine visible : il faut quand même avoir défilé', () => {
    const edge = seenAt({ bottom: 101 }, { top: 100 }, 300);
    expect(scrolledPast(edge, 300)).toBe(false);
    expect(scrolledPast(edge, 301)).toBe(true);
  });
});

describe('seenAfterMove — les lignes ont bougé sans défilement (campagne 1.11.5-r2, anomalie 1)', () => {
  const root = { top: 100, bottom: 900 };
  // Vue à 700 px du haut de la liste, liste défilée de 1 000 px.
  const prev = { scrollTop: 1000, bottom: 700 };

  it('encore à l’écran : vue à sa nouvelle place, avec le défilement de maintenant', () => {
    for (const rowsMoved of [false, true]) {
      expect(seenAfterMove({ prev, rect: { top: 250, bottom: 350 }, rootRect: root, scrollTop: 1500, rowsMoved })).toEqual({ scrollTop: 1500, bottom: 250 });
    }
  });

  it('sortie en défilant, rapport en route : gardée telle quelle', () => {
    for (const rowsMoved of [false, true]) {
      expect(seenAfterMove({ prev, rect: { top: -50, bottom: 50 }, rootRect: root, scrollTop: 1750, rowsMoved })).toEqual(prev);
    }
  });

  it('poussée au-dessus par une ligne qui raccourcit, alors qu’on l’avait presque dépassée : dépassée', () => {
    // À 1 690 px, il en restait 10 px à l'écran ; une ligne lue au-dessus perd 20 px.
    const next = seenAfterMove({ prev, rect: { top: -10, bottom: 90 }, rootRect: root, scrollTop: 1690, rowsMoved: true });
    expect(scrolledPast(next, 1690)).toBe(true);
    expect(scrolledPast(next, 1800)).toBe(true);
  });

  it('…mais pas si les lignes ont bougé parce que la liste a changé (lignes retirées, liste élargie)', () => {
    expect(seenAfterMove({ prev, rect: { top: -10, bottom: 90 }, rootRect: root, scrollTop: 1690, rowsMoved: false })).toBeUndefined();
  });

  it('poussée au-dessus alors qu’elle était encore à moitié visible ou plus : oubliée', () => {
    // Liste immobile à 1 000 px, la ligne entière à l'écran ; une vignette échoue au-dessus.
    const full = { scrollTop: 400, bottom: 700 };
    expect(seenAfterMove({ prev: full, rect: { top: -80, bottom: 20 }, rootRect: root, scrollTop: 1000, rowsMoved: true })).toBeUndefined();
    // Encore 60 px sur 100 à l'écran.
    expect(seenAfterMove({ prev, rect: { top: -40, bottom: 60 }, rootRect: root, scrollTop: 1640, rowsMoved: true })).toBeUndefined();
  });

  it('poussée au-dessus sans aucun défilement depuis qu’elle a été vue : oubliée', () => {
    const halfOut = { scrollTop: 1000, bottom: 10 };
    expect(seenAfterMove({ prev: halfOut, rect: { top: -10, bottom: 90 }, rootRect: root, scrollTop: 1000, rowsMoved: true })).toBeUndefined();
  });

  it('jamais vue, sortie par le bas, liste cachée : rien à retenir', () => {
    expect(seenAfterMove({ prev: undefined, rect: { top: -10, bottom: 90 }, rootRect: root, scrollTop: 1690, rowsMoved: true })).toBeUndefined();
    expect(seenAfterMove({ prev, rect: { top: 950, bottom: 1050 }, rootRect: root, scrollTop: 1000, rowsMoved: true })).toBeUndefined();
    expect(seenAfterMove({ prev, rect: { top: 0, bottom: 0 }, rootRect: { top: 0, bottom: 0 }, scrollTop: 1000, rowsMoved: true })).toBeUndefined();
  });
});

describe('seenAfterMove — une ligne posée pile sur un bord (cycle 4 de 1.11.5-r2, N2)', () => {
  const root = { top: 100, bottom: 900 };
  const prev = { scrollTop: 1000, bottom: 799.5 }; // entrée d'un demi-pixel par le bas

  it('pile sur le bord du bas (l’observateur la tient pour visible) : vue à sa nouvelle place', () => {
    for (const rowsMoved of [false, true]) {
      expect(seenAfterMove({ prev, rect: { top: 900, bottom: 1043.5 }, rootRect: root, scrollTop: 983, rowsMoved })).toEqual({ scrollTop: 983, bottom: 943.5 });
    }
  });

  it('…et il faudra la défiler entière, plus toute la liste, pour la dépasser', () => {
    const next = seenAfterMove({ prev, rect: { top: 900, bottom: 1043.5 }, rootRect: root, scrollTop: 983, rowsMoved: true });
    expect(scrolledPast(next, 983 + 900)).toBe(false);
    expect(scrolledPast(next, 983 + 943.5)).toBe(true);
  });

  it('un demi-pixel sous le bord du bas : oubliée, comme avant (l’observateur la rapportera sortie)', () => {
    expect(seenAfterMove({ prev, rect: { top: 900.5, bottom: 1044 }, rootRect: root, scrollTop: 983, rowsMoved: true })).toBeUndefined();
  });

  it('pile sur le bord du haut : pas « à l’écran » — sortie par le haut, le défilement doit l’expliquer', () => {
    const top = { scrollTop: 1000, bottom: 100 };
    expect(seenAfterMove({ prev: top, rect: { top: 0, bottom: 100 }, rootRect: root, scrollTop: 1000, rowsMoved: true })).toBeUndefined();
    expect(seenAfterMove({ prev: top, rect: { top: 0, bottom: 100 }, rootRect: root, scrollTop: 1100, rowsMoved: true })).toEqual(top);
  });

  it('sans hauteur sur le bord du bas (ligne démontée, liste cachée) : rien à retenir', () => {
    expect(seenAfterMove({ prev, rect: { top: 900, bottom: 900 }, rootRect: root, scrollTop: 983, rowsMoved: true })).toBeUndefined();
    expect(seenAfterMove({ prev, rect: { top: 0, bottom: 0 }, rootRect: { top: 0, bottom: 0 }, scrollTop: 983, rowsMoved: true })).toBeUndefined();
  });
});
