import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../ConfirmDialog';
import { useOnServerChange } from '../../hooks/useOnServerChange';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { monthOf, silentFeeds } from '../../lib/silentFeeds';
import type { Subscription } from '../../types';
import { PrefHeading, PrefIntro } from './prefsUi';

/** Les flux qui n'ont plus rien reçu depuis trois mois, avec de quoi s'en désabonner. Aucun : rien ne s'affiche. */
export default function SilentFeeds() {
  const { t, i18n } = useTranslation();
  const subscriptions = useFeedStore((s) => s.subscriptions);
  const newestItems = useFeedStore((s) => s.newestItems);
  const pushToast = useUiStore((s) => s.pushToast);
  const silent = useMemo(() => silentFeeds(subscriptions, newestItems), [subscriptions, newestItems]);
  const [asked, setAsked] = useState<Subscription | null>(null);
  // Le même numéro est un autre flux sur l'autre serveur.
  useOnServerChange(() => setAsked(null));
  if (!silent.length && !asked) return null;

  return (
    <div className="space-y-3 mb-8">
      <div>
        <PrefHeading>{t('preferences.silentFeeds.title')}</PrefHeading>
        <PrefIntro>{t('preferences.silentFeeds.hint')}</PrefIntro>
      </div>
      <ul className="rounded-lg overflow-hidden" style={{ border: '1px solid var(--panel-border)' }}>
        {silent.map(({ feed, since }, i) => (
          <li key={feed.id} className="flex items-center gap-3 px-3 py-2" style={i ? { borderTop: '1px solid var(--panel-border)' } : undefined}>
            <div className="flex-1 min-w-0">
              <div dir="auto" className="text-[13px] font-medium truncate" style={{ color: 'var(--list-title)' }} title={feed.title}>{feed.title}</div>
              <div className="text-xs" style={{ color: 'var(--list-summary)' }}>{t('sidebar.silentSince', { date: monthOf(since, i18n.language) })}</div>
            </div>
            <button
              type="button"
              onClick={() => setAsked(feed)}
              aria-label={t('app.labelValue', { label: t('sidebar.unsubscribe'), value: feed.title })}
              className="flex-shrink-0 text-xs font-medium py-2 px-1 underline underline-offset-2"
              style={{ color: 'var(--danger)' }}
            >
              {t('sidebar.unsubscribe')}
            </button>
          </li>
        ))}
      </ul>
      {asked && (
        <ConfirmDialog
          open
          title={t('sidebar.unsubscribeTitle', { name: asked.title })}
          warning={t('sidebar.unsubscribeWarning')}
          confirmLabel={t('sidebar.unsubscribe')}
          danger
          onConfirm={async () => {
            const ok = await useFeedStore.getState().removeFeed(asked.id);
            if (!ok) pushToast(t('sidebar.unsubscribeFailed'), { tone: 'error' });
            setAsked(null);
          }}
          onCancel={() => setAsked(null)}
        />
      )}
    </div>
  );
}
