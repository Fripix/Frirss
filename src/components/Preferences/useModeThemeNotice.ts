import { useTranslation } from 'react-i18next';
import { sameLook, systemPrefersDark, useThemeStore, type ThemeState } from '../../stores/themeStore';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';

/** Le thème à l'écran avait-il des retouches qu'aucun thème enregistré ne garde, et `after` les a-t-il effacées ? */
function lostChanges(before: ThemeState, after: ThemeState): boolean {
  return !sameLook(before.theme, after.theme)
    && !before.savedThemes.some((kept) => sameLook(kept, before.theme));
}

/**
 * Ce que charger, enregistrer ou importer un thème change sans le montrer.
 *
 * - Des couleurs ou des tailles retouchées, pas enregistrées, disparaissent :
 *   un message le dit et propose « Annuler ».
 * - Avec « suivre le système », le thème devient celui du mode en cours
 *   (`chooseForMode`, themeStore) : un message le dit quand ce choix change. Le
 *   sélecteur de l'en-tête sert depuis toutes les sections, où les deux listes
 *   d'Apparence ne se voient pas.
 *
 * `done` : le message de réussite, s'il en faut un ; il porte alors « Annuler ».
 */
export function useModeThemeNotice(): (act: () => void, done?: () => string | null) => void {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  return (act, done) => {
    const before = useThemeStore.getState();
    const { appLogo } = useUiStore.getState();
    const { backendToken } = useAuthStore.getState();
    const undo = () => {
      // Le message survit à une déconnexion ; ce thème n'est pas celui du compte suivant.
      if (useAuthStore.getState().backendToken !== backendToken) return;
      before.restoreTheme(before);
      // Un thème importé apporte parfois son logo.
      if (useUiStore.getState().appLogo !== appLogo) useUiStore.getState().setAppLogo(appLogo);
    };
    act();
    const after = useThemeStore.getState();
    const lost = lostChanges(before, after);
    const message = done?.() ?? (lost ? t('preferences.themes.changesReplaced') : null);
    if (message) {
      pushToast(message, lost ? { action: { label: t('toast.undo'), run: undo } } : undefined);
    }
    const { followSystem, lightThemeName, darkThemeName } = after;
    if (!followSystem) return;
    const dark = darkThemeName !== before.darkThemeName;
    const light = lightThemeName !== before.lightThemeName;
    // Les deux changent quand ils visaient le même thème livré, devenu une
    // variante : le message parle alors du mode qu'on a sous les yeux.
    if (dark && (!light || systemPrefersDark())) pushToast(t('preferences.themes.nowDark', { name: darkThemeName }));
    else if (light) pushToast(t('preferences.themes.nowLight', { name: lightThemeName }));
  };
}
