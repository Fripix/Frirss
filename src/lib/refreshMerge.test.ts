import { describe, it, expect } from 'vitest';
import { mergeRefreshedPage, appendPage, keepOpenRow, nothingBeyondTail, duplicatePageLimit, dropGoneRows } from './refreshMerge';

/** Identifiant greader : l'id d'entrée FreshRSS en hexadécimal sur seize caractères. */
const gid = (n: number) => `tag:google.com,2005:reader/item/${n.toString(16).padStart(16, '0')}`;
const rows = (ids: number[]) => ids.map((n) => ({ id: gid(n) }));
const ids = (list: { id: string }[]) => list.map((a) => a.id);
/** `from` vers `to` inclus, par pas de `step` (négatif pour descendre). */
const span = (from: number, to: number, step = from <= to ? 1 : -1) => {
  const out: number[] = [];
  for (let n = from; step > 0 ? n <= to : n >= to; n += step) out.push(n);
  return out;
};

describe('mergeRefreshedPage — la page reçue dépasse la fin de la liste chargée (L-01)', () => {
  // 100 non-lus chargés (deux pages), les rangs 30 à 100 lus ailleurs : la
  // première page du serveur s'étend AU-DELÀ du dernier article chargé.
  const shown = rows(span(1000, 901));
  const page = rows([...span(1000, 972), ...span(900, 880)]);

  it('plus récents d’abord : la queue périmée ne revient pas sous la page, la suite est celle de la page', () => {
    const merged = mergeRefreshedPage(shown, 'after-901', page, 'after-880', 'newest');
    expect(ids(merged.articles)).toEqual(ids(page));
    expect(merged.continuation).toBe('after-880');
  });

  it('plus anciens d’abord : même règle dans l’autre sens', () => {
    const shownOld = rows(span(1, 100));
    const pageOld = rows([...span(1, 29), ...span(101, 121)]);
    const merged = mergeRefreshedPage(shownOld, 'after-100', pageOld, 'after-121', 'oldest');
    expect(ids(merged.articles)).toEqual(ids(pageOld));
    expect(merged.continuation).toBe('after-121');
  });

  it('sans identifiant lisible, la page remplace tout plutôt que de risquer un doublon', () => {
    const plain = (list: number[]) => list.map((n) => ({ id: `x${n}` }));
    const merged = mergeRefreshedPage(plain(span(1, 100)), 'after-100', plain([...span(1, 29), ...span(101, 121)]), 'after-121', 'newest');
    expect(ids(merged.articles)).toEqual(ids(plain([...span(1, 29), ...span(101, 121)])));
    expect(merged.continuation).toBe('after-121');
  });
});

describe('mergeRefreshedPage — un article entré dans la vue termine la page', () => {
  // Liste chargée : 200, 198 … 2 (100 articles). Un article ancien (101) est
  // revenu dans la vue entre 102 et 100, et 102 l'a quittée. La page s'arrête
  // sur 101, qui n'est pas dans la liste : seule la position ne dit plus où
  // reprendre, l'ordre FreshRSS (id d'entrée) le dit.
  const shown = rows(span(200, 2, -2));
  const page = rows([...span(200, 104, -2), 101]);

  it('plus récents d’abord : la queue au-delà de la page reste, celle d’avant part', () => {
    const merged = mergeRefreshedPage(shown, 'after-2', page, 'after-101', 'newest');
    expect(ids(merged.articles)).toEqual(ids(rows([...span(200, 104, -2), 101, ...span(100, 2, -2)])));
    expect(merged.continuation).toBe('after-2');
  });

  it('plus anciens d’abord : même règle dans l’autre sens', () => {
    const shownOld = rows(span(2, 200, 2));
    const pageOld = rows([...span(2, 98, 2), 101]);
    const merged = mergeRefreshedPage(shownOld, 'after-200', pageOld, 'after-101', 'oldest');
    expect(ids(merged.articles)).toEqual(ids(rows([...span(2, 98, 2), 101, ...span(102, 200, 2)])));
    expect(merged.continuation).toBe('after-200');
  });
});

describe('mergeRefreshedPage — une liste finie relue alors que la vue a grandi (D-01)', () => {
  // 70 articles chargés, liste finie (aucune suite). Le serveur en a reçu
  // cinq de plus : sa première page porte désormais une suite.
  const shown = rows(span(1000, 1069));
  const page = rows(span(1000, 1049));

  it('plus anciens d’abord : la position reste et la suite de la page rend les nouveaux atteignables', () => {
    const merged = mergeRefreshedPage(shown, null, page, 'after-1049', 'oldest');
    expect(ids(merged.articles)).toEqual(ids(shown));
    expect(merged.continuation, 'les nouveaux viennent après la queue : la liste ne se dit plus finie').toBe('after-1049');
  });

  it('plus récents d’abord : les nouveaux sont dans la page, la liste reste finie', () => {
    const shownNew = rows(span(1069, 1000));
    const pageNew = rows([...span(1074, 1070), ...span(1069, 1025)]);
    const merged = mergeRefreshedPage(shownNew, null, pageNew, 'after-1025', 'newest');
    expect(ids(merged.articles)).toEqual(ids(rows(span(1074, 1000))));
    expect(merged.continuation).toBeNull();
  });
});

describe('traversée d’une queue déjà chargée (RO-03)', () => {
  it('rien au-delà quand l’article le plus récent de la vue est déjà dans la liste, ou la vue vide', () => {
    expect(nothingBeyondTail(rows(span(1000, 1069)), '1069')).toBe(true);
    expect(nothingBeyondTail(rows(span(1000, 1069)), '1050')).toBe(true);
    expect(nothingBeyondTail(rows(span(1000, 1069)), null)).toBe(true);
  });

  it('quelque chose au-delà quand la vue a plus récent, ou dans le doute', () => {
    expect(nothingBeyondTail(rows(span(1000, 1069)), '1070')).toBe(false);
    expect(nothingBeyondTail(rows(span(1000, 1069)), 'illisible')).toBe(false);
    expect(nothingBeyondTail([...rows([1000]), { id: 'sans-forme' }], '900')).toBe(false);
    expect(nothingBeyondTail([], '900')).toBe(false);
  });

  it('jamais plus de pages de doublons que la liste n’en contient', () => {
    expect(duplicatePageLimit(2, 50)).toBe(2);
    expect(duplicatePageLimit(50, 50)).toBe(2);
    expect(duplicatePageLimit(1200, 50)).toBe(25);
  });
});

describe('appendPage', () => {
  it('n’ajoute pas un article déjà dans la liste', () => {
    const list = rows(span(100, 51));
    const next = rows(span(60, 11));
    const out = appendPage(list, next);
    expect(ids(out)).toEqual(ids(rows(span(100, 11))));
  });
});

describe('keepOpenRow — l’article ouvert reste à sa place parmi ses voisins (L-02)', () => {
  const v = (n: number) => ({ id: `v${n}` });
  const vs = (list: number[]) => list.map(v);

  it('les lignes lues au-dessus ont disparu : il se place avant le non-lu qui le suivait', () => {
    // V001→V040 lus ici à la flèche, V040 ouvert ; la relecture ne rend que V041 et suivants.
    const out = keepOpenRow(vs(span(1, 100)), vs(span(41, 100)), v(40));
    expect(ids(out).slice(0, 3)).toEqual(['v40', 'v41', 'v42']);
  });

  it('son voisin du dessous est parti aussi : il se place avant le suivant encore là', () => {
    const out = keepOpenRow(vs(span(1, 10)), vs([1, 2, 3, 6, 7]), v(4));
    expect(ids(out)).toEqual(['v1', 'v2', 'v3', 'v4', 'v6', 'v7']);
  });

  it('plus rien en dessous : il se place après le voisin du dessus', () => {
    const out = keepOpenRow(vs(span(1, 10)), vs([1, 2, 3]), v(10));
    expect(ids(out)).toEqual(['v1', 'v2', 'v3', 'v10']);
  });

  it('aucun voisin retrouvé : en tête', () => {
    expect(ids(keepOpenRow(vs([1, 2, 3]), vs([7, 8]), v(2)))).toEqual(['v2', 'v7', 'v8']);
    expect(ids(keepOpenRow([], vs([7, 8]), v(2)))).toEqual(['v2', 'v7', 'v8']);
  });
});

describe('dropGoneRows — une liste triée par publication relue sans bouger', () => {
  it('dropGoneRows : ne retire que ce que la page couvre', () => {
    // Liste affichée triée par publication : les arrivées ne suivent pas l'ordre.
    // La page relue couvre les arrivées 950 à 1000 ; 940 est en réserve, ce qui
    // étend la couverture jusqu'à 940.
    const shown = rows([980, 1000, 960, 945, 990, 970, 930, 900]);
    const page = rows([1000, 990, 980, 950]);
    const held = ['940'];
    const kept = dropGoneRows(shown, page, held);
    // 960, 945 et 970 sont arrivés dans la couverture et manquent : lus ailleurs.
    // 930 et 900 sont arrivés avant : la page n'en dit rien, ils restent.
    expect(ids(kept)).toEqual(ids(rows([980, 1000, 990, 930, 900])));
  });

  it('une ligne en réserve compte comme présente, et l’ordre affiché ne bouge pas', () => {
    const shown = rows([1000, 940, 990]);
    const kept = dropGoneRows(shown, rows([990, 1000, 950]), ['940']);
    expect(ids(kept)).toEqual(ids(shown));
  });

  it('les états à jour de la page remplacent les lignes affichées, à leur place', () => {
    const shown = [{ id: gid(1000), read: false }, { id: gid(990), read: false }];
    const kept = dropGoneRows(shown, [{ id: gid(990), read: true }, { id: gid(1000), read: false }], []);
    expect(kept).toEqual([{ id: gid(1000), read: false }, { id: gid(990), read: true }]);
  });

  it('sans borne lisible, rien ne part', () => {
    const shown = rows([1000, 990]);
    expect(ids(dropGoneRows(shown, [], []))).toEqual(ids(shown));
    expect(ids(dropGoneRows(shown, [{ id: 'illisible' }], []))).toEqual(ids(shown));
  });

  it('une ligne affichée à l’identifiant illisible reste', () => {
    const shown = [{ id: 'illisible' }, ...rows([1000])];
    expect(ids(dropGoneRows(shown, rows([990]), []))).toEqual(['illisible']);
  });

  // Une page relue sans suite couvre tout le flux : ce qu'elle ne porte pas
  // n'est plus dans la vue, quelle que soit son arrivée (lu ailleurs sous
  // « Non lus », alors que le compteur dit déjà 0).
  it('page vide sans suite : tout part', () => {
    expect(dropGoneRows(rows([1000, 990, 900]), [], [], true)).toEqual([]);
  });

  it('page partielle sans suite : les absents partent, même arrivés avant la page', () => {
    const shown = [{ id: gid(980), read: false }, { id: gid(1000), read: false }, { id: gid(900), read: false }, { id: gid(850), read: false }];
    const page = [{ id: gid(1000), read: true }, { id: gid(980), read: false }, { id: gid(950), read: false }];
    expect(dropGoneRows(shown, page, [], true)).toEqual([{ id: gid(980), read: false }, { id: gid(1000), read: true }]);
  });
});
