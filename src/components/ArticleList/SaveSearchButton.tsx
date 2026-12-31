import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores/authStore';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { isSavedSearch, searchHere } from '../../lib/savedSearches';

/** Garde la recherche en cours dans la barre latérale, ou l'en retire. */
export default function SaveSearchButton({ className, color }: { className: string; color: string }) {
  const { t } = useTranslation();
  const query = useFeedStore((s) => s.searchQuery);
  const feed = useFeedStore((s) => s.selectedFeed);
  const filter = useFeedStore((s) => s.filter);
  const serverId = useAuthStore((s) => s.activeServerId);
  const all = useUiStore((s) => s.savedSearches);
  if (!query) return null;
  const search = searchHere(query, serverId, feed, filter);
  const saved = isSavedSearch(all, search);
  const label = t(saved ? 'articleList.unsaveSearch' : 'articleList.saveSearch');
  return (
    <button
      type="button"
      onClick={() => useUiStore.getState().toggleSavedSearch(search)}
      aria-label={label}
      title={label}
      className={className}
      style={{ color: saved ? 'var(--accent)' : color }}
    >
      <svg className="w-3.5 h-3.5" fill={saved ? 'currentColor' : 'none'} viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z" />
      </svg>
    </button>
  );
}
