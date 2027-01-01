/**
 * Articles complets en échec aujourd'hui, pour la carte « État de l'instance »
 * (Préférences → Administration).
 *
 * En mémoire : le compte repart de zéro à minuit (heure du serveur) et au
 * redémarrage. Un article compte une fois, et sort du compte s'il finit par être
 * lu. Seul l'HÔTE en sort : l'adresse d'un article est un historique de lecture.
 */
const MAX_ARTICLES = 1000;
const MAX_SITES = 3;

let day = '';
const hostOf = new Map<string, string>();

function startDay(): void {
  const today = new Date().toDateString();
  if (today === day) return;
  day = today;
  hostOf.clear();
}

export function noteExtractFailure(url: string): void {
  startDay();
  if (hostOf.size >= MAX_ARTICLES) return;
  try {
    hostOf.set(url, new URL(url).hostname);
  } catch { /* une adresse illisible n'a pas de site à nommer */ }
}

export function forgetExtractFailure(url: string): void {
  hostOf.delete(url);
}

/** Le nombre d'articles, et les sites les plus touchés d'abord. */
export function extractFailuresToday(): { count: number; sites: string[] } {
  startDay();
  const perSite = new Map<string, number>();
  for (const host of hostOf.values()) perSite.set(host, (perSite.get(host) ?? 0) + 1);
  const sites = [...perSite].sort((a, b) => b[1] - a[1]).slice(0, MAX_SITES).map(([host]) => host);
  return { count: hostOf.size, sites };
}
