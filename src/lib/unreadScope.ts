/**
 * Portée du filtre « Non lus ».
 *
 * - `feed` : chaque flux, catégorie ou étiquette retient son propre choix
 *   (`byFeed`, la clé `''` désignant la vue d'accueil). Un flux sans choix
 *   part de `all`.
 * - `all`  : un seul état, `all`, pour toutes les vues ; `byFeed` est ignoré.
 *
 * Tant que le mode global n'a jamais servi, `all` vaut `false` et la règle
 * rend exactement l'ancienne expression `unreadOnlyByFeed[clé] ? … : …`.
 * Spec : docs/superpowers/specs/2026-09-10-unread-filter-scope-design.md
 */
import { serverViewKey } from './feedOverride';

export type UnreadScope = 'feed' | 'all';
type ServerId = string | number | null | undefined;

export interface UnreadPrefs {
  scope: UnreadScope;
  all: boolean;
  byFeed: Record<string, boolean>;
}

/** Une portée inconnue (valeur synchronisée par une version future) vaut `feed`. */
export function normalizeUnreadScope(v: unknown): UnreadScope {
  return v === 'all' ? 'all' : 'feed';
}

/**
 * Clé sous laquelle une vue range son choix dans `byFeed` : `<serveur>|<vue>`,
 * parce que FreshRSS numérote les flux par serveur (`feed/1` du serveur 1 n'est
 * pas `feed/1` du serveur 2). L'accueil (`''`) garde un choix commun à tous les
 * serveurs ; sans serveur actif, la clé reste l'identifiant nu, comme avant.
 */
export function unreadChoiceKey(key: string, serverId: ServerId): string {
  return key === '' || serverId === null || serverId === undefined || serverId === ''
    ? key
    : serverViewKey(serverId, key);
}

/**
 * Vrai si la vue de clé `key` s'ouvre filtrée sur les non-lus, sur le serveur
 * `serverId`. Un choix rangé sans serveur (versions d'avant la 1.12) reste lu
 * sur tous les serveurs tant que la vue n'a pas de choix propre au serveur.
 */
export function unreadOnlyFor(key: string, prefs: UnreadPrefs, serverId?: ServerId): boolean {
  if (prefs.scope === 'all') return prefs.all;
  const scoped = unreadChoiceKey(key, serverId);
  let own = prefs.byFeed[scoped];
  if ((own === undefined || own === null) && scoped !== key) own = prefs.byFeed[key];
  return own === undefined || own === null ? prefs.all : !!own;
}

/**
 * Changement de portée. Ne recharge rien : c'est à l'appelant de ne pas
 * toucher la vue affichée.
 * - vers `all`  : l'état global prend le choix de la vue affichée, donc rien
 *   ne bascule à l'écran ; la table est conservée.
 * - vers `feed` : le dernier état est conservé et la table est VIDÉE — les
 *   choix par flux antérieurs ne doivent pas ressurgir (décision du
 *   propriétaire, 2026-09-10).
 * Même portée : renvoie l'objet reçu, inchangé.
 */
export function switchUnreadScope(prefs: UnreadPrefs, to: UnreadScope, currentKey: string, serverId?: ServerId): UnreadPrefs {
  if (prefs.scope === to) return prefs;
  if (to === 'all') {
    return { scope: 'all', all: unreadOnlyFor(currentKey, prefs, serverId), byFeed: prefs.byFeed };
  }
  return { scope: 'feed', all: prefs.all, byFeed: {} };
}

/** Entrée d'accueil de la barre latérale : « Tous les flux » ou « Non lus ». */
export type HomeEntry = 'all' | 'unread';

/**
 * L'entrée d'accueil `entry` est-elle surlignée ?
 *
 * En portée par flux : l'ancienne règle, à l'identique — le surlignage suit le
 * filtre affiché. En portée « Tous les flux », l'entrée « Tous les flux » suit
 * l'état global et peut donc montrer les non-lus : elle reste alors surlignée
 * tant que c'est elle qui a été choisie (`homeEntry === 'all'`), sinon cliquer
 * « Tous les flux » allumerait « Non lus ». Décision du propriétaire, 2026-09-14.
 */
export function homeEntryActive(
  entry: HomeEntry,
  view: { hasFeed: boolean; filter: string; scope: UnreadScope; homeEntry: HomeEntry },
): boolean {
  if (view.hasFeed) return false;
  const globalHome = view.scope === 'all' && view.homeEntry === 'all';
  if (entry === 'all') return view.filter === 'all' || (view.filter === 'unread' && globalHome);
  return view.filter === 'unread' && !globalHome;
}
