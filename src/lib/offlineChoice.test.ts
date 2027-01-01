import { describe, it, expect } from 'vitest';
import {
  DAY_MS, droppedByChoice, isFeedKept, normalizeOfflineDays, normalizeOfflineExcluded, retentionDays,
} from './offlineChoice';
import { UNCATEGORIZED } from './sidebarOrder';
import type { Subscription } from '../types';

const feed = (category?: string) => ({ id: 'feed/1', title: 'F', categories: category ? [{ id: category, label: category }] : [] }) as Subscription;

describe('ce qui est téléchargé', () => {
  it('tout, tant que rien n’est écarté ; une catégorie inconnue du choix aussi', () => {
    expect(isFeedKept(feed('user/-/label/Tech'), [])).toBe(true);
    expect(isFeedKept(feed('user/-/label/Nouvelle'), ['user/-/label/Tech'])).toBe(true);
  });
  it('ni une catégorie écartée, ni les flux sans catégorie quand ils le sont', () => {
    expect(isFeedKept(feed('user/-/label/Tech'), ['user/-/label/Tech'])).toBe(false);
    expect(isFeedKept(feed(), [UNCATEGORIZED])).toBe(false);
    expect(isFeedKept(feed(), ['user/-/label/Tech'])).toBe(true);
  });
});

// Le stockage du navigateur survit au code, et se modifie à la main.
describe('relu du stockage', () => {
  it.each([[7, 7], [90, 90], [45, 30], ['7', 30], [null, 30]])('durée %s → %s', (stored, kept) => {
    expect(normalizeOfflineDays(stored)).toBe(kept);
  });
  it('catégories écartées : rien d’illisible ne passe', () => {
    expect(normalizeOfflineExcluded({ 1: ['a', 3, 'b'], 2: 'a', 3: [] })).toEqual({ 1: ['a', 'b'] });
    expect(normalizeOfflineExcluded(['a'])).toEqual({});
    expect(normalizeOfflineExcluded(null)).toEqual({});
  });
});

describe('ce que la durée choisie ne garde plus', () => {
  const now = 1_000 * DAY_MS;
  const article = (days: number) => ({ published: now - days * DAY_MS });
  it('sous 30 jours : tout ce qui est plus vieux', () => {
    expect(droppedByChoice(article(8), 7, now, now - DAY_MS)).toBe(true);
    expect(droppedByChoice(article(6), 7, now, now - DAY_MS)).toBe(false);
  });
  it('à 30 jours, un article qui vieillit garde son article complet, comme avant', () => {
    expect(droppedByChoice(article(30.5), 30, now, now - DAY_MS)).toBe(false);
  });
  it('de 90 à 30 jours : ce que 30 jours n’aurait jamais pris s’en va', () => {
    expect(droppedByChoice(article(60), 30, now, now - DAY_MS)).toBe(true);
  });
  it('l’article complet reste au moins 30 jours, et autant que la durée choisie', () => {
    expect([7, 30, 90].map((d) => retentionDays(d as 7))).toEqual([30, 30, 90]);
  });
});
