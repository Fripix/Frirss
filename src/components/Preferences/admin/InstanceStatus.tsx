import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getInstanceStatus, type InstanceStatus as Status } from '../../../api/backend';
import { useAuthStore } from '../../../stores/authStore';
import { formatBytes, formatDuration } from '../../../lib/formatUnits';
import { resolveVersionLabel } from '../../../lib/version';
import { PrefCard, PrefHeading } from '../prefsUi';

const ICONS = {
  ok: 'M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  check: 'M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z',
};

/**
 * Préférences → Administration : l'instance va-t-elle bien ? Relu à chaque
 * retour sur la section. Un site qui refuse ses articles complets est nommé,
 * mais n'est pas une panne de l'instance.
 */
export default function InstanceStatus({ active }: { active: boolean }) {
  const { t, i18n } = useTranslation();
  const serverId = useAuthStore((s) => s.activeServerId);
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setFailed] = useState(false);
  const last = useRef(0);

  const read = useCallback(() => {
    const mine = ++last.current;
    getInstanceStatus(serverId).then(
      (s) => { if (mine === last.current) { setStatus(s); setFailed(false); } },
      () => { if (mine === last.current) { setStatus(null); setFailed(true); } },
    );
  }, [serverId]);
  useEffect(() => { if (active) read(); }, [active, read]);
  // Le bouton disparaît sous le focus : la ligne d'état le reprend.
  const line = useRef<HTMLDivElement>(null);
  const retry = () => { setFailed(false); line.current?.focus(); read(); };

  const server = status?.freshrss;
  const good = !!status && status.database.ok && (!server || server.ok);
  const failures = status?.extractFailures;
  const freshrss = !server ? t('admin.statusNoServer')
    : server.ok ? t('admin.statusAnswers', { ms: server.ms })
    : server.httpStatus === 200 ? t('admin.statusNotApi')
    : server.httpStatus ? t('admin.statusHttpError', { status: server.httpStatus })
    : t('admin.statusSilent');
  const rows: { label: string; value?: string; bad?: boolean }[] = [
    { label: t('admin.statusVersion'), value: status ? resolveVersionLabel(__APP_DEV_VERSION__, status.version) : undefined },
    { label: t('admin.statusUptime'), value: status ? formatDuration(status.uptime, i18n.language) : undefined },
    { label: 'FreshRSS', value: status ? freshrss : undefined, bad: !!server && !server.ok },
    {
      label: t('admin.statusDatabase'),
      value: status ? (status.database.ok ? formatBytes(status.database.bytes, i18n.language) : t('admin.statusUnreadable')) : undefined,
      bad: !!status && !status.database.ok,
    },
    { label: t('admin.statusExtract'), value: failures ? `${failures.count}${failures.sites.length ? ` (${failures.sites.join(', ')})` : ''}` : undefined },
  ];

  return (
    <div>
      <PrefHeading>{t('admin.statusTitle')}</PrefHeading>
      <PrefCard>
        <div ref={line} tabIndex={-1} data-pref-info="" className="prefs-row flex flex-wrap items-center gap-2 outline-none" role="status">
          {status && (
            <>
              <svg className="w-5 h-5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true" style={{ color: good ? 'var(--accent)' : 'var(--danger)' }}>
                <path strokeLinecap="round" strokeLinejoin="round" d={good ? ICONS.ok : ICONS.check} />
              </svg>
              <span className="prefs-label">{t(good ? 'admin.statusOk' : 'admin.statusCheck')}</span>
            </>
          )}
          {!status && !failed && <span className="prefs-label" aria-hidden="true">…</span>}
          {failed && (
            <>
              <span className="prefs-label flex-1 min-w-[10rem]" style={{ color: 'var(--danger)' }}>{t('admin.statusFailed')}</span>
              <button type="button" onClick={retry} className="prefs-link">{t('readingPane.retry')}</button>
            </>
          )}
        </div>
        <dl data-pref-info="">
          {rows.map(({ label, value, bad }) => (
            <div key={label} className="prefs-row flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5" style={{ borderTop: '1px solid var(--panel-border)' }}>
              <dt className="prefs-label">{label}</dt>
              <dd className="text-[13px] min-w-0 break-words tabular-nums" style={{ color: bad ? 'var(--danger)' : 'var(--list-summary)' }}>{value ?? '…'}</dd>
            </div>
          ))}
        </dl>
      </PrefCard>
    </div>
  );
}
