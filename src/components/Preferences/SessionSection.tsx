import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';
import { logoutOtherDevices } from '../../api/backend';
import ConfirmDialog from '../ConfirmDialog';
import { PrefCard, PrefHeading } from './prefsUi';

/**
 * Qui est connecté, et de quoi se déconnecter : ici, ou sur ses autres
 * appareils. Un appareil perdu se ferme ainsi sans changer de mot de passe ;
 * un compte SSO, qui n'en a pas ici, n'avait aucun moyen de le faire.
 */
export default function SessionSection() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.backendUser);
  const logout = useAuthStore((s) => s.logout);
  const pushToast = useUiStore((s) => s.pushToast);
  const [asking, setAsking] = useState(false);

  async function closeOthers() {
    try {
      const closed = await logoutOtherDevices();
      pushToast(closed ? t('preferences.account.logoutOthersDone', { count: closed }) : t('preferences.account.logoutOthersNone'));
    } catch {
      pushToast(t('preferences.account.logoutOthersFailed'), { tone: 'error' });
    } finally {
      setAsking(false);
    }
  }

  const button = 'px-3 py-1.5 text-[13px] font-medium rounded-lg min-h-[44px] transition-colors hover-tint';
  const border = { border: '1px solid var(--panel-border)', color: 'var(--list-title)' };
  return (
    <div>
      <PrefHeading>{t('preferences.account.sessionTitle')}</PrefHeading>
      <PrefCard>
        <div className="prefs-row">
          <p data-pref-info="" className="prefs-label break-words">
            <bdi>{user?.username}</bdi>
            <span className="font-normal" style={{ color: 'var(--list-summary)' }}>
              {' · '}{t(user?.role === 'admin' ? 'preferences.account.roleAdmin' : 'preferences.account.roleUser')}
            </span>
          </p>
          {/* Champ absent = connexion locale (voir `AccountSection`). */}
          <p className="prefs-hint">{t(user?.auth_provider === 'oidc' ? 'preferences.account.viaSso' : 'preferences.account.viaPassword')}</p>
          <div className="flex flex-wrap gap-2 mt-3">
            <button type="button" onClick={() => logout()} className={button} style={border}>{t('sidebar.disconnect')}</button>
            <button type="button" onClick={() => setAsking(true)} className={button} style={border}>{t('preferences.account.logoutOthers')}</button>
          </div>
        </div>
      </PrefCard>
      <ConfirmDialog
        open={asking}
        title={t('preferences.account.logoutOthersTitle')}
        message={t('preferences.account.logoutOthersMessage')}
        confirmLabel={t('preferences.account.logoutOthers')}
        danger
        onConfirm={closeOthers}
        onCancel={() => setAsking(false)}
      />
    </div>
  );
}
