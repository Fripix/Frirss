// @vitest-environment jsdom
//
// React #185 « Maximum update depth exceeded » (campagne 1.11.5-r3, lot B,
// 2 passages WebKit sur 7) : mille lignes montées, « Marquer lu au défilement »
// allumé, pendant que la file de marquages se vide. Chaque marquage change le
// compte du flux et de « Tous les flux » ; le badge relançait alors son
// « bump » par un `setState` dans un effet, même déjà allumé. Les rendus de
// 300 ms de WebKit effaçaient chaque fois le minuteur qui l'éteint : chaque
// rendu synchrone d'un marquage finissait avec une mise à jour en attente, le
// compteur de React ne retombait jamais, et le 51ᵉ marquage d'affilée levait
// l'erreur. Ici, des comptes qui changent l'un après l'autre en rendus
// synchrones (`flushSync`, comme un `set` de zustand), l'horloge avançant de
// 300 ms à chaque fois.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { flushSync } from 'react-dom';
import { useState } from 'react';
import { FeedItem } from './Sidebar';
import type { Subscription } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { count?: number }) => (o?.count !== undefined ? `${k}:${o.count}` : k) }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../stores/feedStore', () => ({
  useFeedStore: Object.assign(
    (sel: (s: unknown) => unknown) => sel({ feedErrors: {}, refreshResult: null }),
    { getState: () => ({ prefetchView: () => {} }) },
  ),
}));

const noop = () => {};
let setCount: (n: number) => void = noop;
function Harness({ start }: { start: number }) {
  const [count, set] = useState(start);
  setCount = set;
  return (
    <FeedItem
      feed={{ id: 'feed/1', title: 'B7 Mille' } as Subscription}
      isSelected={false} unreadCount={count} showFavicons={false} organizeMode={false}
      onSelect={noop} onContextMenu={noop} onOpenMenu={noop} onDragStart={noop} onDragOver={noop} onDrop={noop}
    />
  );
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('badge de non-lus : une longue suite de marquages lents', () => {
  it('cent comptes d’affilée, rendus lents : aucune boucle de mises à jour (#185)', () => {
    const real = performance.now.bind(performance);
    let shift = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => real() + shift);
    const c = render(<Harness start={1000} />);
    const errors: unknown[] = [];
    for (let i = 1; i <= 100; i++) {
      shift += 300; // un rendu de 300 ms : le minuteur de 300 ms n'a pas eu son tour
      try { flushSync(() => setCount(1000 - i)); } catch (e) { errors.push(e); break; }
    }
    expect(errors).toEqual([]);
    expect(c.container.querySelector('.unread-badge')?.textContent).toBe('900');
  });

  it('le badge s’allume au changement et s’éteint 300 ms après le dernier', () => {
    vi.useFakeTimers();
    const c = render(<Harness start={10} />);
    const badge = () => c.container.querySelector('.unread-badge')!;
    expect(badge().hasAttribute('data-bump')).toBe(false);
    act(() => { setCount(9); });
    expect(badge().hasAttribute('data-bump')).toBe(true);
    act(() => { vi.advanceTimersByTime(200); });
    act(() => { setCount(8); });
    act(() => { vi.advanceTimersByTime(200); });
    // 400 ms après le premier, 200 après le second : toujours allumé.
    expect(badge().hasAttribute('data-bump')).toBe(true);
    act(() => { vi.advanceTimersByTime(100); });
    expect(badge().hasAttribute('data-bump')).toBe(false);
    act(() => { setCount(7); });
    expect(badge().hasAttribute('data-bump')).toBe(true);
    act(() => { vi.advanceTimersByTime(300); });
    expect(badge().hasAttribute('data-bump')).toBe(false);
  });

  it('un compte qui revient de zéro s’affiche sans s’allumer (le badge renaît)', () => {
    vi.useFakeTimers();
    const c = render(<Harness start={2} />);
    act(() => { setCount(1); });
    act(() => { setCount(0); });
    expect(c.container.querySelector('.unread-badge')).toBeNull();
    act(() => { setCount(3); });
    expect(c.container.querySelector('.unread-badge')!.hasAttribute('data-bump')).toBe(false);
    act(() => { setCount(2); });
    expect(c.container.querySelector('.unread-badge')!.hasAttribute('data-bump')).toBe(true);
    act(() => { vi.advanceTimersByTime(300); });
    expect(c.container.querySelector('.unread-badge')!.hasAttribute('data-bump')).toBe(false);
  });
});
