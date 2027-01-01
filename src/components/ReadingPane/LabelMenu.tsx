import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Article } from '../../types';
import { useFeedStore } from '../../stores/feedStore';
import { userLabelsOf } from '../../lib/userLabels';
import LabelPicker from '../LabelPicker';

interface LabelMenuProps {
  article: Article;
  variant?: string;
}

/** Le bouton « Étiquettes » du volet de lecture, et la liste qu'il ouvre. */
export function LabelMenu({ article, variant }: LabelMenuProps) {
  const { t } = useTranslation();
  const categoryIds = useFeedStore((s) => s.categoryIds);
  const folderIds = useFeedStore((s) => s.folderIds);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState({ x: 0, y: 0 });
  const btn = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const toggle = () => {
    const r = btn.current?.getBoundingClientRect();
    if (r) setAt({ x: r.left, y: r.bottom + 4 });
    setOpen(!open);
  };
  const articleLabels = userLabelsOf(article, categoryIds, folderIds);

  const hasLabels = articleLabels.length > 0;
  const triggerButton = variant === 'bar' ? (
    /* Bottom-bar variant: icon-only, fills its slot (matches BarBtn) */
    <button
      ref={btn}
      onClick={toggle}
      title={t('readingPane.labels')}
      aria-label={t('readingPane.labels')}
      aria-haspopup="dialog"
      aria-expanded={open}
      className="flex-1 flex items-center justify-center py-2 transition-colors active-tint"
      style={{ color: hasLabels ? 'var(--accent)' : 'var(--reading-meta)' }}
    >
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M6 6h.008v.008H6V6z" />
      </svg>
    </button>
  ) : (
    <button
      ref={btn}
      onClick={toggle}
      className="action-btn flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold transition-all duration-200"
      style={{
        color: hasLabels ? 'var(--accent)' : 'var(--reading-meta)',
        background: hasLabels ? 'var(--accent-glow)' : 'transparent',
        border: hasLabels ? '1.5px solid color-mix(in srgb, var(--accent) 30%, transparent)' : '1.5px solid transparent',
      }}
      title={t('readingPane.labels')}
      aria-expanded={open}
    >
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M6 6h.008v.008H6V6z" />
      </svg>
      <span className="toolbar-label toolbar-label-secondary">{t('readingPane.labels')}{hasLabels ? ` (${articleLabels.length})` : ''}</span>
    </button>
  );

  return (
    <>
      {triggerButton}
      <LabelPicker article={article} open={open} onClose={close} at={at} triggerRef={btn} />
    </>
  );
}
