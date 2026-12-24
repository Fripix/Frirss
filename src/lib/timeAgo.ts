import type { TFunction } from 'i18next';
import { isValidTime } from '../utils/exactDate';

/**
 * Au-delà de cette avance, une date à venir s'affiche telle quelle. En deçà,
 * « à l'instant » : l'horloge de l'appareil en retard de quelques minutes, ou
 * un flux qui écrit son heure locale sans fuseau (jusqu'à 14 h d'avance).
 */
const FUTURE_SLACK_MS = 86_400_000;

/**
 * Relative "x minutes/hours/days ago" label for a published timestamp.
 *
 * Un article daté plus d'un jour dans le futur (un flux qui écrit 2031 par
 * erreur, un agenda daté du jour de l'événement) affichait « à l'instant »
 * jusqu'à sa date : il porte sa date courte, comme sa bande et le volet de
 * lecture. Une date que `Date` ne sait pas porter ne rend rien.
 */
export function timeAgo(timestamp: number, t: TFunction, locale: string): string {
  if (!isValidTime(timestamp)) return '';
  const diff = Date.now() - timestamp;
  if (diff < -FUTURE_SLACK_MS) {
    const date = new Date(timestamp);
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' });
  }
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return t('time.now');
  if (minutes < 60) return t('time.minutes', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('time.hours', { count: hours });
  const days = Math.floor(hours / 24);
  return t('time.days', { count: days });
}
