import { openExternal } from './openExternal';

/**
 * Un lien `#…` du corps de l'article, touché ou cliqué dans le volet
 * (relecture, campagne 1.12.0-r2). Laissé au navigateur, le saut de fragment
 * ajoutait une entrée d'historique et émettait un `popstate` sans état : sur
 * Android, la couche de l'article (`historyLayers.ts`) le prenait pour un
 * retour et FERMAIT l'article ; ailleurs, un « Retour » ne faisait rien de
 * visible. Et un `#main` ou un `#root` de l'article visait un élément de l'app.
 *
 * Ici : la cible est cherchée dans le corps seul (`id`, ou `a[name]`), et le
 * volet (`scroller`) défile jusqu'à elle — sans `scrollIntoView`, qui ferait
 * aussi défiler la coquille de l'app sur iOS —, sans écrire l'historique ni
 * l'adresse. Sans cible dans l'article, la source s'ouvre à cette ancre dans
 * un nouvel onglet, comme les autres liens du corps. Un clic avec une touche
 * de modification, ou d'un autre bouton, reste au navigateur. Une zone d'image
 * (`<area>`) est un lien comme un autre.
 *
 * Un lien vide (`href=""` ou `#`) ne mène nulle part : le navigateur rechargeait
 * FriRSS, ou faisait le même saut de fragment. Annulé, sans prendre la suite du
 * clic (`false`) : une vidéo posée dans un tel lien doit encore se lancer.
 *
 * Rend `true` quand le clic a été pris en charge.
 */
export function followInPageAnchor(event: MouseEvent, body: Element, scroller: HTMLElement | null, pageUrl: string | null | undefined): boolean {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const link = (event.target as Element | null)?.closest?.('a[href], area[href]');
  if (!link || !body.contains(link)) return false;
  const href = (link.getAttribute('href') || '').trim();
  if (href && href[0] !== '#') return false;
  event.preventDefault();
  if (href.length < 2) return false;
  let id = href.slice(1);
  try {
    id = decodeURIComponent(id);
  } catch {
    // Une ancre mal codée se compare telle quelle.
  }
  const target = targetIn(body, id);
  if (target) {
    if (scroller) scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - ANCHOR_MARGIN;
    return true;
  }
  if (pageUrl) {
    try {
      openExternal(new URL(href, pageUrl).href);
    } catch {
      // Une adresse d'article invalide : rien à ouvrir.
    }
  }
  return true;
}

/** L'écart laissé au-dessus de la cible, en pixels. */
const ANCHOR_MARGIN = 12;

/** L'élément du corps qui porte cet `id`, ou une ancre `<a name>` de ce nom. */
function targetIn(body: Element, id: string): Element | null {
  for (const el of Array.from(body.querySelectorAll('[id], a[name]'))) {
    if (el.getAttribute('id') === id || (el.tagName === 'A' && el.getAttribute('name') === id)) return el;
  }
  return null;
}
