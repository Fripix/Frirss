import { describe, expect, it } from 'vitest';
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

  // Une balise ouvrante sans fin ferait grossir l'attente, et relire tout
  // ce qui attend à chaque morceau : au-delà d'un seuil, la page est refusée.
  it('gives up on a script tag that never closes', () => {
    const st = run([enc('<script ' + 'a'.repeat(STRIP_MAX_PENDING + 10))]);
    expect(st.overflowed).toBe(true);
  });
});
