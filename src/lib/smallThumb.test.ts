// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { isSmallThumb, markSmallThumb } from './smallThumb';

// Idée de la campagne 1.9.2 : un petit logo (60 × 60, 56 × 20) recadré pour
// remplir la vignette était agrandi deux ou trois fois, donc flou.
describe('isSmallThumb', () => {
  it('une photo plus grande que la vignette reste recadrée', () => {
    expect(isSmallThumb(1200, 800, 80, 64)).toBe(false);
  });
  it('un léger agrandissement reste recadré (60 × 60 dans 80 × 64)', () => {
    expect(isSmallThumb(60, 60, 80, 64)).toBe(false);
  });
  it('un logo agrandi plus d’une fois et demie est montré à sa taille', () => {
    expect(isSmallThumb(56, 20, 80, 64)).toBe(true);
    expect(isSmallThumb(60, 60, 160, 128)).toBe(true);
  });
  // Issue #50 : la règle prenait aussi des photos, petites au milieu d'une grande carte.
  it('une photo remplit sa carte, même agrandie plus d’une fois et demie', () => {
    expect(isSmallThumb(300, 168, 480, 270)).toBe(false);
    expect(isSmallThumb(300, 168, 480, 640)).toBe(false); // carte en portrait
    expect(isSmallThumb(120, 90, 242, 136)).toBe(false);
    expect(isSmallThumb(80, 120, 242, 136)).toBe(false);
    expect(isSmallThumb(101, 20, 242, 136)).toBe(false);
    expect(isSmallThumb(100, 100, 242, 136)).toBe(true);
  });
  it('sans mesure (image pas encore là, boîte cachée), rien ne change', () => {
    expect(isSmallThumb(0, 0, 80, 64)).toBe(false);
    expect(isSmallThumb(56, 20, 0, 0)).toBe(false);
  });
});

function img(nw: number, nh: number, bw: number, bh: number): HTMLImageElement {
  const el = document.createElement('img');
  Object.defineProperties(el, {
    naturalWidth: { value: nw }, naturalHeight: { value: nh },
    clientWidth: { value: bw }, clientHeight: { value: bh },
  });
  return el;
}

describe('markSmallThumb', () => {
  it('marque le petit logo, pas la photo', () => {
    const logo = img(56, 20, 80, 64);
    markSmallThumb(logo);
    expect(logo.hasAttribute('data-small')).toBe(true);
    const photo = img(1200, 800, 80, 64);
    markSmallThumb(photo);
    expect(photo.hasAttribute('data-small')).toBe(false);
  });
});
