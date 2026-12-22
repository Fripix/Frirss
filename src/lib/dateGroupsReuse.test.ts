import { describe, it, expect, vi } from 'vitest';
import type { Article } from '../types';
import type { DateGroup } from '../utils/dates';
import { groupByDateReusing } from './dateGroupsReuse';

const DAY = 86_400_000;
const T0 = new Date('2026-12-20T12:00:00Z').getTime();
const art = (id: string, published: number): Article =>
  ({ id, published, title: id, read: false, starred: false, labels: [] } as unknown as Article);
// Groupement de référence : un jour UTC par bande, la clé = le libellé.
const byDay = vi.fn((articles: Article[]): DateGroup[] => {
  const out: DateGroup[] = [];
  for (const a of articles) {
    const label = new Date(a.published).toISOString().slice(0, 10);
    const last = out[out.length - 1];
    if (last && last.label === label) last.articles.push(a);
    else out.push({ label, key: label, articles: [a] });
  }
  return out;
});
const list = () => [art('a', T0), art('b', T0 - 1000), art('c', T0 - DAY), art('d', T0 - 2 * DAY)];

describe('groupByDateReusing', () => {
  it('première fois : groupe la liste', () => {
    byDay.mockClear();
    const r = groupByDateReusing(list(), 'd1', null, byDay);
    expect(byDay).toHaveBeenCalledTimes(1);
    expect(r.groups.map((g) => g.articles.map((a) => a.id))).toEqual([['a', 'b'], ['c'], ['d']]);
  });

  it('un article marqué lu (nouvel objet, même place, même date) : aucun regroupement, l’objet à jour dans sa bande', () => {
    const first = groupByDateReusing(list(), 'd1', null, byDay);
    byDay.mockClear();
    const next = list().map((a) => (a.id === 'c' ? { ...a, read: true } : a));
    const r = groupByDateReusing(next, 'd1', first, byDay);
    expect(byDay).not.toHaveBeenCalled();
    expect(r.groups[1].articles[0]).toBe(next[2]);
    expect(r.groups.map((g) => g.key)).toEqual(first.groups.map((g) => g.key));
    expect(r.groups.map((g) => g.label)).toEqual(first.groups.map((g) => g.label));
  });

  it('une bande dont aucun article n’a changé garde le même objet', () => {
    const items = list();
    const first = groupByDateReusing(items, 'd1', null, byDay);
    const next = items.map((a) => (a.id === 'd' ? { ...a, starred: true } : a));
    const r = groupByDateReusing(next, 'd1', first, byDay);
    expect(r.groups[0]).toBe(first.groups[0]);
    expect(r.groups[2]).not.toBe(first.groups[2]);
  });

  it('une ligne retirée (Non lus) : regroupé', () => {
    const first = groupByDateReusing(list(), 'd1', null, byDay);
    byDay.mockClear();
    const r = groupByDateReusing(list().filter((a) => a.id !== 'c'), 'd1', first, byDay);
    expect(byDay).toHaveBeenCalledTimes(1);
    expect(r.groups.map((g) => g.articles.map((a) => a.id))).toEqual([['a', 'b'], ['d']]);
  });

  it('une ligne ajoutée en tête, une page en bas, un autre ordre : regroupé', () => {
    const first = groupByDateReusing(list(), 'd1', null, byDay);
    for (const next of [[art('z', T0 + 10), ...list()], [...list(), art('e', T0 - 3 * DAY)], [...list()].reverse()]) {
      byDay.mockClear();
      groupByDateReusing(next, 'd1', first, byDay);
      expect(byDay).toHaveBeenCalledTimes(1);
    }
  });

  it('même identifiant, autre date de publication : regroupé', () => {
    const first = groupByDateReusing(list(), 'd1', null, byDay);
    byDay.mockClear();
    const r = groupByDateReusing(list().map((a) => (a.id === 'b' ? { ...a, published: T0 - DAY } : a)), 'd1', first, byDay);
    expect(byDay).toHaveBeenCalledTimes(1);
    expect(r.groups.map((g) => g.articles.map((a) => a.id))).toEqual([['a'], ['b', 'c'], ['d']]);
  });

  it('un autre jour (minuit passé) ou une autre langue : regroupé', () => {
    const first = groupByDateReusing(list(), 'd1|fr', null, byDay);
    for (const day of ['d2|fr', 'd1|de']) {
      byDay.mockClear();
      groupByDateReusing(list(), day, first, byDay);
      expect(byDay).toHaveBeenCalledTimes(1);
    }
  });

  it('liste vide', () => {
    const r = groupByDateReusing([], 'd1', null, byDay);
    expect(r.groups).toEqual([]);
    expect(groupByDateReusing([], 'd1', r, byDay).groups).toEqual([]);
  });
});
