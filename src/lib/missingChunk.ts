import { probeVerdict, type OuterAuthStorage, type ProbeResult } from './outerAuth';

/**
 * Un morceau de l'app chargé à la demande (les Préférences) ne vient pas.
 * Le cas courant : un onglet resté ouvert pendant une mise à jour, dont les
 * fichiers n'existent plus sur le serveur. Recharger la page répare tout, et
 * son adresse rouvre l'article ; mais seulement si c'est utile et sans rien
 * faire perdre :
 *
 * - une seule fois par onglet, jusqu'à ce que le morceau vienne : la marque est
 *   dans le stockage de session. Sans lui, aucune garde contre une boucle n'est
 *   possible, donc aucun rechargement ;
 * - jamais sans réponse saine de FriRSS (hors ligne, serveur en train de
 *   redémarrer) : la page rechargée pourrait ne pas revenir ;
 * - portail d'accès expiré (issue #47) : c'est à son garde de mener à la
 *   connexion, qui recharge la page de toute façon ;
 * - jamais avec un texte en cours de saisie.
 */
export const RELOAD_MARK_KEY = 'frirss_missingChunkReload';

export interface MissingChunkDeps {
  /** `null` : pas de réponse. */
  probe(): Promise<ProbeResult>;
  /** Le portail demande une connexion : son garde prend la suite. */
  outerAuth(): void;
  online(): boolean;
  typing(): boolean;
  /** Stockage de session de l'onglet, `null` s'il n'existe pas. */
  storage: OuterAuthStorage | null;
  reload(): void;
}

/** Vrai si la page se recharge ; sinon à l'appelant de le dire. */
export async function reloadForMissingChunk(deps: MissingChunkDeps): Promise<boolean> {
  const { storage } = deps;
  if (!storage || !deps.online()) return false;
  try {
    if (storage.get(RELOAD_MARK_KEY) !== null) return false;
  } catch {
    return false;
  }
  const res = await deps.probe().catch(() => null);
  if (probeVerdict(res) === 'outer') { deps.outerAuth(); return false; }
  if (!res || res.status < 200 || res.status >= 300) return false;
  if (deps.typing()) return false;
  try {
    storage.set(RELOAD_MARK_KEY, '1');
  } catch {
    return false;
  }
  deps.reload();
  return true;
}

/** Le morceau est venu : la prochaine mise à jour pourra recharger de nouveau. */
export function chunkLoaded(storage: OuterAuthStorage | null): void {
  try { storage?.remove(RELOAD_MARK_KEY); } catch { /* sans gravité */ }
}

const TEXT_FIELDS = 'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="url"], input[type="email"], input[type="password"], [contenteditable="true"]';

/** Un champ de l'app contient-il du texte ? Pas ceux du corps d'un article. */
export function hasTypedText(root: ParentNode = document): boolean {
  return [...root.querySelectorAll<HTMLElement>(TEXT_FIELDS)].some((el) => {
    if (el.closest('.article-content')) return false;
    const text = 'value' in el ? String((el as HTMLInputElement).value) : el.textContent ?? '';
    return text.trim() !== '';
  });
}
