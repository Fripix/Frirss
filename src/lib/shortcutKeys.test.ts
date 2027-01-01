import { describe, it, expect } from 'vitest';
import { shortcutRefusal, shortcutKey } from './shortcutKeys';

const shortcuts = {
  nextArticle: 'ArrowDown', prevArticle: 'ArrowUp', openArticle: 'ArrowRight',
  markRead: 'r', toggleStar: 'd',
};

describe('shortcutRefusal', () => {
  it.each(['F1', 'F5', 'F12', 'Tab', ' ', 'Enter', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock', '/', "'", '?'])(
    'refuses %j: the browser, the system or the help sheet owns it',
    (key) => {
      expect(shortcutRefusal(key, 'markRead', shortcuts)).toEqual({ reason: 'reserved' });
    },
  );

  // Début, Fin, PgPréc, PgSuiv font défiler la page : seules les flèches sont
  // exemptées de la règle (campagne 1.9.0, L-21).
  it.each(['Home', 'End', 'PageUp', 'PageDown'])(
    'refuses %j: the browser scrolls the page with it',
    (key) => {
      expect(shortcutRefusal(key, 'markRead', shortcuts)).toEqual({ reason: 'reserved' });
    },
  );

  // Un même nom pour plusieurs touches (^, ¨, `) : « DEAD » s'enregistrait, et
  // n'importe quel accent déclenchait ensuite l'action.
  it.each(['Dead', 'Compose', 'Process', 'Unidentified'])(
    'refuses %j: the name of no single key',
    (key) => {
      expect(shortcutRefusal(key, 'markRead', shortcuts)).toEqual({ reason: 'reserved' });
    },
  );

  // `''` veut dire « aucune touche » : un événement sans nom de touche ne l'est pas.
  it('refuses an event without a key name', () => {
    expect(shortcutRefusal('', 'markRead', { ...shortcuts, toggleStar: '' })).toEqual({ reason: 'reserved' });
  });

  it.each(['é', 'ü', '^', '`', '¨', 'd', 'p', 'u', 'ö'])('accepts the character %j', (key) => {
    expect(shortcutRefusal(key, 'toggleStar', shortcuts)).toBeNull();
  });

  it('refuses a key another action already has, and names that action', () => {
    expect(shortcutRefusal('d', 'markRead', shortcuts)).toEqual({ reason: 'taken', action: 'toggleStar' });
  });

  it('accepts the key the action already has', () => {
    expect(shortcutRefusal('r', 'markRead', shortcuts)).toBeNull();
  });

  it.each(['ArrowLeft', 'ArrowDown', 'x', 'F', 'Backspace'])('accepts %j', (key) => {
    const own = key === 'ArrowDown' ? 'nextArticle' : 'markRead';
    expect(shortcutRefusal(key, own, shortcuts)).toBeNull();
  });

  it('does not mistake F13+ or a letter F for a function key', () => {
    expect(shortcutRefusal('F13', 'markRead', shortcuts)).toBeNull();
    expect(shortcutRefusal('f', 'markRead', shortcuts)).toBeNull();
  });
});

// Discussion #40 : la casse d'une lettre suit la touche Maj, pas le verrouillage
// des majuscules — sinon, verrou allumé, un simple `a` valait Maj+A (« Tout
// marquer comme lu ») et tous les raccourcis en minuscule se taisaient.
describe('shortcutKey', () => {
  it('rend la lettre en majuscule avec Maj, en minuscule sans, quel que soit le verrou', () => {
    expect(shortcutKey({ key: 'A', shiftKey: true })).toBe('A');
    expect(shortcutKey({ key: 'a', shiftKey: true })).toBe('A');
    expect(shortcutKey({ key: 'A', shiftKey: false })).toBe('a');
    expect(shortcutKey({ key: 'a', shiftKey: false })).toBe('a');
    expect(shortcutKey({ key: 'É', shiftKey: false })).toBe('é');
  });
  it('laisse telles quelles les touches qui ne sont pas une lettre', () => {
    for (const key of ['ArrowDown', 'Escape', '?', '1', '!', ' ', 'ß', 'Enter']) {
      expect(shortcutKey({ key, shiftKey: true })).toBe(key);
      expect(shortcutKey({ key, shiftKey: false })).toBe(key);
    }
  });
});
