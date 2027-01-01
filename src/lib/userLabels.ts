import type { Article } from '../types';
import { READ_LATER_LABEL } from '../stores/feedStore';

/**
 * Les étiquettes de l'utilisateur sur un article : ni « À lire plus tard », ni
 * les catégories. Une catégorie vidée de son dernier flux n'est plus dans
 * `categoryIds` (lu des abonnements) mais reste un dossier FreshRSS
 * (`folderIds`) : elle s'affichait en pastille fantôme.
 */
export function userLabelsOf(article: Article, categoryIds: string[], folderIds: string[]): string[] {
  return (article.labels || []).filter(
    (l) => l !== READ_LATER_LABEL && !categoryIds.includes(l) && !folderIds.includes(l),
  );
}
