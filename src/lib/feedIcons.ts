import { fetchFeedIcon } from '../api/backend';
import { useAuthStore } from '../stores/authStore';

/*
 * Icônes des flux, demandées au serveur FriRSS (`GET /api/favicon`), qui les
 * garde pour tous les appareils et les revérifie lui-même. Le navigateur n'en
 * garde rien dans son stockage : le service worker garde chaque réponse deux
 * semaines (`vite.config.js`), et ici une icône déjà reçue dans la
 * session est rendue tout de suite, sans nouvelle demande, même si plusieurs
 * endroits de l'écran la montrent.
 *
 * L'icône est montrée telle que FreshRSS la sert : jamais redessinée.
 */

/** Adresse d'objet de l'icône reçue, ou `null` si le serveur n'en a pas. */
const known = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();
/**
 * Panne passagère (réseau, erreur du serveur) : l'icône est redemandée au
 * prochain affichage ou au retour dans l'app, passé ce délai, et au retour du
 * réseau. Un 404 (« pas d'icône ») vaut pour la
 * session.
 */
export const FEED_ICON_RETRY_MS = 30_000;
const failedAt = new Map<string, number>();
// Le réseau revient : une panne d'avant ne fait plus attendre. Posé au
// chargement du module, donc avant les écouteurs des icônes affichées.
if (typeof window !== 'undefined') window.addEventListener('online', () => failedAt.clear());

/**
 * Quatre demandes à la fois au plus. En HTTP/1.1, le navigateur n'ouvre que
 * six connexions par serveur : sans file, des centaines d'icônes passaient
 * avant « marquer lu » (campagne 1.11.2, m7).
 */
const MAX_IN_FLIGHT = 4;
let inFlight = 0;
const queue: Array<() => void> = [];
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (inFlight >= MAX_IN_FLIGHT) await new Promise<void>((go) => queue.push(go));
  else inFlight++;
  try {
    return await work();
  } finally {
    const next = queue.shift();
    if (next) next(); // la place passe directement au suivant
    else inFlight--;
  }
}

function keyOf(iconUrl: string): string | null {
  const serverId = useAuthStore.getState().activeServerId;
  return serverId ? `${serverId}\n${iconUrl}` : null;
}

function recentlyFailed(key: string): boolean {
  const at = failedAt.get(key);
  if (at === undefined) return false;
  if (Date.now() - at < FEED_ICON_RETRY_MS) return true;
  failedAt.delete(key);
  return false;
}

/** Déjà connue dans la session : l'adresse à afficher, `null` sans icône ; sinon `undefined`. */
export function knownFeedIcon(iconUrl: string): string | null | undefined {
  const key = keyOf(iconUrl);
  if (!key) return null;
  if (known.has(key)) return known.get(key);
  return recentlyFailed(key) ? null : undefined;
}

/** Le serveur dit qu'il n'a pas cette icône : inutile de la redemander. */
function isFinal(err: unknown): boolean {
  const status = (err as { response?: { status?: number } })?.response?.status;
  return status === 404 || status === 400;
}

/** Demande l'icône au serveur, une seule fois par adresse et par session. */
export function loadFeedIcon(iconUrl: string): Promise<string | null> {
  const serverId = useAuthStore.getState().activeServerId;
  const key = keyOf(iconUrl);
  if (!serverId || !key) return Promise.resolve(null);
  if (known.has(key)) return Promise.resolve(known.get(key)!);
  if (recentlyFailed(key)) return Promise.resolve(null);
  const waiting = pending.get(key);
  if (waiting) return waiting;
  const run = inTurn(() => fetchFeedIcon(String(serverId), iconUrl))
    .then(
      (blob) => {
        const src = blob.type.startsWith('image/') ? URL.createObjectURL(blob) : null;
        known.set(key, src);
        return src;
      },
      (err: unknown) => {
        if (isFinal(err)) known.set(key, null);
        else failedAt.set(key, Date.now());
        return null;
      },
    )
    .catch(() => null)
    .finally(() => { pending.delete(key); });
  pending.set(key, run);
  return run;
}

/** Tests : oublie la session. */
export function resetFeedIcons(): void {
  known.clear();
  pending.clear();
  failedAt.clear();
}
