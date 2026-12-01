// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { forgetLegacyFavicons, writeLocal } from './localStore';

/*
 * Issue #37 : redimensionner une colonne affichait l'écran d'erreur. Le
 * stockage du navigateur était plein (icônes de flux), `localStorage.setItem`
 * levait `QuotaExceededError` au milieu d'un rendu, et rien ne le rattrapait.
 *
 * Règle : aucune écriture dans le stockage ne peut faire tomber l'application.
 * Elles passent toutes par `writeLocal`, qui ne lève jamais.
 */

/** Un stockage qui refuse dès que le total dépasse `limit` caractères. */
function fakeQuota(limit: number) {
  const real = Storage.prototype.setItem;
  return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    let used = 0;
    for (let i = 0; i < this.length; i++) {
      const k = this.key(i)!;
      if (k !== key) used += k.length + (this.getItem(k)?.length ?? 0);
    }
    if (used + key.length + value.length > limit) {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    }
    real.call(this, key, value);
  });
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('writeLocal', () => {
  it('écrit la valeur et le dit', () => {
    expect(writeLocal('frirss_sidebarWidth', '280')).toBe(true);
    expect(localStorage.getItem('frirss_sidebarWidth')).toBe('280');
  });

  it('stockage plein : ne lève pas, et dit que rien n’est écrit', () => {
    localStorage.setItem('autre_chose', 'x'.repeat(100));
    fakeQuota(100);
    expect(writeLocal('frirss_sidebarWidth', '280')).toBe(false);
    expect(localStorage.getItem('frirss_sidebarWidth')).toBeNull();
  });

  it('stockage refusé (navigation privée) : ne lève pas', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    expect(writeLocal('frirss_sidebarWidth', '280')).toBe(false);
  });

});

// Jusqu'aux bêtas de la 1.11.2, le navigateur gardait les icônes de flux dans
// ce stockage (issue #37). Le serveur les garde désormais : les anciennes
// entrées ne servent plus à rien et occupaient jusqu'au quota entier.
describe('forgetLegacyFavicons', () => {
  it('retire les icônes gardées par les versions précédentes, et leurs dates', () => {
    localStorage.setItem('frirss_favicon:https://a.example/f.php?h=1', 'data:image/png;base64,AAAA');
    localStorage.setItem('frirss_faviconChecked', '{}');
    localStorage.setItem('frirss_faviconSize', '96');
    forgetLegacyFavicons();
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it('ne touche à rien d’autre', () => {
    localStorage.setItem('frirss_viewMode', 'list');
    localStorage.setItem('frirss_favicon:https://a.example/f.php?h=1', 'x');
    forgetLegacyFavicons();
    expect(Object.keys(localStorage)).toEqual(['frirss_viewMode']);
  });

  it('stockage refusé : ne lève pas', () => {
    vi.spyOn(Storage.prototype, 'key').mockImplementation(() => { throw new Error('denied'); });
    expect(() => forgetLegacyFavicons()).not.toThrow();
  });
});

describe('aucune écriture directe dans le stockage', () => {
  const ALLOWED = new Set(['lib/localStore.ts']);
  const SRC = path.resolve(__dirname, '..');

  function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sources(full);
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
    });
  }

  it('`localStorage.setItem` ne s’écrit que dans `writeLocal`', () => {
    const offenders = sources(SRC)
      .filter((file) => !ALLOWED.has(path.relative(SRC, file).split(path.sep).join('/')))
      .filter((file) => /localStorage\s*\.\s*setItem/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC, file));
    expect(offenders).toEqual([]);
  });
});
