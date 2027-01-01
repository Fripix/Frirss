import { createContext, useContext } from 'react';

/** Le menu de la barre latérale est-il une feuille du bas (téléphone) ? Lu par ses lignes, qui s'y agrandissent. */
export const MenuSheetContext = createContext(false);
export const useInMenuSheet = () => useContext(MenuSheetContext);
