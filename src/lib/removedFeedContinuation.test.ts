import { describe, it, expect } from 'vitest';
import { continuationAfterRemoval } from './removedFeedContinuation';
import type { Article } from '../types';

/*
 * Campagne 1.11.5-r2, anomalie 16 : après un désabonnement, « Charger la
 * suite » sautait le premier non-lu. La suite de FreshRSS désigne le dernier
 * article envoyé, et FreshRSS jette toujours le premier article de la page qui
 * suit, sans vérifier que c'est lui : l'article du flux retiré n'y étant plus,
 * c'est un article jamais montré qui était jeté.
 */
const hex = (n: number) => n.toString(16).padStart(16, '0');
const art = (n: number, over: Partial<Article> = {}): Article => ({
  id: `tag:google.com,2005:reader/item/${hex(n)}`, title: `t${n}`, summary: '', content: '', url: '', source: 's', sourceId: 'feed/1',
  published: 0, read: false, starred: false, ...over,
} as Article);
const any = () => true;

describe('continuationAfterRemoval', () => {
  it('l’article-borne part avec le flux : la suite repart du dernier article resté', () => {
    // Récents d'abord : 109 et 108 restent, 107…100 (la borne, 100) partent.
    const kept = [art(109), art(108)];
    const removed = [art(107), art(100)];
    expect(continuationAfterRemoval({ continuation: '100', kept, removed, ascending: false, inStream: any })).toEqual({ continuation: '108' });
  });

  it('Non lus : un article lu entre-temps n’est plus dans le flux de FreshRSS, il ne peut pas servir de borne', () => {
    const kept = [art(109), art(108, { read: true })];
    const r = continuationAfterRemoval({ continuation: '100', kept, removed: [art(100)], ascending: false, inStream: (a) => !a.read });
    expect(r).toEqual({ continuation: '109' });
  });

  it('plus anciens d’abord : la borne est l’article resté le plus récent', () => {
    const kept = [art(101), art(102)];
    expect(continuationAfterRemoval({ continuation: '109', kept, removed: [art(109)], ascending: true, inStream: any })).toEqual({ continuation: '102' });
  });

  it('la borne n’est pas dans le flux retiré : rien ne change', () => {
    const kept = [art(109), art(100)];
    expect(continuationAfterRemoval({ continuation: '100', kept, removed: [art(105)], ascending: false, inStream: any })).toEqual({ continuation: '100' });
  });

  it('plus rien d’affiché : la vue se relit depuis le début (rien d’autre ne peut être perdu)', () => {
    expect(continuationAfterRemoval({ continuation: '100', kept: [], removed: [art(109), art(100)], ascending: false, inStream: any })).toEqual({ reload: true });
    // Rien de resté qui soit encore dans le flux : pareil.
    expect(continuationAfterRemoval({ continuation: '100', kept: [art(109, { read: true })], removed: [art(100)], ascending: false, inStream: (a) => !a.read })).toEqual({ reload: true });
  });

  it('liste complète (pas de suite) : rien à faire, même vide', () => {
    expect(continuationAfterRemoval({ continuation: null, kept: [], removed: [art(100)], ascending: false, inStream: any })).toEqual({ continuation: null });
  });

  it('suites composées (tri par publication, vue des étiquettes) : gardées ; relues seulement si plus rien n’est affiché', () => {
    for (const c of ['pub1:%7B%22c%22%3A%22100%22%2C%22held%22%3A%5B%5D%7D', 'frirss-labels:%7B%7D']) {
      expect(continuationAfterRemoval({ continuation: c, kept: [art(109)], removed: [art(100)], ascending: false, inStream: any })).toEqual({ continuation: c });
      expect(continuationAfterRemoval({ continuation: c, kept: [], removed: [art(100)], ascending: false, inStream: any })).toEqual({ reload: true });
    }
  });

  it('un identifiant illisible ne sert jamais de borne', () => {
    const kept = [art(109), { ...art(108), id: 'bizarre' }];
    expect(continuationAfterRemoval({ continuation: '100', kept, removed: [art(100)], ascending: false, inStream: any })).toEqual({ continuation: '109' });
  });
});
