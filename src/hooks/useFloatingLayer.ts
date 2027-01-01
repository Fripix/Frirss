import { useEffect, useRef } from 'react';
import type { OverlayClose } from '../lib/historyLayers';
import { useThemeStore } from '../stores/themeStore';
import { useUiStore } from '../stores/uiStore';
import { useBackLayer } from './useAndroidBack';
import { useReturnFocus } from './useReturnFocus';

/**
 * Ce que tout menu flottant partage, feuille du bas comprise : il rend le
 * focus, le retour d'Android le ferme, et il s'efface quand la palette (⌘K) ou
 * les Préférences s'ouvrent. Resté dessous, il prenait le premier Échap ;
 * resté par-dessus les Préférences, ses actions répondaient encore.
 *
 * Seule l'OUVERTURE compte : un menu ouvert depuis les Préférences, ou par une
 * commande de la palette, reste. `onClose` peut rendre `false` pour refuser
 * (une question est posée à la place du menu).
 *
 * `useReturnFocus` sert aussi à la palette : son déclencheur, une entrée du
 * menu, disparaît avec lui, et elle se replie sur celui du menu.
 */
export function useFloatingLayer(open: boolean, onClose: OverlayClose): void {
  useReturnFocus(open);
  useBackLayer(open, onClose);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const offPalette = useUiStore.subscribe((now, before) => {
      if (now.commandPaletteOpen && !before.commandPaletteOpen) closeRef.current();
    });
    const offPrefs = useThemeStore.subscribe((now, before) => {
      if (now.preferencesOpen && !before.preferencesOpen) closeRef.current();
    });
    return () => { offPalette(); offPrefs(); };
  }, [open]);
}
