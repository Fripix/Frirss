import { useTranslation } from 'react-i18next';
import type { ArticleOrder, ArticleSort } from '../lib/effectiveOrder';
import { useUiStore } from '../stores/uiStore';

export interface OrderProps {
  /** L'ordre en vigueur dans la vue (`effectiveOrder`). */
  order: ArticleOrder;
  /** Le flux affiché a son propre ordre : c'est lui que la liste change. */
  own: boolean;
}

/**
 * Les deux choix, communs au menu et à la feuille du téléphone. Textes des
 * Préférences ; dans un flux qui a son ordre, celui du menu de ce flux, pour
 * dire que lui seul change.
 */
export function useOrderChoices({ order, own }: OrderProps) {
  const { t } = useTranslation();
  const sort = useUiStore((s) => s.articleSort);
  return {
    order: {
      label: t(own ? 'sidebar.feedOrderThisFeed' : 'preferences.general.articleOrder'),
      value: order,
      options: [
        { value: 'newest' as ArticleOrder, label: t('preferences.general.articleOrderNewest') },
        { value: 'oldest' as ArticleOrder, label: t('preferences.general.articleOrderOldest') },
      ],
    },
    sort: {
      label: t('preferences.general.articleSort'),
      value: sort,
      // La date de publication ne vaut que pour « Récents d'abord »
      // (`effectiveListOrder`) : ailleurs, le choix ne changerait rien.
      inert: order !== 'newest',
      options: [
        { value: 'received' as ArticleSort, label: t('preferences.general.articleSortReceived') },
        { value: 'published' as ArticleSort, label: t('preferences.general.articleSortPublished') },
      ],
    },
  };
}
