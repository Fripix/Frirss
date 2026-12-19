import { describe, it, expect } from 'vitest';
import { revealScrollTop, listAnchor, anchoredScrollTop, listViewKey, firstVisibleIndex } from './listScroll';

describe('revealScrollTop — la ligne choisie au clavier devient visible (L-15)', () => {
  const view = { scrollTop: 1000, viewTop: 0, viewBottom: 800 };

  it('déjà entièrement visible : on ne bouge pas', () => {
    expect(revealScrollTop({ ...view, rowTop: 100, rowBottom: 200 })).toBeNull();
  });

  it('sous le bas de la fenêtre : défile juste assez pour l’amener en bas', () => {
    expect(revealScrollTop({ ...view, rowTop: 750, rowBottom: 850 })).toBe(1050);
  });

  it('au-dessus du haut : défile juste assez pour l’amener en haut', () => {
    expect(revealScrollTop({ ...view, rowTop: -60, rowBottom: 40 })).toBe(940);
  });

  it('le haut tient compte de ce qui y colle (bande de date)', () => {
    expect(revealScrollTop({ ...view, topInset: 30, rowTop: 10, rowBottom: 110 })).toBe(980);
  });

  it('plus haute que la fenêtre : son début reste visible', () => {
    expect(revealScrollTop({ ...view, rowTop: 500, rowBottom: 1700 })).toBe(1500);
  });

  it('loin sous la fenêtre (au-delà de ce qui était à l’écran) : elle arrive en bas', () => {
    expect(revealScrollTop({ ...view, rowTop: 11000, rowBottom: 11100 })).toBe(11300);
  });
});

describe('listAnchor / anchoredScrollTop — la liste garde l’article, pas le décalage en pixels', () => {
  const rows = [
    { id: 'a', top: -250, bottom: -150 },
    { id: 'b', top: -150, bottom: -50 },
    { id: 'c', top: -50, bottom: 50 },
    { id: 'd', top: 50, bottom: 150 },
  ];

  it('l’ancre est le premier article encore visible en haut, avec son décalage', () => {
    expect(listAnchor(rows, 0)).toEqual({ id: 'c', offset: -50 });
  });

  it('aucun article visible : pas d’ancre', () => {
    expect(listAnchor([], 0)).toBeNull();
    expect(listAnchor(rows.slice(0, 2), 0)).toBeNull();
  });

  it('après le changement de disposition, l’article revient au même endroit', () => {
    // L'article « c » est désormais 3 250 px plus bas que le haut de la fenêtre.
    expect(anchoredScrollTop({ scrollTop: 4750, viewTop: 0, rowTop: 3200, offset: -50 })).toBe(8000);
    expect(anchoredScrollTop({ scrollTop: 4750, viewTop: 0, rowTop: -3200, offset: -50 })).toBe(1600);
  });
});

describe('listViewKey — la position de défilement appartient à la liste affichée (C6)', () => {
  const base = { serverId: 1, feedId: 'feed/1', filter: 'unread', searchQuery: '', randomDraw: null, order: 'newest' } as const;

  it('un autre serveur est une autre liste, même « Tous les flux » (campagne 1.11.5-r2, anomalie 9)', () => {
    const all = { ...base, feedId: 'user/-/state/com.google/reading-list' };
    expect(listViewKey({ ...all, serverId: 2 })).not.toBe(listViewKey(all));
    // `feed/12` nomme un autre flux sur l'autre serveur.
    expect(listViewKey({ ...base, serverId: 2 })).not.toBe(listViewKey(base));
    // Aucun serveur choisi (démarrage) : une clé à part, pas celle d'un serveur.
    expect(listViewKey({ ...base, serverId: null })).not.toBe(listViewKey(base));
  });

  it('l’autre sens de lecture est une autre liste : une autre position', () => {
    expect(listViewKey({ ...base, order: 'oldest' })).not.toBe(listViewKey(base));
  });

  it('le tri par publication est une autre liste que la réception', () => {
    expect(listViewKey({ ...base, order: 'published' })).not.toBe(listViewKey(base));
    expect(listViewKey({ ...base, order: 'published' })).not.toBe(listViewKey({ ...base, order: 'oldest' }));
  });

  it('flux, filtre, recherche et tirage restent chacun une autre vue', () => {
    const keys = new Set([
      listViewKey(base),
      listViewKey({ ...base, feedId: 'feed/2' }),
      listViewKey({ ...base, feedId: '' }),
      listViewKey({ ...base, filter: 'all' }),
      listViewKey({ ...base, searchQuery: 'rust' }),
      listViewKey({ ...base, randomDraw: 1 }),
      listViewKey({ ...base, randomDraw: 2 }),
    ]);
    expect(keys.size).toBe(7);
  });

  it('la même liste revient sous la même clé', () => {
    expect(listViewKey({ ...base })).toBe(listViewKey(base));
  });
});

describe('firstVisibleIndex — l’article du haut, relevé à chaque défilement (campagne 1.11.5-r2, anomalie 8)', () => {
  const bottoms = [-150, -50, 50, 150, 250];
  const at = (list: number[]) => (i: number) => list[i];

  it('le premier dont le bas dépasse le haut de la liste, comme `listAnchor`', () => {
    expect(firstVisibleIndex(bottoms.length, at(bottoms), 0)).toBe(2);
    expect(firstVisibleIndex(bottoms.length, at(bottoms), -1000)).toBe(0);
  });

  it('un bas pile sur le haut de la liste : déjà passé', () => {
    expect(firstVisibleIndex(bottoms.length, at(bottoms), 50)).toBe(3);
  });

  it('rien de visible, ou liste vide : -1', () => {
    expect(firstVisibleIndex(bottoms.length, at(bottoms), 250)).toBe(-1);
    expect(firstVisibleIndex(0, at([]), 0)).toBe(-1);
  });

  it('grille : les cartes d’une même rangée ont le même bas', () => {
    const grid = [-100, -100, -100, 80, 80, 80, 260, 260, 260];
    expect(firstVisibleIndex(grid.length, at(grid), 0)).toBe(3);
  });

  it('lit peu de lignes : une recherche par moitiés, pas toute la liste', () => {
    const many = Array.from({ length: 1000 }, (_, i) => i * 100 - 50_000);
    let reads = 0;
    expect(firstVisibleIndex(many.length, (i) => { reads++; return many[i]; }, 0)).toBe(501);
    expect(reads).toBeLessThan(15);
  });
});
