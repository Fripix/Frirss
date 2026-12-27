import { describe, it, expect } from 'vitest';
import {
  ALL_LABELS_STREAM, isAllLabelsStream, decodeLabelCursors, encodeLabelCursors, mergeLabelPages,
  eachLimited, unionIdsNewestFirst, itemsAfter, cursorRequest, type LabelPage,
} from './allLabelsStream';
import type { GReaderItem } from '../types';

/** Un article greader dont l'identifiant vaut `n` microsecondes. */
const item = (n: number): GReaderItem => ({
  id: `tag:google.com,2005:reader/item/${n.toString(16).padStart(16, '0')}`,
});
const ids = (items: GReaderItem[]) => items.map((i) => Number(BigInt(`0x${i.id.split('/').pop()}`)));

const page = (source: string, nums: number[], continuation: string | null, from: string | null = null): LabelPage =>
  ({ source, from, items: nums.map(item), continuation });

describe('allLabelsStream', () => {
  it("reconnaît l'identifiant virtuel, qu'aucun nom d'étiquette ne reproduit", () => {
    expect(isAllLabelsStream(ALL_LABELS_STREAM)).toBe(true);
    expect(isAllLabelsStream('user/-/label/all-labels')).toBe(false);
    expect(ALL_LABELS_STREAM.startsWith('user/-/label/')).toBe(false);
  });

  it('fusionne par date, du plus récent au plus ancien, sans doublon', () => {
    const r = mergeLabelPages([
      page('A', [90, 70, 50], null),
      page('B', [80, 70, 60], null),
    ], 10, 'newest');
    expect(ids(r.items)).toEqual([90, 80, 70, 60, 50]);
    expect(r.more).toBe(false);
    expect(r.cursors).toEqual({ A: '', B: '' });
  });

  it("s'arrête à la borne d'une étiquette qui a une suite", () => {
    // A a une page suivante : ses articles après 70 peuvent être plus récents
    // que 60 et 50 de B. La fusion ne doit pas les prendre avant.
    const r = mergeLabelPages([
      page('A', [90, 70], '70'),
      page('B', [80, 60, 50], null),
    ], 10, 'newest');
    expect(ids(r.items)).toEqual([90, 80, 70]);
    expect(r.cursors.A).toBe('70');
    expect(r.cursors.B).toEqual({ c: null, after: '80' }); // page de B à relire après 80
    expect(r.more).toBe(true);
  });

  it('coupe à `count` et reprend chaque étiquette après son dernier article pris', () => {
    const r = mergeLabelPages([
      page('A', [90, 70, 50], null),
      page('B', [80, 60], null),
    ], 3, 'newest');
    expect(ids(r.items)).toEqual([90, 80, 70]);
    expect(r.cursors).toEqual({ A: { c: null, after: '70' }, B: { c: null, after: '80' } });
    expect(r.more).toBe(true);
  });

  it("garde le curseur d'une étiquette dont rien n'a été pris", () => {
    const r = mergeLabelPages([
      page('A', [90, 80], null),
      page('B', [10], null, '20'),
    ], 2, 'newest');
    expect(ids(r.items)).toEqual([90, 80]);
    expect(r.cursors.B).toEqual({ c: '20', after: '80' }); // même page, sous ce qui est affiché
  });

  it("à l'envers, fusionne du plus ancien au plus récent", () => {
    const r = mergeLabelPages([
      page('A', [10, 30], '30'),
      page('B', [20, 40], null),
    ], 10, 'oldest');
    expect(ids(r.items)).toEqual([10, 20, 30]);
    expect(r.cursors).toEqual({ A: '30', B: { c: null, after: '20' } });
  });

  it('un article à deux étiquettes avance les deux curseurs', () => {
    const r = mergeLabelPages([
      page('A', [90, 50], null),
      page('B', [90, 40], null),
    ], 1, 'newest');
    expect(ids(r.items)).toEqual([90]);
    expect(r.cursors).toEqual({ A: { c: null, after: '90' }, B: { c: null, after: '90' } });
  });

  it('une page prise en partie garde son départ : elle sera relue, pas reprise à son dernier article', () => {
    const r = mergeLabelPages([page('A', [90, 50], null, '95')], 1, 'newest');
    expect(r.cursors.A).toEqual({ c: '95', after: '90' });
    expect(cursorRequest(r.cursors.A)).toBe('95');
  });

  it('itemsAfter écarte ce qui a déjà été montré, même si l’article repère a disparu', () => {
    const cur = { c: null, after: '80' };
    expect(ids(itemsAfter([item(70), item(60)], cur, 'newest'))).toEqual([70, 60]);
    expect(ids(itemsAfter([item(90), item(80), item(70)], cur, 'newest'))).toEqual([70]);
    expect(ids(itemsAfter([item(70), item(90)], cur, 'oldest'))).toEqual([90]);
    expect(ids(itemsAfter([item(1)], 'c', 'newest'))).toEqual([1]);
  });

  it('les curseurs partiels font le tour encodés ; un curseur abîmé vaut une étiquette épuisée', () => {
    const c = encodeLabelCursors({ A: { c: '95', after: '90' }, B: { c: null, after: '80' } });
    expect(decodeLabelCursors(c, ['A', 'B'])).toEqual({ A: { c: '95', after: '90' }, B: { c: null, after: '80' } });
    const bad = encodeLabelCursors({ A: { c: 1, after: 'x' } as never });
    expect(decodeLabelCursors(bad, ['A'])).toEqual({ A: '' });
  });

  it('les étiquettes déjà épuisées restent épuisées', () => {
    const r = mergeLabelPages([page('A', [5], null)], 10, 'newest', ['B']);
    expect(r.cursors).toEqual({ A: '', B: '' });
    expect(r.more).toBe(false);
  });

  it('aucune étiquette : liste vide et pas de suite', () => {
    const r = mergeLabelPages([], 10, 'newest');
    expect(r.items).toEqual([]);
    expect(r.more).toBe(false);
  });

  it('les curseurs font le tour encodés, et une étiquette nouvelle est tenue pour épuisée', () => {
    const c = encodeLabelCursors({ 'user/-/label/Été/A': '70', 'user/-/label/B': '' });
    expect(decodeLabelCursors(c, ['user/-/label/Été/A', 'user/-/label/B', 'user/-/label/C'])).toEqual({
      'user/-/label/Été/A': '70', 'user/-/label/B': '', 'user/-/label/C': '',
    });
  });

  it('sans continuation, ou illisible : toutes depuis le début', () => {
    expect(decodeLabelCursors(null, ['A', 'B'])).toEqual({ A: null, B: null });
    expect(decodeLabelCursors('123456', ['A'])).toEqual({ A: null });
    expect(decodeLabelCursors('frirss-labels:%7Bpas-du-json', ['A'])).toEqual({ A: null });
  });

  it('eachLimited garde l’ordre et ne dépasse pas la limite', async () => {
    let live = 0;
    let peak = 0;
    const out = await eachLimited([1, 2, 3, 4, 5, 6], 2, async (n) => {
      live++; peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 1));
      live--;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50, 60]);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it('réunit des identifiants décimaux sans doublon, du plus récent au plus ancien', () => {
    expect(unionIdsNewestFirst([['300', '100'], ['200', '100']])).toEqual(['300', '200', '100']);
  });
});
