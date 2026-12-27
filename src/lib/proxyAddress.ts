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
 * En ligne, l'adresse reste la même EXPRÈS : Chromium fait attendre les
 * lectures l'une derrière l'autre, et ses autres connexions restent libres pour
 * les gestes. Une adresse par lecture les prenait toutes sur un FreshRSS lent.
 */
export function proxyReadUrl(): string {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) return '/api/proxy';
  return `/api/proxy?n=${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}
