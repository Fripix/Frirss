import { useTranslation } from 'react-i18next';
import { dateLocale } from '../../utils/dates';
import { OLDER_DAYS, type MarkAllDays } from '../../lib/markAllRead';

const LABELS = { 0: 'dialog.markAllEvery', 1: 'dialog.olderThan1', 3: 'dialog.olderThan3', 7: 'dialog.olderThan7' } as const;

/**
 * Le choix « tous, ou de plus de… » dans la question de « Tout lu », avec le
 * nombre d'articles de chacun dès que FreshRSS l'a dit.
 */
export default function MarkAllScope({ days, onChange, total, older, waiting }: {
  days: MarkAllDays;
  onChange: (days: MarkAllDays) => void;
  /** `null` : pas encore connu. */
  total: number | null;
  older: Record<number, number> | null;
  /** Les nombres arrivent ; sinon FreshRSS ne les a pas donnés, et rien ne s'affiche. */
  waiting: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div role="radiogroup" aria-label={t('dialog.markAllScope')} className="confirm-dialog__choices">
      {([0, ...OLDER_DAYS] as const).map((d) => {
        const count = d ? older?.[d] : total;
        return (
          <label key={d} className="confirm-dialog__choice">
            <input type="radio" name="mark-all-scope" checked={days === d} onChange={() => onChange(d)} />
            <span className="flex-1 min-w-0">{t(LABELS[d])}</span>
            <span className="confirm-dialog__count">{count != null ? count.toLocaleString(dateLocale()) : waiting ? '…' : ''}</span>
          </label>
        );
      })}
    </div>
  );
}
