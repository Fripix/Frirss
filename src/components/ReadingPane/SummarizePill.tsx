import type { MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';

export function SummarizeIcon({ className, strokeWidth = 1.5 }: { className: string; strokeWidth?: number }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={strokeWidth} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456z" />
    </svg>
  );
}

/**
 * « Résumer », après les étiquettes de l'article, tant qu'il n'a pas de résumé.
 * Il laisse la place au panneau « Résumé IA » dès que la demande part.
 *
 * Au doigt : 32 px visibles, 44 px touchables (pseudo-élément), comme l'action du
 * panneau vide. `min-h-0` : la règle globale des boutons au doigt le porterait à 40.
 * D'après le pointeur et non la disposition : un iPad en disposition ordinateur se
 * touche aussi du doigt.
 */
export default function SummarizePill({ onClick, disabled }: { onClick: (e: MouseEvent<HTMLButtonElement>) => void; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="summarize-pill inline-flex items-center gap-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-opacity duration-150 hover:opacity-80 disabled:cursor-default disabled:opacity-50 h-7 min-h-0 px-3 [@media(pointer:coarse)]:h-8 [@media(pointer:coarse)]:px-3.5 relative before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-['']"
      style={{ background: 'var(--ai-bg)', color: 'var(--reading-title)', border: '1px solid var(--accent)' }}
    >
      <span className="contents" style={{ color: 'var(--accent)' }}><SummarizeIcon className="w-3.5 h-3.5 flex-shrink-0" strokeWidth={1.8} /></span>
      {t('ai.summarizeAction')}
    </button>
  );
}
