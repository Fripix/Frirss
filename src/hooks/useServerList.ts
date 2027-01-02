import { useEffect } from 'react';
import { getServers } from '../api/backend';
import { sessionGuard, useAuthStore } from '../stores/authStore';
import { useFeedStore } from '../stores/feedStore';
import type { ServerConnection } from '../types';

/**
 * Demande les serveurs du compte et les pose. `null`, et rien de posé, si la
 * session a changé pendant la demande : la liste du compte quitté revenait à
 * l'écran et sur l'appareil, après la déconnexion, et le suivant la voyait.
 * `wanted` : l'appelant attend-il toujours cette réponse ?
 */
export async function loadServers(wanted: () => boolean = () => true): Promise<ServerConnection[] | null> {
  const stillOurs = sessionGuard();
  const servers = await getServers();
  if (!stillOurs() || !wanted()) return null;
  useAuthStore.getState().setServers(servers);
  return servers;
}

/**
 * Lit les serveurs du compte, une fois par session et par serveur actif.
 *
 * Ici plutôt que dans `ServerSwitcher`, qui ne se monte que si la barre des
 * serveurs est visible : masquée, rien ne posait `hasRefreshToken` (« Rafraîchir »
 * se contentait d'une relecture, et le bandeau proposait de configurer ce qui
 * l'était déjà), et la palette n'avait pas la liste. `ServerList`,
 * `RefreshTokenField` et `AddServerDialog` les mettent à jour ; la source est ici.
 *
 * Une lecture ratée ne touche à rien : ne pas savoir n'est pas « pas de jeton »,
 * et la liste gardée sur l'appareil reste. Elle est redemandée au retour du réseau
 * ou au premier plan, jusqu'à une réponse : ouverte hors ligne, l'app ne la
 * demandait plus avant un rechargement.
 */
export function useServerList(): void {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const activeServerId = useAuthStore((s) => s.activeServerId);
  useEffect(() => {
    if (!isAuthenticated) return;
    let state: 'reading' | 'failed' | 'done' = 'reading';
    const read = () => {
      state = 'reading';
      loadServers(() => state !== 'done')
        .then((servers) => {
          if (state === 'done') return;
          if (!servers) { state = 'failed'; return; } // jeton renouvelé entre-temps : à redemander
          state = 'done';
          const active = servers.find((s) => String(s.id) === String(activeServerId));
          useFeedStore.getState().setHasRefreshToken(!!active?.has_refresh_token);
        })
        .catch(() => { if (state === 'reading') state = 'failed'; });
    };
    const again = () => { if (state === 'failed' && document.visibilityState !== 'hidden') read(); };
    read();
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      state = 'done';
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [isAuthenticated, activeServerId]);
}
