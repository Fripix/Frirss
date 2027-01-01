// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { MAX_OPML_BYTES, opmlFileName, readOpml } from './opml';

const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const opml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0"><head><title>x</title></head><body>${body}</body></opml>`;

describe('fichier OPML — relu avant l’envoi', () => {
  it('rend les adresses des flux, rangés ou non, une seule fois chacune', () => {
    const file = opml('<outline text="Tech"><outline type="rss" text="Un" xmlUrl="https://a.example/f?x=1&amp;y=2"/><outline text="Un bis" xmlUrl="https://a.example/f?x=1&amp;y=2"/></outline><outline text="Deux" xmlUrl=" https://b.example/f "/>');
    expect(readOpml(bytes(file))).toEqual({ urls: ['https://a.example/f?x=1&y=2', 'https://b.example/f'] });
  });

  it('accepte une marque d’ordre des octets en tête', () => {
    expect(readOpml(bytes(`\uFEFF${opml('<outline xmlUrl="https://a.example/f"/>')}`))).toEqual({ urls: ['https://a.example/f'] });
  });

  it.each([
    ['du texte', 'bonjour'],
    ['un fichier coupé', opml('<outline xmlUrl="https://a.example/f"/>').slice(0, -12)],
    ['un flux, pas une liste de flux', '<rss version="2.0"><channel/></rss>'],
    ['une page', '<!DOCTYPE html><html><body>Connexion</body></html>'],
    // Rien n'a besoin d'entités ici ; une « bombe » en fait tenir des gigaoctets.
    ['des entités déclarées', `<!DOCTYPE opml [<!ENTITY a "aaaa">]>${opml('<outline text="&a;" xmlUrl="https://a.example/f"/>').split('\n')[1]}`],
  ])('refuse %s', (_, text) => { expect(readOpml(bytes(text))).toEqual({ problem: 'invalid' }); });

  it('dit qu’il n’y a aucun flux', () => {
    expect(readOpml(bytes(opml('<outline text="Vide"/>')))).toEqual({ problem: 'empty' });
  });

  // FreshRSS coupe à 1 Mio sans le dire (`greader.php`, `$ORIGINAL_INPUT`).
  it('refuse ce que FreshRSS couperait', () => {
    const line = '<outline xmlUrl="https://a.example/f"/>';
    const big = (size: number) => { const base = opml(line); return bytes(base.replace('<body>', `<body>${' '.repeat(size - base.length)}`)); };
    expect(readOpml(big(MAX_OPML_BYTES))).toEqual({ urls: ['https://a.example/f'] });
    expect(readOpml(big(MAX_OPML_BYTES + 1))).toEqual({ problem: 'tooLarge' });
  });

  it('nomme l’export du jour de l’appareil', () => {
    expect(opmlFileName(new Date(2026, 0, 5, 23, 59))).toBe('frirss-feeds-2026-01-05.opml');
  });
});
