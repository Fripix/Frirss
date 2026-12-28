/*
 * Les formules MathML d'un article, en texte simple.
 *
 * Le profil de DOMPurify retire `<math>` ET son contenu : « Soit β = 0,2 le
 * pas » s'affichait « Soit  le pas », et une page de science perdait toutes ses
 * formules (campagne 1.12.1, H4-1). Le profil ne s'élargit pas (FEATURES,
 * « Piège majeur ») : le MathML se mêle au HTML dans l'analyseur, et c'est par
 * là que passent les contournements connus. La formule est donc réécrite AVANT
 * l'assainissement, qui repasse ensuite sur le résultat comme sur le reste.
 *
 * Rien de la formule n'est recopié : ni balise, ni attribut. La sortie n'est
 * faite que de nœuds de texte, de `<sub>`, `<sup>` et `<br>`, dans un
 * `<bdi class="math-text" dir="ltr">` — une formule se lit de gauche à droite
 * dans une phrase arabe aussi. Fractions `(a + b)/(2c)`, racines `√(x + 1)`,
 * matrices `[a, b; c, d]` : du texte, donc cherchable, traduisible, et coupé en
 * fin de ligne sur un téléphone.
 */

const MATH = /<math\b/i;
const CONVERTED = 'bdi.math-text';

/** Au-delà, l'imbrication ne se lit plus : le texte seul est gardé. */
const DEPTH_MAX = 60;
/** Nœuds de formule réécrits par document ; au-delà, le texte seul aussi. */
const NODES_MAX = 200_000;
/** Une formule plus longue, blancs non comptés, n'en est pas une : son texte seul, d'un trait. */
const FORMULA_MAX = 20_000;
/**
 * Nœuds relus autour des formules d'un document (doublon, saut de ligne), en
 * proportion de sa taille ; au-delà, on garde tout. Un rendu de KaTeX, lu une
 * fois, compte au moins 13 caractères par nœud. Un long texte compte pour
 * plusieurs (`LOOK_CHARS`).
 */
const looksFor = (html: string) => 10_000 + html.length / 4;

/** Ce qu'un document piégé peut encore coûter (`docs/TESTING.md`, « Tester un coût sans horloge »). */
interface Budget { nodes: number; looks: number }

const TOKENS = new Set(['mi', 'mn', 'mo', 'mtext', 'ms']);
/** Enveloppes d'un seul contenu, sans effet sur le texte. */
const WRAPPERS = new Set(['mrow', 'mstyle', 'mpadded', 'semantics', 'math', 'menclose', 'merror']);
const SCRIPTS = new Set(['msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover', 'mmultiscripts']);
const UNREAD = new Set(['annotation', 'annotation-xml', 'script', 'style', 'template', 'mphantom', 'none', 'mprescripts']);

/** Opérateurs entourés d'espaces entre deux termes. */
const SPACED = /^(?:[=≠<>≤≥≦≧≪≫≈≅≃≡∼∝≐≔≕∈∉∋⊂⊃⊆⊇⊄⊊⊋→←↔⇒⇐⇔↦⟶⟵⟹⟸⟺⟼∧∨∪∩∖⊕⊗⊙±∓+−×÷⋅·*∗∘≺≻⊢⊨≲≳≜]|:=|==|!=|<=|>=|->|=>)$/;
/** Une barre au milieu d'une formule (« x | y ») ; une barre de valeur absolue porte `stretchy` ou `fence`. */
const BAR = /^[|∣∥‖]$/;
const OPEN = /^[([{⟨⌊⌈]$/;
const CLOSE = /^[)\]}⟩⌋⌉]$/;
const BIG = /^[∑∏∐∫∬∭∮⋃⋂⋁⋀⨁⨂⨆]$/;
const LETTER = /\p{L}/u;
/** Ce après quoi un nom, une fraction ou une somme se détache. */
const STUCK = /[\p{L}\p{N}\p{M})\]}′°]$/u;
/** Ce qu'un nom de fonction, une somme ou une fraction tient à distance. */
const OPERAND = /^[\p{L}\p{N}√∛∜∑∏∫∂∇∞]/u;
/** Accents posés sur une lettre seule. */
const ACCENTS: Record<string, string> = {
  '^': '\u0302', 'ˆ': '\u0302', '~': '\u0303', '˜': '\u0303', '∼': '\u0303', '¯': '\u0304', 'ˉ': '\u0304', '‾': '\u0304', '―': '\u0304', '_': '\u0304',
  '˙': '\u0307', '.': '\u0307', '¨': '\u0308', 'ˇ': '\u030C', '˘': '\u0306', '→': '\u20D7', '⃗': '\u20D7',
};
/** Traits et accolades étirés : un dessin, pas un signe. */
const DRAWN = /^[_‾―⎯⏞⏟⏠⏡︷︸]$/;
/** Ensembles usuels : ℝ ne se lit pas comme R. */
const DOUBLE_STRUCK: Record<string, string> = { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' };

const squeezed = (text: string) => text.replace(/\s+/g, ' ');
const isElement = (n: Node): n is Element => n.nodeType === 1;
const isFormula = (el: Element) => el.matches(`math, ${CONVERTED}`);

/** Le texte d'un élément, sans ses scripts ni ses feuilles de style. */
function readText(el: Node): string {
  const walker = el.ownerDocument!.createTreeWalker(el, 0x5 /* éléments et textes */, (n) =>
    (isElement(n) && UNREAD.has(n.localName) ? 2 /* REJECT */ : 1));
  let out = '';
  while (walker.nextNode()) if (walker.currentNode.nodeType === 3) out += walker.currentNode.nodeValue ?? '';
  return out;
}

interface Glance { text: string; parts: string[]; image: boolean; formula: boolean; typeset: boolean; whole: boolean }
const LOOK_NODES = 4000;
const LOOK_TEXT = 4000;
/** Caractères relus pour le prix d'un nœud. */
const LOOK_CHARS = 16;
/** Les seules balises d'un rendu de formule : ni lien, ni appel de note (`<sup>`), ni `<em>`. */
const TYPESET = /^(?:span|nobr|svg|g|path|line|rect|use|defs)$|-/;

/** Ce texte est-il blanc ? Non s'il est trop long pour être relu à chaque formule. */
function blank(text: string, budget: Budget): boolean {
  if (text.length > LOOK_TEXT) return false;
  const at = text.search(/\S/);
  budget.looks -= (at < 0 ? text.length : at) / LOOK_CHARS;
  return at < 0;
}

/**
 * Un coup d'œil à un voisin : son texte, ses images, ses formules. `whole` est
 * faux s'il est trop gros, ou si le budget est épuisé. Un bloc vide de 10 000
 * balises placé à côté de 10 000 formules était relu en entier pour chacune.
 */
function glance(el: Element, budget: Budget): Glance {
  const seen: Glance = { text: '', parts: [], image: el.localName === 'img', formula: isFormula(el), typeset: TYPESET.test(el.localName), whole: false };
  const walker = el.ownerDocument.createTreeWalker(el, 0x5 /* éléments et textes */, (n) =>
    (isElement(n) && UNREAD.has(n.localName) ? 2 /* REJECT */ : 1));
  for (let steps = 0; steps < LOOK_NODES && seen.text.length < LOOK_TEXT && budget.looks > 0; steps++) {
    budget.looks--;
    if (!walker.nextNode()) { seen.whole = true; break; }
    const n = walker.currentNode;
    if (!isElement(n)) {
      const part = (n.nodeValue ?? '').slice(0, LOOK_TEXT);
      budget.looks -= part.length / LOOK_CHARS;
      seen.text += part;
      seen.parts.push(part);
      continue;
    }
    if (n.localName === 'img') seen.image = true;
    else if (isFormula(n)) seen.formula = true;
    if (!TYPESET.test(n.localName)) seen.typeset = false;
  }
  return seen;
}

const childrenOf = (el: Element): Element[] => Array.from(el.children).filter((c) => !UNREAD.has(c.localName));

/** L'élément sous ses enveloppes d'un seul enfant (`<mrow><mi>x</mi></mrow>` → `<mi>`). */
function core(el: Element | undefined): Element | undefined {
  let at = el;
  for (let i = 0; at && i < DEPTH_MAX && WRAPPERS.has(at.localName); i++) {
    const kids = childrenOf(at).filter((c) => c.childNodes.length > 0 || c.localName === 'mspace');
    if (kids.length !== 1) return at;
    at = kids[0];
  }
  return at;
}

const tokenText = (el: Element) => squeezed(readText(el)).trim();

/** Une rangée tout entière entre une même paire de délimiteurs. */
function fenced(el: Element): boolean {
  if (el.localName === 'mfenced') return true;
  if (!WRAPPERS.has(el.localName)) return false;
  let depth = 0;
  const kids = childrenOf(el);
  return kids.length > 1 && kids.every((kid, i) => {
    const text = kid.localName === 'mo' ? tokenText(kid) : '';
    if (OPEN.test(text)) depth++;
    else if (CLOSE.test(text)) depth--;
    return i < kids.length - 1 ? depth > 0 : depth === 0;
  });
}

/** Une rangée avec une opération, sans parenthèses : `a + b`. */
function loose(el: Element | undefined): boolean {
  return !!el && WRAPPERS.has(el.localName) && !fenced(el)
    && childrenOf(el).some((kid) => kid.localName === 'mo' && SPACED.test(tokenText(kid)));
}

/** Se lit-il d'un bloc à côté d'une barre de fraction ou d'un radical ? */
function solid(el: Element | undefined, scripts: boolean): boolean {
  if (!el) return true;
  if (el.localName === 'mi' || el.localName === 'mn' || el.localName === 'mtext') return !/\s/.test(tokenText(el));
  if (scripts && SCRIPTS.has(el.localName)) return solid(core(childrenOf(el)[0]), false);
  return scripts && fenced(el);
}

/** Écrit une formule dans `box`, en texte, `<sub>`, `<sup>` et `<br>`. */
class Writer {
  /** Textes posés hors d'un jeton : du LaTeX resté sans sa balise, ou une phrase avalée par une formule jamais refermée. */
  readonly strays: string[] = [];
  private at: Element;
  /** Dernier caractère écrit au niveau courant. */
  private tail = '';
  /** Le prochain opérande se détache : 1 après un nom ou une somme, 2 après une fraction (parenthèse comprise). */
  private gap: 0 | 1 | 2 = 0;
  /** On attend un terme : un « − » est alors un signe, pas une soustraction. */
  private wantsTerm = true;
  /** Dans un indice ou un exposant : pas d'espaces. */
  private compact = false;
  /** Opérateur qui va recevoir des indices : son espace d'après vient ensuite. */
  private holdSpace = false;
  private readonly box: Element;
  private readonly block: boolean;
  private readonly budget: Budget;

  constructor(box: Element, block: boolean, budget: Budget) {
    this.box = this.at = box;
    this.block = block;
    this.budget = budget;
  }

  private raw(text: string): void {
    const out = (this.tail === '' || this.tail === ' ') ? text.replace(/^ +/, '') : text;
    if (!out) return;
    this.at.appendChild(this.at.ownerDocument.createTextNode(out));
    this.tail = out[out.length - 1];
  }

  /** Un opérande : lettre, nombre, nom. */
  private operand(text: string, named = false): void {
    const apart = (this.gap && OPERAND.test(text)) || (named && STUCK.test(this.tail)) || (/^\d/.test(text) && /\d$/.test(this.tail));
    if (apart) this.raw(' ');
    this.gap = 0;
    this.raw(text);
    this.wantsTerm = false;
  }

  private operator(el: Element): void {
    const text = tokenText(el).replace(/^-$/, '−');
    const hold = this.holdSpace;
    this.holdSpace = false;
    if (!text || /^[\u2062-\u2064]+$/.test(text)) return;
    if (text === '\u2061') { this.gap ||= 1; return; }
    if (LETTER.test(text)) { this.operand(text, true); this.gap = 1; return; }
    const bar = BAR.test(text) && !['stretchy', 'fence', 'form'].some((name) => el.hasAttribute(name));
    if (SPACED.test(text) || (bar && !this.wantsTerm)) {
      const sign = this.wantsTerm && /^[+−±∓*∗∘⋅·]$/.test(text);
      const bare = this.compact || sign;
      if (sign && this.gap) this.raw(' ');
      this.raw(bare ? text : ` ${text}${hold ? '' : ' '}`);
      // Un point à la place d'un terme : « f(⋅ ∣ x) ».
      this.wantsTerm = !(sign && /^[⋅·]$/.test(text));
    } else if (/^[,;:]$/.test(text)) {
      this.raw(this.compact ? text : `${text} `);
      this.wantsTerm = true;
    } else if (OPEN.test(text)) {
      if (this.gap === 2) this.raw(' ');
      this.raw(text);
      this.wantsTerm = true;
    } else if (BIG.test(text)) {
      if (STUCK.test(this.tail)) this.raw(' ');
      this.raw(text);
      this.gap = 1;
      this.wantsTerm = true;
      return;
    } else {
      this.raw(text);
      // Une barre de valeur absolue ouvre ou ferme : selon ce qu'on attendait.
      if (!BAR.test(text)) this.wantsTerm = false;
    }
    this.gap = 0;
  }

  private token(el: Element): void {
    if (el.localName === 'mo') return this.operator(el);
    if (el.localName === 'mtext') {
      const text = squeezed(readText(el));
      if (this.gap && OPERAND.test(text)) this.raw(' ');
      this.gap = 0;
      this.raw(text);
      if (text.trim()) this.wantsTerm = false;
      return;
    }
    let text = tokenText(el);
    if (!text) return;
    if (el.localName === 'ms') text = `"${text}"`;
    if (el.localName === 'mi' && el.getAttribute('mathvariant') === 'double-struck') text = DOUBLE_STRUCK[text] ?? text;
    const named = el.localName === 'mi' && text.length > 1 && /^\p{L}{2,}/u.test(text);
    this.operand(text, named);
    if (named) this.gap = 1;
  }

  /** `run` dans un `<sub>` ou un `<sup>` ; rien ne reste s'il n'a rien écrit. */
  private script(tag: 'sub' | 'sup', run: () => void): void {
    const before = { at: this.at, tail: this.tail, gap: this.gap, wantsTerm: this.wantsTerm, compact: this.compact };
    const el = this.at.ownerDocument.createElement(tag);
    this.at.appendChild(el);
    Object.assign(this, { at: el, tail: '', gap: 0, wantsTerm: true, compact: true });
    run();
    const empty = !el.firstChild;
    Object.assign(this, before);
    if (empty) el.remove();
    else if (this.tail === '' || this.tail === ' ') this.tail = ')';
  }

  private group(el: Element | undefined, scripts: boolean, depth: number): void {
    if (!el) return;
    const bare = solid(core(el), scripts);
    if (!bare) { this.raw('('); this.wantsTerm = true; }
    this.node(el, depth);
    this.gap = 0;
    if (!bare) this.raw(')');
    this.wantsTerm = false;
  }

  private withScripts(base: Element | undefined, sub: Element | undefined, sup: Element | undefined, depth: number, over = false): void {
    const inner = core(base);
    const spaced = inner?.localName === 'mo' && SPACED.test(tokenText(inner)) && !this.compact;
    // Sans parenthèses, « √x² » se lirait √(x²), et un trait sur A ∪ B ne couvrirait que B.
    if (inner && (/^(?:mfrac|msqrt|mroot)$/.test(inner.localName) || (over && loose(inner)))) this.group(base, over, depth);
    else if (base) {
      this.holdSpace = spaced;
      this.node(base, depth);
      this.holdSpace = false;
    }
    if (sub) this.script('sub', () => this.node(sub, depth));
    const mark = sup ? core(sup) : undefined;
    const sign = mark && TOKENS.has(mark.localName) ? tokenText(mark) : '';
    if (/^[′″‴⁗']+$/.test(sign)) this.raw(sign);
    else if (sign === '∘' && /\d$/.test(this.tail)) this.raw('°');
    else if (sup) this.script('sup', () => this.node(sup, depth));
    if (spaced) this.raw(' ');
  }

  /** `<mover>`, `<munder>`, `<munderover>` : accent d'une lettre, sinon bornes en indice et en exposant. */
  private withLimits(el: Element, depth: number): void {
    const [base, first, second] = childrenOf(el);
    let under: Element | undefined = el.localName === 'mover' ? undefined : first;
    let over: Element | undefined = el.localName === 'mover' ? first : second;
    const signOf = (limit: Element | undefined) => {
      const inner = core(limit);
      return inner && TOKENS.has(inner.localName) ? tokenText(inner) : '';
    };
    const accent = ACCENTS[signOf(over)];
    const letter = core(base);
    if (accent && !under && letter && letter.localName !== 'mo' && TOKENS.has(letter.localName) && [...tokenText(letter)].length === 1) {
      this.operand((tokenText(letter) + accent).normalize('NFC'));
      return;
    }
    if (DRAWN.test(signOf(under))) under = undefined;
    if (/^[⏞⏠︷]$/.test(signOf(over))) over = undefined;
    this.withScripts(base, under, over, depth, !!over);
  }

  private radical(body: Element[], index: Element | undefined, depth: number): void {
    const order = core(index);
    const root = index ? { 2: '√', 3: '∛', 4: '∜' }[order && TOKENS.has(order.localName) ? tokenText(order) : ''] : '√';
    if (this.gap) this.raw(' ');
    this.gap = 0;
    if (!root) this.script('sup', () => this.node(index!, depth));
    this.raw(root ?? '√');
    const only = body.length === 1 ? core(body[0]) : undefined;
    const bare = !!only && solid(only, false);
    if (!bare) this.raw('(');
    this.wantsTerm = true;
    for (const kid of body) this.node(kid, depth);
    if (!bare) this.raw(')');
    this.gap = 2;
    this.wantsTerm = false;
  }

  /**
   * Entre délimiteurs (`[`, `{`, `|`…), une matrice : « a, b; c, d ». Sans eux,
   * des équations alignées : une ligne chacune dans une formule en bloc.
   */
  private table(el: Element, depth: number): void {
    const matrix = /[([{⟨⌊⌈|∣∥‖]$/.test(this.tail);
    childrenOf(el).forEach((row, r) => {
      if (r > 0) {
        if (!matrix && this.block && !this.compact && this.tail) {
          this.at.appendChild(this.at.ownerDocument.createElement('br'));
          this.tail = '';
        } else if (this.tail) this.raw('; ');
        this.wantsTerm = true;
      }
      const cells = /^m(?:labeled)?tr$/.test(row.localName) ? childrenOf(row) : [row];
      // `<mlabeledtr>` : le numéro de l'équation est écrit en premier, lu en dernier.
      if (row.localName === 'mlabeledtr') cells.push(...cells.splice(0, 1));
      cells.forEach((cell, c) => {
        if (c > 0 && this.tail) {
          this.raw(matrix ? ', ' : ' ');
          if (matrix) this.wantsTerm = true;
        }
        this.gap = 0;
        this.node(cell, depth);
      });
    });
    this.gap = 0;
  }

  /** Les enfants d'une rangée, dans l'ordre. */
  row(el: Element, depth: number): void {
    for (const child of Array.from(el.childNodes)) {
      if (isElement(child)) this.node(child, depth + 1);
      else if (child.nodeType === 3 && /\S/.test(child.nodeValue ?? '')) this.strays.push(squeezed(child.nodeValue!).trim());
    }
  }

  private node(el: Element, depth: number): void {
    const name = el.localName;
    if (UNREAD.has(name)) return;
    if (depth > DEPTH_MAX || --this.budget.nodes < 0) {
      this.operand(squeezed(readText(el)).trim());
      return;
    }
    if (TOKENS.has(name)) return this.token(el);
    const kids = childrenOf(el);
    const next = depth + 1;
    switch (name) {
      case 'msub': return this.withScripts(kids[0], kids[1], undefined, next);
      case 'msup': return this.withScripts(kids[0], undefined, kids[1], next);
      case 'msubsup': return this.withScripts(kids[0], kids[1], kids[2], next);
      case 'munder': case 'mover': case 'munderover': return this.withLimits(el, next);
      case 'mfrac':
        // Un coefficient du binôme n'a pas de barre : « (n; k) ».
        if (/^0(?:\D|$)/.test(el.getAttribute('linethickness') ?? '')) {
          this.node(kids[0] ?? el.ownerDocument.createElement('none'), next);
          this.raw('; ');
          this.wantsTerm = true;
          if (kids[1]) this.node(kids[1], next);
          return;
        }
        if (this.gap || STUCK.test(this.tail)) this.raw(' ');
        this.gap = 0;
        this.group(kids[0], true, next);
        this.raw('/');
        this.group(kids[1], true, next);
        this.gap = 2;
        return;
      case 'msqrt': return this.radical(kids, undefined, next);
      case 'mroot': return this.radical(kids.slice(0, 1), kids[1], next);
      case 'mtable': return this.table(el, next);
      case 'mspace': {
        const width = /^([\d.]+)(px)?/.exec(el.getAttribute('width') ?? '');
        if (width && Number(width[1]) > (width[2] ? 3 : 0.25)) this.raw(' ');
        return this.row(el, depth);
      }
      case 'mfenced': {
        const separators = [...(el.getAttribute('separators') ?? ',').replace(/\s/g, '')];
        this.raw(squeezed(el.getAttribute('open') ?? '(').trim());
        kids.forEach((kid, i) => {
          if (i > 0 && separators.length) this.raw(`${separators[Math.min(i, separators.length) - 1]} `);
          this.wantsTerm = true;
          this.gap = 0;
          this.node(kid, next);
        });
        this.raw(squeezed(el.getAttribute('close') ?? ')').trim());
        this.gap = 0;
        this.wantsTerm = false;
        return;
      }
      case 'mmultiscripts': {
        const all = Array.from(el.children);
        const split = all.findIndex((c) => c.localName === 'mprescripts');
        const post = split < 0 ? all.slice(1) : all.slice(1, split);
        const scripts = (list: Element[]) => list.forEach((s, i) => this.script(i % 2 ? 'sup' : 'sub', () => this.node(s, next)));
        if (split >= 0) scripts(all.slice(split + 1));
        if (all[0]) this.node(all[0], next);
        scripts(post);
        return;
      }
      case 'maction': {
        const chosen = kids[Number(el.getAttribute('selection') ?? 1) - 1] ?? kids[0];
        if (chosen) this.node(chosen, next);
        return;
      }
      default: return this.row(el, depth);
    }
  }

  /** Le texte écrit, sans blanc aux extrémités. */
  finish(): string {
    const { firstChild, lastChild } = this.box;
    if (firstChild?.nodeType === 3) firstChild.nodeValue = (firstChild.nodeValue ?? '').trimStart();
    if (lastChild?.nodeType === 3) lastChild.nodeValue = (lastChild.nodeValue ?? '').trimEnd();
    this.box.normalize();
    return this.box.textContent ?? '';
  }

  add(text: string): void {
    this.raw(` ${text}`);
  }
}

/** Ce qui compte pour reconnaître un même texte écrit deux fois. */
const signs = (text: string): string[] => [...text.normalize('NFKC').replace(/[\s\u200b-\u200f\u2060-\u2064\ufeff]/g, '').replace(/-/g, '−').replace(/[*∗]/g, '*').replace(/['’]/g, '′')];

/** Combien de fois chaque signe est là. */
function counted(text: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of text) counts.set(c, (counts.get(c) ?? 0) + 1);
  return counts;
}

/** La part des signes de `text` qu'on retrouve dans `from`, chacun compté autant de fois qu'il y est. */
function shared(text: string[], from: Map<string, number>): number {
  let found = 0;
  for (const [c, n] of counted(text)) found += Math.min(n, from.get(c) ?? 0);
  return text.length ? found / text.length : 0;
}
const isTex = (text: string) => /\\[a-z]|[\^_]/i.test(text);

/** Le LaTeX d'une formule : son annotation, sinon son `alttext`. */
function texOf(math: Element): string {
  const notes = Array.from(math.querySelectorAll('annotation'));
  const note = notes.find((n) => /tex/i.test(n.getAttribute('encoding') ?? '')) ?? notes[0];
  return squeezed(note?.textContent || math.getAttribute('alttext') || '').trim();
}

/** Deux écritures LaTeX d'une même formule, à l'enveloppe et aux blancs près. */
const sameTex = (a: string, b: string): boolean => {
  const bare = (tex: string) => tex.replace(/\\(?:display|text)style/g, '').replace(/[\s{}$]/g, '');
  return bare(a) !== '' && bare(a) === bare(b);
};

/** Éléments qui ne tiennent qu'une formule : `<span>`, `<nobr>`, balises de MathJax. */
const holdsFormula = (el: Element | null): el is Element => !!el && (/^(?:span|nobr)$/.test(el.localName) || el.localName.includes('-'));

const SIBLINGS_MAX = 20;

/** Les lettres et chiffres d'un texte, sans accents : tout ce que le rendu visuel et le MathML écrivent pareil. */
const letters = (text: string): string[] => [...text.normalize('NFKD')].filter((c) => /[\p{L}\p{N}]/u.test(c) && !/\p{Lm}/u.test(c));

/**
 * Le texte des jetons de la formule, sans le LaTeX resté à nu entre eux ;
 * `mphantom` compris, le rendu visuel et le LaTeX l'ont aussi.
 */
function tokensOf(math: Element): string {
  const walker = math.ownerDocument.createTreeWalker(math, 0x5 /* éléments et textes */, (n) =>
    (isElement(n) && n.localName !== 'mphantom' && UNREAD.has(n.localName) ? 2 /* REJECT */ : 1));
  let out = '';
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (n.nodeType !== 3) continue;
    const holder = n.parentElement!;
    if (TOKENS.has(holder.localName) || holder.namespaceURI !== math.namespaceURI) out += n.nodeValue ?? '';
  }
  return out;
}

/** Les signes sans lettre ni chiffre, tels que les deux écritures les partagent : sans accents, ni morceaux de grands crochets, ni glyphes propres à une police. */
const symbols = (text: string): string[] => [...signs(text.replace(/\\\|/g, '∥')).join('').normalize('NFKD')]
  .filter((c) => !/[\p{L}\p{N}\p{M}\p{Co}\u239b-\u23ad]/u.test(c)).map((c) => (c === '|' ? '∣' : c));

/** Les noms que LaTeXML écrit en toutes lettres dans son `<annotation-xml>`. */
const CONTENT_WORD = /^(?:(?:sub|super)script|absent|conditional|assign|norm|evaluated-at|italic-\p{L}+)$/u;

/** Ce qu'une formule donne à comparer, calculé une fois. */
class Source {
  private readonly letters: string;
  private readonly counts: Map<string, number>;
  private readonly symbols: string;

  constructor(math: Element) {
    const written = tokensOf(math);
    const all = letters(written);
    this.letters = all.join('');
    this.counts = counted(all);
    this.symbols = symbols(written).join('');
  }

  /**
   * Ce texte nu, laissé par FreshRSS à la place de `<annotation>`, est-il le
   * LaTeX de la formule ? Oui s'il a ses lettres et ses chiffres dans le même
   * ordre (`2{,}000`, `|x|`) ; deux fois, avec l'écriture de LaTeXML ; ou s'il
   * porte des commandes, sans un seul mot qu'elle n'a pas. Sinon, c'est une
   * phrase avalée par une formule jamais refermée : elle reste.
   */
  isTexIn(stray: string): boolean {
    if (isTex(stray)) {
      const words = stray.replace(/\\(?:begin|end)\{[^{}]{0,20}\}(?:\{[^{}]{0,40}\})?|\\[a-z]+/gi, ' ').split(/[\s.,;:!?()«»"]+/);
      return [...new Set(words)].every((word) => !/^[\p{L}’'-]{3,}$/u.test(word) || CONTENT_WORD.test(word) || this.letters.includes(letters(word).join('')));
    }
    const own = letters(stray).join('');
    if (own) return own === this.letters || own === this.letters + this.letters;
    return !this.letters && symbols(stray).join('') === this.symbols;
  }

  /**
   * Ce voisin caché est-il le rendu visuel de KaTeX ou de MathJax 2 ? Il a
   * toutes les lettres et tous les chiffres de la formule, pas un de plus, et
   * aucun signe qu'elle n'a pas. L'ordre est le même, sauf où le rendu empile :
   * `b + c` puis `a` pour a/(b + c) — alors chaque morceau se lit tel quel
   * dans la formule. Au moindre doute, les deux restent.
   */
  isDrawnBy({ text, parts }: Glance, math: Element): boolean {
    const own = letters(text);
    if (!own.length || !this.letters) return !own.length && !this.letters && !!this.symbols && symbols(text).join('') === this.symbols;
    if (shared(symbols(text), counted([...this.symbols])) < 1 && symbols(text).length) return false;
    if (own.join('') === this.letters) return true;
    if (own.length !== [...this.letters].length || shared(own, this.counts) < 1 || !math.querySelector(STACKED)) return false;
    // Un nom est coupé autrement des deux côtés (« GRPO » : quatre jetons ici, un morceau là).
    return [...new Set(parts)].every((part) => this.letters.includes(letters(part).join('')));
  }
}

/** Ce que le rendu visuel empile, et n'écrit donc pas dans l'ordre du MathML. */
const STACKED = 'mfrac, mroot, msubsup, munder, mover, munderover, mmultiscripts, mtable';

/**
 * La même formule écrite à côté pour l'œil : le rendu de KaTeX et de MathJax
 * (un `<span aria-hidden>` fait de lettres placées une à une), l'image de
 * Wikipédia. Elle est seule avec le MathML dans leur enveloppe commune. Ce que
 * le lecteur voit et entend n'est jamais retiré : ni un mot, ni un appel de note.
 */
function twinOf(math: Element, source: Source, tex: string, budget: Budget): Element | null {
  let holder = math;
  for (let level = 0; level < 5 && holdsFormula(holder.parentElement); level++) {
    const parent: Element = holder.parentElement;
    let other: Element | null = null;
    let look: Glance | null = null;
    let seen = 0;
    for (let n = parent.firstChild; n; n = n.nextSibling) {
      if (n === holder) continue;
      if (++seen > SIBLINGS_MAX || budget.looks <= 0) return null;
      if (!isElement(n)) {
        if (n.nodeType === 3 && !blank(n.nodeValue ?? '', budget)) return null;
        continue;
      }
      if (UNREAD.has(n.localName)) continue;
      const seenHere = glance(n, budget);
      if (!seenHere.whole) return null;
      if (!/\S/.test(seenHere.text) && !seenHere.image) continue;
      if (other) return null;
      other = n;
      look = seenHere;
    }
    if (!other || !look) { holder = parent; continue; }
    if (other.localName === 'img') return sameTex(other.getAttribute('alt') ?? '', tex) ? other : null;
    if (look.image || look.formula || !look.typeset) return null;
    // FreshRSS renomme `class` ; il garde `aria-hidden`.
    const forTheEye = other.getAttribute('aria-hidden') === 'true' || /\bkatex-html\b/.test(other.getAttribute('class') ?? '');
    return forTheEye && source.isDrawnBy(look, math) ? other : null;
  }
  return null;
}

const BLOCK = /^(?:p|div|li|dd|dt|td|th|tr|table|caption|h[1-6]|blockquote|section|article|main|aside|header|footer|center|figure|figcaption|details|summary|ul|ol|dl|pre|hr|body)$/;

/** Du texte ou une image touche-t-il la formule de ce côté, sur la même ligne ? */
function touched(from: Element, side: 'previousSibling' | 'nextSibling', budget: Budget): boolean {
  let at: Node = from;
  for (let steps = 0; steps < 40; steps++) {
    const next: Node | null = at[side];
    if (!next) {
      const parent = at.parentElement;
      if (!parent || BLOCK.test(parent.localName)) return false;
      at = parent;
      continue;
    }
    if (budget.looks <= 0) return false;
    if (next.nodeType === 3 && !blank(next.nodeValue ?? '', budget)) return true;
    if (isElement(next)) {
      if (next.localName === 'br' || BLOCK.test(next.localName)) return false;
      const { text, image } = glance(next, budget);
      if (image || /\S/.test(text)) return true;
    }
    at = next;
  }
  return false;
}

function convert(math: Element, budget: Budget, keepImages: boolean): void {
  const doc = math.ownerDocument;
  const block = /^block$/i.test(math.getAttribute('display') ?? '') || /^display$/i.test(math.getAttribute('mode') ?? '');
  const box = doc.createElement('bdi');
  box.setAttribute('class', 'math-text');
  box.setAttribute('dir', /^rtl$/i.test(math.getAttribute('dir') ?? '') ? 'rtl' : 'ltr');
  const tex = texOf(math);
  const whole = readText(math);
  if (whole.length > FORMULA_MAX && whole.replace(/\s+/g, '').length > FORMULA_MAX) {
    box.textContent = squeezed(whole).trim();
    math.replaceWith(box);
    return;
  }
  const writer = new Writer(box, block, budget);
  writer.row(math, 0);
  const source = new Source(math);
  let text = writer.finish();
  if (!text) writer.add(tex || writer.strays.join(' '));
  else {
    // Le LaTeX d'une annotation dépouillée part ; une phrase avalée par une formule jamais refermée reste.
    for (const stray of writer.strays) if (!source.isTexIn(stray)) writer.add(stray);
  }
  text = writer.finish();
  if (!text) return math.remove();
  const twin = twinOf(math, source, tex || writer.strays.join(' '), budget);
  if (twin?.localName === 'img' && keepImages) return math.remove();
  twin?.remove();
  if (block && touched(math, 'previousSibling', budget)) math.before(doc.createElement('br'));
  if (block && touched(math, 'nextSibling', budget)) math.after(doc.createElement('br'));
  math.replaceWith(box);
}

function rewrite(html: string, run: (body: Element) => void): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  try {
    run(doc.body);
    return doc.body.innerHTML;
  } finally {
    // `releaseDocument` (`parsedDocument.ts`), sans l'importer : il charge
    // DOMPurify, et la recherche se lit aussi sans DOM.
    doc.documentElement.remove();
  }
}

function convertAll(body: Element, html: string, keepImages: boolean): void {
  const budget: Budget = { nodes: NODES_MAX, looks: looksFor(html) };
  // Une formule dans une formule est partie avec celle qui la porte.
  for (const math of Array.from(body.querySelectorAll('math'))) if (math.isConnected) convert(math, budget, keepImages);
}

/**
 * Le HTML avec ses formules en texte simple. À passer AVANT l'assainissement,
 * jamais à sa place. Sans `<math>`, la chaîne ressort telle quelle, sans
 * analyse. Quand la page montre déjà la formule en image (Wikipédia), c'est
 * l'image qui reste.
 */
export function mathAsHtml(html: string): string {
  if (!MATH.test(html) || typeof DOMParser === 'undefined') return html;
  return rewrite(html, (body) => convertAll(body, html, true));
}

/** Une formule convertie, en texte seul, en une lecture : `x_i`, `e^(x^2)`. */
function plainOf(node: Node, depth = 0): string {
  if (node.nodeType === 3) return node.nodeValue ?? '';
  if (!isElement(node)) return '';
  if (node.localName === 'br') return '; ';
  if (depth > DEPTH_MAX) return node.textContent ?? '';
  let text = '';
  for (let child = node.firstChild; child; child = child.nextSibling) text += plainOf(child, depth + 1);
  if (node.localName !== 'sub' && node.localName !== 'sup') return text;
  // Un seul signe, un mot ou un nombre se passe de parenthèses.
  const bare = text.length <= 40 && ([...text].length <= 1 || /^(?:\p{L}+|\d+|\(.*\))$/u.test(text));
  return `${node.localName === 'sub' ? '_' : '^'}${bare ? text : `(${text})`}`;
}

/**
 * Pour ce qui ne lit que le texte (recherche, aperçu, résumé) : les indices et
 * exposants d'une formule s'écrivent `x_i` et `10^6`, que le retrait des
 * balises collerait en « xi » et « 106 ». Vaut aussi pour un extrait déjà
 * converti.
 */
export function mathAsPlain(html: string): string {
  if ((!MATH.test(html) && !html.includes('class="math-text"')) || typeof DOMParser === 'undefined') return html;
  return rewrite(html, (body) => {
    convertAll(body, html, false);
    // Une formule dans une formule part avec celle qui la porte. De la fin vers
    // le début : dans l'autre sens, Chromium met 2,8 s pour 40 000 formules.
    const boxes = Array.from(body.querySelectorAll(CONVERTED)).filter((box) => !box.parentElement?.closest(CONVERTED));
    for (const box of boxes.reverse()) box.replaceWith(box.ownerDocument.createTextNode(plainOf(box)));
    body.normalize();
  });
}
