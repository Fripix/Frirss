// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { createPendingUndo, UNDO_MAX_AGE_MS } from './pendingUndo';

const HEX = (dec: string) => `tag:google.com,2005:reader/item/${BigInt(dec).toString(16).padStart(16, '0')}`;
const A = '1700000000000001';
const B = '1700000000000002';
const C = '1700000000000003';

describe('pendingUndo — ce qu’un « Annuler » interrompu doit encore rendre', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.useRealTimers());

  it('survit à la fermeture de la page', () => {
    createPendingUndo().add('u@1', 'feed/2', [A, B]);
    expect(createPendingUndo().list('u@1').map((r) => r.ids)).toEqual([[A, B]]);
  });

  it('ne mélange pas les comptes ni les serveurs', () => {
    createPendingUndo().add('u@1', 'feed/2', [A]);
    expect(createPendingUndo().list('u@2')).toEqual([]);
  });

  it('oublie ce qui a été rendu, puis tout', () => {
    const p = createPendingUndo();
    p.add('u@1', '', [A, B]);
    p.withdraw('u@1', [A]);
    expect(createPendingUndo().list('u@1')[0].ids).toEqual([B]);
    p.withdraw('u@1', [B]);
    expect(localStorage.length).toBe(0);
  });

  // Les lignes portent la forme hexadécimale, le relevé la forme décimale.
  it('reconnaît un article relu depuis la liste', () => {
    const p = createPendingUndo();
    p.add('u@1', '', [A, B]);
    p.withdraw('u@1', [HEX(A)]);
    expect(p.list('u@1')[0].ids).toEqual([B]);
  });

  it('un nouveau « Tout lu » abandonne ce qu’il couvre, et rien d’autre', () => {
    const p = createPendingUndo();
    p.add('u@1', 'feed/2', [A, C]);
    p.add('u@1', 'feed/3', [B]);
    p.cover('u@1', ['feed/2'], (id) => id <= B, p.keys('u@1'));
    expect(p.list('u@1').map((r) => r.ids)).toEqual([[C], [B]]);
    p.cover('u@1', ['feed/2', 'feed/3'], () => true, p.keys('u@1'));
    expect(p.list('u@1')).toEqual([]);
  });

  // Une clé, pas une heure : l'horloge de l'appareil peut reculer entre les deux.
  it('un « Annuler » demandé après ce « Tout lu » lui échappe', () => {
    const p = createPendingUndo();
    p.add('u@1', 'feed/2', [A, B]);
    const before = p.keys('u@1');
    p.add('u@1', 'feed/2', [A, C]);
    p.cover('u@1', ['feed/2'], (id) => id === A, before);
    expect(p.list('u@1').map((r) => r.ids)).toEqual([[B], [A, C]]);
    p.withdraw('u@1', [B, C], before);
    expect(p.list('u@1').map((r) => r.ids)).toEqual([[A, C]]);
  });

  it('suit ce qu’un autre onglet a rendu, sans changer d’objet', () => {
    const p = createPendingUndo();
    const mine = p.add('u@1', '', [A, B, C]);
    const other = createPendingUndo();
    other.withdraw('u@1', [A]);
    expect(p.list('u@1')[0]).toBe(mine);
    expect(mine.ids).toEqual([B, C]);
    other.withdraw('u@1', [B, C]);
    expect(p.list('u@1')).toEqual([]);
    expect(mine.ids).toEqual([]);
  });

  it('abandonne un reste trop vieux', () => {
    vi.useFakeTimers();
    createPendingUndo().add('u@1', '', [A]);
    vi.advanceTimersByTime(UNDO_MAX_AGE_MS + 1);
    expect(createPendingUndo().list('u@1')).toEqual([]);
  });

  it('un enregistrement illisible vaut rien', () => {
    localStorage.setItem('frirss-undo:u@1', '{"x":');
    expect(createPendingUndo().list('u@1')).toEqual([]);
    localStorage.setItem('frirss-undo:u@1', '[{"ids":"a"},null]');
    expect(createPendingUndo().list('u@1')).toEqual([]);
  });

  it('stockage plein : l’annulation continue en mémoire', () => {
    const plein = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const p = createPendingUndo();
    p.add('u@1', '', [A]);
    expect(p.list('u@1')[0].ids).toEqual([A]);
    plein.mockRestore();
  });
});
