// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';
import SwipeableArticleRow from './SwipeableArticleRow';
import { swipeSide } from './swipeSide';
import type { Article } from '../../types';
import { READ_LATER_LABEL } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import SwipeSettings from '../Preferences/SwipeSettings';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const article = (over: Partial<Article> = {}) => ({ id: 'a', title: 'T', read: false, starred: false, labels: [], ...over }) as Article;
const handlers = () => ({ toggleRead: vi.fn(), toggleReadLater: vi.fn(), toggleStar: vi.fn() });
const t = ((k: string) => k) as never;
const at = (x: number) => ({ touches: [{ clientX: x, clientY: 100 }] });
/** Un doigt posé en 150, glissé jusqu'à `to` ; rend l'étiquette révélée en route. */
function swipe(el: Element, to: number) {
  fireEvent.touchStart(el, at(150));
  for (let i = 1; i <= 10; i++) fireEvent.touchMove(el, at(150 + ((to - 150) * i) / 10));
  const shown = document.querySelector('[data-swipe-action]')?.textContent ?? null;
  fireEvent.touchEnd(el);
  return shown;
}

afterEach(cleanup);

describe('l’action choisie pour un côté', () => {
  it.each([
    ['read', article(), 'swipe.read', 'toggleRead'],
    ['read', article({ read: true }), 'swipe.unread', 'toggleRead'],
    ['readLater', article(), 'swipe.readLater', 'toggleReadLater'],
    ['readLater', article({ labels: [READ_LATER_LABEL] }), 'swipe.removeReadLater', 'toggleReadLater'],
    ['star', article(), 'swipe.star', 'toggleStar'],
    ['star', article({ starred: true }), 'swipe.removeReadLater', 'toggleStar'],
  ] as const)('%s : dit ce qu’elle fera, puis le fait', (action, a, label, call) => {
    const h = handlers();
    const side = swipeSide(action, a, h, t)!;
    expect(side.label).toBe(label);
    side.run();
    expect(h[call]).toHaveBeenCalledExactlyOnceWith(a);
  });

  it('« rien » : aucune action', () => {
    expect(swipeSide('none', article(), handlers(), t)).toBeUndefined();
  });
});

describe('la ligne', () => {
  it('le même favori des deux côtés, avec son étoile', () => {
    const h = handlers();
    const side = swipeSide('star', article(), h, t);
    render(<SwipeableArticleRow left={side} right={side}><p>row</p></SwipeableArticleRow>);
    expect(swipe(screen.getByText('row'), 20)).toBe('swipe.star');
    expect(swipe(screen.getByText('row'), 280)).toBe('swipe.star');
    expect(h.toggleStar).toHaveBeenCalledTimes(2);
  });

  it('un côté sans action ne bouge pas et ne révèle rien ; l’autre marche toujours', () => {
    const h = handlers();
    render(<SwipeableArticleRow right={swipeSide('read', article(), h, t)}><p>row</p></SwipeableArticleRow>);
    const row = screen.getByText('row');
    fireEvent.touchStart(row, at(150));
    fireEvent.touchMove(row, at(100));
    fireEvent.touchMove(row, at(20));
    expect(row.parentElement!.style.transform).toBe('translateX(0px)');
    fireEvent.touchEnd(row);
    expect(h.toggleRead).not.toHaveBeenCalled();
    expect(swipe(row, 280)).toBe('swipe.read');
    expect(h.toggleRead).toHaveBeenCalledOnce();
  });

  it('parti du côté actif puis revenu de l’autre : rien', () => {
    const h = handlers();
    render(<SwipeableArticleRow right={swipeSide('read', article(), h, t)}><p>row</p></SwipeableArticleRow>);
    const row = screen.getByText('row');
    fireEvent.touchStart(row, at(150));
    for (const x of [200, 280, 150, 40]) fireEvent.touchMove(row, at(x));
    fireEvent.touchEnd(row);
    expect(h.toggleRead).not.toHaveBeenCalled();
  });
});

describe('le réglage', () => {
  beforeEach(() => { localStorage.clear(); useUiStore.setState({ swipeActions: { left: 'read', right: 'readLater' } }); });

  it('chaque côté a son choix, enregistré sans toucher l’autre', () => {
    render(<SwipeSettings />);
    const right = screen.getByRole('radiogroup', { name: 'preferences.swipe.right' });
    fireEvent.click([...right.querySelectorAll('button')].find((b) => b.textContent === 'preferences.swipe.star')!);
    expect(useUiStore.getState().swipeActions).toEqual({ left: 'read', right: 'star' });
    expect(JSON.parse(localStorage.getItem('frirss_swipeActions')!)).toEqual({ left: 'read', right: 'star' });
  });

  it('reçu d’un autre appareil : remis en forme', () => {
    useUiStore.getState().applyServerPrefs({ swipeActions: { left: 'none', right: 'inconnu' } } as never);
    expect(useUiStore.getState().swipeActions).toEqual({ left: 'none', right: 'readLater' });
  });
});
