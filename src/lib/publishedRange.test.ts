import { describe, it, expect } from 'vitest';
import { publishedRange } from './publishedRange';
import { encodePublishedCursor } from './publishedOrder';

// Une arrivée en secondes, sous ses deux formes : l'`Article.id` greader
// (hexadécimal sur seize caractères) et le décimal que porte la réserve.
const usec = (sec: number) => (BigInt(sec) * 1000000n).toString();
const gid = (sec: number) => `tag:google.com,2005:reader/item/${BigInt(usec(sec)).toString(16).padStart(16, '0')}`;
const cursor = (held: string[]) => encodePublishedCursor({ c: 'suite', held });

// Triée par publication : B (arrivé 990, publié 985), C (arrivé 970, publié 965).
// Retenu : A (arrivé 1000, publié 100), sous toutes les lignes affichées.
const T = 1_788_000_000;
const A = usec(T + 1000);
const B = { id: gid(T + 990) };
const C = { id: gid(T + 970) };

describe('publishedRange', () => {
  it('en dessous : les lignes affichées après, puis les retenus ; la borne est l’arrivée la plus ancienne', () => {
    expect(publishedRange([B, C], cursor([A]), B.id, 'below')).toEqual({ ids: [C.id, A], olderThanId: C.id });
  });

  it('au-dessus : les lignes affichées avant, sans borne', () => {
    expect(publishedRange([B, C], cursor([A]), C.id, 'above')).toEqual({ ids: [B.id], olderThanId: null });
  });

  it('une liste finie n’a rien au-delà de ce qu’elle montre', () => {
    expect(publishedRange([B, C], null, B.id, 'below')).toEqual({ ids: [C.id], olderThanId: null });
  });

  it('une ligne absente ne donne aucune plage', () => {
    expect(publishedRange([B, C], null, 'absent', 'below')).toBeNull();
  });

  it('la ligne cliquée n’y est jamais, même quand elle est la plus anciennement arrivée', () => {
    // C est cliqué et porte la borne : `markAllAsRead` la prend exclusive.
    expect(publishedRange([B, C], cursor([A]), C.id, 'below')).toEqual({ ids: [A], olderThanId: C.id });
    expect(publishedRange([B, C], cursor([A]), B.id, 'above')).toEqual({ ids: [], olderThanId: null });
  });

  it('la borne peut être un retenu, arrivé avant toutes les lignes affichées', () => {
    const vieux = usec(T + 900);
    expect(publishedRange([B, C], cursor([A, vieux]), B.id, 'below')).toEqual({ ids: [C.id, A, vieux], olderThanId: vieux });
  });

  it('une arrivée illisible retire la borne : l’action ne couvre que ce qui est chargé', () => {
    expect(publishedRange([B, { id: 'illisible' }, C], cursor([A]), B.id, 'below'))
      .toEqual({ ids: ['illisible', C.id, A], olderThanId: null });
  });

  it('une suite qui n’est pas la nôtre : aucun retenu, la borne vient des lignes affichées', () => {
    expect(publishedRange([B, C], 'autre-suite', B.id, 'below')).toEqual({ ids: [C.id], olderThanId: C.id });
  });
});
