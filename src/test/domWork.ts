/*
 * Le travail fait sur un document, compté aux accès : une mesure que la charge
 * de la machine ne fausse pas, contrairement à une durée. Les compteurs se
 * posent sur les prototypes de l'analyseur qui a fait le document (linkedom ou
 * jsdom), puis s'en retirent. Pour du texte sans document, voir
 * `server/test/workMeasures.ts`.
 */

/** Une chaîne compte sa longueur, une collection (enfants, résultats d'une recherche) son nombre d'éléments : c'est ce qu'on parcourt. */
const cost = (v: unknown): number =>
  (typeof v === 'string' ? v.length : v && typeof (v as { length?: unknown }).length === 'number' ? (v as { length: number }).length + 1 : 1);

type Seen = (name: string, value: unknown, node: unknown) => void;

/** Pose un compteur sur `names` (accesseurs et méthodes) dans la chaîne de prototypes d'un élément et d'un nœud texte de `doc` ; rend de quoi le retirer. */
function watch(doc: Document, names: string[], seen: Seen): () => void {
  const patched: Array<[object, string, PropertyDescriptor]> = [];
  for (const probe of [doc.createElement('i'), doc.createTextNode('x')]) {
    for (let proto: object | null = Object.getPrototypeOf(probe); proto; proto = Object.getPrototypeOf(proto)) {
      for (const name of names) {
        const desc = Object.getOwnPropertyDescriptor(proto, name);
        if (!desc || patched.some(([p, n]) => p === proto && n === name)) continue;
        if (desc.get) {
          const get = desc.get;
          patched.push([proto, name, desc]);
          Object.defineProperty(proto, name, { ...desc, get(this: unknown) { const v = get.call(this); seen(name, v, this); return v; } });
        } else if (typeof desc.value === 'function') {
          const fn = desc.value as (...a: unknown[]) => unknown;
          patched.push([proto, name, desc]);
          Object.defineProperty(proto, name, { ...desc, value(this: unknown, ...a: unknown[]) { const v = fn.apply(this, a); seen(name, v, this); return v; } });
        }
      }
    }
  }
  return () => { for (const [proto, name, desc] of patched.reverse()) Object.defineProperty(proto, name, desc); };
}

/** Les caractères de texte lus (`textContent`) pendant `run`. */
export function charsRead(doc: Document, run: () => void): number {
  let total = 0;
  const stop = watch(doc, ['textContent'], (_name, v) => { total += typeof v === 'string' ? v.length : 0; });
  try { run(); } finally { stop(); }
  return total;
}

const STEPS = [
  'textContent', 'nextElementSibling', 'previousElementSibling', 'nextSibling', 'previousSibling', 'parentElement', 'parentNode',
  'children', 'childNodes', 'firstChild', 'lastChild', 'firstElementChild',
  'querySelectorAll', 'querySelector', 'closest', 'matches', 'contains', 'cloneNode', 'getElementsByTagName',
];

/** Le travail fait sur le document pendant `run` : caractères de texte lus, pas vers un voisin, un enfant ou un parent, sélecteurs évalués. */
export function domWork(doc: Document, run: () => void): number {
  let total = 0;
  const stop = watch(doc, STEPS, (_name, v) => { total += cost(v); });
  try { run(); } finally { stop(); }
  return total;
}

/** Les caractères lus dans les attributs pendant `run` : un `alt` peut être aussi long qu'un article. */
export function attributeCharsRead(doc: Document, run: () => void): number {
  let total = 0;
  const stop = watch(doc, ['getAttribute'], (_name, v) => { total += cost(v); });
  try { run(); } finally { stop(); }
  return total;
}

/** Les lectures d'attributs et de noms de balise pendant `run` : ce que coûte de juger un élément, sans lire son texte. */
export function elementReads(doc: Document, run: () => void): number {
  let total = 0;
  const stop = watch(doc, ['getAttribute', 'hasAttribute', 'tagName'], () => { total++; });
  try { run(); } finally { stop(); }
  return total;
}

export interface DomReads { queries: number; textReads: number }

/** Compte, jusqu'à `stop`, les requêtes de sélecteur et les lectures du texte d'un nœud texte. Pour un travail asynchrone ; sinon `countDomReads`. */
export function startDomReads(doc: Document): { counts: DomReads; stop: () => void } {
  const counts = { queries: 0, textReads: 0 };
  const stop = watch(doc, ['querySelectorAll', 'querySelector', 'textContent'], (name, _v, node) => {
    if (name !== 'textContent') counts.queries++;
    else if ((node as Node).nodeType === 3) counts.textReads++;
  });
  return { counts, stop };
}

/** Les requêtes de sélecteur (`querySelectorAll`, `querySelector`) et les lectures du texte d'un nœud texte pendant `run`. */
export function countDomReads(doc: Document, run: () => void): DomReads {
  const { counts, stop } = startDomReads(doc);
  try { run(); } finally { stop(); }
  return counts;
}
