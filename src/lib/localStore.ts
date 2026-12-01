/*
 * Écrire dans le `localStorage` sans jamais faire tomber l'application.
 *
 * `setItem` lève quand le stockage est plein (`QuotaExceededError`) ou refusé.
 * Une largeur de colonne qui ne s'enregistre pas ne vaut pas un écran
 * d'erreur (issue #37) : ici l'échec se rend en `false`, et la valeur vaut
 * pour la session.
 *
 * Avant de renoncer, les icônes de flux gardées (`frirss_favicon:*`) cèdent
 * leur place : c'est le seul contenu volumineux du stockage, et il se
 * recharge tout seul. Un réglage passe avant un cache.
 *
 * Toute écriture passe par ici (`localStore.test.ts` le vérifie), sauf celles
 * de `faviconCache`, qui ne doit pas vider le cache pour y ranger une icône.
 */

const DISPOSABLE_PREFIX = 'frirss_favicon:';

function dropDisposable(): boolean {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(DISPOSABLE_PREFIX)) keys.push(key);
  }
  for (const key of keys) localStorage.removeItem(key);
  return keys.length > 0;
}

/** Écrit `value` sous `key`. Rend `false` si le stockage n'en veut pas. */
export function writeLocal(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    // Plein ou refusé : on libère ce qui se recharge, puis un seul nouvel essai.
  }
  try {
    if (!dropDisposable()) return false;
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
