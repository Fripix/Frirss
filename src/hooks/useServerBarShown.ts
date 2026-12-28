import { useAuthStore } from '../stores/authStore';
import { useUiStore } from '../stores/uiStore';
import { serverBarShown } from '../lib/serverList';

/** La barre des serveurs est-elle à l'écran ? Seule lecture autorisée du réglage. */
export function useServerBarShown(): boolean {
  const topbarVisible = useUiStore((s) => s.topbarVisible);
  const topbarChosen = useUiStore((s) => s.topbarChosen);
  return useAuthStore((s) => serverBarShown({ topbarVisible, topbarChosen }, s));
}
