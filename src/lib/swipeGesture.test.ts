import { describe, it, expect } from 'vitest';
import { createVelocityTracker, rubberBand, releaseDuration, swipeOutcome } from './swipeGesture';

/*
 * Les gestes ne lisaient que la distance : un coup de pouce vif mais court ne
 * changeait pas d'article et ne fermait pas le tiroir, et le relâcher durait
 * toujours autant, que le doigt soit parti vite ou non. Ce module porte les
 * trois calculs que partagent l'article, le tiroir et la feuille du bas.
 */
describe('createVelocityTracker — vitesse du doigt en fin de geste', () => {
  it('rend la vitesse des 100 dernières millisecondes, en px/ms', () => {
    const v = createVelocityTracker();
    v.add(0, 0);
    v.add(10, 300);   // lent d'abord…
    v.add(60, 350);   // …puis vif : 50 px en 50 ms
    v.add(110, 400);
    expect(v.velocity()).toBeCloseTo(1, 1);
  });

  it('est signée : négative vers la gauche', () => {
    const v = createVelocityTracker();
    v.add(100, 0);
    v.add(40, 60);
    expect(v.velocity()).toBeCloseTo(-1, 1);
  });

  it('vaut zéro sans mouvement mesurable', () => {
    const v = createVelocityTracker();
    expect(v.velocity()).toBe(0);
    v.add(50, 0);
    expect(v.velocity()).toBe(0);
  });

  // Le doigt s'est arrêté avant de se lever : ce n'est plus un lancer.
  it('retombe à zéro quand le doigt s’est immobilisé avant de se lever', () => {
    const v = createVelocityTracker();
    v.add(0, 0);
    v.add(100, 50);
    expect(v.velocity(400)).toBe(0);
  });
});

describe('rubberBand — résistance au-delà d’une limite', () => {
  it('suit le doigt de moins en moins, sans jamais atteindre la largeur', () => {
    const a = rubberBand(50, 320);
    const b = rubberBand(150, 320);
    const c = rubberBand(2000, 320);
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(50);
    expect(b - a).toBeLessThan(100 * 0.55);
    expect(c).toBeLessThan(320);
  });

  it('garde le sens du geste', () => {
    expect(rubberBand(-80, 320)).toBe(-rubberBand(80, 320));
    expect(rubberBand(0, 320)).toBe(0);
  });
});

describe('releaseDuration — durée du relâcher', () => {
  it('un lancer rapide finit vite, sans descendre sous le plancher', () => {
    expect(releaseDuration(200, 2)).toBe(160);
  });

  it('un geste lent prend le temps maximal', () => {
    expect(releaseDuration(300, 0.1)).toBe(300);
    expect(releaseDuration(300, 0)).toBe(300);
  });

  it('entre les deux, la durée suit la distance restante et la vitesse', () => {
    expect(releaseDuration(200, 1)).toBe(200);
  });
});

describe('swipeOutcome — le geste est-il validé ?', () => {
  const base = { width: 320 };

  it('validé par la distance, comme avant', () => {
    expect(swipeOutcome({ ...base, dx: -80, velocity: 0 })).toBe(-1);
    expect(swipeOutcome({ ...base, dx: 80, velocity: 0 })).toBe(1);
  });

  it('validé par un coup vif et court', () => {
    expect(swipeOutcome({ ...base, dx: -30, velocity: -0.6 })).toBe(-1);
  });

  it('pas validé par un tremblement : il faut un minimum de course', () => {
    expect(swipeOutcome({ ...base, dx: -10, velocity: -0.9 })).toBe(0);
  });

  it('pas validé par un geste court et lent', () => {
    expect(swipeOutcome({ ...base, dx: -40, velocity: -0.1 })).toBe(0);
  });

  // Tiré loin, puis ramené d'un coup dans l'autre sens : on a changé d'avis.
  it('annulé quand le doigt repart en sens inverse', () => {
    expect(swipeOutcome({ ...base, dx: -120, velocity: 0.5 })).toBe(0);
  });
});
