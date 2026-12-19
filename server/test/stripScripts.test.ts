import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { ScriptStripper, STRIP_MAX_PENDING } from '../stripScripts.js';

const enc = (s: string) => Buffer.from(s, 'latin1');
const run = (chunks: Uint8Array[]) => {
  const st = new ScriptStripper();
  for (const c of chunks) st.push(c);
  return st;
};
const strip = (s: string) => run([enc(s)]).finish().toString('latin1');

describe('ScriptStripper', () => {
  it('removes scripts and keeps the text around them', () => {
    expect(strip('<p>a</p><script>var x = "<p>b</p>";</script><p>c</p>'))
      .toBe('<p>a</p><p>c</p>');
  });

  it('matches any case, attributes and a spaced end tag', () => {
    expect(strip('<p>a</p><SCRIPT type="module" src="x.js"></SCRIPT ><p>c</p>'))
      .toBe('<p>a</p><p>c</p>');
  });

  // `server/extract.ts` lit le texte de repli dans le JSON-LD de la page.
  it('keeps JSON-LD scripts whole', () => {
    const ld = '<script type="application/ld+json">{"articleBody":"Texte"}</script>';
    expect(strip(`<p>a</p>${ld}<script>x()</script>`)).toBe(`<p>a</p>${ld}`);
  });

  it('leaves alone tags that only begin with "script"', () => {
    const html = '<scripts>a</scripts><scripting>b</scripting>';
    expect(strip(html)).toBe(html);
  });

  // Dans un commentaire, `<script>` n'ouvre rien : le texte qui suit reste.
  it('does not open a script inside a comment', () => {
    expect(strip('<!-- <script> --><p>x</p><script>y</script><p>z</p>'))
      .toBe('<!-- <script> --><p>x</p><p>z</p>');
    expect(strip('<!--><p>x</p><script>y</script>')).toBe('<!--><p>x</p>');
  });

  it('keeps every byte outside scripts, whatever the encoding', () => {
    const bytes = Buffer.concat([
      Buffer.from('<p>é ', 'utf8'), Buffer.from([0xe9, 0x80, 0xff]),
      enc('<script>z</script></p>'),
    ]);
    expect(run([bytes]).finish()).toEqual(
      Buffer.concat([Buffer.from('<p>é ', 'utf8'), Buffer.from([0xe9, 0x80, 0xff]), enc('</p>')]),
    );
  });

  it('gives the same result however the page is cut into pieces', () => {
    const html = '<p>a</p><!-- c --><script src="x">var s="</p>";</script >'
      + '<script type="application/ld+json">{"a":1}</script><SCRIPT>y</SCRIPT><p>fin</p>';
    const whole = strip(html);
    for (let cut = 0; cut <= html.length; cut++) {
      expect(run([enc(html.slice(0, cut)), enc(html.slice(cut))]).finish().toString('latin1')).toBe(whole);
    }
    expect(run([...html].map(enc)).finish().toString('latin1')).toBe(whole);
  });

  it('counts the bytes it keeps', () => {
    const st = run([enc('<p>ab</p>'), enc('<script>' + 'x'.repeat(1000) + '</script>')]);
    expect(st.finish().length).toBe(9);
    expect(st.keptBytes).toBe(9);
  });

  // #43 (revue A1) : « <script » hors d'un vrai script n'ouvre rien. Le
  // retrait suit l'analyseur de l'extraction (htmlparser2, via linkedom) :
  // une valeur d'attribut, le texte de `<title>`, `<textarea>`, `<style>`,
  // `<xmp>`, un commentaire ou une section CDATA ne sont pas du HTML.
  it('does not open a script from "<script" written in an attribute value', () => {
    expect(strip('<img alt="see <script> tag"><p>PHRASE-A</p><p>PHRASE-B</p><script>x</script><p>PHRASE-C</p>'))
      .toBe('<img alt="see <script> tag"><p>PHRASE-A</p><p>PHRASE-B</p><p>PHRASE-C</p>');
    expect(strip("<div data-x='<script ' title=a>b><p>PHRASE-A</p></div><p>PHRASE-B end</p>"))
      .toBe("<div data-x='<script ' title=a>b><p>PHRASE-A</p></div><p>PHRASE-B end</p>");
  });

  it('does not open a script inside title, textarea, style or xmp', () => {
    expect(strip('<title>Why <script> is bad</title><p>PHRASE-A</p><script>z</script><p>PHRASE-B</p>'))
      .toBe('<title>Why <script> is bad</title><p>PHRASE-A</p><p>PHRASE-B</p>');
    expect(strip('<textarea><script>alert(1)</textarea><p>PHRASE-A</p><script>y</script><p>PHRASE-B</p>'))
      .toBe('<textarea><script>alert(1)</textarea><p>PHRASE-A</p><p>PHRASE-B</p>');
    expect(strip('<style>/* <script> */</style><p>PHRASE-A</p>')).toBe('<style>/* <script> */</style><p>PHRASE-A</p>');
    expect(strip('<XMP><script></xmp ><p>PHRASE-A</p>')).toBe('<XMP><script></xmp ><p>PHRASE-A</p>');
    expect(strip('<svg><![CDATA[ <script> ]]></svg><p>PHRASE-A</p>')).toBe('<svg><![CDATA[ <script> ]]></svg><p>PHRASE-A</p>');
  });

  // L'analyseur ferme un `<script/>` aussitôt : ce qui suit n'est pas du script.
  it('leaves a self-closed script tag and what follows it as the parser reads them', () => {
    expect(strip('<svg><script href="a.js"/></svg><p>PHRASE-A</p><script>b</script><p>PHRASE-B</p>'))
      .toBe('<svg><script href="a.js"/></svg><p>PHRASE-A</p><p>PHRASE-B</p>');
  });

  // Revue A3 : un `>` dans un attribut qui précède `type` ne cache plus le JSON-LD.
  it('keeps JSON-LD when an earlier attribute holds a ">"', () => {
    const ld = '<script data-v="a>b" type="application/ld+json">{"articleBody":"LD"}</script>';
    expect(strip(`${ld}<script>x</script><p>a</p>`)).toBe(`${ld}<p>a</p>`);
  });

  // Une très longue valeur d'attribut (les données d'un îlot React, d'Astro)
  // n'est pas une balise de script : elle passe, elle ne fait rien refuser.
  it('streams a long attribute value of an ordinary tag', () => {
    const html = `<div data-props="${'a'.repeat(STRIP_MAX_PENDING * 2)}"><p>x</p></div><script>y</script>`;
    const st = run([enc(html.slice(0, 1000)), enc(html.slice(1000))]);
    expect(st.finish().toString('latin1')).toBe(html.slice(0, html.indexOf('<script>')));
    expect(st.overflowed).toBe(false);
  });

  // Le texte que l'extraction lit est le même avec ou sans le retrait.
  it('keeps the text the parser reads, whatever stands around the scripts', () => {
    const pages = [
      '<img alt="see <script> tag"><p>PHRASE-A</p><p>PHRASE-B</p><script>x</script><p>PHRASE-C</p>',
      '<div data-x="<script "><p>PHRASE-A</p></div><p>PHRASE-B end</p>',
      '<title>Why <script> is bad</title><p>PHRASE-A</p><script>z</script><p>PHRASE-B</p>',
      '<textarea><script>alert(1)</textarea><p>PHRASE-A</p><script>y</script><p>PHRASE-B</p>',
      '<style>/* <script> */</style><p>PHRASE-A</p>',
      '<svg><script href="a.js"/></svg><p>PHRASE-A</p><script>b</script><p>PHRASE-B</p>',
      '<SCRIPT type=text/javascript>q</SCRIPT ><p>PHRASE-A</p><ScRiPt>r</sCrIpT\n><p>PHRASE-B</p>',
      '<p>a</p><script>if (a </script/> b) {}</script><p>PHRASE-A</p>',
      '<p>a</p><! <script> ><p>PHRASE-A</p><? <script> ?><p>PHRASE-B</p></ <script> ><p>PHRASE-C</p>',
      '<p>a</p><<script>x</script><p>PHRASE-A</p><a href=<script>PHRASE-B</a>',
      '<p>a</p><!-- x --!><script>y</script>--><p>PHRASE-A</p>',
    ];
    const text = (html: string) => {
      const { document } = parseHTML(`<!doctype html><html><head></head><body>${html}</body></html>`);
      for (const s of Array.from(document.querySelectorAll('script'))) s.remove();
      return document.documentElement.textContent;
    };
    for (const page of pages) {
      expect(text(strip(page)), page).toBe(text(page));
      for (let cut = 1; cut < page.length; cut++) {
        expect(run([enc(page.slice(0, cut)), enc(page.slice(cut))]).finish().toString('latin1'), `${page} @${cut}`).toBe(strip(page));
      }
      expect(run([...page].map(enc)).finish().toString('latin1'), page).toBe(strip(page));
    }
  });

  // Campagne 1.11.5-r2 (#2) : le script retiré ne doit pas coller ce qui
  // l'entoure. « 3<<script>…</script>Bob said… » : le navigateur lit « 3< »
  // en texte, puis le script, puis la phrase ; recollés, « <Bob said… »
  // devenait une balise et la phrase disparaissait. Même chose pour une
  // entité coupée par un script (`&am<script>…</script>p;`), une fin de
  // balise (`</b>`) ou un commentaire (`<!--`). Le texte lu, morceau par
  // morceau ou d'un bloc, est celui de la page.
  it('keeps the text around a script when the text before it ends with "<" or an open entity', () => {
    const textOf = (html: string) => {
      const { document } = parseHTML(`<!doctype html><html><head></head><body>${html}</body></html>`);
      for (const s of Array.from(document.querySelectorAll('script'))) s.remove();
      return document.documentElement.textContent;
    };
    const pages = [
      '<p>Ratio was 3<<script>track()</script>Bob said the result surprised everyone in the room.</p>',
      '<p>a<<SCRIPT >s</script>Z and more words after it.</p>',
      '<p>x<<script>a</script>!--y-->z PHRASE-A</p>',
      '<p>3<<script>a</script>/b> PHRASE-A</p>',
      '<p>Tom &am<script>x</script>p; Jerry PHRASE-A</p>',
      '<p>Code &#3<script>x</script>8; PHRASE-A</p>',
      '<p>3<<script>a</script><script>b</script>Bob said PHRASE-A</p>',
      '<p>3<<script type="application/ld+json">{"a":1}</script>Bob said PHRASE-A</p>',
    ];
    for (const page of pages) {
      expect(textOf(strip(page)), page).toBe(textOf(page));
      for (let cut = 1; cut < page.length; cut++) {
        expect(run([enc(page.slice(0, cut)), enc(page.slice(cut))]).finish().toString('latin1'), `${page} @${cut}`).toBe(strip(page));
      }
      expect(run([...page].map(enc)).finish().toString('latin1'), page).toBe(strip(page));
    }
    expect(textOf(strip(pages[0]))).toContain('Bob said the result surprised everyone in the room.');
  });

  // Ce qui n'a rien à recoller sort comme avant : rien n'est ajouté.
  it('adds nothing where the text before a script cannot join what follows it', () => {
    expect(strip('<p>a</p><script>x</script><p>b</p>')).toBe('<p>a</p><p>b</p>');
    expect(strip('<p>a < b</p><script>x</script><p>c</p>')).toBe('<p>a < b</p><p>c</p>');
    expect(strip('<p>Tom &amp; Jerry</p><script>x</script><p>c</p>')).toBe('<p>Tom &amp; Jerry</p><p>c</p>');
    expect(strip('<p>3<<script>never closed')).toBe('<p>3<');
  });

  // Une balise ouvrante sans fin ferait grossir l'attente, et relire tout
  // ce qui attend à chaque morceau : au-delà d'un seuil, la page est refusée.
  it('gives up on a script tag that never closes', () => {
    const st = run([enc('<script ' + 'a'.repeat(STRIP_MAX_PENDING + 10))]);
    expect(st.overflowed).toBe(true);
  });
});
