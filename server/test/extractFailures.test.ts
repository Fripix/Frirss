import { describe, it, expect, afterEach, vi } from 'vitest';
import { extractFailuresToday, forgetExtractFailure, noteExtractFailure } from '../extractFailures.js';

afterEach(() => { vi.useRealTimers(); });

/* Ce que la carte « État de l'instance » dit des articles complets. */
describe('articles complets en échec aujourd’hui', () => {
  it('compte chaque article une fois, et nomme les sites, le plus touché d’abord', () => {
    vi.useFakeTimers({ now: new Date(2027, 0, 10, 12) });
    noteExtractFailure('https://a.example/1');
    noteExtractFailure('https://b.example/1?token=s3cr3t');
    noteExtractFailure('https://b.example/2');
    noteExtractFailure('https://b.example/2');
    expect(extractFailuresToday()).toEqual({ count: 3, sites: ['b.example', 'a.example'] });
  });

  it('un article finalement lu ne compte plus', () => {
    vi.useFakeTimers({ now: new Date(2027, 0, 11, 12) });
    noteExtractFailure('https://a.example/1');
    forgetExtractFailure('https://a.example/1');
    expect(extractFailuresToday()).toEqual({ count: 0, sites: [] });
  });

  it('repart de zéro le lendemain, même sans nouvel échec', () => {
    vi.useFakeTimers({ now: new Date(2027, 0, 12, 23, 59) });
    noteExtractFailure('https://a.example/1');
    vi.setSystemTime(new Date(2027, 0, 13, 0, 1));
    expect(extractFailuresToday().count).toBe(0);
  });

  it('reste borné, et ne nomme que trois sites', () => {
    vi.useFakeTimers({ now: new Date(2027, 0, 14, 12) });
    for (let i = 0; i < 1500; i++) noteExtractFailure(`https://s${i}.example/`);
    expect(extractFailuresToday().count).toBe(1000);
    expect(extractFailuresToday().sites).toHaveLength(3);
  });

  it('une adresse illisible ne lève pas', () => {
    expect(() => noteExtractFailure('https://')).not.toThrow();
  });
});
