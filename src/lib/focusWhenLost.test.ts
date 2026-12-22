// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { focusIsLost, focusFirstIfLost, byData } from './focusWhenLost';

afterEach(() => { document.body.innerHTML = ''; });

function button(label: string, attrs: Record<string, string> = {}): HTMLButtonElement {
  const el = document.createElement('button');
  el.textContent = label;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.body.appendChild(el);
  return el;
}

describe('focusWhenLost — rendre le focus à un voisin quand son bouton a disparu', () => {
  it('le focus sur <body> est perdu ; sur un bouton présent, il ne l’est pas', () => {
    (document.activeElement as HTMLElement | null)?.blur();
    expect(focusIsLost()).toBe(true);
    button('A').focus();
    expect(focusIsLost()).toBe(false);
  });

  it('le bouton focalisé retiré de la page : le focus est perdu', () => {
    const a = button('A');
    a.focus();
    a.remove();
    expect(focusIsLost()).toBe(true);
  });

  it('donne le focus au premier candidat présent et utilisable', () => {
    const gone = document.createElement('button');
    const off = button('Off');
    off.disabled = true;
    const ok = button('OK');
    expect(focusFirstIfLost([null, undefined, gone, off, ok])).toBe(ok);
    expect(document.activeElement).toBe(ok);
  });

  it('ne vole pas un focus posé ailleurs entre-temps', () => {
    const elsewhere = button('Ailleurs');
    const target = button('Cible');
    elsewhere.focus();
    expect(focusFirstIfLost([target])).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });

  it('aucun candidat : rien ne bouge', () => {
    expect(focusFirstIfLost([null])).toBeNull();
    expect(focusIsLost()).toBe(true);
  });

  it('byData trouve une valeur avec guillemets, barres et espaces, sans sélecteur à échapper', () => {
    const odd = 'user/-/label/Le "vrai" nom';
    button('x', { 'data-cat-rename': 'user/-/label/Autre' });
    const hit = button('y', { 'data-cat-rename': odd });
    expect(byData(document.body, 'data-cat-rename', odd)).toBe(hit);
    expect(byData(document.body, 'data-cat-rename', 'absent')).toBeNull();
    expect(byData(null, 'data-cat-rename', odd)).toBeNull();
  });
});
