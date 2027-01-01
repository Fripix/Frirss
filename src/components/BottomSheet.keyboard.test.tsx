// @vitest-environment jsdom
//
// Le clavier d'un téléphone recouvre le bas de la page sans la raccourcir : une
// feuille avec un champ (renommer un flux, une étiquette) passait dessous.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act, screen } from '@testing-library/react';
import BottomSheet from './BottomSheet';

class Viewport extends EventTarget { height = 800; offsetTop = 0; scale = 1; }
let viewport: Viewport;
const change = (next: Partial<Viewport>) => act(() => { Object.assign(viewport, next); viewport.dispatchEvent(new Event('resize')); });
const sheet = () => screen.getByRole('dialog');

beforeEach(() => {
  viewport = new Viewport();
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  render(<BottomSheet open onClose={() => {}} title="Renommer"><input aria-label="nom" /><button>x</button></BottomSheet>);
  sheet().parentElement!.getBoundingClientRect = () => ({ top: 0, bottom: 800, height: 800 }) as DOMRect;
});
afterEach(() => { cleanup(); delete (window as unknown as Record<string, unknown>).visualViewport; });

describe('BottomSheet — clavier ouvert', () => {
  it('un champ de la feuille a le focus : elle se pose sur le clavier, à la hauteur qui reste, puis redescend', () => {
    screen.getByRole('textbox').focus();
    change({ height: 460 });
    expect(sheet().style.bottom).toBe('340px');
    expect(sheet().style.maxHeight).toBe('436px');
    change({ offsetTop: 100 }); // iOS a fait remonter la page pour montrer le champ
    expect(sheet().style.bottom).toBe('240px');
    change({ height: 800, offsetTop: 0 });
    expect(sheet().style.bottom).toBe('');
  });

  it('sans champ focalisé, page agrandie au pincement, ou simple barre du navigateur : rien ne bouge', () => {
    change({ height: 460 });
    expect(sheet().style.bottom).toBe('');
    screen.getByRole('textbox').focus();
    change({ height: 460, scale: 1.7 });
    expect(sheet().style.bottom).toBe('');
    change({ height: 740, scale: 1 });
    expect(sheet().style.bottom).toBe('');
  });
});
