import { create } from 'zustand';
import { getInstapaper, type InstapaperStatus } from '../api/backend';
import { onSessionLeft, sessionGuard } from './authStore';

/**
 * Ce que le client sait de la connexion Instapaper du compte : `null` tant que
 * `load()` n'a pas répondu. Le bouton « Enregistrer sur Instapaper » ne
 * s'affiche que sur `connected: true` — un compte qui n'a rien branché ne
 * voit rien de plus qu'avant.
 *
 * Chargé après chaque connexion (prefsSync, comme l'IA), remis à jour par
 * Préférences → Compte quand on connecte ou déconnecte. Un chargement raté
 * garde l'état connu : un réseau instable ne doit ni faire apparaître ni faire
 * disparaître le bouton.
 */
interface InstapaperState {
  status: InstapaperStatus | null;
  load: () => Promise<void>;
  set: (status: InstapaperStatus) => void;
  reset: () => void;
}

export const useInstapaperStore = create<InstapaperState>()((set) => ({
  status: null,
  load: async () => {
    // Même garde que `aiStore` : une réponse partie avant une déconnexion ne
    // doit pas revenir chez le compte suivant.
    const stillOurs = sessionGuard();
    try {
      const status = await getInstapaper();
      if (stillOurs()) set({ status });
    } catch {
      // État connu gardé (voir plus haut).
    }
  },
  set: (status) => set({ status }),
  reset: () => set({ status: null }),
}));

// Oublier l'état quand la session s'en va (déconnexion, ou autre session
// ouverte par-dessus, voir `onSessionLeft`) : le compte suivant sur ce
// navigateur ne doit pas voir le bouton du précédent.
onSessionLeft(() => useInstapaperStore.getState().reset());

export const instapaperConnected = (s: InstapaperState): boolean => s.status?.connected === true;

/** Demande au volet de lecture d'enregistrer l'article ouvert (raccourci clavier). */
export const INSTAPAPER_SAVE_EVENT = 'frirss:instapaper-save';
