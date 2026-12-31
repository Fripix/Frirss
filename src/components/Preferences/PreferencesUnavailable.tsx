import { useEffect } from 'react';
import { isOffline } from '../../lib/network';
import i18n from '../../i18n';
import { useThemeStore } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';

// Un clic de plus remplace le message au lieu d'en empiler un second.
let shown = -1;

/**
 * Les Préférences n'ont pas pu être chargées et la page ne s'est pas
 * rechargée d'elle-même : un message le dit, et l'app reste utilisable. Avant,
 * l'écran d'erreur remplaçait tout.
 */
export default function PreferencesUnavailable() {
  useEffect(() => {
    useThemeStore.getState().closePreferences();
    const { dismissToast, pushToast } = useUiStore.getState();
    dismissToast(shown);
    if (isOffline()) {
      shown = pushToast(i18n.t('preferences.offline.needsNetwork'), { tone: 'error' });
      return;
    }
    shown = pushToast(i18n.t('app.errorBody'), {
      tone: 'error',
      action: { label: i18n.t('app.errorReload'), run: () => window.location.reload() },
    });
  }, []);
  return null;
}
