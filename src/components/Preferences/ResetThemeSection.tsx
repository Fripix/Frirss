import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useThemeStore } from '../../stores/themeStore';
import ConfirmDialog from '../ConfirmDialog';
import { PrefHeading, PrefIntro } from './prefsUi';

/**
 * Préférences → Compte, tout en bas : rétablir le thème en cours, couleurs et
 * tailles, tel qu'il a été chargé ou enregistré (`resetToDefault`), rien
 * d'autre. Le bouton vivait dans l'en-tête, en rouge, à côté de la croix de
 * fermeture ; il s'appelle « Réinitialiser », et c'est le titre qui dit quoi.
 *
 * Il passe par la boîte de confirmation : il devenait « Confirmer ? » à la même
 * place pendant 3 s, et un double-clic validait (le piège de l'issue #17).
 */
export default function ResetThemeSection() {
  const { t } = useTranslation();
  const name = useThemeStore((s) => s.theme.name);
  const resetToDefault = useThemeStore((s) => s.resetToDefault);
  const [confirm, setConfirm] = useState(false);
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <PrefHeading id={id}>{t('preferences.resetThemeHeading')}</PrefHeading>
      <PrefIntro>{t('preferences.resetThemeTooltip')}</PrefIntro>
      <button
        type="button"
        onClick={() => setConfirm(true)}
        aria-describedby={id}
        className="px-4 py-2 text-[13px] font-medium rounded-lg transition-colors prefs-tap-btn"
        style={{ color: 'var(--danger)', background: 'var(--danger-light)' }}
      >
        {t('preferences.resetTheme')}
      </button>
      <ConfirmDialog
        open={confirm}
        title={t('preferences.resetThemeTitle')}
        message={t('preferences.resetThemeMessage', { name })}
        confirmLabel={t('preferences.resetThemeConfirm')}
        danger
        onConfirm={() => { resetToDefault(); setConfirm(false); }}
        onCancel={() => setConfirm(false)}
      />
    </section>
  );
}
