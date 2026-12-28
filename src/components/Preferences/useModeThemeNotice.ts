import { useTranslation } from 'react-i18next';
import { systemPrefersDark, useThemeStore } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';

/**
 * Charger ou enregistrer un thème avec « suivre le système » en fait celui du
 * mode en cours (`chooseForMode`, themeStore). Un message le dit quand ce
 * choix change : le sélecteur de l'en-tête sert depuis toutes les sections, où
 * les deux listes d'Apparence ne se voient pas.
 */
export function useModeThemeNotice(): (act: () => void) => void {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  return (act) => {
    const before = useThemeStore.getState();
    act();
    const { followSystem, lightThemeName, darkThemeName } = useThemeStore.getState();
    if (!followSystem) return;
    const dark = darkThemeName !== before.darkThemeName;
    const light = lightThemeName !== before.lightThemeName;
    // Les deux changent quand ils visaient le même thème livré, devenu une
    // variante : le message parle alors du mode qu'on a sous les yeux.
    if (dark && (!light || systemPrefersDark())) pushToast(t('preferences.themes.nowDark', { name: darkThemeName }));
    else if (light) pushToast(t('preferences.themes.nowLight', { name: lightThemeName }));
  };
}
