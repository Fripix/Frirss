/**
 * Les pages des Préférences, dans l'ordre de la navigation. À part : la palette
 * les propose sans charger le panneau, qui ne l'est qu'à son ouverture.
 */
export type PrefsSection = 'reading' | 'appearance' | 'layout' | 'keyboard' | 'feeds' | 'labels' | 'offline' | 'ai' | 'account' | 'admin';

export const PREFS_SECTIONS: readonly PrefsSection[] = ['reading', 'appearance', 'layout', 'keyboard', 'feeds', 'labels', 'offline', 'ai', 'account', 'admin'];

/** Celles que ce compte voit : l'IA si l'instance l'a (l'administrateur la règle), l'administration pour lui seul. */
export function visiblePrefsSections({ isAdmin, aiOn }: { isAdmin: boolean; aiOn: boolean }): PrefsSection[] {
  return PREFS_SECTIONS.filter((id) => (id === 'ai' ? aiOn || isAdmin : id === 'admin' ? isAdmin : true));
}
