import { describe, it, expect } from 'vitest';
import { extractArticle, extractInWorker } from '../extract.js';

// L'extraction rend la langue que la page déclare (`<html lang>`, lue par
// Readability), vérifiée (`languageTag`), pour que le volet la pose sur le
// corps de l'article complet (WCAG 3.1.2, idée I4 de la campagne 1.11.5-r3).
// Rien n'est deviné : sans déclaration valable, pas de champ.
const page = (htmlAttrs: string, inner = '') => `<!doctype html><html${htmlAttrs}><head><title>Un billet</title></head><body>
<header><nav><a href="/">Accueil</a></nav></header>
<article>
<h1>Un billet</h1>
<p>Un premier paragraphe assez long pour que Readability retienne ce corps comme l'article de la page, avec des mots en nombre suffisant.</p>
<p>Un second paragraphe, lui aussi fourni, pour dépasser sans peine le seuil de lisibilité de cinq cents caractères que la route impose.</p>
<p>Un troisième paragraphe encore, parce que le seuil se compte sur tout le texte gardé et qu'il vaut mieux le passer largement ici.</p>
${inner}
</article>
<footer><p>Pied de page</p></footer>
</body></html>`;

const URL = 'https://example.com/billet';

describe('extractArticle — la langue de la page', () => {
  it('rend la langue déclarée par <html lang>', () => {
    expect(extractArticle(URL, page(' lang="en"'))?.lang).toBe('en');
  });

  it('garde région et écriture telles que la page les écrit', () => {
    expect(extractArticle(URL, page(' lang="zh-Hant-TW"'))?.lang).toBe('zh-Hant-TW');
  });

  it('sans <html lang>, aucun champ (rien n’est deviné)', () => {
    const out = extractArticle(URL, page(''));
    expect(out).not.toBeNull();
    expect(out).not.toHaveProperty('lang');
  });

  for (const [label, attr] of [
    ['vide', ' lang=""'],
    ['un nom de langue', ' lang="english"'],
    ['soulignés', ' lang="en_US"'],
    ['indéterminée', ' lang="und"'],
    ['une injection', ` lang='en" onmouseover="alert(1)'`],
  ] as const) {
    it(`une déclaration invalide (${label}) ne donne aucun champ`, () => {
      const out = extractArticle(URL, page(attr));
      expect(out).not.toBeNull();
      expect(out).not.toHaveProperty('lang');
    });
  }

  it('le HTML et le texte extraits ne changent pas avec la langue', () => {
    const without = extractArticle(URL, page(''))!;
    const withLang = extractArticle(URL, page(' lang="fr-FR"'))!;
    const { lang, ...rest } = withLang;
    expect(lang).toBe('fr-FR');
    expect(rest).toEqual(without);
  });

  it('une langue posée DANS l’article reste dans le corps, telle quelle', () => {
    const out = extractArticle(URL, page(' lang="fr"', '<p lang="en">A quoted English sentence, kept in the body with its own language.</p>'))!;
    expect(out.lang).toBe('fr');
    expect(out.content).toContain('lang="en"');
  });

  it('traverse le worker d’analyse', async () => {
    const out = await extractInWorker(URL, page(' lang="de-AT"'));
    expect(out?.lang).toBe('de-AT');
  });
});
