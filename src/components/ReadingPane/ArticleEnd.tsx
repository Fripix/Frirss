import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Article } from '../../types';
import { extractImageFromContent } from '../../lib/articleThumbnail';
import { listTitle } from '../../lib/articleTitle';
import { safeHref } from '../../lib/safeHref';

/**
 * Sous l'article : le suivant de la liste, l'original, et la liste quand
 * l'article la cache (`onBack`). Le bas d'un article n'offrait rien : il
 * fallait remonter, ou connaître le balayage.
 */
export default function ArticleEnd({ article, next, onNext, onBack }: {
  article: Article;
  next: Article | null;
  onNext: (next: Article) => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const href = safeHref(article.url);
  if (!next && !href && !onBack) return null;
  const image = next ? extractImageFromContent(next.content) : null;
  return (
    <div className="article-end">
      {next && (
        <button type="button" className="article-end__next" onClick={() => onNext(next)}>
          {image && image !== failedSrc && (
            <img src={image} alt="" loading="lazy" decoding="async" className="article-end__thumb" onError={() => setFailedSrc(image)} />
          )}
          <span className="flex-1 min-w-0">
            <span className="article-end__meta">
              <span className="article-end__label">{t('readingPane.upNext')}</span>
              <span className="truncate min-w-0" dir="auto">{next.source}</span>
            </span>
            <span className="article-end__title" dir="auto">{listTitle(next, t)}</span>
          </span>
          <svg className="article-end__arrow" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
          </svg>
        </button>
      )}
      {(href || onBack) && (
        <div className="article-end__links">
          {href && <a href={href} target="_blank" rel="noopener noreferrer" className="article-end__link">{t('readingPane.openOriginal')}</a>}
          {onBack && <button type="button" onClick={onBack} className="article-end__link">{t('readingPane.backToList')}</button>}
        </div>
      )}
    </div>
  );
}
