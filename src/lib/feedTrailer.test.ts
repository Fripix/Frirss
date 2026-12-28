import { describe, it, expect } from 'vitest';
import { isFeedTrailer } from './feedTrailer';

describe('isFeedTrailer', () => {
  it('reconnaît les fins de flux qui ne sont pas l’article', () => {
    expect(isFeedTrailer('The post Docker Desktop 5.0 is here appeared first on Docker.')).toBe(true);
    expect(isFeedTrailer('L’article Un titre. Avec un point est apparu en premier sur Le Site.')).toBe(true);
    expect(isFeedTrailer('Read more')).toBe(true);
    expect(isFeedTrailer('Continue reading “Un long titre d’article” →')).toBe(true);
    expect(isFeedTrailer('Lire la suite de l’article sur le site')).toBe(true);
    expect(isFeedTrailer('Next article: A new Go API for JSON')).toBe(true);
    expect(isFeedTrailer("Previous article: Help set Go's priorities for next year")).toBe(true);
  });

  it.each([
    'L’articolo Un titolo proviene da Il Sito.',
    'La entrada Un título se publicó primero en El Sitio.',
    'Het bericht Een titel verscheen eerst op De Site.',
    'O post Um título apareceu primeiro em O Site.',
    'Artykuł Tytuł pochodzi z serwisu Strona.',
    'التدوينة عنوان ظهرت أولاً على موقع.',
  ])('reconnaît la signature WordPress dans la langue du site : %s', (text) => {
    expect(isFeedTrailer(text)).toBe(true);
  });

  it('laisse le texte d’article', () => {
    expect(isFeedTrailer('Le lac déborde encore.')).toBe(false);
    expect(isFeedTrailer('The post office opened in 1902 and appeared in many local stories since then.')).toBe(false);
    expect(isFeedTrailer('Read more about the incident in the following paragraphs, which explain the timeline.' + ' x'.repeat(80))).toBe(false);
  });
});
