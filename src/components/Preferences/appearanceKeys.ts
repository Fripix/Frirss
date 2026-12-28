import { READING_BODY_BOUNDS } from '../../lib/readingFontSize';

/**
 * Les couleurs et les tailles d'un thème, dans l'ordre d'Apparence. À part de
 * l'onglet : la recherche d'un réglage (`settingsIndex.ts`) lit la même liste.
 */

// Color section definitions — titles and labels resolved via t() at render time
export const COLOR_SECTIONS = [
  // L'accent en tête : c'est la couleur qui teinte toute l'interface — badges,
  // liens, états actifs, anneau de focus — donc celle qu'on vient changer en
  // premier. Elle était en troisième position, sous deux sections de réglages
  // fins de la barre latérale.
  {
    titleKey: 'accent',
    keys: ['accent', 'accent-dark'],
  },
  {
    titleKey: 'sidebar',
    keys: ['sidebar-bg', 'sidebar-header-from', 'sidebar-header-to', 'sidebar-text', 'sidebar-text-active', 'sidebar-category-text', 'sidebar-divider'],
  },
  {
    titleKey: 'topbar',
    keys: ['topbar-bg', 'topbar-text', 'topbar-text-active', 'topbar-track', 'topbar-seg-active'],
  },
  {
    titleKey: 'articleList',
    keys: ['panel-bg', 'panel-border', 'panel-header-bg', 'list-hover', 'list-selected', 'list-active', 'list-source', 'list-title', 'list-title-read', 'list-summary', 'list-time'],
  },
  {
    titleKey: 'reading',
    // Le panneau « Résumé IA » vit dans la colonne de lecture : ses deux
    // couleurs y sont rangées plutôt que dans une section à elles seules.
    keys: ['reading-title', 'reading-text', 'reading-meta', 'reading-link', 'ai-bg', 'ai-border'],
  },
  {
    titleKey: 'misc',
    keys: ['star-color', 'readlater-color', 'danger', 'danger-light', 'code-bg', 'scrollbar', 'scrollbar-hover'],
  },
];

// Font section definitions — titles and labels resolved via t() at render time
export const FONT_SECTIONS = [
  {
    titleKey: 'sidebar',
    keys: [
      { key: 'sidebar-feed', min: 10, max: 16 },
      { key: 'sidebar-category', min: 9, max: 14 },
    ],
  },
  {
    titleKey: 'articleList',
    keys: [
      { key: 'list-title', min: 11, max: 18 },
      { key: 'list-summary', min: 10, max: 16 },
      { key: 'list-source', min: 8, max: 14 },
    ],
  },
  {
    titleKey: 'reading',
    keys: [
      { key: 'reading-title', min: 18, max: 36 },
      { key: 'reading-body', ...READING_BODY_BOUNDS.desktop },
    ],
  },
];
