import { anchorOf, ANCHORS, fromHere } from './inPageAnchor';

// D'après `server/extract.ts` (`callsNote`) : mêmes formes d'appel, mêmes noms,
// et ceux de Word (`_ftn1`, `_edn1`).
const NOTE_CALL = /^[[(]?(?:\d{1,3}|[*†‡]{1,3})[\])]?$/;
const NOTE_NAME = /(?:^|[^a-z])(?:fn|ftn|edn|foot|(?:foot|end|side)?notes?|refs?|cite|citation)(?![a-z])/i;
const COMMENT_NAME = /(?:^|[^a-z0-9])(?:comments?|commentaires?|disqus|respond)(?![a-z0-9])/i;
/** Au-delà, la note se lit mieux à sa place : le lien y mène, comme avant. */
const NOTE_MAX = 1500;
const BLOCK = 'li, p, dd, td, blockquote, aside, div, section';
const ARROWS = /[↩↑⤴]/;

const hrefOf = (link: Element) => (link.getAttribute('href') || '').trim();
const linksIn = (el: Element) => Array.from(el.querySelectorAll('a[href*="#"]'));
const nameOf = (el: Element) => el.id || el.getAttribute('data-sanitized-id') || el.getAttribute('name') || '';
const labelOf = (el: Element) => (el.textContent || '').trim();

/** `target` est-il l'endroit de l'appel : le lien, ce qui l'entoure, ou une ancre vide à côté ? */
function marksCall(target: Element, call: Element): boolean {
  return target.contains(call) || call.contains(target) || (!labelOf(target) && !!target.parentElement?.contains(call));
}

/** Le bloc que `target` ouvre, si la note y est tout entière. */
function blockOf(target: Element, body: Element): Element | null {
  const term = target.closest('dt');
  const block = term ? term.nextElementSibling : target.closest(BLOCK);
  if (!block || block === body || !body.contains(block) || block.matches('td, dt')) return null;
  if (term) return block;
  // Ce qui précède l'ancre dans le bloc : au plus le numéro de la note.
  const before = document.createRange();
  before.setStart(block, 0);
  before.setEndBefore(block === target ? block.firstChild ?? block : target);
  if (/\p{L}/u.test(before.toString())) return null;
  if (block.tagName !== 'P') return block;
  // La note peut compter d'autres paragraphes : son enveloppe les tient (Word).
  const parent = block.parentElement;
  if (parent && parent !== body && parent.firstElementChild === block && (parent.tagName === 'LI' || /\d/.test(nameOf(parent)) && NOTE_NAME.test(nameOf(parent)))) return parent;
  // Sans enveloppe, rien ne dit où elle finit, sauf la note suivante.
  const next = block.nextElementSibling;
  const ends = !next || /^(?:H\d|HR)$/.test(next.tagName) || [next, ...Array.from(next.querySelectorAll(ANCHORS))].some((el) => NOTE_NAME.test(nameOf(el)));
  return ends ? block : null;
}

/**
 * Le HTML de la note que `link` appelle, prêt pour une bulle, ou `null` : ce
 * n'est pas un appel de note, ou sa note ne se découpe pas sûrement. Le lien
 * mène alors à sa cible, comme les autres. `body` est déjà assaini.
 */
export function footnoteOf(link: Element, body: Element, pageUrl?: string | null): string | null {
  const targetOf = (a: Element) => {
    const href = hrefOf(a);
    return href[0] === '#' || fromHere(href, pageUrl) ? anchorOf(href, body) : null;
  };
  const label = labelOf(link);
  const target = NOTE_CALL.test(label) ? targetOf(link) : null;
  if (!target || COMMENT_NAME.test(nameOf(target))) return null;
  // La note suit son appel : dans l'autre sens, c'est le lien de retour.
  if (!(link.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING)) return null;
  const block = blockOf(target, body);
  if (!block || block.contains(link)) return null;

  const calls = linksIn(body).filter((a) => !block.contains(a) && targetOf(a) === target);
  const backs = linksIn(block).filter((a) => {
    const to = targetOf(a);
    return to ? calls.some((call) => marksCall(to, call)) : ARROWS.test(labelOf(a));
  });
  if (!NOTE_NAME.test(nameOf(target))) {
    // Sans nom de note : un exposant, et son numéro dans l'ancre ou un retour vers lui.
    if (!link.closest('sup') && !link.querySelector('sup')) return null;
    const number = label.replace(/\D/g, '');
    if (number && !backs.length && !nameOf(target).split(/\D+/).some((part) => part !== '' && Number(part) === Number(number))) return null;
  }
  // Plusieurs notes dans le même bloc.
  const marks = Array.from(block.querySelectorAll(ANCHORS))
    .filter((el) => el !== target && !el.contains(target) && NOTE_NAME.test(nameOf(el)) && !/ref/i.test(nameOf(el).replace(/^cite_note/, '')));
  if (block.querySelector('h1, h2, h3, h4, h5, h6') || marks.length) return null;

  const originals = linksIn(block);
  const copy = block.cloneNode(true) as Element;
  const gone = new Set(linksIn(copy).filter((_, i) => backs.includes(originals[i])));
  const local = new Set(linksIn(copy).filter((a, i) => hrefOf(a)[0] === '#' || targetOf(originals[i])));
  for (const a of local) {
    // Un renvoi (« Dupont 2001 », « voir la note 2 ») reste, en texte.
    if (!gone.has(a)) { a.replaceWith(...Array.from(a.childNodes)); continue; }
    // Le retour part avec ce qui n'entourait que lui : « ↑ a et b ».
    let shell: Element = a;
    for (let p = a.parentElement; p && p !== copy && /^(?:SPAN|SUP|SMALL|B|I|EM|STRONG)$/.test(p.tagName); p = p.parentElement) {
      const rest = Array.from(gone).filter((g) => p.contains(g)).reduce((text, g) => text.replace(labelOf(g), ''), p.textContent || '');
      if (rest.replace(/[^\p{L}\p{N}]/gu, '').length > 3) break;
      shell = p;
    }
    shell.remove();
  }
  const first = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  for (let n = first.nextNode(); n; n = first.nextNode()) {
    n.nodeValue = (n.nodeValue || '').replace(/^[\s↑^]+/, '');
    if (n.nodeValue) break;
  }
  for (const el of Array.from(copy.querySelectorAll(ANCHORS))) { el.removeAttribute('id'); el.removeAttribute('data-sanitized-id'); el.removeAttribute('name'); }
  const text = labelOf(copy);
  if (text.length > NOTE_MAX || (!/\p{L}/u.test(text) && !copy.querySelector('img'))) return null;
  return copy.innerHTML.trim();
}
