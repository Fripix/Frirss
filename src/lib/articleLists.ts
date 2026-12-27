/**
 * Puces et numéros des listes d'un article. La feuille de style rend au
 * navigateur ses marques (`.article-content :is(ul, ol)`) ; ici, sur l'arbre
 * assaini, ce qu'elle ne peut pas voir : les listes où une marque ferait double
 * emploi (`no-marker`), le `type` d'une liste numérotée, la place d'un long
 * numéro. Tout vaut pour le flux, l'article complet, la traduction et l'aperçu
 * du balayage, qui passent par `sanitizeArticleBody`.
 */

/** Ce qui se voit sans être du texte. */
const SEEN = 'img, picture, video, audio, iframe, input, button, select, textarea, hr, canvas, object, math';
const MEDIA = 'img, picture, video, iframe';

/** Un numéro tapé en tête : « 1. », « 2) », « ٣- ». Pas « 1.5 L » ni « 2024. ». */
const TYPED_NUMBER = /^[\s([]*([0-9]{1,3}|[٠-٩]{1,3}|[۰-۹]{1,3})\s?[.)\]:–-](?![0-9٠-٩۰-۹])/;
/** Une puce tapée en tête : un signe, un tiret suivi d'un blanc, un émoji. */
const TYPED_BULLET = /^\s*(?:[•‣⁃◦▪▫●○■□►▶▸▹◆◇➤➜→✓✔✗✘·]|[-–—*]\s|\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|[0-9]\uFE0F?\u20E3)/u;

/** `type` d'une liste que HTML reconnaît aussi sur une entrée. */
const TYPES: Record<string, RegExp> = { OL: /^[1aAiI]$/, UL: /^(?:disc|circle|square)$/i };

interface Item {
  el: Element;
  /** Son texte, sans celui des sous-listes. */
  text: string;
  blank: boolean;
  media: boolean;
  checkbox: boolean;
  /** Ses liens à ancre, `[page, ancre]` (page `''` : celle-ci) ; `null` s'il a autre chose. */
  anchors: [string, string][] | null;
}

/** Le contenu propre d'une entrée : une sous-liste est lue pour elle-même. */
function readItem(el: Element): Item {
  const item: Item = { el, text: '', blank: true, media: false, checkbox: false, anchors: [] };
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (/^(?:UL|OL|STYLE)$/.test(n.nodeName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  /** Le lien à ancre en cours de lecture. */
  let link: Element | null = null;
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (link && !link.contains(n)) link = null;
    if (n instanceof Element) {
      const page = n.tagName === 'A' ? /^([^#]*)#(.+)/.exec(n.getAttribute('href') ?? '') : null;
      if (page) {
        link = n;
        item.anchors?.push([page[1], page[2]]);
      }
      if (!n.matches(SEEN)) continue;
      if (item.blank) item.checkbox = n.matches('input[type="checkbox" i]');
      if (n.matches(MEDIA)) item.media = true;
    } else {
      item.text += n.nodeValue ?? '';
      if (!/\S/.test(n.nodeValue ?? '')) continue;
    }
    item.blank = false;
    if (!link) item.anchors = null;
  }
  return item;
}

/**
 * Un sommaire : chaque entrée n'est qu'un lien vers un endroit de la page. Une
 * ancre peut y rester absolue : celle dont la cible manque dans l'article
 * complet, toutes dans le corps d'un flux, où FreshRSS renomme aussi la cible
 * (`data-sanitized-id`). Toutes absolues, il faut trouver une cible : sinon ce
 * sont des liens vers une autre page (les bulletins de Tailscale).
 */
function isContents(items: Item[], hasTarget: (id: string) => boolean): boolean {
  if (items.some((i) => !i.anchors)) return false;
  const anchors = items.flatMap((i) => i.anchors ?? []);
  const pages = new Set(anchors.map(([page]) => page));
  const here = pages.delete('');
  return pages.size === 0 || (pages.size === 1 && (here || anchors.some(([, id]) => hasTarget(id))));
}

function typedNumber(text: string): number | null {
  const digits = TYPED_NUMBER.exec(text)?.[1];
  if (!digits) return null;
  // Chiffres arabes (U+0660) et persans (U+06F0) : 0x90 les sépare.
  return Number(digits.replace(/[^0-9]/g, (d) => String((d.charCodeAt(0) - 0x0660) % 0x90)));
}

/** Les entrées portent déjà leurs numéros, qui se suivent. */
function numbered(items: Item[]): boolean {
  // « 10-year bonds » : seul, un nombre collé à un mot n'est pas un numéro.
  if (items.length === 1 && /^[\s([]*[0-9]{1,3}[–-]\p{L}/u.test(items[0].text)) return false;
  const first = typedNumber(items[0].text);
  return first !== null && items.every((item, i) => typedNumber(item.text) === first + i);
}

/** Le nombre de chiffres du plus long numéro d'une liste numérotée. */
function digitsOf(list: Element, items: Element[]): number {
  const step = list.hasAttribute('reversed') ? -1 : 1;
  let n = parseInt(list.getAttribute('start') ?? '', 10);
  if (Number.isNaN(n)) n = step < 0 ? items.length : 1;
  let most = 0;
  for (const item of items) {
    const value = parseInt(item.getAttribute('value') ?? '', 10);
    if (!Number.isNaN(value)) n = value;
    most = Math.max(most, Math.abs(n));
    n += step;
  }
  return String(most).length;
}

/** Marque les listes du corps assaini (voir l'en-tête du fichier). */
export function markLists(body: Element): void {
  let targets: Set<string | null> | null = null;
  const hasTarget = (id: string) => {
    targets ??= new Set(Array.from(body.querySelectorAll('[id], [data-sanitized-id]')).flatMap((e) => [e.getAttribute('id'), e.getAttribute('data-sanitized-id')]));
    return targets.has(id);
  };
  const menus = new Set(Array.from(body.querySelectorAll('nav ul, nav ol')));
  for (const list of Array.from(body.querySelectorAll('ul, ol'))) {
    const entries = Array.from(list.children).filter((c) => c.tagName === 'LI');
    const ordered = list.tagName === 'OL';

    // `list-style: revert` défait le `type` de la liste, pas celui d'une entrée.
    const type = list.getAttribute('type') ?? '';
    if (TYPES[list.tagName].test(type)) {
      for (const li of entries) if (!li.hasAttribute('type')) li.setAttribute('type', type);
    }
    const digits = ordered ? digitsOf(list, entries) : 0;
    if (digits > 2) list.setAttribute('data-digits', String(Math.min(digits, 5)));

    const items = entries.map(readItem);
    const shown = items.filter((i) => !i.blank);
    const every = (test: (i: Item) => boolean) => shown.every(test);
    // « • Jay Peters », « • Share: » (The Verge) : une seule entrée visible, les
    // boutons d'à côté ont été vidés. Une entrée qui porte une sous-liste n'est
    // pas vide.
    const alone = shown.length === 1 && items.length > 1 && items.every((i) => !i.blank || !i.el.querySelector('ul, ol'));
    const bare = menus.has(list)
      || (shown.length > 0 && numbered(shown))
      || (!ordered && (alone || isContents(shown, hasTarget) || every((i) => i.media) || every((i) => TYPED_BULLET.test(i.text))));
    if (bare) list.classList.add('no-marker');
    else if (!ordered) for (const i of items) if (i.blank || i.checkbox) i.el.classList.add('no-marker');
  }
}
