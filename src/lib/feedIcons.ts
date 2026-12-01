import { fetchFeedIcon } from '../api/backend';
import { useAuthStore } from '../stores/authStore';

/*
 * Icônes des flux, demandées au serveur FriRSS (`GET /api/favicon`), qui les
 * garde pour tous les appareils et les revérifie lui-même. Le navigateur n'en
 * garde rien dans son stockage : son cache ordinaire garde chaque réponse une
 * semaine (`Cache-Control: private`), et ici une icône déjà reçue dans la
 * session est rendue tout de suite, sans nouvelle demande, même si plusieurs
 * endroits de l'écran la montrent.
 *
 * L'icône est montrée telle que FreshRSS la sert : jamais redessinée.
 */

/** Adresse d'objet de l'icône reçue, ou `null` si le serveur n'en a pas. */
const known = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();

function keyOf(iconUrl: string): string | null {
  const serverId = useAuthStore.getState().activeServerId;
  return serverId ? `${serverId}\n${iconUrl}` : null;
}

/** Déjà connue dans la session : l'adresse à afficher, `null` sans icône ; sinon `undefined`. */
export function knownFeedIcon(iconUrl: string): string | null | undefined {
  const key = keyOf(iconUrl);
  return key ? known.get(key) : null;
}

/** Demande l'icône au serveur, une seule fois par adresse et par session. */
export function loadFeedIcon(iconUrl: string): Promise<string | null> {
  const serverId = useAuthStore.getState().activeServerId;
  const key = keyOf(iconUrl);
  if (!serverId || !key) return Promise.resolve(null);
  if (known.has(key)) return Promise.resolve(known.get(key)!);
  const waiting = pending.get(key);
  if (waiting) return waiting;
  const run = fetchFeedIcon(String(serverId), iconUrl)
    .then((blob) => (blob.type.startsWith('image/') ? URL.createObjectURL(blob) : null))
    .catch(() => null)
    .then((src) => {
      known.set(key, src);
      pending.delete(key);
      return src;
    });
  pending.set(key, run);
  return run;
}

/** Tests : oublie la session. */
export function resetFeedIcons(): void {
  known.clear();
  pending.clear();
}
