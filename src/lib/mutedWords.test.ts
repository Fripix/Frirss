// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import type { Article } from '../types';
import { addMutedWord, latestMarks, MAX_MUTED_WORDS, mutedMatcher, mutedWordsOf, removeMutedWord } from './mutedWords';

const art = (title: string, content = '', over: Partial<Article> = {}) => ({ id: 'a', title, content, summary: '', read: false, starred: false, labels: [], tags: [], ...over }) as unknown as Article;
const hits = (words: string[], title: string, where: 'title' | 'all' = 'title', content = '') => !!mutedMatcher(words, where)?.(art(title, content));

describe('mots masqués : la correspondance', () => {
  it('mot entier : « IA » ne masque ni « média » ni « IAM »', () => {
    expect(hits(['IA'], 'Une IA pour tous')).toBe(true);
    expect(hits(['IA'], 'L’IA, encore')).toBe(true);
    expect(hits(['IA'], 'Le média du jour')).toBe(false);
    expect(hits(['IA'], 'IAM en concert')).toBe(false);
    expect(hits(['IA'], 'Le média et l’IA')).toBe(true);
  });

  it('une étoile à la fin couvre la suite du mot, pas ce qui le précède', () => {
    expect(hits(['foot'], 'Le football ce soir')).toBe(false);
    expect(hits(['foot*'], 'Le football ce soir')).toBe(true);
    expect(hits(['foot*'], 'Foot : les résultats')).toBe(true);
    expect(hits(['ball*'], 'Le football ce soir')).toBe(false);
  });

  it('ni les majuscules, ni les accents, ni l’apostrophe ne comptent', () => {
    expect(hits(['élection'], 'ELECTION : le point')).toBe(true);
    expect(hits(["coup d'envoi"], 'Le coup d’envoi est donné')).toBe(true);
  });

  it('plusieurs mots : l’expression telle quelle', () => {
    expect(hits(['coupe du monde'], 'La Coupe  du monde 2027')).toBe(true);
    expect(hits(['coupe du monde'], 'Le monde a une coupe')).toBe(false);
  });

  it('ponctuation dans le mot : « C++ », « .NET », « 5G »', () => {
    expect(hits(['C++'], 'Apprendre C++ vite')).toBe(true);
    expect(hits(['C++'], 'ABC++ sort')).toBe(false);
    expect(hits(['.net'], 'La plateforme .NET 12')).toBe(true);
    expect(hits(['5G'], 'La 5G arrive')).toBe(true);
    expect(hits(['5G'], '15G de mémoire')).toBe(false);
  });

  it('une langue sans espaces se cherche au milieu du texte', () => {
    expect(hits(['足球'], '今晚足球比赛')).toBe(true);
    expect(hits(['サッカー'], '今日のサッカー試合')).toBe(true);
  });

  it('écritures à signes combinés, katakana allongé, syllabes coréennes', () => {
    expect(hits(['राम'], 'रामायण की कथा')).toBe(false);
    expect(hits(['राम'], 'राम की कथा')).toBe(true);
    expect(hits(['サッカー'], 'サッカーW杯')).toBe(true);
    expect(hits(['가*'], '각 지역')).toBe(false);
  });

  it('espaces insécables ou doubles : dans le titre comme dans le texte', () => {
    for (const where of ['title', 'all'] as const) expect(hits(['coupe du monde'], 'La Coupe\u00a0du  monde', where)).toBe(true);
  });

  it('titre seul, ou titre et texte ; les balises ne comptent pas', () => {
    expect(hits(['horoscope'], 'Ce matin', 'title', '<p>Votre horoscope</p>')).toBe(false);
    expect(hits(['horoscope'], 'Ce matin', 'all', '<p>Votre <b>horoscope</b></p>')).toBe(true);
    expect(hits(['href'], 'Ce matin', 'all', '<a href="x">ici</a>')).toBe(false);
  });

  it('entités du titre décodées', () => {
    expect(hits(['R&D'], 'Budget R&amp;D en hausse')).toBe(true);
  });

  it('aucun mot : aucune règle', () => {
    expect(mutedMatcher([], 'title')).toBeNull();
    expect(mutedMatcher(['  ', '*'], 'title')).toBeNull();
  });
});

describe('mots masqués : la liste', () => {
  it('ajoute au début, sans doublon à la casse ou à l’accent près', () => {
    expect(addMutedWord(['foot'], '  Horoscope ')).toEqual(['Horoscope', 'foot']);
    const same = ['Élection'];
    expect(addMutedWord(same, 'election')).toBe(same);
    expect(addMutedWord(same, ' * ')).toBe(same);
  });

  it('refuse au-delà du plafond au lieu d’en perdre un', () => {
    const full = Array.from({ length: MAX_MUTED_WORDS }, (_, i) => `mot${i}`);
    expect(addMutedWord(full, 'encore')).toBe(full);
  });

  it('retire, et écarte ce qui n’est pas lisible', () => {
    expect(removeMutedWord(['a', 'b'], 'a')).toEqual(['b']);
    expect(mutedWordsOf(['a', 3, null, ''] as never)).toEqual(['a']);
    expect(mutedWordsOf({} as never)).toEqual([]);
  });
});

describe('repères de deux appareils', () => {
  it('le plus récent quand les deux en ont un, comparé en nombre ; oublié d’un côté, oublié', () => {
    expect(latestMarks({ 1: '900', 2: '99', 3: '5' }, { 1: '200', 2: '1000', 4: '5' })).toEqual({ 1: '900', 2: '1000' });
    expect(latestMarks({ 1: '0' }, { 1: '12' })).toEqual({ 1: '12' });
    expect(latestMarks({ 1: '5' }, {})).toEqual({});
  });

  it('une table illisible venue d’ailleurs ne vaut rien', () => {
    for (const odd of [null, 'abc', 3, { 1: 7 }, { 1: null }]) expect(latestMarks({ 1: '5' }, odd)).toEqual({});
  });
});
