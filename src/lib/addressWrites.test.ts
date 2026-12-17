import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createAddressWriter } from './addressWrites';

// Safari refuse plus de 100 `history.replaceState` en 10 s : il lève alors une
// `SecurityError`. Les écritures de l'adresse passent donc par ce régulateur.
describe('createAddressWriter', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("écrit tout de suite quand rien ne presse", () => {
    const write = vi.fn(() => true);
    const w = createAddressWriter({ write });
    w.request();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('une rafale de 300 changements ne fait qu’une poignée d’écritures, et la dernière passe', () => {
    let wanted = 0;
    let shown = -1;
    const write = vi.fn(() => {
      if (shown === wanted) return false;
      shown = wanted;
      return true;
    });
    const w = createAddressWriter({ write });
    for (let i = 1; i <= 300; i++) {
      wanted = i;
      w.request();
      vi.advanceTimersByTime(30);
    }
    vi.advanceTimersByTime(5000);
    const written = write.mock.results.filter((r) => r.value === true).length;
    expect(written).toBeLessThanOrEqual(10);
    expect(shown).toBe(300);
  });

  it('un rythme soutenu reste loin de la limite de Safari sur toute fenêtre de 10 s', () => {
    let wanted = 0;
    let shown = -1;
    const at: number[] = [];
    const w = createAddressWriter({
      write: () => {
        if (shown === wanted) return false;
        shown = wanted;
        at.push(Date.now());
        return true;
      },
    });
    // 2,5 changements par seconde pendant 60 s : plus lent que le silence attendu.
    for (let i = 1; i <= 150; i++) {
      wanted = i;
      w.request();
      vi.advanceTimersByTime(400);
    }
    vi.advanceTimersByTime(5000);
    const worst = Math.max(...at.map((t) => at.filter((u) => u >= t && u < t + 10_000).length));
    expect(worst).toBeLessThanOrEqual(40);
    expect(shown).toBe(150);
  });

  it("une écriture inutile (adresse déjà juste) ne compte pas", () => {
    const noop = vi.fn(() => false);
    const w = createAddressWriter({ write: noop });
    for (let i = 0; i < 100; i++) w.request();
    expect(noop).toHaveBeenCalledTimes(100);
  });

  it("une écriture refusée par le navigateur ne remonte pas, et elle est retentée", () => {
    let fail = true;
    const write = vi.fn(() => {
      if (fail) throw new DOMException('Attempt to use history.replaceState() more than 100 times per 10 seconds', 'SecurityError');
      return true;
    });
    const w = createAddressWriter({ write });
    expect(() => w.request()).not.toThrow();
    fail = false;
    vi.advanceTimersByTime(5000);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('cesse de retenter une écriture toujours refusée', () => {
    const write = vi.fn((): boolean => { throw new Error('refusé'); });
    const w = createAddressWriter({ write });
    w.request();
    vi.advanceTimersByTime(10 * 60_000);
    expect(write.mock.calls.length).toBeLessThanOrEqual(20);
  });

  it('flush écrit tout de suite ce qui attend, même au bout de la réserve', () => {
    let wanted = 0;
    let shown = -1;
    const w = createAddressWriter({
      write: () => {
        if (shown === wanted) return false;
        shown = wanted;
        return true;
      },
    });
    for (let i = 1; i <= 50; i++) { wanted = i; w.request(); }
    expect(shown).not.toBe(50);
    w.flush();
    expect(shown).toBe(50);
  });

  it('flush ne remonte pas une erreur du navigateur', () => {
    const w = createAddressWriter({ write: () => { throw new Error('refusé'); } });
    expect(() => w.flush()).not.toThrow();
  });
});
