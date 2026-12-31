import { describe, it, expect } from 'vitest';
import { expectLinearCpu } from '../../server/test/workMeasures';
import { escapeAttributeMarkup } from './tagAttributes';
import { previewText } from './articlePreview';
import { extractImageFromContent } from './articleThumbnail';

// The Verge met du HTML brut dans le texte alternatif de ses photos : la balise
// s'arrêtait au premier « > », l'aperçu montrait du code et la vignette manquait.
const VERGE = '<figure><img alt="Photo of <em>The Bear</em> season 5 > all" data-caption=\'<a href="https://e.org">x</a>\' src="https://e.org/p.jpg?a=1&amp;b=2" /></figure><p>The show returns.</p>';

describe('des chevrons dans un attribut', () => {
  it('l’aperçu commence par le texte', () => {
    expect(previewText(VERGE)).toBe('The show returns.');
  });
  it('la vignette est trouvée', () => {
    expect(extractImageFromContent(VERGE)).toBe('https://e.org/p.jpg?a=1&b=2');
  });
  it('un HTML ordinaire est rendu tel quel, le même objet', () => {
    const html = '<p class="a">un < deux, "x" > y</p><a href="u">z</a><p title=l\'eau>q</p>';
    expect(escapeAttributeMarkup(html)).toBe(html);
  });
  it('un guillemet jamais fermé n’avale pas la suite', () => {
    const html = '<p title="oups>Un <b>texte</b></p><p>deux</p>';
    expect(escapeAttributeMarkup(html)).toBe(html);
    expect(escapeAttributeMarkup('<a title=">un</a><p class="b">deux</p>')).toContain('<p class="b">deux</p>');
  });
  it('reste linéaire', () => {
    expectLinearCpu(escapeAttributeMarkup, (n) => '<img alt="<b'.repeat(n), 20_000);
    expectLinearCpu(escapeAttributeMarkup, (n) => '<img alt="<b>" a '.repeat(n), 20_000);
    expectLinearCpu(escapeAttributeMarkup, (n) => `<img alt="<b>" ${'a '.repeat(n)}`, 40_000);
  });
});
