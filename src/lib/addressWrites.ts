/**
 * Régule les réécritures de l'adresse (`history.replaceState`).
 *
 * Safari refuse plus de 100 appels en 10 s et lève alors une `SecurityError` ;
 * tenir ↓ dans des articles déjà lus y arrivait en 3 à 8 s, et l'erreur, levée
 * dans un effet React, faisait tomber l'app sur son écran d'erreur.
 *
 * - Hors rafale, l'écriture part tout de suite (une petite réserve, `burst`,
 *   qui se reconstitue d'une écriture par `refillMs`).
 * - En rafale, les demandes se regroupent : une seule écriture, `quietMs`
 *   après la dernière demande, avec l'état du moment. L'adresse finit donc
 *   toujours sur l'article ouvert quand le lecteur s'arrête.
 * - Une écriture refusée ne remonte jamais : elle est retentée plus tard.
 *
 * Au pire `burst + 10 s / refillMs` écritures en 10 s (8 + 25), loin des 100.
 */
export interface AddressWriterOptions {
  /** Écrit l'adresse voulue d'après l'état du moment ; `false` si elle l'était déjà. Peut lever. */
  write: () => boolean;
  burst?: number;
  refillMs?: number;
  quietMs?: number;
  retryMs?: number;
  maxRetries?: number;
}

export interface AddressWriter {
  /** L'état a changé : l'adresse doit suivre, tout de suite ou un peu plus tard. */
  request(): void;
  /** Écrit maintenant ce qui attend (la page se ferme). */
  flush(): void;
  /** Oublie l'attente et remplit la réserve (tests). */
  reset(): void;
}

export function createAddressWriter({
  write,
  burst = 8,
  refillMs = 400,
  quietMs = 300,
  retryMs = 1000,
  maxRetries = 15,
}: AddressWriterOptions): AddressWriter {
  let tokens = burst;
  let refilledAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;

  const refill = () => {
    const now = Date.now();
    tokens = Math.min(burst, tokens + (now - refilledAt) / refillMs);
    refilledAt = now;
  };
  const schedule = (ms: number) => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(fire, ms);
  };
  const attempt = () => {
    try {
      if (write()) tokens = Math.max(0, tokens - 1);
      failures = 0;
    } catch {
      // Le navigateur a refusé (quota de Safari) : l'appel a compté quand même.
      tokens = Math.max(0, tokens - 1);
      failures++;
      if (failures <= maxRetries) schedule(retryMs);
    }
  };
  function fire(): void {
    timer = null;
    refill();
    if (tokens >= 1) attempt();
    else schedule(Math.ceil((1 - tokens) * refillMs));
  }

  return {
    request() {
      // Une attente est déjà posée : la rafale continue, on attend le calme.
      if (timer !== null) { schedule(quietMs); return; }
      refill();
      if (tokens >= 1) attempt();
      else schedule(quietMs);
    },
    flush() {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      attempt();
    },
    reset() {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      tokens = burst;
      refilledAt = Date.now();
      failures = 0;
    },
  };
}
