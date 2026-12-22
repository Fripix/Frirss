// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { extractFullContent, forgetExtractFailures } from './extractContent';

// La langue déclarée par la page (`<html lang>`) : rendue par la route,
// revérifiée ici avant d'aller dans IndexedDB ; lue de même par le repli
// local. Idée I4 de la campagne 1.11.5-r3.
const serverAnswer = {
  title: 'Titre serveur', content: '<p>corps serveur</p>',
  excerpt: '', byline: '', siteName: '', length: 12,
};

const page = (attrs: string) => `<!doctype html><html${attrs}><body><article>
<p>Un paragraphe assez long pour que Readability retienne ce corps comme article, avec suffisamment de mots.</p>
<p>Un second paragraphe, lui aussi fourni, pour dépasser le seuil de lisibilité de la passe normale.</p>
<p>Un troisième paragraphe encore, parce que le seuil se compte sur tout le texte gardé, largement.</p>
</article></body></html>`;

const htmlPage = (body: string) => new Response(body, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

const serverSays = (body: unknown) => vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo) => {
  if (String(input).startsWith('/api/extract')) return new Response(JSON.stringify(body), { status: 200 });
  throw new Error('le client ne doit pas aller chercher la page lui-même');
}));

const fallbackReads = (html: string) => vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo) => {
  if (String(input).startsWith('/api/extract')) return new Response('', { status: 404 });
  return htmlPage(html);
}));

beforeEach(() => { vi.restoreAllMocks(); forgetExtractFailures(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('extractFullContent — la langue de la page', () => {
  it('garde la langue que le serveur rend', async () => {
    serverSays({ ...serverAnswer, lang: 'en-GB' });
    expect((await extractFullContent('https://example.com/a')).lang).toBe('en-GB');
  });

  it('écarte une langue mal formée venue du serveur (attribut du DOM)', async () => {
    serverSays({ ...serverAnswer, lang: 'en" onmouseover="alert(1)' });
    const out = await extractFullContent('https://example.com/a');
    expect(out).not.toHaveProperty('lang');
    expect(out.content).toContain('corps serveur');
  });

  it('écarte une langue qui n’est pas une chaîne', async () => {
    serverSays({ ...serverAnswer, lang: ['en'] });
    expect(await extractFullContent('https://example.com/a')).not.toHaveProperty('lang');
  });

  it('sans langue du serveur (serveur plus ancien, extrait en cache), aucun champ', async () => {
    serverSays(serverAnswer);
    expect(await extractFullContent('https://example.com/a')).not.toHaveProperty('lang');
  });

  it('le repli local lit <html lang> de la page', async () => {
    fallbackReads(page(' lang="nl"'));
    const out = await extractFullContent('https://example.com/a');
    expect(out.content).toContain('paragraphe');
    expect(out.lang).toBe('nl');
  });

  it('le repli local ne devine rien : sans <html lang> valable, aucun champ', async () => {
    fallbackReads(page(' lang="english"'));
    const out = await extractFullContent('https://example.com/a');
    expect(out.content).toContain('paragraphe');
    expect(out).not.toHaveProperty('lang');
  });
});
