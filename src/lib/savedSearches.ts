import type { Subscription } from '../types';

/** Une recherche gardée dans la barre latérale, avec la vue où elle a été faite. */
export interface SavedSearch {
  q: string;
  server: string;
  /** Le flux ou la catégorie ; absent : partout. */
  view?: { id: string; title: string };
  /** Seuls ces filtres restreignent une recherche. */
  filter?: 'starred' | 'readlater';
}

export const MAX_SAVED_SEARCHES = 20;

const keyOf = (s: SavedSearch) => [s.server, s.view?.id ?? '', s.filter ?? '', s.q.trim().toLowerCase()].join('|');

/** La recherche telle qu'elle s'enregistre, depuis la vue affichée. */
export function searchHere(q: string, serverId: string | number | null | undefined, feed: Subscription | null, filter: string): SavedSearch {
  return {
    q: q.trim(),
    server: String(serverId ?? ''),
    ...(feed ? { view: { id: feed.id, title: feed.title } } : {}),
    ...(filter === 'starred' || filter === 'readlater' ? { filter } : {}),
  };
}

/** Celles de ce serveur. La liste arrive aussi d'un autre appareil : ce qui n'est pas lisible est écarté. */
export function savedSearchesOf(all: readonly SavedSearch[], serverId: string | number | null | undefined): SavedSearch[] {
  if (!Array.isArray(all)) return [];
  return all.filter((s) => !!s && typeof s.q === 'string' && !!s.q && s.server === String(serverId ?? ''));
}

export function isSavedSearch(all: readonly SavedSearch[], search: SavedSearch): boolean {
  return savedSearchesOf(all, search.server).some((s) => keyOf(s) === keyOf(search));
}

/** Une catégorie ou une étiquette renommée change d'identifiant : ses recherches la suivent. */
export function renameSavedSearches(all: readonly SavedSearch[], serverId: string | number | null | undefined, oldId: string, newId: string, title: string): readonly SavedSearch[] {
  if (!savedSearchesOf(all, serverId).some((s) => s.view?.id === oldId)) return all;
  return all.map((s) => (s?.server === String(serverId ?? '') && s.view?.id === oldId ? { ...s, view: { id: newId, title } } : s));
}

/** L'ajoute à la fin, ou la retire. Au-delà du plafond, la plus ancienne de ce serveur part : celles d'un autre ne se voient pas d'ici. */
export function toggleSavedSearch(all: readonly SavedSearch[], search: SavedSearch): SavedSearch[] {
  const list = Array.isArray(all) ? all.filter((s) => !!s && typeof s.q === 'string') : [];
  const others = list.filter((s) => keyOf(s) !== keyOf(search));
  if (others.length < list.length) return others;
  const here = others.filter((s) => s.server === search.server);
  const extra = new Set(here.slice(0, Math.max(0, here.length + 1 - MAX_SAVED_SEARCHES)));
  return [...others.filter((s) => !extra.has(s)), search];
}
