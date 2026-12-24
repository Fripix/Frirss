import type { MouseEvent as ReactMouseEvent } from 'react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Article } from '../../types';
import { articleTitle, listTitle } from '../../lib/articleTitle';
import { textDir } from '../../lib/textDirection';
import { READ_LATER_LABEL } from '../../stores/feedStore';
import { extractImageFromContent, sourceInitial } from '../../lib/articleThumbnail';
import { timeAgo } from '../../lib/timeAgo';
import { exactTimesTip } from '../../lib/exactTimes';
import { articleVideoRef } from '../../lib/youtube';
import type { RowActionSettings } from '../../lib/rowActions';
import { ArticleRowActions } from './ArticleActions';
import Highlighted from './Highlighted';
import TitleLink from './TitleLink';
import { resultSummary, NARROW_SUMMARY } from '../../lib/searchHighlight';
import { useArticleMenuGestures } from '../../hooks/useArticleMenuGestures';
import { markSmallThumb } from '../../lib/smallThumb';

interface ArticleCardProps {
  article: Article;
  showSource: boolean;
  rowActions: RowActionSettings;
  active: boolean;
  /** Les termes de la recherche en cours, à marquer dans le titre et le résumé. */
  searchTerms?: readonly string[];
  onSelect: () => void;
  onToggleStar: (e: ReactMouseEvent) => void;
  onToggleRead: (e: ReactMouseEvent) => void;
  onToggleReadLater: (e: ReactMouseEvent) => void;
  onOpenSource: (e: ReactMouseEvent) => void;
  /** Clic droit, touche Menu ou appui long : ouvre le menu de l'article. Absent, le navigateur garde son menu. */
  onOpenMenu?: (point: { x: number; y: number }) => void;
  /** Le titre-lien a été ouvert par le navigateur (clic molette, ⌘/Ctrl-clic) : marquer lu sans sélectionner. Voir `TitleLink`. */
  onOpenedInBackground?: () => void;
}

export default function ArticleCard({
  article, showSource, rowActions, active, searchTerms, onSelect, onToggleStar, onToggleRead, onToggleReadLater, onOpenSource, onOpenMenu, onOpenedInBackground,
}: ArticleCardProps) {
  const { t, i18n } = useTranslation();
  // Bulle de l'heure : retenue par carte plutôt que formatée à chaque rendu.
  const { id: articleId, published: articlePublished } = article;
  const locale = i18n?.language ?? 'fr';
  const timeTip = useMemo(() => exactTimesTip({ id: articleId, published: articlePublished }, t, locale), [articleId, articlePublished, t, locale]);
  const gestures = useArticleMenuGestures(onOpenMenu, onOpenSource);
  const isReadLater = article.labels?.includes(READ_LATER_LABEL);
  const thumbnail = extractImageFromContent(article.content);
  // Une image qui ne charge pas prend le même remplaçant qu'une carte sans
  // image (l'initiale du flux), pas une case vide. Retenue par URL : un
  // nouveau contenu (article complet extrait) retente sa propre image.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = !!thumbnail && failedSrc !== thumbnail;
  const isVideo = !!articleVideoRef(article.url || '');

  return (
    <div
      role="article"
      tabIndex={0}
      aria-label={listTitle(article, t)}
      data-article-id={article.id}
      aria-current={active ? 'true' : undefined}
      {...gestures}
      onClick={onSelect}
      onKeyDown={(e) => e.key === 'Enter' && onSelect()}
      className={`article-card ${active ? 'article-card--active' : ''} ${article.read ? 'article-card--read' : ''}`}
    >
      <div className="article-card__thumb">
        {showImage ? (
          <img
            src={thumbnail}
            alt=""
            loading="lazy"
            onLoad={(e) => markSmallThumb(e.currentTarget)}
            onError={() => setFailedSrc(thumbnail)}
          />
        ) : (
          <div className="article-card__fallback">
            <span>{sourceInitial(article.source)}</span>
          </div>
        )}
        {!article.read && <span className="article-card__unread" aria-hidden="true" />}
        {isVideo && (
          <span className="article-card__play" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
          </span>
        )}
      </div>

      <div className="article-card__body">
        <div className="article-card__meta">
          {showSource && <span className="article-card__source" dir="auto" title={article.source}>{article.source}</span>}
          <span className="article-card__time" data-tip={timeTip}>{timeAgo(article.published, t, locale)}</span>
        </div>
        <h3 className="article-card__title article-title" dir={textDir(articleTitle(article, t))}>
          <TitleLink url={article.url} onOpenedInBackground={onOpenedInBackground}>
            <Highlighted text={listTitle(article, t)} terms={searchTerms} />
          </TitleLink>
        </h3>
        <p className="article-card__summary" dir={textDir(article.summary)}>
          {/* Une carte est étroite (147 à 214 px mesurés) : le terme doit venir tôt. */}
          <Highlighted text={resultSummary(article, searchTerms ?? [], NARROW_SUMMARY)} terms={searchTerms} />
        </p>
      </div>

      <ArticleRowActions
        article={article}
        isReadLater={isReadLater}
        settings={rowActions}
        className="article-card__actions"
        onContainerClick={(e) => e.stopPropagation()}
        onToggleStar={onToggleStar}
        onToggleReadLater={onToggleReadLater}
        onOpenSource={onOpenSource}
        onToggleRead={onToggleRead}
      />
    </div>
  );
}
