// @vitest-environment jsdom
//
// jsdom : `stripHtml` décode les entités avec le décodeur HTML du navigateur
// (voir `decodeEntities`), comme dans l'app.
import { describe, it, expect, vi } from 'vitest';
import { expectLinearCpu } from '../../server/test/workMeasures.js';
import {
  normalizeForSearch,
  stripHtml,
  parseQuery,
  articleHaystack,
  matchesTerms,
} from './searchMatch';
import { shownTags } from './feedTags';
import type { Article } from '../types';

const article = (over: Partial<Article> = {}): Article => ({
  id: 'a1',
  title: 'Titre',
  summary: '',
  content: '',
  author: '',
  url: 'https://example.com/a1',
  source: 'Flux',
  sourceId: 'feed/1',
  published: 0,
  read: false,
  starred: false,
  labels: [],
  tags: [],
  ...over,
});

describe('normalizeForSearch', () => {
  it('replie la casse et les accents', () => {
    expect(normalizeForSearch('Élection')).toBe('election');
    expect(normalizeForSearch('ÉTÉ')).toBe('ete');
  });

  // Les titres WordPress portent « ’ », la plupart des claviers « ' » : sans
  // ce pli, « l'IA » et « l’IA » rendaient deux listes disjointes.
  it('replie les apostrophes sosies sur l’apostrophe droite', () => {
    for (const mark of ['\u2019', '\u2018', '\u201B', '\u02BC', '`', '\u00B4', '\uFF07']) {
      expect(normalizeForSearch(`L${mark}IA`)).toBe("l'ia");
    }
  });

  it('garde une longueur égale caractère par caractère (le surlignage s’y appuie)', () => {
    for (const ch of ['’', '‘', 'ʼ', '`', '´', '＇', "'"]) {
      expect(normalizeForSearch(ch)).toHaveLength(1);
    }
  });

  it('ne touche ni aux guillemets doubles ni aux primes', () => {
    expect(normalizeForSearch('″ ′ " “')).toBe('″ ′ " “');
  });
});

describe('stripHtml', () => {
  it('retire les balises sans coller les mots', () => {
    expect(stripHtml('<p>Bonjour <b>le</b> monde</p>')).toBe('Bonjour le monde');
  });

  it('ne colle pas les mots quand deux balises sont adjacentes', () => {
    expect(stripHtml('<b>moteur</b><i>recherche</i>')).toBe('moteur recherche');
  });

  it('décode les entités', () => {
    expect(stripHtml('l&#39;été &amp; la pluie')).toBe("l'été & la pluie");
  });

  // Six entités nommées seulement jusqu'ici : « &eacute;t&eacute; » restait
  // tel quel dans le texte cherchable, et « été » ne le trouvait pas.
  it('décode toutes les entités nommées, pas seulement les six de base', () => {
    expect(stripHtml('&eacute;t&eacute;')).toBe('été');
    expect(stripHtml('l&rsquo;avion')).toBe('l’avion');
    expect(stripHtml('la suite&hellip;')).toBe('la suite…');
  });

  // `String.fromCodePoint` levait une RangeError hors plage : l'erreur
  // remontait jusqu'au balayage et le faisait échouer pour tout le flux.
  it('ne lève pas sur une entité numérique hors plage', () => {
    expect(() => stripHtml('a &#99999999; b &#x110000; c')).not.toThrow();
    expect(stripHtml('a &#99999999; b')).toBe('a \uFFFD b');
    expect(stripHtml('a &#x110000; b')).toBe('a \uFFFD b');
  });

  it('sans DOM (Node), se replie sur les entités de base sans jamais lever', () => {
    vi.stubGlobal('document', undefined);
    try {
      expect(stripHtml('l&#39;été &amp; &#99999999; &eacute;')).toBe("l'été & \uFFFD &eacute;");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('ne garde pas le contenu des <script> et <style>', () => {
    const text = stripHtml('<p>avant</p><script>var cache = "moteur";</script><style>.a { color: red }</style><p>après</p>');
    expect(text).toBe('avant après');
  });

  it('retire aussi un <script> jamais refermé', () => {
    expect(stripHtml('texte <script>var cache = "moteur";')).toBe('texte');
  });

  it('reste linéaire sur un balisage pathologique', () => {
    expectLinearCpu(stripHtml, (n) => '<script '.repeat(n / 8), 160_000);
  }, 120_000);

  // Mesure, pas un seuil : jsdom n'a pas la vitesse d'un navigateur. Les
  // chiffres de Chrome sont consignés dans le commit qui a choisi la méthode.
  it('mesure 10 000 articles synthétiques (non bloquant)', () => {
    const para = '<p>Le moteur de recherche l&rsquo;&eacute;t&eacute; &amp; <a href="https://example.com/?a=1&amp;b=2">lien</a> <b>gras</b><i>it</i> la suite&hellip; &#x2014; &nbsp;fin</p>';
    const html = para.repeat(15);
    const t0 = performance.now();
    let len = 0;
    for (let i = 0; i < 10_000; i++) len += articleHaystack(article({ title: `Titre ${i} l&rsquo;&eacute;t&eacute;`, content: html })).length;
    const ms = performance.now() - t0;
    console.info(`[stripHtml] 10 000 articles (${html.length} car.) : ${ms.toFixed(0)} ms`);
    expect(len).toBeGreaterThan(0);
    // « Non bloquant » doit le rester sous charge : à 5 s (le défaut de vitest),
    // une suite complète sur une machine occupée le faisait échouer.
  }, 60_000);
});

describe('parseQuery', () => {
  it('rend les mots normalisés, sans doublon ni vide', () => {
    expect(parseQuery('  Moteur   RECHERCHE moteur ')).toEqual(['moteur', 'recherche']);
  });

  it('rend un tableau vide pour une requête blanche', () => {
    expect(parseQuery('   ')).toEqual([]);
  });

  // La recherche n'a pas d'opérateurs : des guillemets, réflexe des moteurs
  // web, restaient collés aux mots et plus rien ne correspondait.
  it('retire les guillemets droits, typographiques et français', () => {
    expect(parseQuery('"machine learning"')).toEqual(['machine', 'learning']);
    expect(parseQuery('“Linux”')).toEqual(['linux']);
    expect(parseQuery('„Datenschutz“')).toEqual(['datenschutz']);
    expect(parseQuery('« Sécurité »')).toEqual(['securite']);
  });

  it('garde l’apostrophe, qui fait partie du mot', () => {
    // Pliée sur l'apostrophe droite (1.12.0), mais jamais retirée ni coupée.
    expect(parseQuery("l'arbre aujourd’hui")).toEqual(["l'arbre", "aujourd'hui"]);
  });
});

describe('matchesTerms', () => {
  it("trouve « l’IA » en tapant « l'IA », et l’inverse", () => {
    const typo = articleHaystack(article({ title: 'Ce que l’IA change' }));
    const droite = articleHaystack(article({ title: "Ce que l'IA change" }));
    expect(matchesTerms(typo, parseQuery("l'IA"))).toBe(true);
    expect(matchesTerms(droite, parseQuery('l’IA'))).toBe(true);
    expect(matchesTerms(typo, parseQuery('lʼIA'))).toBe(true);
    expect(matchesTerms(typo, parseQuery('l`IA'))).toBe(true);
  });

  it('plie aussi l’apostrophe du corps, entité comprise', () => {
    const hay = articleHaystack(article({ content: '<p>La voiture l&rsquo;electrique</p>' }));
    expect(matchesTerms(hay, parseQuery("l'electrique"))).toBe(true);
  });

  it('l’apostrophe reste un caractère : pas de correspondance sans elle', () => {
    const hay = articleHaystack(article({ title: 'Ce que l’IA change' }));
    expect(matchesTerms(hay, parseQuery('lia'))).toBe(false);
    const dont = articleHaystack(article({ title: 'Le dossier dont on parle' }));
    expect(matchesTerms(dont, parseQuery("don't"))).toBe(false);
  });

  it('trouve les mots dans le désordre', () => {
    const hay = articleHaystack(article({ title: 'Le moteur de recherche' }));
    expect(matchesTerms(hay, parseQuery('recherche moteur'))).toBe(true);
  });

  it('exige TOUS les mots', () => {
    const hay = articleHaystack(article({ title: 'Le moteur de recherche' }));
    expect(matchesTerms(hay, parseQuery('moteur diesel'))).toBe(false);
  });

  it('cherche aussi dans le texte, accents pliés dans les deux sens', () => {
    const hay = articleHaystack(article({ title: 'Brève', content: '<p>Une élection serrée</p>' }));
    expect(matchesTerms(hay, parseQuery('election'))).toBe(true);
    expect(matchesTerms(hay, parseQuery('élection'))).toBe(true);
  });

  it('ne matche pas le balisage', () => {
    const hay = articleHaystack(article({ content: '<a href="https://example.com/x">lien</a>' }));
    expect(matchesTerms(hay, parseQuery('href'))).toBe(false);
    expect(matchesTerms(hay, parseQuery('lien'))).toBe(true);
  });

  it('retombe sur le résumé quand le contenu est vide', () => {
    const hay = articleHaystack(article({ content: '', summary: '<p>Résumé parlant</p>' }));
    expect(matchesTerms(hay, parseQuery('parlant'))).toBe(true);
  });

  it('ne matche rien sans terme', () => {
    expect(matchesTerms(articleHaystack(article()), [])).toBe(false);
  });
});

/*
 * Le titre est du TEXTE : `normalizeArticle` y rend les `＜ ＞` de FreshRSS en
 * ASCII (`fromFreshrssTitle`). Passé dans `stripHtml`, « Vec<String> » perdait
 * « String », pris pour une balise — la recherche sur un titre technique
 * (génériques, comparaisons) ne trouvait plus l'article.
 */
describe('articleHaystack — titre', () => {
  it('garde les mots placés entre < et > d’un titre', () => {
    const hay = articleHaystack(article({ title: 'Vec<String> en Rust' }));
    expect(matchesTerms(hay, parseQuery('string'))).toBe(true);
    expect(matchesTerms(hay, parseQuery('rust vec string'))).toBe(true);
  });

  it('garde le texte d’une comparaison', () => {
    const hay = articleHaystack(article({ title: 'Pourquoi a < b et c > d' }));
    expect(hay).toContain(' et c ');
  });

  it('décode toujours les entités du titre', () => {
    const hay = articleHaystack(article({ title: 'l&rsquo;&eacute;t&eacute; &amp; co' }));
    expect(matchesTerms(hay, parseQuery('été &'))).toBe(true);
  });

  it('un titre vide n’indexe aucun libellé', () => {
    const hay = articleHaystack(article({ title: '', content: '<p>corps</p>' }));
    expect(hay).toBe(' corps');
  });
});

// Un mot-clé touché dans l'article se cherche : l'article qui le porte doit répondre.
describe('articleHaystack — les mots-clés du flux', () => {
  it('se cherchent comme le texte', () => {
    const a = { title: 'T', content: '<p>corps</p>', summary: '', tags: ['Énergie &amp; climat'] } as never;
    expect(matchesTerms(articleHaystack(a), parseQuery('énergie climat'))).toBe(true);
  });
});

// Ce qu'on lit sous le titre est ce qui se cherche au toucher : chaque mot-clé
// montré retrouve son article, quelle que soit la façon dont le flux l'a écrit.
describe('articleHaystack — toucher un mot-clé retrouve l’article', () => {
  it.each(['Command &amp; Conquer', '&lt;dialog&gt;', '&amp;lt;', 'R&D', 'News&copyright', 'L&#8217;IA', '&quot;Linux&quot;', 'C++', 'كلمة', 'À&nbsp;lire'])('%s', (tag) => {
    const a = article({ title: 'T', content: '<p>corps</p>', tags: [tag] });
    const [shown] = shownTags(a.tags);
    expect(matchesTerms(articleHaystack(a), parseQuery(shown))).toBe(true);
  });

  it('une entité écrite dans un article de code se cherche toujours telle quelle', () => {
    const a = article({ content: '<p>Écrire <code>&amp;amp;</code> dans la page</p>', tags: ['HTML'] });
    expect(matchesTerms(articleHaystack(a), parseQuery('&amp;'))).toBe(true);
  });
});
