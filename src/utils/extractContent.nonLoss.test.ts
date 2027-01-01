// @vitest-environment jsdom
import { vi, afterEach } from 'vitest';
import { extractFromPage, extractFullContent, forgetExtractFailures, guardForTests, keepProseButtons, resolveLazyImages, withoutRepeatsForTests } from './extractContent';
import { defineContainerGuardCases } from '../test/containerGuardCases';
import { defineMediaCases } from '../test/mediaGuardCases';
import { defineImageAddressCases } from '../test/imageAddressCases';
import { defineFidelityCases } from '../test/fidelityCases';
import { defineRecoveredTextCases } from '../test/recoveredTextCases';
import { defineNonLossCases } from '../test/nonLossCases';

// Le repli du navigateur joue les mêmes cas que `server/test/extractNonLoss.test.ts` :
// la garde y est copiée à l'identique.
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const extractArticle = (url: string, html: string) => extractFromPage(url, html);
const extractWithoutGuard = (url: string, html: string) => extractFromPage(url, html, false);

/**
 * Le repli du navigateur de bout en bout : la route serveur répond 404, la
 * page arrive par le proxy. L'URL change à chaque appel (mémoire des échecs).
 */
let fallbackRun = 0;
async function viaFallback(url: string, html: string) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo) => {
    if (String(input).startsWith('/api/extract')) return new Response('', { status: 404 });
    return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }));
  return extractFullContent(`${url}${url.includes('?') ? '&' : '?'}essai=${++fallbackRun}`);
}

afterEach(() => { vi.unstubAllGlobals(); forgetExtractFailures(); });

// La garde de non-perte et les doublons (REG-220 à REG-226) : mêmes cas que
// la route serveur (`src/test/nonLossCases.ts`).
defineNonLossCases('repli local — ', { parse, extractArticle, pageArticle: viaFallback, withoutRepeatsForTests });

// La garde de non-perte « la page vérifie Readability » (REG-229 à REG-233) :
// les mêmes cas que la route serveur (`src/test/containerGuardCases.ts`).
defineContainerGuardCases({
  prefix: 'repli local — ',
  extractArticle,
  extractWithoutGuard,
  guardForTests,
  parse,
});

defineMediaCases({
  prefix: 'repli local — ',
  extractArticle,
  guardForTests,
  resolveLazyImages,
  parse,
});

defineImageAddressCases({
  prefix: 'repli local — ',
  extractArticle,
  guardForTests,
  parse,
});

// L'article complet rend ce que la page montre (campagne 1.11.5-r3) : cas
// partagés avec la route serveur (`src/test/fidelityCases.ts`).
defineFidelityCases({
  prefix: 'repli local — ',
  extractArticle,
  guardForTests,
  resolveLazyImages,
  keepProseButtons,
  parse,
});

// Le texte perdu ou montré en trop (campagne 1.12.0-r3) : mêmes cas des deux côtés.
defineRecoveredTextCases({
  prefix: 'repli local — ',
  extractArticle,
  guardForTests,
  resolveLazyImages,
  parse,
});
