/** Pourquoi l'article complet manque ; `status` : le code rendu par le site. */
export interface ExtractReason {
  reason: 'offline' | 'refused' | 'gone' | 'siteDown' | 'notAPage' | 'noText' | 'tooBig' | 'slow' | 'busy';
  status?: number;
}

/**
 * Lue au NOM de l'erreur : ses classes vivent avec l'extracteur
 * (`utils/extractContent`), chargé seulement à la demande. `null` : rien de
 * sûr à dire, le message général suffit.
 */
export function extractReason(err: unknown, offline = false): ExtractReason | null {
  if (offline) return { reason: 'offline' };
  const { name, status, cause } = (err ?? {}) as { name?: string; status?: number; cause?: unknown };
  switch (name) {
    case 'NotExtractableError': return cause ? extractReason(cause) : null;
    case 'UpstreamRefusedError': {
      const code = Number(status);
      return { reason: code === 404 || code === 410 ? 'gone' : code >= 500 ? 'siteDown' : 'refused', status: code };
    }
    case 'NotAPageError': return { reason: 'notAPage' };
    case 'NoContentError': return { reason: 'noText' };
    // L'analyse du serveur a dépassé son temps : la page a répondu, elle est trop lourde.
    case 'ExtractTimeoutError':
    case 'PageTooLargeError':
    case 'PageTooComplexError': return { reason: 'tooBig' };
    case 'AbortError': return { reason: 'slow' };
    case 'ExtractorBusyError':
    case 'RateLimitedError': return { reason: 'busy' };
    default: return null;
  }
}
