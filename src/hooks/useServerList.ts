import { useEffect } from 'react';
import { getServers } from '../api/backend';
import { useAuthStore } from '../stores/authStore';
import { useFeedStore } from '../stores/feedStore';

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
      getServers()
        .then((servers) => {
          if (state === 'done') return;
          state = 'done';
          useAuthStore.getState().setServers(servers);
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
