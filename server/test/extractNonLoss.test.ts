import { describe, it, expect, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { extractArticle, extractWithoutGuard, guardForTests, keepProseButtons, resolveLazyImages, withoutRepeatsForTests } from '../extract.js';
import { defineContainerGuardCases } from '../../src/test/containerGuardCases.js';
import { defineMediaCases } from '../../src/test/mediaGuardCases.js';
import { defineImageAddressCases } from '../../src/test/imageAddressCases.js';
import { defineFidelityCases } from '../../src/test/fidelityCases.js';
import { defineRecoveredTextCases } from '../../src/test/recoveredTextCases.js';
import { defineNonLossCases } from '../../src/test/nonLossCases.js';

const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
const textOf = (html: string) => norm(parseHTML(`<html><body>${html}</body></html>`).document.body.textContent);

// La garde de non-perte et les doublons (REG-220 à REG-226) : cas partagés
// avec le repli du navigateur (`src/test/nonLossCases.ts`).
defineNonLossCases('', {
  parse: (html) => parseHTML(html).document as unknown as Document,
  extractArticle,
  pageArticle: async (url, html) => extractArticle(url, html),
  withoutRepeatsForTests,
});

// les cas partagés avec le repli du navigateur (`src/test/containerGuardCases.ts`).
defineContainerGuardCases({
  prefix: '',
  extractArticle,
  extractWithoutGuard,
  guardForTests,
  parse: (html) => parseHTML(html).document as unknown as Document,
});

// Les médias de l'article (REG-239 à REG-243) : cas partagés avec le repli
// du navigateur (`src/test/mediaGuardCases.ts`).
defineMediaCases({
  prefix: '',
  extractArticle,
  guardForTests,
  resolveLazyImages,
  parse: (html) => parseHTML(html).document as unknown as Document,
});

// Les adresses des images, quelle que soit la casse de leurs attributs
// (REG-343) : cas partagés avec le repli du navigateur.
defineImageAddressCases({
  prefix: '',
  extractArticle,
  guardForTests,
  parse: (html) => parseHTML(html).document as unknown as Document,
});

// partagés avec le repli du navigateur (`src/test/fidelityCases.ts`).
defineFidelityCases({
  prefix: '',
  extractArticle,
  guardForTests,
  resolveLazyImages,
  keepProseButtons,
  parse: (html) => parseHTML(html).document as unknown as Document,
});

// Le texte perdu ou montré en trop (campagne 1.12.0-r3) : mêmes cas des deux côtés.
defineRecoveredTextCases({
  prefix: '',
  extractArticle,
  guardForTests,
  resolveLazyImages,
  parse: (html) => parseHTML(html).document as unknown as Document,
});

/*
 * Le JSON-LD d'une page est du texte étranger : imbriqué à l'extrême, il est
 * écarté avant l'analyse, comme tout JSON reçu (`jsonTooDeep`), et vaut un
 * JSON-LD illisible. Au serveur seulement. Les 527 du corpus ont 7 niveaux au plus.
 */
describe('garde de non-perte — un JSON-LD imbriqué à l’extrême n’est pas analysé', () => {
  const sentence = (topic: string) => `${topic} : une phrase inventée assez longue pour que la garde la suive comme du texte d’article.`;
  // Assez long : un résultat court fait revenir toute la suite, sans preuve.
  const body = Array.from({ length: 20 }, (_, i) => `<p>${sentence(`Corps ${i}`)}</p>`).join('');
  const page = (scripts: string) => `<!doctype html><html><head><title>Titre</title>${scripts}</head><body><main><article><h1>Titre</h1><div class="corps">${body}</div><div class="resume"><p>${sentence('Résumé certifié')}</p></div></article></main></body></html>`;
  const ld = (json: string) => `<script type="application/ld+json">${json}</script>`;
  const article = (extra: string) => `{"@type":"NewsArticle","description":"${sentence('Résumé certifié')}","extra":${extra}}`;
  const deep = (levels: number) => `${'['.repeat(levels)}${']'.repeat(levels)}`;
  const read = (scripts: string) => {
    const parse = vi.spyOn(JSON, 'parse');
    try {
      const { content } = guardForTests({ page: page(scripts), result: `<div id="readability-page-1" class="page">${body}</div>`, title: 'Titre', base: 'https://example.com/a' });
      return { found: textOf(content).includes(sentence('Résumé certifié')), parsed: parse.mock.calls.length };
    } finally { parse.mockRestore(); }
  };

  it('au-delà de 64 niveaux : écarté sans analyse, comme un JSON-LD illisible ; un autre script de la page compte toujours', () => {
    expect(read(ld(article(deep(64))))).toEqual({ found: false, parsed: 0 });
    expect(read(ld(article(deep(90_000))))).toEqual({ found: false, parsed: 0 });
    expect(read(ld('{"@type":"NewsArticle",'))).toEqual({ found: false, parsed: 1 });
    expect(read(ld(article(deep(90_000))) + ld(article('1')))).toEqual({ found: true, parsed: 1 });
  });

  it('un vrai JSON-LD se lit comme avant : `@graph`, 63 niveaux, crochets dans un texte, CDATA', () => {
    for (const json of [
      `{"@context":"https://schema.org","@graph":[{"@type":"WebSite"},${article('{"author":[{"@type":"Person","sameAs":["https://example.com"]}]}')}]}`,
      article(deep(63)),
      article(`"${'['.repeat(500)} \\" ${'{'.repeat(500)}"`),
      `<![CDATA[${article('1')}]]>`,
    ]) expect(read(ld(json)), json.slice(0, 60)).toEqual({ found: true, parsed: 1 });
  });
});
