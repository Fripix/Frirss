import type { TFunction } from 'i18next';
import type { Article } from '../../types';
import type { SwipeAction } from '../../lib/swipeActions';
import { READ_LATER_LABEL } from '../../stores/feedStore';

/** Un côté du balayage : ce qu'il annonce derrière la ligne, et ce qu'il fait. */
export interface SwipeSide {
  label: string;
  color: string;
  /** Encre lisible sur `color`. */
  ink: string;
  /** Tracé de l'icône (24 × 24). */
  icon: string;
  run: () => void;
}

interface SwipeHandlers {
  toggleRead: (article: Article) => void;
  toggleReadLater: (article: Article) => void;
  toggleStar: (article: Article) => void;
}

/** L'action choisie pour un côté, sur CET article ; `undefined` : rien. */
export function swipeSide(action: SwipeAction, article: Article, handlers: SwipeHandlers, t: TFunction): SwipeSide | undefined {
  switch (action) {
    case 'read':
      // Libellé lisible sur sa couleur : blanc sur #10b981 faisait ~2,5:1.
      return {
        label: t(article.read ? 'swipe.unread' : 'swipe.read'),
        color: article.read ? '#2563eb' : 'var(--accent)',
        ink: article.read ? '#ffffff' : 'var(--on-accent)',
        icon: 'M5 13l4 4L19 7',
        run: () => handlers.toggleRead(article),
      };
    case 'readLater':
      return {
        label: t(article.labels?.includes(READ_LATER_LABEL) ? 'swipe.removeReadLater' : 'swipe.readLater'),
        color: 'var(--readlater-color)',
        ink: 'var(--on-readlater)',
        icon: 'M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z',
        run: () => handlers.toggleReadLater(article),
      };
    case 'star':
      return {
        label: t(article.starred ? 'swipe.removeReadLater' : 'swipe.star'),
        color: 'var(--star-color)',
        ink: 'var(--on-star)',
        icon: 'M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z',
        run: () => handlers.toggleStar(article),
      };
    case 'none':
      return undefined;
  }
}
