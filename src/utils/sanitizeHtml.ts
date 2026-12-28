import DOMPurify from 'dompurify';
import { reserveImgAspect } from '../lib/imageAspect';
import { markLists } from '../lib/articleLists';
import { markTallImages } from '../lib/tallImage';
import { mathAsHtml } from '../lib/mathText';
import { purifyToString, releaseDocument } from '../lib/parsedDocument';
import { hasRtl, mostlyRtl, needsRtl, opensRtl, plainLtr, type DirTexts } from '../lib/textDirection';

/** Blocs qui reçoivent `dir="auto"` dans le corps d'un article. */
const DIR_AUTO_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'FIGCAPTION']);

/** Passe « corps d'article » en cours (`sanitizeArticleBody`), sinon `null`. */
let bodyPass: { eagerImages: number; images: number; translated: boolean; blocks: Element[] } | null = null;

/** `auto` en tête d'une liste `sizes`, avec sa virgule. */
const AUTO_SIZES = /^\s*auto\s*(?:,\s*|$)/i;

/**
 * `sizes="auto, …"` sans son `auto` (REG-248). Avec `loading="lazy"`, `auto`
 * fait choisir la variante du `srcset` d'après la largeur de l'image AVANT son
 * chargement : le volet la laisse en `width: auto` (`.article-content img`),
 * donc 300 px par défaut, et la variante choisie fixe ensuite sa largeur
 * naturelle — l'image du blog de GitHub restait à 300 px dans un volet de
 * 700. Le reste de la liste demeure (`(max-width: 1000px) 100vw, 1000px`) ;
 * `auto` seul devient `100vw`, la valeur d'un `sizes` absent. Valeur
 * remplacée sur place, jamais l'attribut retiré (voir plus bas).
 */
function withoutAutoSizes(node: Element): void {
  const sizes = node.getAttribute('sizes');
  if (!sizes || !AUTO_SIZES.test(sizes)) return;
  node.setAttribute('sizes', sizes.replace(AUTO_SIZES, '').trim() || '100vw');
}

// Registered once at module load (DOMPurify hooks are global).
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (!(node instanceof Element)) return;
  // Une zone d'image (`<area>`) est un lien comme un autre.
  const isLink = node.tagName === 'A' || node.tagName === 'AREA';
  // Harden links opened in a new tab against reverse-tabnabbing.
  if (isLink && node.getAttribute('target')) {
    node.setAttribute('rel', 'noopener noreferrer');
  }
  if (!bodyPass) return;
  // On AJOUTE (ou on remplace la valeur sur place), sans jamais retirer ni
  // reposer un attribut existant : DOMPurify garde des noms `data-*` que le
  // parseur HTML accepte mais que la vérification de nom XML refuse
  // (`data-a×b`). Les reposer levait `InvalidCharacterError` sur les moteurs
  // à l'ancienne règle, et l'exception remontait jusqu'à la frontière
  // d'erreur de l'application : un seul article faisait tomber l'app.
  // Un lien du corps s'ouvre dans un nouvel onglet (issue #24) : cliqué dans
  // la page, il remplaçait FriRSS — et en app installée, il n'y avait plus de
  // barre d'adresse pour revenir. Une ancre interne (`#…`) reste dans la page.
  if (isLink) {
    const href = node.getAttribute('href');
    if (href && !href.startsWith('#')) {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  } else if (node.tagName === 'IMG') {
    if (++bodyPass.images > bodyPass.eagerImages) node.setAttribute('loading', 'lazy');
    reserveImgAspect(node);
    withoutAutoSizes(node);
  } else if (node.tagName === 'SOURCE') {
    withoutAutoSizes(node);
  } else if ((node.tagName === 'AUDIO' || node.tagName === 'VIDEO') && node.hasAttribute('autoplay') && !node.hasAttribute('muted')) {
    // Aucun son sans un geste, et de quoi le lancer. Une vidéo part muette au
    // lieu de s'arrêter : un GIF converti n'a pas toujours `muted`.
    if (node.tagName === 'AUDIO') node.removeAttribute('autoplay');
    else node.setAttribute('muted', '');
    node.setAttribute('controls', '');
  }
  // Dans une traduction, le `dir` de la page valait pour le texte d'origine.
  if (node.hasAttribute('dir') ? bodyPass.translated : DIR_AUTO_TAGS.has(node.tagName)) {
    node.setAttribute('dir', 'auto');
    // Son texte n'est pas encore assaini (les enfants passent après) : le sens
    // se juge à la fin (`applyDirections`).
    bodyPass.blocks.push(node);
  }
});

const CONFIG = {
  USE_PROFILES: { html: true },
  ADD_ATTR: ['target', 'loading'],
  // `data-floating-surface` marque les surfaces flottantes de l'app (menus,
  // Popover) : tant qu'un élément le porte, `useKeyboardNav` coupe les
  // raccourcis. DOMPurify garde les `data-*` : venu du corps d'un article, il
  // coupait j/k, `s`, `t` tant que l'article restait ouvert. La garde du
  // clavier ignore aussi `.article-content` ; on retire en plus l'attribut ici,
  // pour qu'aucun autre lecteur du marqueur n'ait à s'en souvenir.
  // (`sanitizeExtracted` refuse déjà tous les `data-*`.) Même chose pour
  // `data-tip`, le texte de la bulle d'aide de l'app (`HoverTip`) : un article
  // y affichait le sien, comme s'il venait de FriRSS (campagne 1.11.2, m9).
  FORBID_ATTR: ['data-floating-surface', 'data-tip'],
};

/**
 * Sanitize untrusted article HTML before injecting it via dangerouslySetInnerHTML.
 * DOMPurify strips <script>, event handlers (onerror/onload/…), javascript: URIs, etc.
 * We keep `target` and `loading` so external links and lazy images still work.
 */
export function sanitizeHtml(html: string | null | undefined): string {
  if (!html) return '';
  // Document interne vidé : voir `parsedDocument.ts` (vidéo, `<source media>`).
  return purifyToString(mathAsHtml(html), CONFIG);
}

/**
 * La même configuration, resserrée pour le HTML qu'un modèle rend en
 * traduction (T2S-03, campagne 1.11.5 #14). Le corps est injecté sans
 * enveloppe isolée : un `<style>` s'appliquait à toute l'app (barre latérale
 * masquée), un `style` ou une `class` (les utilitaires Tailwind de l'app,
 * `fixed inset-0`) posait un voile, un formulaire un faux champ de mot de
 * passe. Le corps affiché sans traduction n'en porte jamais : FreshRSS retire
 * `<style>`, `style`, `class` et les formulaires des flux, Readability de
 * l'article complet (`_cleanStyles`, `_cleanClasses`, `_clean`). Une
 * traduction fidèle n'a donc rien à perdre ici. Le contenu texte d'une balise
 * retirée reste (`KEEP_CONTENT`), sauf celui d'un `<style>`.
 * `<dialog open>` part aussi : il posait une boîte opaque par-dessus l'article.
 *
 * Les façades vidéo (`<button>` de lecture) sont posées APRÈS, par
 * `buildArticleBody`, avec la configuration ordinaire.
 */
const TRANSLATION_CONFIG = {
  ...CONFIG,
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'select', 'textarea', 'dialog'],
  FORBID_ATTR: [...CONFIG.FORBID_ATTR, 'style', 'class'],
};

/** `sanitizeHtml` pour un segment traduit par l'IA (voir `TRANSLATION_CONFIG`). */
export function sanitizeTranslation(html: string | null | undefined): string {
  if (!html) return '';
  return purifyToString(mathAsHtml(html), TRANSLATION_CONFIG);
}

/** Un nœud qui ne montre rien : blancs (`&nbsp;` compris) ou `<br>`. */
const isBlank = (n: Node): boolean =>
  n.nodeType === Node.TEXT_NODE ? /^\s*$/.test(n.nodeValue ?? '') : n.nodeName === 'BR';

/**
 * Retirer les paragraphes vides et les `<br>` / blancs de tête que certains
 * flux ajoutent autour de l'image d'en-tête : ils creusent un écart au-dessus
 * du texte que le contenu extrait n'a pas, et la mise en page sautait quand
 * l'extraction automatique remplaçait le corps.
 */
function dropBlankLead(body: Element): void {
  for (const p of Array.from(body.querySelectorAll('p'))) {
    if (Array.from(p.childNodes).every(isBlank)) p.remove();
  }
  for (let n = body.firstChild; n; ) {
    const next = n.nextSibling;
    if (n.nodeType === Node.TEXT_NODE) {
      const rest = (n.nodeValue ?? '').replace(/^\s+/, '');
      if (rest) {
        n.nodeValue = rest;
        break;
      }
    } else if (n.nodeName !== 'BR') {
      break;
    }
    n.remove();
    n = next;
  }
}

/**
 * Publication de Reddit : un tableau d'une ligne et deux cases, la première ne
 * portant qu'une photo liée, la seconde le texte. Côte à côte, l'image bornée
 * en % ne réserve aucune largeur : 0 px dès qu'une adresse ou du code élargit
 * le texte, un timbre sinon. Marqué `photo-table` (`index.css`), la photo passe
 * au-dessus du texte.
 */
function markPhotoTables(body: Element): void {
  for (const table of Array.from(body.querySelectorAll('table'))) {
    table.classList.remove('photo-table'); // celle de la page ne compte pas
    if (table.rows.length !== 1 || table.caption || table.rows[0].parentElement?.tagName !== 'TBODY') continue;
    const cells = Array.from(table.rows[0].cells);
    if (cells.length !== 2 || cells.some((c) => c.tagName !== 'TD')) continue;
    const [photo, text] = cells;
    const link = photo.querySelector('a[href]');
    if (photo.querySelectorAll('img').length !== 1 || !link?.querySelector('img')) continue;
    if (/\S/.test(photo.textContent ?? '') || !/\S/.test(text.textContent ?? '')) continue;
    table.classList.add('photo-table');
  }
}

/**
 * Chaque tableau (le plus extérieur seulement) dans un bloc qui défile de
 * côté (`.article-scroll-x`, `index.css`) : un tableau plus large que la
 * colonne était coupé à droite, sans défilement (M-11). Le tableau garde sa
 * largeur naturelle ; c'est l'enveloppe qui défile, et le balayage du volet
 * lui laisse le geste (`horizontalScroller.ts`). Une publication de Reddit
 * empilée (`markPhotoTables`, avant) n'est plus un tableau à l'écran : pas
 * d'enveloppe, et un tableau de son texte a la sienne.
 */
function wrapTables(body: Element): void {
  for (const table of Array.from(body.querySelectorAll('table:not(.photo-table)'))) {
    if (table.parentElement?.closest('table:not(.photo-table)')) continue;
    const box = body.ownerDocument.createElement('div');
    box.className = 'article-scroll-x';
    table.replaceWith(box);
    box.appendChild(table);
  }
}

/**
 * Carte de lien de Ghost (`figure.kg-bookmark-card`, selfh.st) : Readability
 * retire les classes, il reste `figure > a > (div > div, div, div > img +
 * span) + div > img`. Sans marque, rien dans le CSS ne borne l'icône du site
 * (jusqu'à 300 px) ni la vignette : des cartes de 700 px au lieu de 150
 * (campagne 1.11.5-r2, N1). Seule la structure la désigne : une figure dont le seul enfant
 * (hors légende finale) est un lien qui ne contient que des `div`, le
 * premier en portant au moins deux (titre, description ou source). Une image
 * liée (`figure > a > img`), une figure légendée ou un lien qui porte aussi
 * du texte ou une image directe n'en sont pas. La figure reçoit `link-card`
 * (`index.css`), sans toucher à l'arbre.
 */
export function markLinkCards(body: Element): void {
  for (const figure of Array.from(body.querySelectorAll('figure'))) {
    const kids = Array.from(figure.children);
    // Une légende (Ghost en permet une sur la carte) est admise, en dernier.
    const caption = kids.length === 2 && kids[1].tagName === 'FIGCAPTION';
    if ((kids.length !== 1 && !caption) || kids[0].tagName !== 'A') continue;
    const link = kids[0];
    const blocks = Array.from(link.children);
    if (blocks.length === 0 || blocks.length > 2 || blocks.some((b) => b.tagName !== 'DIV')) continue;
    if (Array.from(link.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && /\S/.test(n.nodeValue ?? ''))) continue;
    if (Array.from(blocks[0].children).filter((c) => c.tagName === 'DIV').length < 2) continue;
    // Le titre n'a pas d'image : sinon c'est une photo avec sa légende en `div`.
    if (blocks[0].firstElementChild?.querySelector('img, picture')) continue;
    figure.classList.add('link-card');
  }
}

/** Le code et les formules (`mathText.ts`) ne disent rien du sens d'un texte. */
const NOT_PROSE = 'pre, code, kbd, samp, script, style, textarea, button, svg, math, .math-text';

/**
 * Les textes d'`el` pour juger son sens, sur ses `max` premiers caractères.
 * Chaque `closest` s'arrête au bloc le plus proche (il porte un `dir`) : pas de
 * remontée jusqu'à la racine d'un HTML très imbriqué.
 */
function dirTexts(el: Element, max: number): DirTexts {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const out: DirTexts = { prose: '', ownProse: '', seen: '' };
  while (max > 0 && walker.nextNode()) {
    const text = (walker.currentNode.nodeValue ?? '').slice(0, max) + ' ';
    max -= text.length;
    const parent = walker.currentNode.parentElement;
    const code = parent?.closest(`[dir], ${NOT_PROSE}`)?.matches(NOT_PROSE);
    const holder = parent?.closest('[dir], bdi, script, style, textarea');
    const own = !holder || holder === el;
    if (!code) out.prose += text;
    if (!code && own) out.ownProse += text;
    if (own) out.seen += text;
  }
  return out;
}

/**
 * Dans un corps `rtl`, ce qui se lit de gauche à droite : le code, et le texte
 * sans caractère arabe d'une cellule ou d'un `div` (« Galaxy S26+ » se lisait
 * « +Galaxy S26 »), isolé dans un `<bdi>` : la cellule reste dans sa colonne.
 * Pas les `div` d'un lien : la CSS des cartes de lien dépend de leurs enfants.
 */
function keepLtrParts(body: Element): void {
  for (const pre of Array.from(body.querySelectorAll('pre:not([dir])'))) {
    if (pre.querySelector('code') || !hasRtl(pre.textContent ?? '')) pre.setAttribute('dir', 'ltr');
  }
  for (const box of Array.from(body.querySelectorAll('td:not([dir]), th:not([dir]), div:not([dir], a *)'))) {
    if (box.querySelector('[dir], div, table, ul, ol, dl, pre, figure, section, article, button') || !plainLtr(box.textContent ?? '')) continue;
    const bdi = body.ownerDocument.createElement('bdi');
    bdi.setAttribute('dir', 'ltr');
    bdi.append(...Array.from(box.childNodes));
    box.append(bdi);
  }
}

/** Sens du conteneur du corps. */
export type BodyDir = 'rtl' | 'auto';

/**
 * Pose `rtl` là où `dir="auto"` se trompe (REG-446) : le corps, quand la
 * majorité de ses lettres l'est, puis les blocs dont la passe a posé le `dir`
 * (`needsRtl`), dans l'ordre du document : un bloc suit son plus proche parent
 * à `dir`, sinon le corps. Après l'assainissement : un `<script>` retiré ne
 * compte plus.
 */
function applyDirections(body: Element, blocks: Element[]): BodyDir {
  const bodyRtl = mostlyRtl(dirTexts(body, 4000).prose);
  if (bodyRtl) keepLtrParts(body);
  const autoRtl = new Set<Element>();
  for (const block of blocks) {
    const texts = dirTexts(block, 1000);
    const parent = block.parentElement?.closest('[dir]');
    const around = parent ? parent.getAttribute('dir')?.toLowerCase() === 'rtl' || autoRtl.has(parent) : bodyRtl;
    if (needsRtl(texts, around)) block.setAttribute('dir', 'rtl');
    else if (opensRtl(texts.seen) && mostlyRtl(texts.ownProse)) autoRtl.add(block);
  }
  return bodyRtl ? 'rtl' : 'auto';
}

/**
 * `sanitizeHtml` pour le corps d'un article, avec les retouches faites sur
 * l'arbre que DOMPurify vient d'assainir, avant son unique sérialisation :
 *
 * - chargement différé (`loading="lazy"`) de toutes les images après les
 *   `eagerImages` premières (`Infinity` : aucune) ;
 * - `dir="auto"` sur `p`, `h1`–`h6`, `li`, `blockquote`, `figcaption` qui n'ont
 *   pas déjà de `dir`, `rtl` là où `auto` se
 *   tromperait (`applyDirections`) ;
 * - `aspect-ratio` réservé dans le `style` des images aux dimensions connues
 *   (`reserveImgAspect`, `imageAspect.ts`) ;
 * - paragraphes vides et blancs de tête retirés ;
 * - chaque publication de Reddit (photo et texte en tableau) marquée
 *   `photo-table` (`markPhotoTables`) ;
 * - chaque tableau extérieur enveloppé d'un bloc qui défile de côté
 *   (`wrapTables`, M-11) ;
 * - les listes dont la puce ou le numéro ferait double emploi marquées
 *   `no-marker` (`markLists`, `articleLists.ts`) ;
 * - chaque carte de lien sans classes marquée `link-card` (`markLinkCards`) ;
 * - `tall-image` sur les images qu'on sait déjà très hautes, qui échappent au
 *   plafond de 80vh (`markTallImages`, `tallImage.ts`, issue #46).
 *
 * ⚠️ Pas de motif sur le HTML sérialisé. Ceux d'avant n'avaient pas de borne
 * après le nom (`<pre>` → `<p dir="auto"re>`, `<picture>` → `<p dir="auto"icture>`)
 * et trouvaient aussi `<p` ou `<img` à l'intérieur d'une valeur d'attribut, là
 * où le sérialiseur n'échappe pas `<` : leurs guillemets refermaient la valeur
 * et la suite devenait des attributs, après DOMPurify. Sur l'arbre, un nœud est
 * un élément ou il n'est pas.
 *
 * Rend aussi le sens du corps entier (`dir`, REG-446) pour son conteneur, dont
 * le `dir="auto"` ignorerait les blocs, qui portent tous un `dir`.
 * `translated` : corps traduit, où le `dir` de la page ne vaut plus.
 */
export function sanitizeArticleBody(
  html: string | null | undefined,
  eagerImages: number,
  { translated = false }: { translated?: boolean } = {},
): { html: string; dir: BodyDir } {
  if (!html) return { html: '', dir: 'auto' };
  bodyPass = { eagerImages, images: 0, translated, blocks: [] };
  try {
    const body = DOMPurify.sanitize(mathAsHtml(html), { ...CONFIG, RETURN_DOM: true }) as Element;
    try {
      const dir = applyDirections(body, bodyPass.blocks);
      dropBlankLead(body);
      markPhotoTables(body);
      wrapTables(body);
      markLists(body);
      markLinkCards(body);
      markTallImages(body);
      return { html: body.innerHTML, dir };
    } finally {
      releaseDocument(body.ownerDocument); // voir `parsedDocument.ts`
    }
  } finally {
    bodyPass = null;
  }
}
