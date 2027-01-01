import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const css = fs.readFileSync(path.resolve(__dirname, 'index.css'), 'utf8');
const rule = (sel: string) =>
  css.match(new RegExp(`(?:^|\\n|,\\s*)${sel.replace(/[.\\]/g, '\\$&')}\\s*(?:,[^{]*)?\\{([^}]*)\\}`))?.[1] ?? '';

/*
 * Un mot sans espace — mot composé allemand, adresse en guise de titre — ne se
 * coupait nulle part : à 320 px il passait sous les boutons de la ligne puis
 * était rogné au bord, et le titre du volet (24 px gras) sortait de l'écran
 * sans défilement possible. Le corps de l'article, lui, était déjà protégé.
 */
describe('un mot trop long se coupe au lieu de déborder', () => {
  it.each(['.article-title', '.article-title-target', '.toast__message'])('%s', (sel) => {
    expect(rule(sel)).toMatch(/overflow-wrap:\s*anywhere/);
  });
});

/*
 * Dans un article écrit de droite à gauche (arabe, persan), chaque bloc porte
 * `dir="auto"` — mais la barre de citation, le retrait des listes et
 * l'alignement des cellules étaient écrits « à gauche » : la barre restait du
 * mauvais côté et les puces sortaient dans la marge.
 */
describe('le corps de l’article suit le sens de lecture', () => {
  it('citation : barre et retrait du côté où la ligne commence', () => {
    const r = rule('.article-content blockquote');
    expect(r).toMatch(/border-inline-start:/);
    expect(r).toMatch(/padding-inline-start:/);
    expect(r).not.toMatch(/(border|padding)-left:/);
  });

  it('listes : retrait du côté où la ligne commence', () => {
    const r = rule('.article-content ul');
    expect(r).toMatch(/padding-inline-start:/);
    expect(r).not.toMatch(/padding-left:/);
  });

  it('cellules : alignées au début de la ligne', () => {
    expect(rule('.article-content th')).toMatch(/text-align:\s*start/);
  });
});

// Le rideau « mise à jour » couvre tout l'écran : il partait de 80 % de sa
// taille (`fadeSlideIn`) et laissait voir les bords pendant 200 ms.
describe('rideau de mise à jour', () => {
  it('apparaît par un fondu, sans changer de taille', () => {
    const r = rule('.update-overlay');
    expect(r).toMatch(/animation:\s*backdropFadeIn/);
    expect(r).not.toMatch(/fadeSlideIn/);
  });
});

/*
 * Lecture de l'article (revue d'interface du 2026-11-30, lot B, points 2, 3 et 6
 * retenus le 2026-12-08) : la légende d'une image se lisait comme le paragraphe
 * qui la suivait, collée à lui ; un titre long finissait par un mot seul sur sa
 * dernière ligne ; les dates et sigles de certains sites sortaient soulignés en
 * pointillé (style par défaut d'`abbr[title]`).
 */
describe('lecture de l’article', () => {
  it('légende d’image : plus petite, couleur des métadonnées, détachée du texte', () => {
    const r = rule('.article-content figcaption');
    expect(r).toMatch(/font-size:\s*0\.85em/);
    expect(r).toMatch(/color:\s*var\(--reading-meta\)/);
    expect(r).toMatch(/margin-bottom:/);
  });

  it('titre de l’article : lignes équilibrées, mot trop long coupé', () => {
    const r = rule('.reading-title');
    expect(r).toMatch(/text-wrap:\s*balance/);
    expect(r).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it('abréviations et dates : pas de pointillé', () => {
    expect(rule('.article-content abbr')).toMatch(/text-decoration:\s*none/);
  });
});

/*
 * Idées de la campagne 1.9.2. Une vidéo à attributs `width`/`height` rétrécissait
 * en largeur et gardait sa hauteur : bandes noires au-dessus et au-dessous.
 * L'iframe, elle, n'a pas de format propre : `height: auto` l'écraserait à 150 px.
 * Un petit logo marqué par `markSmallThumb` s'affiche à sa taille, pas agrandi.
 */
describe('médias à leur format', () => {
  it('vidéo : la hauteur suit la largeur', () => {
    expect(rule('.article-content video')).toMatch(/height:\s*auto/);
    expect(rule('.article-content iframe')).not.toMatch(/height:\s*auto/);
  });
  it('petit logo en vignette : à sa taille, centré', () => {
    const m = css.match(/\.article-row__thumb img\[data-small\][^{]*\{([^}]*)\}/);
    expect(m?.[1]).toMatch(/object-fit:\s*scale-down/);
    expect(css).toMatch(/\.article-card__thumb img\[data-small\]/);
  });
});

/*
 * `<dialog open>` d'un article : le navigateur en faisait une boîte flottante,
 * opaque et sans place réservée, posée sur le paragraphe suivant.
 */
describe('un <dialog> d’article reste dans le texte', () => {
  const r = rule('.article-content dialog');
  it('prend sa place dans le fil, aux couleurs du thème', () => {
    expect(r).toMatch(/position:\s*static/);
    expect(r).toMatch(/color:\s*inherit/);
    expect(r).toMatch(/background:\s*none/);
  });
  it('fermé, il reste caché : la règle ne touche pas à `display`', () => {
    expect(r).not.toMatch(/display|visibility/);
  });
});

/*
 * Téléphone couché (240 px de haut) : la question « Tout lu » et ses quatre
 * choix dépassaient l'écran des deux côtés, titre et boutons hors d'atteinte.
 */
describe('une question plus haute que l’écran', () => {
  it('se limite à sa place et défile', () => {
    expect(rule('.confirm-dialog')).toMatch(/max-height:\s*100%/);
    expect(rule('.confirm-dialog')).toMatch(/overflow-y:\s*auto/);
  });

  it('garde ses boutons en vue', () => {
    expect(rule('.confirm-dialog__actions')).toMatch(/position:\s*sticky/);
  });

  it('un choix atteint au clavier ne reste pas sous les boutons, et un long mot ne la fait pas défiler en largeur', () => {
    expect(rule('.confirm-dialog')).toMatch(/scroll-padding-bottom:\s*\d+px/);
    expect(rule('.confirm-dialog')).toMatch(/overflow-wrap:\s*anywhere/);
  });
});

/*
 * iOS : un appui long sur un bouton sans texte sélectionne celui de la page,
 * avec sa bulle « Copier », par-dessus le menu qui s'ouvre. Vu sur la barre du
 * bas d'un article, où l'étoile, l'horloge et « Traduire » se maintiennent.
 */
describe('un appui long n’y sélectionne pas le texte de la page (iOS)', () => {
  it.each(['.sidebar-feed-item', '.sidebar-category-row', '.sidebar-filter-row', '.article-row', '.reading-bottombar'])('%s', (sel) => {
    const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sels]) => sels.replace(/\/\*[\s\S]*?\*\//g, '').split(',').some((x) => x.trim() === sel));
    const all = blocks.map((b) => b[2]).join();
    expect(all).toMatch(/-webkit-touch-callout:\s*none/);
    expect(all).toMatch(/-webkit-user-select:\s*none/);
  });
});

/*
 * Au doigt, tout bouton fait 40 px de haut. Le nom du flux, au-dessus du titre,
 * en est un : il agrandissait l'en-tête de 24 px, et l'article tombait d'autant
 * à la fin d'un balayage, sous un aperçu où ce nom est du texte. Sa zone de
 * toucher déborde donc de la ligne sans l'agrandir.
 */
describe('le nom du flux au doigt', () => {
  const coarse = css.slice(css.indexOf('@media (pointer: coarse) {\n  button {'));
  const r = coarse.match(/\n\s*\.source-link\s*\{([^}]*)\}/)?.[1] ?? '';
  it('n’a pas la hauteur minimale d’un bouton', () => {
    expect(r).toMatch(/min-height:\s*0/);
  });
  it('garde 40 px à toucher : 16 de texte, et un retrait que la marge rend', () => {
    const pad = Number(r.match(/padding-block:\s*(\d+)px/)?.[1]);
    expect(16 + 2 * pad).toBeGreaterThanOrEqual(40);
    expect(Number(r.match(/margin-block:\s*-(\d+)px/)?.[1])).toBe(pad);
  });
});
