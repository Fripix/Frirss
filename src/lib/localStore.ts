/*
 * Écrire dans le `localStorage` sans jamais faire tomber l'application.
 *
 * `setItem` lève quand le stockage est plein (`QuotaExceededError`) ou refusé.
 * Une largeur de colonne qui ne s'enregistre pas ne vaut pas un écran
 * d'erreur (issue #37) : ici l'échec se rend en `false`, et la valeur vaut
 * pour la session.
 *
 * Toute écriture passe par ici (`localStore.test.ts` le vérifie).
 */

/** Écrit `value` sous `key`. Rend `false` si le stockage n'en veut pas. */
export function writeLocal(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Jusqu'aux bêtas de la 1.11.2, le navigateur gardait lui-même les icônes de
 * flux ici (`frirss_favicon:*`, et leurs dates) : quelques centaines de flux
 * remplissaient le stockage (issue #37). Le serveur les garde désormais
 * (`server/routes/favicons.ts`) ; ce qu'il en reste est retiré au démarrage.
 */
export function forgetLegacyFavicons(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (key.startsWith('frirss_favicon:') || key === 'frirss_faviconChecked' || key === 'frirss_faviconSize')) {
        keys.push(key);
      }
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Stockage indisponible : rien à retirer.
  }
}
