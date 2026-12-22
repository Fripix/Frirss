import type { Article } from '../types';
import type { DateGroup } from '../utils/dates';

/**
 * Les bandes de dates de la liste, regroupées seulement quand elles peuvent
 * avoir changé (MIN-5, campagne 1.11.5-r3).
 *
 * `groupByDate` formate une date par article (`toLocaleDateString`), et la
 * liste l'appelait deux fois par rendu : 67 ms sur les 88 ms de JavaScript
 * d'un marquage avec mille lignes montées (Chromium, banc). Or une bande ne
 * dépend que de l'ordre des articles, de leur date de publication et du jour
 * (« Aujourd'hui », « Hier », le jour de la semaine, l'année) dans la langue
 * du moment : un article marqué lu, mis en favori ou étiqueté n'en change
 * aucune. Dans ce cas, les bandes d'avant sont reprises, remplies des objets
 * à jour ; une bande dont aucun article n'a changé reste le même objet.
 *
 * `day` : tout ce dont les libellés dépendent hors des articles (le jour
 * courant et la langue).
 */
export interface DateGrouping {
  day: string;
  ids: string[];
  published: number[];
  groups: DateGroup[];
}

export function groupByDateReusing(
  articles: Article[],
  day: string,
  previous: DateGrouping | null,
  group: (articles: Article[]) => DateGroup[],
): DateGrouping {
  if (previous && sameDates(articles, day, previous)) {
    let at = 0;
    const groups = previous.groups.map((g) => {
      const items = articles.slice(at, at + g.articles.length);
      at += g.articles.length;
      return items.every((a, i) => a === g.articles[i]) ? g : { ...g, articles: items };
    });
    return { day, ids: previous.ids, published: previous.published, groups };
  }
  return {
    day,
    ids: articles.map((a) => a.id),
    published: articles.map((a) => a.published),
    groups: group(articles),
  };
}

function sameDates(articles: Article[], day: string, previous: DateGrouping): boolean {
  if (previous.day !== day || previous.ids.length !== articles.length) return false;
  for (let i = 0; i < articles.length; i++) {
    if (articles[i].id !== previous.ids[i] || articles[i].published !== previous.published[i]) return false;
  }
  return true;
}
