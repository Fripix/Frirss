import { describe, it, expect } from 'vitest';
import { parseHTML } from 'linkedom';
import { lowercaseAttributeNames } from '../attributeNames.js';

// REG-343 : linkedom garde la casse des noms d'attributs (`srcSet` de React),
// le navigateur les met en minuscules. La page lue par le serveur doit avoir
// les noms que le navigateur lui donnerait.
const lowered = (body: string) => {
  const { document } = parseHTML(`<!doctype html><html><head></head><body>${body}</body></html>`);
  lowercaseAttributeNames(document.documentElement as unknown as Element);
  return document.body as unknown as Element;
};
const names = (el: Element) => Array.from(el.attributes, (attr) => `${attr.name}=${attr.value}`);

describe('lowercaseAttributeNames (REG-343)', () => {
  it('met en minuscules `srcSet`, `SRC`, `data-SrcSet` et les rend lisibles par leur nom en minuscules', () => {
    const img = lowered('<img srcSet="/a.jpg 1x" SRC="/b.jpg" data-SrcSet="/c.jpg 480w">').querySelector('img')!;
    expect(img.getAttribute('srcset')).toBe('/a.jpg 1x');
    expect(img.getAttribute('src')).toBe('/b.jpg');
    expect(img.getAttribute('data-srcset')).toBe('/c.jpg 480w');
  });

  it('garde l’ordre et les valeurs des attributs', () => {
    const img = lowered('<img alt="Une photo" loading="lazy" srcSet="/a.jpg 1x" width="844" fetchPriority="high" src="/b.jpg">').querySelector('img')!;
    expect(names(img)).toEqual(['alt=Une photo', 'loading=lazy', 'srcset=/a.jpg 1x', 'width=844', 'fetchpriority=high', 'src=/b.jpg']);
  });

  it('un attribut écrit deux fois (`srcset` puis `srcSet`, ou l’inverse) garde la première valeur, une seule fois', () => {
    const [first, second] = Array.from(lowered('<img srcset="/1.jpg" srcSet="/2.jpg"><img srcSet="/3.jpg" srcset="/4.jpg">').querySelectorAll('img')) as Element[];
    expect(names(first)).toEqual(['srcset=/1.jpg']);
    expect(names(second)).toEqual(['srcset=/3.jpg']);
  });

  it('ne touche ni le SVG (`viewBox`) ni le MathML', () => {
    const body = lowered('<svg viewBox="0 0 24 24" preserveAspectRatio="none"><path d="M0 0"/></svg><math><mi mathVariant="bold">x</mi></math>');
    expect(body.innerHTML).toContain('viewBox="0 0 24 24"');
    expect(body.innerHTML).toContain('preserveAspectRatio="none"');
    expect(body.innerHTML).toContain('mathVariant="bold"');
  });

  it('les éléments en dessous d’un élément en casse mixte sont traités ; un élément tout en minuscules reste tel quel', () => {
    const body = lowered('<div dataTest="x"><p><a Href="/p">lien</a></p></div><p class="c" id="i">texte</p>');
    expect(body.querySelector('a')!.getAttribute('href')).toBe('/p');
    expect(body.querySelector('div')!.getAttribute('datatest')).toBe('x');
    expect(body.innerHTML).toContain('<p class="c" id="i">texte</p>');
  });

  it('des noms d’attributs de gabarits (`@Click`, `:isOpen`) ne font pas échouer la lecture', () => {
    const div = lowered('<div @Click="go" :isOpen="true">t</div>').querySelector('div')!;
    expect(names(div)).toEqual(['@click=go', ':isopen=true']);
  });
});
