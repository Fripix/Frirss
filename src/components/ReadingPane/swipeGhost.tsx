import { shownTags } from '../../lib/feedTags';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import type { Article } from '../../types';
import type { AiProviderView } from '../../api/backend';
import type { AiLanguage } from '../../lib/aiLanguages';
import { displayedHtml, readingMinutes } from '../../lib/articleBody';
import { readingBodyKind } from '../../lib/readingBody';
import { articleTitle } from '../../lib/articleTitle';
import { displayAuthor } from '../../lib/articleAuthor';
import { sanitizeArticleBody } from '../../utils/sanitizeHtml';
import { watchTallImages } from '../../lib/tallImage';
import { formatArticleDate } from '../../utils/dates';
import FeedFavicon from '../FeedFavicon';
import ArticleTags, { type TagLabel } from './ArticleTags';
import AiSummary, { type AiSummaryProps } from './AiSummary';

/**
 * L'aperçu de l'article voisin pendant un balayage (« fantôme »), sur mobile
 * et tablette.
 *
 * Il montre EXACTEMENT ce que le rendu montrera : sans cela, quelque chose
 * change à l'instant où le geste se termine. Relevé sur iPhone (2026-11-24) :
 * un texte arabe qui ne se calait à droite qu'après le geste (pas de `dir`),
 * la boîte « Résumé IA » qui surgissait, et l'article qui sautait dans la
 * colonne de lecture limitée. D'où, ici, les mêmes `dir="auto"`, la même
 * colonne et les mêmes marges que `ReadingPane`, et la boîte rendue par le
 * vrai composant `AiSummary` plutôt que par une copie de son HTML.
 */

export interface GhostAi {
  providers: AiProviderView[];
  targetLang: AiLanguage;
  /** Un résumé automatique va partir : le rendu montrera la boîte en cours. */
  loading: boolean;
}

export interface GhostOptions {
  /** Contenu : la même décision que le rendu (`readingBodyKind`). */
  autoExtract: boolean;
  extractedHtml: string | null;
  /** L'auteur trouvé dans l'article complet, montré quand le flux n'en donne pas (`displayAuthor`). */
  byline?: string;
  /** L'icône du flux devant son nom ; `null` : réglage éteint. */
  icon: { url?: string } | null;
  /** Colonne de lecture limitée de cet appareil (`null` = pleine largeur). */
  columnWidth: number | null;
  /** Le bouton « Résumer », ou la boîte « Résumé IA » si un résumé part seul ; `null` : ni l'un ni l'autre. */
  ai: GhostAi | null;
  /** Les étiquettes du lecteur, avant celles du flux. */
  labels: TagLabel[];
  t: (key: string, opts?: Record<string, unknown>) => string;
  skeletonHtml: string;
}

const NO_TRANSLATION: AiSummaryProps['translation'] = { status: 'idle', text: null, lang: null, error: null };
const noop = () => {};
const roots = new WeakMap<Element, Root[]>();

function esc(s: string | null | undefined): string {
  if (!s) return '';
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Le contenu du fantôme ; le conteneur (position, décalage, déjà dans la page) reste à l'appelant. */
export function fillSwipeGhost(preview: HTMLDivElement, adj: Article, o: GhostOptions): void {
  const adjDate = formatArticleDate(adj.published);
  const adjKind = readingBodyKind({ rssHtml: adj.content, extractedHtml: o.extractedHtml, autoExtract: o.autoExtract });
  const adjHtml = adjKind === 'skeleton' ? '' : displayedHtml(adj.content, o.extractedHtml);
  // Corps et sens calculés ensemble, comme le rendu (`buildArticleBody`).
  const adjBody = adjKind === 'skeleton' ? null : sanitizeArticleBody(adjHtml, Infinity);
  // Durée de lecture du contenu réellement montré, comme dans le rendu.
  const wc = adjHtml.replace(/<[^<>]*>/g, ' ').split(/\s+/).filter(Boolean).length;
  const rt = readingMinutes(wc);
  const author = displayAuthor(adj.author, o.byline, adjKind === 'extract');
  const tags = shownTags(adj.tags);
  // Sans résumé automatique, le rendu n'a que le bouton « Résumer », après les étiquettes.
  const pill = !!o.ai && !o.ai.loading;
  // Mêmes marges que l'<article> du rendu, et la même colonne.
  const column = o.columnWidth !== null;
  preview.innerHTML =
    '<div class="px-4 py-4 md:px-8 md:py-6 lg:px-12 lg:py-8' + (column ? ' reading-column-limited' : '') + '"' +
      (column ? ' style="--reading-column-width:' + o.columnWidth + 'px"' : '') + '>' +
      '<div class="flex items-stretch gap-3 mb-3">' +
        '<div class="flex-1 min-w-0">' +
          '<div class="flex items-center gap-1.5 min-w-0">' +
            (o.icon ? '<div data-ghost-icon></div>' : '') +
            '<div dir="auto" class="text-xs font-semibold uppercase tracking-wide truncate text-start min-w-0" style="color:var(--list-source)">' +
              esc(adj.source) +
            '</div>' +
          '</div>' +
          '<div class="text-xs truncate mt-0.5" style="color:var(--reading-meta)">' +
            (author ? '<bdi>' + esc(author) + '</bdi> &middot; ' : '') + adjDate +
          '</div>' +
        '</div>' +
        (adjKind === 'skeleton' ? '' :
          '<span class="flex items-center gap-1 px-2.5 rounded-lg text-[11px] font-medium flex-shrink-0" style="color:var(--accent);background:var(--accent-glow)">' +
            '<svg class="w-3 h-3 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>' +
            // Le texte du rendu, unité comprise (« 3 Min. », « 3 分钟 »).
            esc(o.t('readingPane.readingTime', { count: rt })) +
          '</span>') +
      '</div>' +
      '<h1 dir="auto" class="font-bold leading-tight mb-4 reading-title" style="color:var(--reading-title);font-size:var(--fs-reading-title)">' +
        esc(articleTitle(adj, (k) => o.t(k))) +
      '</h1>' +
      '<div data-ghost-tags></div>' +
      (o.ai?.loading ? '<div data-ghost-ai></div>' : '') +
      (adjKind === 'skeleton'
        ? o.skeletonHtml
        // Même passe sur l'arbre que le rendu (format réservé, paragraphes
        // vides, sens par bloc et du corps), sans chargement différé.
        : '<div dir="' + (adjBody?.dir ?? 'auto') + '" class="article-content leading-relaxed" style="color:var(--reading-text);font-size:var(--fs-reading-body)">' +
            (adjBody?.html ?? '') +
          '</div>') +
    '</div>';

  // Comme le rendu : une image très haute perd le plafond à son arrivée
  // (issue #46). L'écoute part avec le fantôme.
  watchTallImages(preview);

  // Les vrais composants, rendus tout de suite (le geste est en cours) et
  // inertes : le fantôme est une image de l'article, pas un second volet.
  // `display: contents` : chacun garde sa place, comme dans le rendu.
  const mounted: Root[] = [];
  const mount = (selector: string, node: ReactNode) => {
    const host = preview.querySelector<HTMLElement>(selector);
    if (!host) return;
    host.style.display = 'contents';
    const root = createRoot(host);
    flushSync(() => root.render(node));
    mounted.push(root);
  };
  if (o.icon) mount('[data-ghost-icon]', <FeedFavicon iconUrl={o.icon.url} title={adj.source} size={14} />);
  // Mesuré ici même, comme dans le rendu : d'où un fantôme déjà dans la page.
  if (tags.length || o.labels.length || pill) {
    mount('[data-ghost-tags]', <ArticleTags labels={o.labels} tags={tags} onKeyword={noop} summarize={pill ? { onClick: noop } : null} />);
  }
  if (o.ai?.loading) mount('[data-ghost-ai]', (
    <AiSummary
      status="loading" result={null} error={null} providers={o.ai.providers}
      onSummarize={noop} translation={NO_TRANSLATION} onTranslate={noop} onShowSource={noop}
      targetLang={o.ai.targetLang}
    />
  ));
  if (mounted.length) roots.set(preview, mounted);
  preview.inert = true;
}

/** Retire un fantôme, et démonte les composants qu'il portait. */
export function removeSwipeGhost(preview: Element | null | undefined): void {
  if (!preview) return;
  const mounted = roots.get(preview);
  if (mounted) {
    roots.delete(preview);
    for (const root of mounted) root.unmount();
  }
  preview.remove();
}
