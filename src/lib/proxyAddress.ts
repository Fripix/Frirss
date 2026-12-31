const PROXY_PATH = '/api/proxy';

/**
 * L'adresse d'une lecture par `/api/proxy`.
 *
 * La cible voyage dans un en-tête : toutes les lectures ont la même adresse, la
 * seule chose qu'un cache regarde. Firefox en mode « hors connexion » ressert
 * ce qu'il a gardé sans rien vérifier, `no-store` compris, et donnait la même
 * réponse aux abonnements, aux compteurs et à la liste. Ce mode met `onLine` à
 * faux : chaque lecture prend alors une adresse jamais vue (l'heure et le
 * hasard, rien de la cible), échoue, et les listes gardées par l'app servent.
 *
 * En ligne, deux adresses fixes, EXPRÈS : Chromium fait attendre l'une derrière
 * l'autre les lectures d'une même adresse, et ses autres connexions restent
 * libres pour les gestes. Une adresse par lecture les prenait toutes sur un
 * FreshRSS lent. Celle de la liste affichée (`shown`) est à part : derrière les
 * abonnements, les compteurs et la préparation de fond, elle arrivait la dernière.
 */
export function proxyReadUrl(shown = false): string {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) return shown ? `${PROXY_PATH}?list` : PROXY_PATH;
  return `${PROXY_PATH}?n=${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/** Cette adresse passe par le proxy, numéro compris. */
export const isProxyUrl = (url: string | undefined): boolean => url === PROXY_PATH || !!url?.startsWith(`${PROXY_PATH}?`);
