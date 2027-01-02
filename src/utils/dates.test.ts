import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Stub i18n so date labels are deterministic: t(key) → key, English locale.
// `language` est modifiable : le formatage des dates suit la langue active,
// et c'est précisément ce qu'on veut pouvoir faire varier dans un test.
const i18nStub = vi.hoisted(() => ({ t: (k: string) => k, language: 'en' }));
vi.mock('../i18n', () => ({ default: i18nStub }));

import { groupByDate, dateLocale, formatArticleDate } from './dates';
import type { Article } from '../types';

const article = (d: Date): Article => ({ published: d.getTime() } as Article);
const label = (articles: Article[]) => groupByDate(articles)[0].label;

const dayKeys = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const weekdayLabel = (d: Date) => `dates.${dayKeys[d.getDay()]}`.toUpperCase();

// Fixed "now": Monday 15 June 2026, noon (local).
const NOW = new Date(2026, 5, 15, 12, 0, 0);
const daysAgo = (n: number, hour = 10) =>
  new Date(2026, 5, 15 - n, hour, 0, 0);

describe('groupByDate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('returns an empty list for no articles', () => {
    expect(groupByDate([])).toEqual([]);
  });

  // Chaque libellé porte une DATE en plus du mot : « MERCREDI » seul ne dit
  // pas de quel mercredi il s'agit, ce qui est précisément ce qu'on cherche à
  // savoir en faisant défiler une liste sans fin.
  it('labels an article from today, with the date', () => {
    expect(label([article(daysAgo(0))])).toBe('DATES.TODAY · JUNE 15');
  });

  it('labels an article from yesterday, with the date', () => {
    expect(label([article(daysAgo(1))])).toBe('DATES.YESTERDAY · JUNE 14');
  });

  it('labels an article within the last week by weekday, with the date', () => {
    const d = daysAgo(3);
    expect(label([article(d)])).toBe(`${weekdayLabel(d)} · JUNE 12`);
  });

  it('labels an article 7+ days old with a full date (no year, same year)', () => {
    // 10 days before 15 June → 5 June 2026.
    expect(label([article(daysAgo(10))])).toBe('JUNE 5');
  });

  it('includes the year for an article from a previous year', () => {
    expect(label([article(new Date(2025, 5, 5, 10))])).toContain('2025');
  });

  it('groups consecutive articles that share a day, splitting on change', () => {
    const groups = groupByDate([
      article(daysAgo(0, 11)),
      article(daysAgo(0, 9)),
      article(daysAgo(1, 15)),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].label).toBe('DATES.TODAY · JUNE 15');
    expect(groups[0].articles).toHaveLength(2);
    expect(groups[1].label).toBe('DATES.YESTERDAY · JUNE 14');
    expect(groups[1].articles).toHaveLength(1);
  });

  it('re-opens a new group when a day recurs later in the list', () => {
    // today, yesterday, today again → three groups (order preserved).
    const groups = groupByDate([
      article(daysAgo(0)),
      article(daysAgo(1)),
      article(daysAgo(0)),
    ]);
    expect(groups.map((g) => g.label)).toEqual([
      'DATES.TODAY · JUNE 15',
      'DATES.YESTERDAY · JUNE 14',
      'DATES.TODAY · JUNE 15',
    ]);
  });
});

// La clé de rendu d'une bande de date. Elle valait `${label}-${index}` : vider
// une bande décalait l'index de TOUTES les suivantes, donc leur clé, donc React
// démontait et remontait leurs sous-arbres entiers. Les lignes remontées
// portaient encore `data-stagger` et rejouaient leur animation d'entrée sur des
// nœuds neufs : marquer lu le dernier article d'« Aujourd'hui » faisait
// clignoter jusqu'à dix lignes d'un coup.
describe('groupByDate — clés de bandes', () => {
  const withId = (id: string, d: Date): Article => ({ id, published: d.getTime() } as Article);
  // Une clé absente comparerait `undefined` à `undefined` : les tests de
  // stabilité passeraient sans rien garder. On exige donc une vraie clé.
  const keys = (articles: Article[]) =>
    groupByDate(articles).map((g) => {
      expect(typeof g.key).toBe('string');
      expect(g.key).not.toBe('');
      return g.key;
    });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('garde la clé des bandes suivantes quand la première se vide', () => {
    const list = [
      withId('a0', daysAgo(0, 11)),
      withId('a1', daysAgo(1, 15)),
      withId('a2', daysAgo(2, 9)),
    ];
    expect(keys(list.slice(1))).toEqual(keys(list).slice(1));
  });

  it('garde la clé d’une bande quand elle perd une ligne', () => {
    const list = [withId('a0', daysAgo(0, 11)), withId('a1', daysAgo(0, 9))];
    expect(keys([list[0]])).toEqual(keys(list));
  });

  it('distingue deux bandes portant le même libellé', () => {
    // Cas déjà couvert plus haut : une liste dont un jour revient plus bas
    // rouvre une bande de même libellé. Deux clés identiques feraient deux
    // enfants React sous la même clé.
    const ks = keys([
      withId('a0', daysAgo(0)),
      withId('a1', daysAgo(1)),
      withId('a2', daysAgo(0)),
    ]);
    expect(new Set(ks).size).toBe(3);
  });
});

describe('locale de formatage', () => {
  afterEach(() => { i18nStub.language = 'en'; });

  it("suit la langue de l'interface, pas seulement fr ou en", () => {
    for (const lng of ['fr', 'en', 'de', 'es', 'it', 'nl', 'pl', 'pt', 'uk']) {
      i18nStub.language = lng;
      // `pt` seul y serait compris comme brésilien (« 12 de ago. »).
      expect(dateLocale()).toBe(lng === 'pt' ? 'pt-PT' : lng);
    }
  });

  it('retombe sur le français si la langue est absente', () => {
    i18nStub.language = '';
    expect(dateLocale()).toBe('fr');
  });

  it('rend le mois dans la langue active', () => {
    const d = new Date(2026, 5, 15, 10, 0, 0);
    i18nStub.language = 'de';
    expect(formatArticleDate(d.getTime())).toContain('Juni');
    i18nStub.language = 'pl';
    expect(formatArticleDate(d.getTime())).toContain('czerwca');
    i18nStub.language = 'en';
    expect(formatArticleDate(d.getTime())).toContain('June');
  });

  it("porte l'heure et la minute, comme le volet de lecture les affiche", () => {
    i18nStub.language = 'fr';
    expect(formatArticleDate(new Date(2026, 5, 15, 14, 5, 0).getTime())).toMatch(/14[:h]05/);
  });
});

/*
 * Une liste gardée hors ligne avant le correctif peut porter une date que
 * `Date` ne sait pas porter : sa bande reste sans libellé (pas « INVALID
 * DATE »), sans faire tomber la liste. Les dates extrêmes mais valides
 * gardent leur libellé, et un article daté dans le futur aussi.
 */
describe('groupByDate — dates hors limites', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());
  const at = (published: number, id: string) => ({ id, published } as Article);

  it('une date illisible : une bande sans libellé, entre les autres', () => {
    const groups = groupByDate([at(daysAgo(0).getTime(), 'a'), at(Number.NaN, 'b'), at(8.64e15 + 1, 'c'), at(daysAgo(1).getTime(), 'd')]);
    expect(groups.map((g) => g.label)).toEqual(['DATES.TODAY · JUNE 15', null, 'DATES.YESTERDAY · JUNE 14']);
    expect(groups[1].articles.map((a) => a.id)).toEqual(['b', 'c']);
  });

  it('les extrêmes valides gardent une date', () => {
    expect(label([at(8.64e15, 'a')])).toMatch(/^SEPTEMBER 1[23], 275760$/);
    expect(label([at(new Date(1, 0, 1, 12).setFullYear(1), 'b')])).toMatch(/JANUARY 1, 1$/);
  });

  it('un article daté dans le futur porte sa date', () => {
    expect(label([at(new Date(2031, 0, 1, 10).getTime(), 'a')])).toBe('JANUARY 1, 2031');
  });

  it('le volet de lecture : texte vide pour une date illisible', () => {
    expect(formatArticleDate(Number.NaN)).toBe('');
    expect(formatArticleDate(8_640_009_504_000_000)).toBe('');
  });
});

/*
 * Les jours se comptent au calendrier, pas en tranches de 24 h. La semaine du
 * passage à l'heure d'été, le lundi d'il y a sept jours disait encore « LUNDI » ;
 * là où l'heure change à minuit, « Hier » manquait un jour par an. Chaque jour
 * de l'année y passe : les deux changements d'heure, les fins de mois, le Nouvel An.
 */
describe('groupByDate — changements d’heure', () => {
  const tz = process.env.TZ;
  afterEach(() => {
    vi.useRealTimers();
    if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
  });

  it.each(['UTC', 'Europe/Zurich', 'Africa/Cairo', 'Asia/Beirut', 'America/Santiago', 'America/New_York', 'Australia/Lord_Howe', 'Asia/Kathmandu'])(
    'aujourd’hui, hier, six jours nommés puis la date seule, toute l’année (%s)', (zone) => {
      process.env.TZ = zone;
      vi.useFakeTimers({ toFake: ['Date'] });
      const wrong: string[] = [];
      for (let n = 0; n < 366; n++) {
        for (const hour of [0, 9, 23]) {
          const now = new Date(2026, 0, 1 + n, hour, 30);
          vi.setSystemTime(now);
          for (const [ago, start] of [[0, 'DATES.TODAY · '], [1, 'DATES.YESTERDAY · '], [2, 'day'], [6, 'day'], [7, 'date'], [-1, 'date']] as const) {
            const d = new Date(2026, 0, 1 + n - ago, 12);
            const got = label([article(d)]) ?? '';
            const ok = start === 'day' ? got.startsWith(`${weekdayLabel(d)} · `) : start === 'date' ? !got.includes('DATES.') : got.startsWith(start);
            if (!ok) wrong.push(`${now.toDateString()} ${hour} h, -${ago} j : ${got}`);
          }
        }
      }
      expect(wrong).toEqual([]);
    });
});
