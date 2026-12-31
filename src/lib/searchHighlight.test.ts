import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { normalizeForSearch } from './searchMatch';
import { highlight, snippet, resultSummary, NARROW_SUMMARY } from './searchHighlight';

describe('highlight', () => {
  it('rend le texte en un seul segment quand il n’y a pas de terme', () => {
    expect(highlight('Docker en 2026', [])).toEqual([{ text: 'Docker en 2026', hit: false }]);
  });

  it('marque le terme sans tenir compte de la casse', () => {
    expect(highlight('Docker en 2026', ['docker'])).toEqual([
      { text: 'Docker', hit: true },
      { text: ' en 2026', hit: false },
    ]);
  });

  it('trouve un mot accentué cherché sans accent, et rend le texte d’origine', () => {
    // La recherche compare sur du texte déplié (`normalizeForSearch`) : le
    // surlignage doit revenir aux positions du texte ORIGINAL, sinon « é »
    // décalerait tout ce qui suit.
    const segments = highlight('Une élection anticipée', ['election']);
    expect(segments).toEqual([
      { text: 'Une ', hit: false },
      { text: 'élection', hit: true },
      { text: ' anticipée', hit: false },
    ]);
  });

  it("surligne « l’IA » cherché « l'ia » sans décaler la suite", () => {
    expect(highlight('Ce que l’IA change', ["l'ia"])).toEqual([
      { text: 'Ce que ', hit: false },
      { text: 'l’IA', hit: true },
      { text: ' change', hit: false },
    ]);
  });

  it('marque chaque occurrence de chaque terme, sans jamais perdre de texte', () => {
    const texte = 'Docker et Podman, puis docker encore';
    const segments = highlight(texte, ['docker', 'podman']);
    expect(segments.map((s) => s.text).join('')).toBe(texte);
    expect(segments.filter((s) => s.hit).map((s) => s.text)).toEqual(['Docker', 'Podman', 'docker']);
  });

  it('fond deux termes qui se chevauchent en une seule marque', () => {
    const segments = highlight('autohébergement', ['auto', 'autoheberge']);
    expect(segments).toEqual([
      { text: 'autohéberge', hit: true },
      { text: 'ment', hit: false },
    ]);
  });
});

describe('snippet', () => {
  it('découpe autour de la première correspondance, entre ellipses', () => {
    const texte = `${'a'.repeat(200)} kubernetes ${'b'.repeat(200)}`;
    const extrait = snippet(texte, ['kubernetes']);
    expect(extrait).toMatch(/^…a* kubernetes b+…$/);
    expect(extrait!.length).toBeLessThan(texte.length);
  });

  /**
   * La ligne d'article coupe le résumé à DEUX lignes (`line-clamp-2`), soit
   * ~90 caractères dans un panneau de liste ordinaire. Un extrait qui centre
   * la correspondance la pousse au-delà : mesuré sur l'instance de dev le
   * 2026-09-27, 29 extraits sur 34 avaient leur terme surligné hors du cadre
   * visible — la ligne restait donc inexpliquée, ce que l'extrait devait
   * justement corriger. Le terme doit tomber dans la PREMIÈRE ligne.
   */
  it('place la correspondance dans les premiers caractères, pas au milieu', () => {
    const texte = `${'a'.repeat(400)} kubernetes ${'b'.repeat(400)}`;
    const extrait = snippet(texte, ['kubernetes'])!;
    expect(extrait.indexOf('kubernetes')).toBeLessThanOrEqual(25);
  });

  it('garde du contexte APRÈS la correspondance', () => {
    const texte = `${'a'.repeat(400)} kubernetes ${'b'.repeat(400)}`;
    const extrait = snippet(texte, ['kubernetes'])!;
    const après = extrait.slice(extrait.indexOf('kubernetes') + 'kubernetes'.length).replace(/…$/, '');
    expect(après.trim().length).toBeGreaterThan(100);
  });

  it('ne met pas d’ellipse de tête quand la correspondance ouvre le texte', () => {
    expect(snippet('kubernetes partout', ['kubernetes'])).toBe('kubernetes partout');
  });

  it('rend null quand aucun terme n’est présent', () => {
    expect(snippet('rien à voir ici', ['kubernetes'])).toBeNull();
  });
});

describe('resultSummary', () => {
  const terms = ['docker'];

  it('garde le résumé quand il porte déjà le terme', () => {
    const article = { title: '', summary: 'Un guide Docker pas à pas', content: '<p>peu importe</p>' };
    expect(resultSummary(article, terms)).toBe('Un guide Docker pas à pas');
  });

  /**
   * Même défaut que l'extrait centré, autre branche : le résumé qui porte le
   * terme était rendu tel quel, terme compris s'il tombait au-delà des deux
   * lignes visibles. Mesuré sur l'instance de dev le 2026-09-27 : 6 lignes sur
   * les 16 sans extrait avaient leur marque hors cadre (termes aux positions
   * 105, 120 et 179 pour ~90 caractères visibles).
   */
  it('recadre le résumé quand le terme y est trop loin pour rester visible', () => {
    const article = {
      title: '',
      summary: `${'x'.repeat(150)} docker ${'y'.repeat(40)}`,
      content: '<p>peu importe</p>',
    };
    const rendu = resultSummary(article, terms);
    expect(rendu.startsWith('…')).toBe(true);
    expect(rendu.toLowerCase().indexOf('docker')).toBeLessThanOrEqual(25);
  });

  it('montre un extrait du corps quand le résumé ne dit pas pourquoi la ligne est là', () => {
    const article = {
      title: '',
      summary: 'Retour d’expérience sur mon serveur maison',
      content: `<p>${'x'.repeat(120)} tout tourne sous docker compose ${'y'.repeat(120)}</p>`,
    };
    const rendu = resultSummary(article, terms);
    expect(rendu).toContain('docker compose');
    expect(rendu).not.toContain('<p>');
    expect(rendu).not.toBe(article.summary);
  });

  it('retombe sur le résumé quand rien ne correspond nulle part', () => {
    const article = { title: '', summary: 'Retour d’expérience', content: '<p>rien de pertinent</p>' };
    expect(resultSummary(article, terms)).toBe('Retour d’expérience');
  });

  it('rend le résumé tel quel hors recherche', () => {
    const article = { title: '', summary: 'Retour d’expérience', content: '<p>docker</p>' };
    expect(resultSummary(article, [])).toBe('Retour d’expérience');
  });
});

/**
 * Campagne 1.11.5-r3, tour 3, I3 : en densité Aperçu, la vignette réduit la
 * colonne du résumé à ~172 px, soit ~55 caractères sur deux lignes. Le seuil
 * fixe de 70 laissait « electrique » aux caractères 55 et 66, coupé à la
 * troisième ligne. Une ligne à vignette passe un budget plus court.
 */
describe('resultSummary — colonne étroite (ligne à vignette, I3)', () => {
  const terms = ['electrique'];
  const at = (n: number) => ({ title: '', summary: `${'x'.repeat(n)} electrique ${'y'.repeat(80)}`, content: '<p>peu importe</p>' });

  it('le terme au 56ᵉ caractère est recadré au début', () => {
    const rendu = resultSummary(at(55), terms, NARROW_SUMMARY);
    expect(rendu.startsWith('…')).toBe(true);
    expect(rendu.indexOf('electrique')).toBeLessThanOrEqual(25);
  });

  it('la même ligne sans vignette garde son résumé entier, comme avant', () => {
    expect(resultSummary(at(55), terms)).toBe(at(55).summary);
  });

  // Relecture du lot : carte de grille sur téléphone (147 px à 375 px de large),
  // mesurée dans Chromium : un terme au 40ᵉ caractère y est déjà coupé.
  it('le terme au 38ᵉ caractère est recadré lui aussi (carte de téléphone, 147 px)', () => {
    const rendu = resultSummary(at(37), terms, NARROW_SUMMARY);
    expect(rendu.startsWith('…')).toBe(true);
    expect(rendu.indexOf('electrique')).toBeLessThanOrEqual(25);
  });

  it('le terme déjà sur la première ligne reste où il est', () => {
    expect(resultSummary(at(20), terms, NARROW_SUMMARY)).toBe(at(20).summary);
  });

  it('un mot accentué cherché sans accent est recadré lui aussi, texte d’origine rendu', () => {
    const article = { title: '', summary: `${'x'.repeat(60)} électrique ${'y'.repeat(80)}`, content: '' };
    const rendu = resultSummary(article, terms, NARROW_SUMMARY);
    expect(rendu.indexOf('électrique')).toBeGreaterThan(0);
    expect(rendu.indexOf('électrique')).toBeLessThanOrEqual(25);
  });

  it('le terme absent du résumé : l’extrait du corps, comme pour une ligne large', () => {
    const article = { title: '', summary: 'Rien ici', content: `<p>${'x'.repeat(100)} voiture electrique ${'y'.repeat(100)}</p>` };
    expect(resultSummary(article, terms, NARROW_SUMMARY)).toBe(resultSummary(article, terms));
  });

  it('hors recherche, le résumé tel quel', () => {
    expect(resultSummary(at(55), [], NARROW_SUMMARY)).toBe(at(55).summary);
  });

  it('un résumé court qui porte le terme n’est pas recadré (rien à couper)', () => {
    const article = { title: '', summary: 'Une voiture electrique', content: '' };
    expect(resultSummary(article, terms, NARROW_SUMMARY)).toBe('Une voiture electrique');
  });
});

// Firefox remplace la moitié isolée d'un émoji quand il décompose un texte :
// 🔥 sortait l'article, sans rien surligner.
describe('highlight — émojis', () => {
  const real = String.prototype.normalize;
  beforeEach(() => {
    String.prototype.normalize = function firefox(this: string, form?: string) {
      return real.call(this.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD'), form);
    };
  });
  afterEach(() => { String.prototype.normalize = real; });

  it.each(['🔥', '👩🏽‍💻', '🇨🇭'])('surligne %s, et rien à côté', (emoji) => {
    expect(highlight(`Été ${emoji} chaud`, [normalizeForSearch(emoji)])).toEqual([
      { text: 'Été ', hit: false }, { text: emoji, hit: true }, { text: ' chaud', hit: false },
    ]);
  });
  it('un mot après un émoji reste à sa place', () => {
    expect(highlight('🔥 été', ['ete'])).toEqual([{ text: '🔥 ', hit: false }, { text: 'été', hit: true }]);
  });
});
