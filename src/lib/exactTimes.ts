import type { TFunction } from 'i18next';
import { arrivalSec } from './publishedOrder';
import { formatExactDate } from '../utils/exactDate';

/**
 * Le texte de la bulle posée sur l'heure d'une ligne : la date exacte de
 * publication, puis celle de réception (l'identifiant FreshRSS porte l'instant
 * d'arrivée). La seconde ligne manque quand l'identifiant n'est pas lisible.
 * Même format que le volet de lecture. `published` est en millisecondes ; il
 * est pris tel que l'article le porte (déjà ramené à l'arrivée, en tri par
 * date de publication, quand il la dépassait).
 */
export function exactTimesTip(article: { id: string; published: number }, t: TFunction, locale: string): string {
  const lines = [t('articleList.publishedAt', { date: formatExactDate(article.published, locale) })];
  const arrival = arrivalSec(article.id);
  if (arrival !== null) lines.push(t('articleList.receivedAt', { date: formatExactDate(arrival * 1000, locale) }));
  return lines.join('\n');
}
