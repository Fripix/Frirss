import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores/authStore';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { OFFLINE_DAYS, normalizeOfflineDays } from '../../lib/offlineChoice';
import { orderSidebarCategories } from '../../lib/sidebarOrder';
import ToggleSwitch from '../ToggleSwitch';
import { PrefCard, PrefRow, Segmented } from './prefsUi';

const NO_FEED_ORDER = {};
const NOTHING: string[] = [];

/**
 * Ce que la préparation garde : la durée et les catégories. La liste est
 * repliée, une ligne par catégorie de la barre latérale, dans le même ordre.
 */
export default function OfflineChoices() {
  const { t } = useTranslation();
  const days = useUiStore((s) => s.offlineDays);
  const setDays = useUiStore((s) => s.setOfflineDays);
  const serverId = useAuthStore((s) => s.activeServerId);
  const excluded = useUiStore((s) => s.offlineExcluded[String(serverId ?? '')] ?? NOTHING);
  const setCategory = useUiStore((s) => s.setOfflineCategory);
  const categoryOrder = useUiStore((s) => s.categoryOrder);
  const subscriptions = useFeedStore((s) => s.subscriptions);
  const uncategorized = t('sidebar.uncategorized');
  const categories = useMemo(
    () => orderSidebarCategories(subscriptions, categoryOrder, NO_FEED_ORDER, uncategorized),
    [subscriptions, categoryOrder, uncategorized],
  );
  const [open, setOpen] = useState(false);
  const id = useId();
  const kept = categories.filter((c) => !excluded.includes(c.id)).length;

  return (
    <PrefCard>
      <PrefRow
        stacked
        label={t('preferences.offline.keepDays')}
        hint={t('preferences.offline.keepDaysHint')}
        control={
          <Segmented
            label={t('preferences.offline.keepDays')}
            value={String(days)}
            options={OFFLINE_DAYS.map((d) => ({ value: String(d), label: String(d) }))}
            onChange={(d) => setDays(normalizeOfflineDays(Number(d)))}
          />
        }
      />
      {categories.length > 0 && (
        <div className="prefs-row">
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-describedby={`${id}-hint`}
            className="w-full flex items-center justify-between gap-4 text-left [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:-my-2"
          >
            <span className="prefs-label min-w-0">{t('preferences.offline.categories')}</span>
            <span className="flex items-center gap-1.5 flex-shrink-0 text-[13px]" style={{ color: 'var(--list-summary)' }}>
              {kept === categories.length
                ? t('preferences.offline.categoriesAll')
                : t('preferences.offline.categoriesSome', { kept, total: categories.length })}
              <svg className={`w-3 h-3 transition-transform ${open ? 'rotate-90' : 'rtl:rotate-180'}`} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
              </svg>
            </span>
          </button>
          <span id={`${id}-hint`} className="prefs-hint block">{t('preferences.offline.categoriesHint')}</span>
          {open && (
            <ul className="prefs-card mt-2.5">
              {categories.map((c) => (
                <li key={c.id} className="prefs-row">
                  <span dir="auto" className="prefs-label min-w-0 break-words">{c.label}</span>
                  <span className="prefs-row-control">
                    <ToggleSwitch checked={!excluded.includes(c.id)} onChange={(on) => setCategory(serverId, c.id, on)} ariaLabel={c.label} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </PrefCard>
  );
}
