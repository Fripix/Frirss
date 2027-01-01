import { useTranslation } from 'react-i18next';
import { loadLanguage } from '../../i18n';
import AccountSection from './AccountSection';
import InstapaperSection from './InstapaperSection';
import ResetThemeSection from './ResetThemeSection';
import SessionSection from './SessionSection';
import { PrefHeading } from './prefsUi';
import { writeLocal } from '../../lib/localStore';

/**
 * Préférences → Compte : la session (`SessionSection`), la langue de l'interface, puis le mot de passe et le
 * rattachement au SSO (comptes locaux seulement, voir `AccountSection`), et le
 * jeton Instapaper (tous les comptes, voir `InstapaperSection`). Tout en bas,
 * la remise à zéro du thème (`ResetThemeSection`), loin des gestes courants.
 */
export default function AccountTab() {
  const { t, i18n } = useTranslation();
  return (
    <div>
      <SessionSection />
      <div>
        <PrefHeading>{t('preferences.branding.language')}</PrefHeading>
        {/* Deux colonnes sur téléphone : « Українська » ou « Nederlands » ne
            tiennent pas dans un tiers de 320 px. */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
          {[
            { code: 'fr', flag: '🇫🇷', name: 'Français' },
            { code: 'en', flag: '🇬🇧', name: 'English' },
            { code: 'de', flag: '🇩🇪', name: 'Deutsch' },
            { code: 'es', flag: '🇪🇸', name: 'Español' },
            { code: 'it', flag: '🇮🇹', name: 'Italiano' },
            { code: 'pt', flag: '🇵🇹', name: 'Português' },
            { code: 'nl', flag: '🇳🇱', name: 'Nederlands' },
            { code: 'pl', flag: '🇵🇱', name: 'Polski' },
            { code: 'uk', flag: '🇺🇦', name: 'Українська' },
            { code: 'zh', flag: '🇨🇳', name: '简体中文' },
          ].map((lang) => (
            <button
              key={lang.code}
              lang={lang.code}
              onClick={async () => {
                await loadLanguage(lang.code);
                i18n.changeLanguage(lang.code);
                writeLocal('frirss_language', lang.code);
              }}
              aria-pressed={i18n.language === lang.code}
              aria-label={lang.name}
              title={lang.name}
              className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-[13px] min-h-[44px] min-w-0"
              style={{
                border: `1px solid ${i18n.language === lang.code ? 'var(--accent)' : 'var(--panel-border)'}`,
                background: i18n.language === lang.code ? 'var(--list-selected)' : 'transparent',
                color: 'var(--list-title)',
                fontWeight: i18n.language === lang.code ? 600 : 400,
              }}
            >
              <span aria-hidden="true" className="text-base leading-none flex-shrink-0">{lang.flag}</span>
              <span aria-hidden="true" className="truncate">{lang.name}</span>
            </button>
          ))}
        </div>
      </div>
      <AccountSection />
      <InstapaperSection />
      <ResetThemeSection />
    </div>
  );
}
