import { describe, it, expect } from 'vitest';
import { extractImageFromContent, sourceInitial } from './articleThumbnail';

describe('extractImageFromContent', () => {
  it('returns the first <img> src', () => {
    expect(extractImageFromContent('<p>hi</p><img src="https://x/a.jpg">')).toBe('https://x/a.jpg');
  });
  it('handles single quotes', () => {
    expect(extractImageFromContent("<img src='https://x/b.png' alt='x'>")).toBe('https://x/b.png');
  });
  it('returns null when there is no image', () => {
    expect(extractImageFromContent('<p>no image here</p>')).toBeNull();
  });
  it('returns null for empty input', () => {
    expect(extractImageFromContent('')).toBeNull();
  });
  // Lue dans le HTML brut, la valeur garde ses entités : `&amp;` partait tel
  // quel au serveur, et les vignettes de Reddit (URL signée) ne chargeaient pas.
  it('decodes the HTML entities of the src', () => {
    const html = '<img src="https://preview.redd.it/a.jpeg?width=140&amp;height=87&amp;s=b36">';
    expect(extractImageFromContent(html)).toBe('https://preview.redd.it/a.jpeg?width=140&height=87&s=b36');
  });
});

describe('sourceInitial', () => {
  it('returns the uppercased first letter', () => {
    expect(sourceInitial('MacGeneration')).toBe('M');
  });
  it('trims leading whitespace', () => {
    expect(sourceInitial('  the verge')).toBe('T');
  });
  it('falls back to ? for empty', () => {
    expect(sourceInitial('')).toBe('?');
  });
});

// `nom[0]` ne prend que la moitié d'un emoji (paire de substitution) : un flux
// nommé « 🚀 Tech » affichait « \uFFFD » dans sa pastille.
describe('sourceInitial — noms qui ne commencent pas par une lettre simple', () => {
  it('garde entier un emoji en tête de nom', () => {
    expect(sourceInitial('🚀 Tech')).toBe('🚀');
  });

  it('ignore les espaces en tête', () => {
    expect(sourceInitial('  tech')).toBe('T');
  });
});
