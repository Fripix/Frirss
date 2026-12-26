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

  /**
   * Les attributs que linkedom parcourt pendant `run`. Il les range en liste
   * chaînée et la suit en lisant le `nodeType` de chaque nœud, une propriété
   * posée par le constructeur : un accesseur sur leur prototype la reçoit.
   */
  const attributesWalked = (html: string, run: (document: Document) => void): number => {
    const proto = Object.getPrototypeOf(parseHTML('<p a="1">x</p>').document.querySelector('p')!.attributes[0]) as object;
    const type = Symbol('nodeType');
    let walked = 0;
    Object.defineProperty(proto, 'nodeType', {
      configurable: true,
      get(this: Record<symbol, number>) { walked++; return this[type]; },
      set(this: Record<symbol, number>, value: number) { this[type] = value; },
    });
    try {
      const { document } = parseHTML(html);
      walked = 0;
      run(document as unknown as Document);
      return walked;
    } finally {
      delete (proto as { nodeType?: number }).nodeType;
    }
  };

  // Campagne 1.11.5-r2 (#6) : retirer puis reposer chaque attribut relisait
  // la liste entière à chaque fois (linkedom) — 40 000 attributs coûtaient
  // de 3 à 7 s, et l'extraction de la page tout le délai du worker. La mise
  // en minuscules est linéaire, et rend exactement ce qu'elle rendait.
  it('40 000 attributs en casse mixte sur un élément : mis en minuscules en temps linéaire', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `A${i}="${i}"`).join(' ');
    const walk = (n: number) => attributesWalked(`<!doctype html><html><head></head><body><p ${many(n)}>x</p></body></html>`, (document) => {
      lowercaseAttributeNames(document.documentElement);
      const p = document.querySelector('p')!;
      expect(p.attributes.length).toBe(n);
      expect(p.getAttribute(`a${n - 1}`)).toBe(String(n - 1));
      expect(p.attributes[0].name).toBe('a0');
    });
    // Compté, pas chronométré : chaque attribut est lu quelques fois, vérifications comprises.
    const walked = walk(40_000);
    expect(walked).toBeGreaterThan(40_000);
    expect(walked).toBeLessThan(40_000 * 10);
  });

  it('des milliers d’attributs répétés en casse différente : linéaire aussi, la première valeur gardée', () => {
    const n = 20_000;
    const attrs = [...Array.from({ length: n }, (_, i) => `a${i}="first-${i}"`), ...Array.from({ length: n }, (_, i) => `A${i}="second-${i}"`)].join(' ');
    const walked = attributesWalked(`<!doctype html><html><head></head><body><p ${attrs}>x</p></body></html>`, (document) => {
      lowercaseAttributeNames(document.documentElement);
      const p = document.querySelector('p')!;
      expect(p.attributes.length).toBe(n);
      expect(p.getAttribute('a0')).toBe('first-0');
      expect(p.getAttribute(`a${n - 1}`)).toBe(`first-${n - 1}`);
      expect(p.attributes[n - 1].name).toBe(`a${n - 1}`);
    });
    expect(walked).toBeGreaterThan(2 * n);
    expect(walked).toBeLessThan(2 * n * 10);
  });

  it('`class` et `style` en casse mixte : la classe et le style se relisent comme écrits', () => {
    const body = lowered('<div CLASS="a  b" id="i"></div><p Style="color: red" class="x"></p><span class="un" Class="deux"></span><em Class="trois" class="quatre"></em>');
    const div = body.querySelector('div')!;
    expect(names(div)).toEqual(['class=a b', 'id=i']);
    expect(div.classList.contains('b')).toBe(true);
    expect(body.querySelector('.a')).toBe(div);
    const p = body.querySelector('p') as unknown as HTMLElement;
    expect(names(p)).toEqual(['style=color: red', 'class=x']);
    expect(p.style.color).toBe('red');
    expect(names(body.querySelector('span')!)).toEqual(['class=un']);
    const em = body.querySelector('em')!;
    expect(names(em)).toEqual(['class=trois']);
    expect(em.className).toBe('trois');
    expect(body.querySelector('.quatre')).toBeNull();
  });

  it('les valeurs restent celles de la page (guillemets, `&`, vide) et l’élément se relit à l’identique', () => {
    const body = lowered('<img Alt="Tom &amp; &quot;Jerry&quot;" SRC="/a.jpg?x=1&amp;y=2" Hidden data-X="">');
    const img = body.querySelector('img')!;
    expect(img.getAttribute('alt')).toBe('Tom & "Jerry"');
    expect(img.getAttribute('src')).toBe('/a.jpg?x=1&y=2');
    expect(img.hasAttribute('hidden')).toBe(true);
    expect(img.getAttribute('data-x')).toBe('');
    // Comme si la page avait écrit ces noms en minuscules.
    const { document } = parseHTML('<!doctype html><html><head></head><body><img alt="Tom &amp; &quot;Jerry&quot;" src="/a.jpg?x=1&amp;y=2" hidden data-x=""></body></html>');
    expect(body.innerHTML).toBe(document.body.innerHTML);
  });

  // Le renommage en place suppose un nom réécrivable (linkedom) : sinon, le
  // chemin d'avant (retirer, reposer) rend la même chose.
  it('un nœud d’attribut au nom figé : même résultat par l’ancien chemin', () => {
    const { document } = parseHTML('<!doctype html><html><head></head><body><p Data-A="1" b="2" DATA-a="3">x</p></body></html>');
    const p = document.querySelector('p')!;
    Object.defineProperty(p.attributes[0], 'name', { value: 'Data-A', writable: false });
    lowercaseAttributeNames(document.documentElement as unknown as Element);
    expect(names(p as unknown as Element)).toEqual(['data-a=1', 'b=2']);
  });
});
