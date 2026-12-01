// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  FAVICON_SWEEP_DELAY_MS, FAVICON_UNUSED_MAX_AGE_MS, getFavicon, resetFaviconSession, setFavicon, sweepUnusedFavicons,
} from './faviconCache';

/*
 * Issue #37, suite : une icône gardée ne quittait jamais le stockage. Flux
 * désabonné, ou adresse d'icône changée côté FreshRSS (de 8 à 11 caractères) :
 * l'ancienne entrée restait pour toujours. Sur l'instance de test, 69 des 141
 * icônes gardées n'étaient plus affichées nulle part, dont les deux plus
 * grosses (274 000 et 133 000 caractères).
 *
 * Règle : une icône que rien n'a demandé depuis un mois quitte le stockage.
 * Une icône affichée est revérifiée chaque semaine : sa date ne vieillit pas.
 */

const P = 'frirss_favicon:';
const OLD = 'https://rss.example/f.php?h=abcdefgh';
const LIVE = 'https://rss.example/f.php?h=abcdefghijk';
const ICON = 'data:image/png;base64,AAAA';
const NOW = 1_800_000_000_000;
const dates = () => JSON.parse(localStorage.getItem('frirss_faviconChecked') ?? '{}') as Record<string, number>;

beforeEach(() => {
  localStorage.clear();
  resetFaviconSession({ dropMemory: true });
});

describe('sweepUnusedFavicons', () => {
  it('retire une icône sans date que rien n’a demandée', () => {
    localStorage.setItem(P + OLD, ICON); // gardée avant 1.10.0, adresse abandonnée
    expect(sweepUnusedFavicons(NOW)).toBe(1);
    expect(localStorage.getItem(P + OLD)).toBeNull();
  });

  it('retire une icône vérifiée il y a plus d’un mois, et oublie sa date', () => {
    setFavicon(OLD, ICON, NOW - FAVICON_UNUSED_MAX_AGE_MS - 1000);
    resetFaviconSession({ dropMemory: true }); // une autre session
    sweepUnusedFavicons(NOW);
    expect(localStorage.getItem(P + OLD)).toBeNull();
    expect(dates()).toEqual({});
  });

  it('garde une icône vérifiée récemment, même pas encore demandée', () => {
    setFavicon(LIVE, ICON, NOW - 3 * 24 * 60 * 60 * 1000);
    resetFaviconSession({ dropMemory: true }); // flux d'une catégorie repliée
    expect(sweepUnusedFavicons(NOW)).toBe(0);
    expect(localStorage.getItem(P + LIVE)).toBe(ICON);
    expect(dates()[LIVE]).toBeDefined();
  });

  it('garde une icône demandée dans la session, même sans date', () => {
    localStorage.setItem(P + LIVE, ICON); // affichée, mais le serveur n'a pas répondu
    getFavicon(LIVE);
    expect(sweepUnusedFavicons(NOW)).toBe(0);
    expect(localStorage.getItem(P + LIVE)).toBe(ICON);
  });

  it('oublie la date d’une icône qui n’est plus dans le stockage', () => {
    setFavicon(OLD, ICON, NOW - FAVICON_UNUSED_MAX_AGE_MS - 1000);
    localStorage.removeItem(P + OLD); // retirée entre-temps (stockage plein : `writeLocal`)
    resetFaviconSession({ dropMemory: true });
    sweepUnusedFavicons(NOW);
    expect(dates()).toEqual({});
  });

  it('ne touche à aucune autre clé', () => {
    localStorage.setItem('frirss_viewMode', 'list');
    localStorage.setItem(P + OLD, ICON);
    sweepUnusedFavicons(NOW);
    expect(localStorage.getItem('frirss_viewMode')).toBe('list');
  });

  it('stockage indisponible : ne lève pas', () => {
    const spy = vi.spyOn(Storage.prototype, 'key').mockImplementation(() => { throw new Error('denied'); });
    localStorage.setItem(P + OLD, ICON);
    expect(sweepUnusedFavicons(NOW)).toBe(0);
    spy.mockRestore();
  });
});

describe('le ménage se fait tout seul, une fois par session', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('après la première icône demandée, quand l’écran a eu le temps de demander les siennes', () => {
    localStorage.setItem(P + OLD, ICON);
    localStorage.setItem(P + LIVE, ICON);
    getFavicon(LIVE);
    vi.advanceTimersByTime(FAVICON_SWEEP_DELAY_MS - 1);
    expect(localStorage.getItem(P + OLD)).toBe(ICON); // pas avant
    vi.advanceTimersByTime(1);
    expect(localStorage.getItem(P + OLD)).toBeNull();
    expect(localStorage.getItem(P + LIVE)).toBe(ICON);
  });

  it('une seule fois : une icône gardée ensuite n’est pas reprise par un second passage', () => {
    getFavicon(LIVE);
    vi.advanceTimersByTime(FAVICON_SWEEP_DELAY_MS);
    localStorage.setItem(P + OLD, ICON);
    getFavicon(LIVE);
    vi.advanceTimersByTime(FAVICON_SWEEP_DELAY_MS * 2);
    expect(localStorage.getItem(P + OLD)).toBe(ICON);
  });
});
