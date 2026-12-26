// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeArticleBody } from './sanitizeHtml';

/** Le HTML seul du corps assaini. */
const bodyHtml = (...args: Parameters<typeof sanitizeArticleBody>): string => sanitizeArticleBody(...args).html;

/*
 * Carte de lien Ghost de selfh.st dans l'article complet (campagne 1.11.5-r2,
 * N1) : Readability retire les classes `kg-bookmark-*`, l'icône du site gardait
 * sa taille d'origine (jusqu'à 300 px) et la carte montait à 700 px. La figure
 * reçoit `link-card` d'après sa structure, et `index.css` borne l'icône et la
 * vignette sous cette classe.
 */
const body = (html: string) => {
  const box = document.createElement('div');
  box.innerHTML = bodyHtml(html, Infinity);
  return box;
};
const cards = (html: string) => body(html).querySelectorAll('figure.link-card');

const CARD = (
  meta = '<img src="i.png" alt=""><span>Site</span><span>Auteur</span>',
  thumb = '<div><img src="t.jpg" alt=""></div>',
  desc = '<div>Desc</div>',
) =>
  `<figure><a href="https://x.test/a"><div><div>Titre</div>${desc}<div>${meta}</div></div>${thumb}</a></figure>`;

describe('carte de lien sans classes : marquée pour le CSS', () => {
  it('la figure de la carte reçoit link-card (anomalie N1)', () => {
    const el = cards(CARD());
    expect(el).toHaveLength(1);
    expect(el[0].querySelector('a > div:first-child img')?.getAttribute('src')).toBe('i.png');
  });
  it('carte sans vignette', () => expect(cards(CARD(undefined, ''))).toHaveLength(1));
  it('carte sans icône ni source', () => expect(cards(CARD('<span>Site</span>'))).toHaveLength(1));
  it('carte sans description', () => expect(cards(CARD(undefined, undefined, ''))).toHaveLength(1));
  it('plusieurs cartes d’affilée', () => expect(cards(CARD() + CARD() + CARD())).toHaveLength(3));
  it('carte Ghost avec légende (figcaption en dernier) : marquée aussi', () => {
    const el = cards(CARD().replace('</figure>', '<figcaption>Ma légende</figcaption></figure>'));
    expect(el).toHaveLength(1);
    expect(el[0].querySelector('figcaption')?.textContent).toBe('Ma légende');
  });
  it('l’arbre n’est pas modifié (même image, même lien)', () => {
    const out = body(CARD());
    expect(out.querySelectorAll('img')).toHaveLength(2);
    expect(out.querySelector('figure > a[href="https://x.test/a"]')).not.toBeNull();
  });
});

describe('ce qui n’est pas une carte n’est pas marqué', () => {
  it('image ordinaire dans une figure légendée', () =>
    expect(cards('<figure><img src="a.jpg"><figcaption>Légende</figcaption></figure>')).toHaveLength(0));
  it('image liée : figure > a > img', () =>
    expect(cards('<figure><a href="/x"><img src="a.jpg"></a></figure>')).toHaveLength(0));
  it('image liée avec légende', () =>
    expect(cards('<figure><a href="/x"><img src="a.jpg"></a><figcaption>c</figcaption></figure>')).toHaveLength(0));
  it('photo liée dont la légende est un div : pas une carte, la photo n’est pas réduite à une icône', () => {
    expect(
      cards('<figure><a href="/x"><div><div><img src="photo.jpg"></div><div>Légende</div></div></a></figure>'),
    ).toHaveLength(0);
  });
  it('émoji et icône dans un paragraphe', () =>
    expect(cards('<p>Salut <img src="e.png"> <a href="/x"><img src="i.png"></a></p>')).toHaveLength(0));
  it('galerie de figures', () =>
    expect(cards('<div><figure><img src="1.jpg"></figure><figure><img src="2.jpg"></figure></div>')).toHaveLength(0));
  it('bloc de liens hors figure (carte d’un autre site)', () =>
    expect(cards('<div><a href="/x"><div><div>T</div><div>D</div></div><div><img src="t.jpg"></div></a></div>')).toHaveLength(0));
  it('lien qui porte aussi une image ou du texte directs', () => {
    expect(cards('<figure><a href="/x"><div><div>T</div><div>D</div></div><img src="t.jpg"></a></figure>')).toHaveLength(0);
    expect(cards('<figure><a href="/x"><div><div>T</div><div>D</div></div>texte</a></figure>')).toHaveLength(0);
  });
  it('figure avec le lien et autre chose', () =>
    expect(cards('<figure><a href="/x"><div><div>T</div><div>D</div></div></a><p>texte</p></figure>')).toHaveLength(0));
  it('vidéo ou iframe dans une figure', () =>
    expect(cards('<figure><iframe src="https://example.org/v"></iframe></figure>')).toHaveLength(0));
});

describe('index.css : la carte est bornée', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../styles/index.css'), 'utf8');
  const block = (sel: string) =>
    css.match(new RegExp(`\\n${sel.replace(/[.>~+()]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
  it('la ligne de source a une règle sans :has() (navigateur sans :has)', () => {
    expect(block('.article-content .link-card > a > div:first-child > div:nth-child(3)')).toMatch(/display:\s*flex/);
  });
  it('seule la ligne de source borne l’icône : le premier bloc (titre) n’est pas touché', () => {
    expect(css).not.toMatch(/\.link-card > a > div:first-child img\s*\{/);
  });
  it('icône du site plafonnée à 20 px', () => {
    const r = block('.article-content .link-card > a > div:first-child > div:nth-child(n + 2) img');
    expect(r).toMatch(/max-width:\s*20px/);
    expect(r).toMatch(/max-height:\s*20px/);
  });
  // Campagne 1.11.5-r3, idée R3C-3 : la description était coupée à 3 lignes
  // (`line-clamp`) ; à 390 px, la fin de 6 descriptions sur 9 ne se voyait
  // plus, alors que la carte n'a pas d'autre accès à ce texte.
  it('la description n’est pas coupée : ni line-clamp, ni overflow caché', () => {
    const r = block('.article-content .link-card > a > div:first-child > div:nth-child(2):not(:has(> img))');
    expect(r).toMatch(/color:\s*var\(--reading-meta\)/);
    expect(r).not.toMatch(/line-clamp/);
    expect(r).not.toMatch(/overflow:\s*hidden/);
  });
  it('la carte reste bornée : vignette plafonnée, icône à 20 px (rien d’autre ne grandit sans la description)', () => {
    expect(block('.article-content .link-card > a > div:first-child ~ div img')).toMatch(/max-height:\s*10rem/);
    expect(block('.article-content .link-card > a > div:first-child > div:nth-child(n + 2) img')).toMatch(/max-height:\s*20px/);
  });
  // Relecture du lot (I-1, M-1, M-2) : la règle « côte à côte » ne doit jamais
  // laisser l'image fixer la hauteur de la carte (une vignette carrée ou
  // verticale la montait à 277 / 553 px dans une colonne de 700 px, la famille
  // de N1 / REG-345). Mesuré dans Chromium (banc du lot) ; ici, ce qui le garantit.
  const sideBySide = () => {
    const m = css.match(/@container link-card \(min-width: ([^)]+)\)\s*\{([\s\S]*?)\n\}/);
    return { threshold: m?.[1] ?? '', body: m?.[2] ?? '' };
  };
  const ruleIn = (body: string, sel: string) =>
    body.match(new RegExp(`${sel.replace(/[.>~+()]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
  it('à côté du texte, la vignette est hors du calcul de hauteur : en position absolue dans sa colonne', () => {
    expect(block('.article-content .link-card')).toMatch(/container:\s*link-card\s*\/\s*inline-size/);
    const { body } = sideBySide();
    const col = ruleIn(body, '.article-content .link-card > a > div:first-child ~ div');
    expect(col).toMatch(/position:\s*relative/);
    expect(col).toMatch(/min-height:\s*6rem/);
    const img = ruleIn(body, '.article-content .link-card > a > div:first-child ~ div img');
    expect(img).toMatch(/position:\s*absolute/);
    expect(img).toMatch(/inset:\s*0/);
    // Le plafond ne se lève qu'avec la position absolue : jamais seul.
    if (/max-height:\s*none/.test(img)) expect(img).toMatch(/position:\s*absolute/);
  });
  it('le seuil du côte à côte suit la mise en page, en rem (14rem + 11rem + les deux filets)', () => {
    expect(sideBySide().threshold).toBe('25.125rem');
  });
  it('dans une cellule de tableau, pas de conteneur (la carte y garderait 0 px de large) : la vignette garde son plafond', () => {
    expect(block('.article-content :is(td, th) .link-card')).toMatch(/container-type:\s*normal/);
  });
  it('vignette plafonnée en hauteur', () => {
    expect(block('.article-content .link-card > a > div:first-child ~ div img')).toMatch(/max-height:\s*10rem/);
  });
});
