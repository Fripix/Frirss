import type { TFunction } from 'i18next';
import { arrivalSec } from './publishedOrder';
import { formatExactDate } from '../utils/exactDate';

/**
 * Le texte de la bulle posée sur l'heure d'une ligne : la date exacte de
 * publication, puis celle de réception (l'identifiant FreshRSS porte l'instant
 * d'arrivée). La seconde ligne manque quand l'identifiant n'est pas lisible ;
 * une ligne dont la date est hors limites (voir `isValidTime`) manque aussi.
 * Même format que le volet de lecture. `published` est en millisecondes ; il
 * est pris tel que l'article le porte (déjà ramené à l'arrivée, en tri par
 * date de publication, quand il la dépassait).
 */
export function exactTimesTip(article: { id: string; published: number }, t: TFunction, locale: string): string {
  const lines: string[] = [];
  // Une date que `Date` ne sait pas porter ne se formate pas : sa ligne manque.
  const published = formatExactDate(article.published, locale);
  if (published) lines.push(t('articleList.publishedAt', { date: published }));
  const arrival = arrivalSec(article.id);
  const received = arrival === null ? '' : formatExactDate(arrival * 1000, locale);
  if (received) lines.push(t('articleList.receivedAt', { date: received }));
  return lines.join('\n');
}
