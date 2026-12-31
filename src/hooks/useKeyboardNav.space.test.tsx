// @vitest-environment jsdom
//
// Barre d'espace : l'article descend, puis le suivant s'ouvre.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';

const store = vi.hoisted(() => ({ selectedArticle: { id: 'a1' } as { id: string } | null, selectedFeed: null, articles: [], toggleStar: vi.fn() }));
vi.mock('../stores/feedStore', () => ({
  useFeedStore: Object.assign((sel: (s: unknown) => unknown) => sel(store), { getState: () => store }),
}));

import { useKeyboardNav } from './useKeyboardNav';
import { PAGE_ARTICLE_EVENT } from '../lib/pageArticle';
import { useUiStore } from '../stores/uiStore';

const paged = vi.fn();
const onPage = (e: Event) => paged((e as CustomEvent).detail);
function Harness() { useKeyboardNav(); return <><button>Favori</button><a href="#x">lien</a><input aria-label="champ" /><video data-testid="v" /></>; }
const space = (el: Element, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true, ...init });
  fireEvent(el, e);
  return e.defaultPrevented;
};

beforeEach(() => {
  localStorage.clear(); paged.mockClear();
  useUiStore.getState().resetShortcuts();
  store.selectedArticle = { id: 'a1' };
  window.addEventListener(PAGE_ARTICLE_EVENT, onPage);
});
afterEach(() => { cleanup(); window.removeEventListener(PAGE_ARTICLE_EVENT, onPage); });

describe('barre d’espace', () => {
  it('article ouvert : une page plus bas, plus haut avec Maj, et la répétition se dit', () => {
    render(<Harness />);
    expect(space(document.body)).toBe(true);
    space(document.body, { shiftKey: true });
    space(document.body, { repeat: true });
    expect(paged.mock.calls.map((c) => c[0])).toEqual([{ up: false, repeat: false }, { up: true, repeat: false }, { up: false, repeat: true }]);
  });

  it('sans article, dans un champ ou avec ⌘ / Ctrl / Alt : la touche reste au navigateur', () => {
    const c = render(<Harness />);
    expect(space(c.getByRole('textbox'))).toBe(false);
    expect(space(document.body, { ctrlKey: true })).toBe(false);
    store.selectedArticle = null;
    expect(space(document.body)).toBe(false);
    expect(paged).not.toHaveBeenCalled();
  });

  it('un bouton atteint au clavier, une vidéo : Espace reste à eux', () => {
    const c = render(<Harness />);
    const b = c.getByRole('button');
    fireEvent.keyDown(document.body, { key: 'Tab' });
    b.focus();
    expect(space(b)).toBe(false);
    expect(space(c.getByTestId('v'))).toBe(false);
    expect(paged).not.toHaveBeenCalled();
  });

  // Le focus reste sur le bouton cliqué : Espace le pressait de nouveau.
  it('un bouton cliqué à la souris ne la retient pas', () => {
    const c = render(<Harness />);
    const b = c.getByRole('button');
    fireEvent.pointerDown(b); b.focus();
    expect(space(b)).toBe(true);
    expect(document.activeElement).not.toBe(b); // au relâchement, rien n'est pressé
    expect(paged).toHaveBeenCalledTimes(1);
  });

  it('un bouton rejoint par les flèches après un clic garde Espace', () => {
    const c = render(<Harness />);
    fireEvent.pointerDown(document.body);
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    const b = c.getByRole('button'); b.focus();
    expect(space(b)).toBe(false);
    expect(paged).not.toHaveBeenCalled();
  });

  it('donnée à une action par un ancien réglage : cette action garde la touche', () => {
    useUiStore.setState({ shortcuts: { ...useUiStore.getState().shortcuts, toggleStar: ' ' } });
    render(<Harness />);
    space(document.body);
    expect(store.toggleStar).toHaveBeenCalledTimes(1);
    expect(paged).not.toHaveBeenCalled();
  });
});
