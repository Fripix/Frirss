/**
 * La langue d'interface, telle que le navigateur doit la comprendre pour une
 * date, un nombre, un nom de langue ou une voix. `pt` seul y est le portugais
 * du Brésil ; les textes de FriRSS sont écrits en portugais du Portugal.
 */
export const localeTag = (lng: string): string => (lng === 'pt' ? 'pt-PT' : lng);
