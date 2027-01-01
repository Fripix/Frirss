import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { fitKeywords, type KeywordFit, type KeywordRoom } from '../../lib/keywordFit';
import SummarizePill from './SummarizePill';

/** Une étiquette du lecteur, prête à montrer (`labelPill`). */
export interface TagLabel {
  id: string;
  name: string;
  color: string;
  ink: string;
}

interface ArticleTagsProps {
  /** Les étiquettes du lecteur : toujours toutes montrées. */
  labels: TagLabel[];
  /** Les mots-clés du flux (`shownTags`). */
  tags: string[];
  onKeyword: (tag: string) => void;
  /** Le bouton « Résumer », après les mots-clés. */
  summarize?: { onClick: (e: MouseEvent<HTMLButtonElement>) => void; disabled?: boolean } | null;
}

const PILL = 'items-center px-2.5 py-1 rounded-[13px] text-[11px] font-medium text-start keyword-pill';
const PILL_COLORS = { background: 'var(--list-active)', color: 'var(--reading-meta)', border: '1px solid var(--panel-border)' };

/**
 * Les largeurs naturelles, lues sans rien peindre : le temps de la mesure, les
 * mots-clés repliés reprennent leur place (`data-measuring`, `index.css`).
 */
function measure(row: HTMLElement, group: HTMLElement): KeywordRoom {
  const widthOf = (el: Element | null | undefined) => el?.getBoundingClientRect().width ?? 0;
  group.dataset.measuring = '';
  const line = row.getBoundingClientRect();
  const lastLabel = [...row.querySelectorAll('[data-label-id]')].at(-1);
  const room = {
    keywords: [...group.querySelectorAll('[data-keyword]')].map(widthOf),
    more: widthOf(group.querySelector('[data-more-ruler]')),
    // Un demi-pixel de marge : au pixel près, l'arrondi du navigateur passerait à la ligne.
    width: line.width && line.width - 0.5,
    used: lastLabel ? lastLabel.getBoundingClientRect().right - line.left : 0,
    after: widthOf(row.querySelector('.summarize-pill')),
    gap: parseFloat(getComputedStyle(row).columnGap) || 6,
  };
  delete group.dataset.measuring;
  return room;
}

/**
 * Sous le titre : les étiquettes du lecteur, les mots-clés du flux, « Résumer ».
 *
 * Les mots-clés tiennent sur UNE ligne : autant que la largeur le permet, puis
 * « +3 », qui montre les autres (à la ligne, comme avant). Mesuré avant la
 * peinture, et à chaque changement de largeur. Le volet et l'aperçu du balayage
 * rendent ce même composant. L'appelant lui donne l'article pour `key` : le
 * suivant repart replié.
 */
export default function ArticleTags({ labels, tags, onKeyword, summarize }: ArticleTagsProps) {
  const { t, i18n } = useTranslation();
  const rowRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<KeywordFit>({ shown: tags.length, maxWidth: null });
  /** Le premier mot-clé révélé par « +N » ; `null` : replié. */
  const [revealedFrom, setRevealedFrom] = useState<number | null>(null);
  const open = revealedFrom !== null;

  useLayoutEffect(() => {
    const row = rowRef.current;
    const group = groupRef.current;
    if (open || !row || !group) return;
    const refit = () => {
      const next = fitKeywords(measure(row, group));
      setFit((now) => (now.shown === next.shown && now.maxWidth === next.maxWidth ? now : next));
    };
    refit();
    // La ligne pour la largeur ; ce qu'elle porte, pour une police qui change.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refit);
    for (const el of [row, ...row.children]) observer?.observe(el);
    return () => observer?.disconnect();
  }, [open, tags.join('\n'), labels.map((l) => l.id).join('\n'), !!summarize, i18n.language]); // eslint-disable-line react-hooks/exhaustive-deps

  // « +N » s'en va avec le focus : il passe à ce qu'il vient de montrer.
  useLayoutEffect(() => {
    if (revealedFrom === null) return;
    groupRef.current?.querySelectorAll<HTMLElement>('[data-keyword]')[revealedFrom]?.focus({ preventScroll: true });
  }, [revealedFrom]);

  if (!tags.length && !labels.length && !summarize) return null;
  const hiddenCount = open ? 0 : Math.max(0, tags.length - fit.shown);

  return (
    <div ref={rowRef} className="article-tags flex flex-wrap items-center gap-1.5 mb-5">
      {labels.map(({ id, name, color, ink }) => (
        <span
          key={id}
          data-label-id={id}
          className="inline-flex items-center gap-1 pl-2.5 pr-2 py-1 rounded-[13px] max-w-full [overflow-wrap:anywhere] text-[11px] font-semibold"
          style={{ background: color, color: ink }}
        >
          <svg className="w-3 h-3 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z" />
          </svg>
          <span className="min-w-0">{name}</span>
        </span>
      ))}
      {tags.length > 0 && (
        // Déplié : sans boîte (`contents`), les mots-clés vont à la ligne avec le reste.
        <div
          ref={groupRef}
          className={open ? 'contents' : 'keyword-group flex items-center gap-1.5 min-w-0 max-w-full'}
          style={open || fit.maxWidth === null ? undefined : { maxWidth: fit.maxWidth }}
        >
          {tags.map((tag, i) => (
            <button
              type="button"
              key={tag}
              data-keyword
              hidden={!open && i >= fit.shown}
              // Seul le premier peut être coupé ; les autres sont entiers ou repliés.
              className={`inline-flex ${PILL} ${open ? 'max-w-full [overflow-wrap:anywhere]' : i === 0 ? 'min-w-0' : 'flex-shrink-0'}`}
              title={t('readingPane.searchKeyword', { name: tag })}
              onClick={() => onKeyword(tag)}
              style={PILL_COLORS}
            >
              {/* `dir` : un mot arabe se coupe par sa fin, pas par son début. */}
              <span dir="auto" className={open ? 'min-w-0' : 'truncate'}>{tag}</span>
            </button>
          ))}
          {hiddenCount > 0 && (
            <button
              type="button"
              aria-expanded={false}
              aria-label={t('readingPane.moreKeywords', { count: hiddenCount })}
              title={t('readingPane.moreKeywords', { count: hiddenCount })}
              onClick={() => setRevealedFrom(fit.shown)}
              className={`inline-flex flex-shrink-0 whitespace-nowrap ${PILL}`}
              style={PILL_COLORS}
            >
              +{hiddenCount}
            </button>
          )}
          {/* Le « +N » le plus large possible, pour la mesure seule. */}
          {!open && tags.length > 1 && (
            <span hidden aria-hidden="true" data-more-ruler className={`inline-flex whitespace-nowrap ${PILL}`} style={PILL_COLORS}>+{tags.length}</span>
          )}
        </div>
      )}
      {summarize && <SummarizePill disabled={summarize.disabled} onClick={summarize.onClick} />}
    </div>
  );
}
