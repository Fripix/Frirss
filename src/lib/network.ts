/**
 * Le réseau, tel que l'app doit le croire.
 *
 * `navigator.onLine` à vrai ne promet rien, et l'app s'en accommode (liste
 * gardée, file d'actions). À faux, il se trompe aussi : Safari l'annonce
 * parfois alors que le serveur répond (vu sur iPhone et iPad simulés,
 * 2026-12-31). Le bandeau « Hors ligne » restait affiché, « Aléatoire » et la
 * recherche se fermaient, et rien n'était gardé pour plus tard. Un « faux » se
 * vérifie donc par une vraie demande au serveur.
 */
const CHECK_EVERY_MS = 30_000;
const CHECK_TIMEOUT_MS = 5_000;
/** Attente maximale au démarrage, quand le serveur ne répond ni oui ni non. */
const READY_WITHIN_MS = 800;

/** Le serveur a répondu alors que le navigateur se dit hors ligne. */
let proven = false;

/** À employer partout à la place de `navigator.onLine === false`. */
export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false && !proven;
}

/**
 * Adresse jamais vue : Firefox en mode « hors connexion » ressert ce qu'il a
 * gardé, `no-store` compris (voir `proxyAddress.ts`), et passerait pour en
 * ligne. La page d'un portail ne compte pas non plus : seul FriRSS répond « ok ».
 */
async function serverAnswers(): Promise<boolean> {
  try {
    const res = await fetch(`/api/health?n=${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`, {
      cache: 'no-store', redirect: 'manual', credentials: 'same-origin',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    return res.ok && (await res.json() as { status?: unknown } | null)?.status === 'ok';
  } catch {
    return false;
  }
}

/**
 * Surveille un « hors ligne » annoncé. Ce que la vérification change est dit par
 * les événements `online` / `offline` de la fenêtre, que l'app écoute déjà
 * (bandeau, envoi des gestes en attente, icônes). À poser une fois, avant le
 * rendu : `ready` évite d'afficher « Hors ligne » le temps de la première réponse.
 */
export function watchNetwork(): { ready: Promise<void>; stop: () => void } {
  let checking = false;
  let telling = false;
  let round = 0;

  const check = async () => {
    if (navigator.onLine !== false || checking || document.visibilityState === 'hidden') return;
    checking = true;
    const mine = round;
    const answers = await serverAnswers();
    checking = false;
    // Le navigateur a changé d'avis entre-temps : c'est lui qui a parlé en dernier.
    if (mine !== round) { void check(); return; }
    if (answers === proven) return;
    proven = answers;
    telling = true;
    window.dispatchEvent(new Event(answers ? 'online' : 'offline'));
    telling = false;
  };
  const browserSaid = () => {
    if (telling) return;
    round++;
    proven = false;
    void check();
  };

  // En capture : `isOffline()` est à jour pour tous les autres écouteurs.
  window.addEventListener('online', browserSaid, true);
  window.addEventListener('offline', browserSaid, true);
  document.addEventListener('visibilitychange', check);
  const timer = setInterval(check, CHECK_EVERY_MS);
  const ready = navigator.onLine !== false
    ? Promise.resolve()
    : Promise.race([check(), new Promise<void>((done) => { setTimeout(done, READY_WITHIN_MS); })]);
  return {
    ready,
    stop: () => {
      proven = false;
      window.removeEventListener('online', browserSaid, true);
      window.removeEventListener('offline', browserSaid, true);
      document.removeEventListener('visibilitychange', check);
      clearInterval(timer);
    },
  };
}
