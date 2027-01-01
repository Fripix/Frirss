import { describe, it, expect } from 'vitest';
import { DEFAULT_SWIPE_ACTIONS, normalizeSwipeActions } from './swipeActions';

describe('normalizeSwipeActions', () => {
  it('garde un réglage valable, « rien » compris', () => {
    expect(normalizeSwipeActions({ left: 'star', right: 'none' })).toEqual({ left: 'star', right: 'none' });
    expect(normalizeSwipeActions({ left: 'read', right: 'read' })).toEqual({ left: 'read', right: 'read' });
  });

  it('un côté absent ou inconnu reprend le geste d’origine, sans toucher l’autre', () => {
    expect(normalizeSwipeActions({ left: 'star' })).toEqual({ left: 'star', right: 'readLater' });
    expect(normalizeSwipeActions({ left: 'openSource', right: 'star' })).toEqual({ left: 'read', right: 'star' });
    for (const bad of [null, undefined, 'read', 3, []]) expect(normalizeSwipeActions(bad)).toEqual(DEFAULT_SWIPE_ACTIONS);
  });
});
