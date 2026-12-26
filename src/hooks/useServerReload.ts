import { useEffect, useRef } from 'react';
import { useAuthStore } from '../stores/authStore';
import { useFeedStore } from '../stores/feedStore';
import { saveLastView } from '../lib/lastView';

/**
 * Retient la vue affichée (flux ou étiquette, et filtre) pour la rouvrir au
 * prochain lancement, et recharge tout quand le serveur FreshRSS actif change.
 * Local à l'appareil, par serveur. L'article ouvert n'en fait pas partie.
 */
export function useServerReload(): void {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const activeServerId = useAuthStore((s) => s.activeServerId);

  useEffect(() => {
    return useFeedStore.subscribe((s, p) => {
      if (s.selectedFeed !== p.selectedFeed || s.filter !== p.filter) {
        saveLastView(useAuthStore.getState().activeServerId, {
          feed: s.selectedFeed,
          filter: s.filter,
        });
      }
    });
  }, []);

  const prevServerRef = useRef(activeServerId);
  useEffect(() => {
    const left = prevServerRef.current;
    prevServerRef.current = activeServerId;
    if (!isAuthenticated || left === activeServerId) return;
    useFeedStore.getState().resetAndReload();
    // D'un accueil à l'autre, ni le flux ni le filtre ne changent : l'abonnement
    // ci-dessus ne note rien, et un rechargement rouvrait l'ancien flux de ce
    // serveur. Pas à la connexion (aucun serveur quitté) : la vue d'avant la
    // déconnexion doit se rouvrir.
    if (left === null || activeServerId === null) return;
    const { selectedFeed, filter } = useFeedStore.getState();
    saveLastView(activeServerId, { feed: selectedFeed, filter });
  }, [activeServerId, isAuthenticated]);
}
