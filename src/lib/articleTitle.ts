import type { Article } from '../types';

/**
 * Le titre d'un article tel qu'il s'affiche ou part ailleurs (ligne, carte,
 * volet, partage, aperçu du balayage, infobulles).
 *
 * Un article sans titre garde `title: ''` dans le store : le libellé
 * « Sans titre » se pose ICI, au rendu, dans la langue du moment. Calculé à la
 * normalisation, il restait figé dans le cache mémoire et la liste hors ligne
 * après un changement de langue, et la recherche l'indexait comme un mot de
 * l'article. `t` est celui du composant (`useTranslation`) ou d'i18next.
 */
export function articleTitle(article: Pick<Article, 'title'>, t: (key: string) => string): string {
  const title = article.title ?? '';
  return title.trim() ? title : t('articleList.untitled');
}

/** Au-delà, la ligne et la carte coupent le titre (le volet le garde entier). */
export const LIST_TITLE_MAX = 300;

/**
 * Le titre d'une ligne de liste ou d'une carte, borné : un flux qui envoie un
 * titre de 2 000 caractères donnait une ligne de 1 117 px à 320 px. Les vrais
 * titres longs (208 caractères relevés) restent entiers ; la coupe tombe sur
 * le dernier espace des 30 derniers caractères s'il y en a un, jamais au
 * milieu d'un émoji.
 */
export function listTitle(article: Pick<Article, 'title'>, t: (key: string) => string): string {
  const title = articleTitle(article, t);
  if (title.length <= LIST_TITLE_MAX) return title;
  const chars = Array.from(title);
  if (chars.length <= LIST_TITLE_MAX) return title;
  let cut = chars.slice(0, LIST_TITLE_MAX).join('');
  const space = cut.lastIndexOf(' ');
  if (space > cut.length - 30) cut = cut.slice(0, space);
  return cut.trimEnd() + '…';
}
