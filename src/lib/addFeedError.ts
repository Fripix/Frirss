/**
 * Pourquoi l'ajout d'un flux a-t-il échoué ?
 *
 * Même règle que `scanError.ts` : on dit ce que la réponse établit, jamais
 * plus. FreshRSS répond 400 à tout abonnement qu'il refuse (adresse sans flux,
 * site muet, adresse invalide…) sans dire lequel : « refusé » est tout ce
 * qu'on sait, et le message invite à vérifier l'adresse.
 */
export type AddFeedFailure = 'refused' | 'rate-limit' | 'unreachable' | 'failed';

export function addFeedFailure(err: unknown): AddFeedFailure {
  const status = (err as { response?: { status?: number } } | undefined)?.response?.status;
  if (status === undefined) return 'unreachable';
  if (status === 400) return 'refused';
  if (status === 429) return 'rate-limit';
  if (status === 502 || status === 503 || status === 504) return 'unreachable';
  return 'failed';
}
