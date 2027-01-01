import { useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../ConfirmDialog';
import { useOnServerChange } from '../../hooks/useOnServerChange';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { addMutedWord, MAX_MUTED_WORDS, mutedWordsOf, removeMutedWord } from '../../lib/mutedWords';
import type { Article } from '../../types';
import { PrefRow, Segmented } from './prefsUi';

const TITLES_SHOWN = 5;

/** Les mots dont les nouveaux articles arrivent déjà lus, et de quoi appliquer la règle à ceux d'avant. */
export default function MutedWords() {
  const { t } = useTranslation();
  const stored = useUiStore((s) => s.mutedWords);
  const setMutedWords = useUiStore((s) => s.setMutedWords);
  const where = useUiStore((s) => s.mutedWhere);
  const setMutedWhere = useUiStore((s) => s.setMutedWhere);
  const pushToast = useUiStore((s) => s.pushToast);
  const words = mutedWordsOf(stored);
  const [draft, setDraft] = useState('');
  const [searching, setSearching] = useState(false);
  const [found, setFound] = useState<Article[] | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const block = useRef<HTMLDivElement>(null);
  const id = useId();
  useOnServerChange(() => setFound(null));

  const canAdd = !!draft.trim() && words.length < MAX_MUTED_WORDS;
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!canAdd) return;
    const next = addMutedWord(words, draft);
    setDraft('');
    if (next === words) return;
    setMutedWords(next);
    // Le premier mot ne vaut qu'à partir de maintenant : le repère se prend tout de suite.
    void useFeedStore.getState().syncCounts();
  };

  const search = async () => {
    if (searching) return;
    setSearching(true);
    try {
      const articles = await useFeedStore.getState().findMuted();
      if (articles?.length) setFound(articles);
      else if (articles) pushToast(t('preferences.muted.none'));
    } catch {
      pushToast(t('preferences.muted.failed'), { tone: 'error' });
    } finally {
      setSearching(false);
    }
  };

  return (
    <>
      <PrefRow
        stacked
        label={t('preferences.muted.word')}
        labelFor={id}
        hint={t('preferences.muted.wordHint')}
        hintId={`${id}-hint`}
        control={
          <div ref={block} tabIndex={-1} className="outline-none">
            <form onSubmit={add} className="flex gap-2">
              <input
                ref={field}
                id={id}
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                maxLength={100}
                autoComplete="off"
                autoCapitalize="none"
                enterKeyHint="done"
                aria-describedby={`${id}-hint`}
                className="flex-1 min-w-0 px-2.5 py-1.5 text-sm rounded-lg"
                style={{ border: '1px solid var(--panel-border)', background: 'var(--panel-header-bg)', color: 'var(--list-title)' }}
              />
              <button
                type="submit"
                // `aria-disabled` et non `disabled` : le focus tomberait sur <body>.
                aria-disabled={!canAdd}
                className="flex-shrink-0 px-4 py-2 text-[13px] font-medium rounded-lg aria-disabled:opacity-50 prefs-tap-btn"
                style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
              >
                {t('preferences.muted.add')}
              </button>
            </form>
            {words.length > 0 && (
              <ul className="flex flex-wrap gap-2 mt-3">
                {words.map((word) => (
                  <li
                    key={word}
                    className="flex items-center max-w-full rounded-lg text-[13px]"
                    style={{ border: '1px solid var(--panel-border)', background: 'var(--panel-header-bg)', color: 'var(--list-title)' }}
                  >
                    <span dir="auto" className="min-w-0 truncate pl-3" title={word}>{word}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        setMutedWords(removeMutedWord(words, word));
                        // Le bouton part avec le mot. Au doigt, le champ ouvrirait le clavier de l'écran.
                        (e.detail ? block : field).current?.focus({ preventScroll: true });
                      }}
                      aria-label={t('app.labelValue', { label: t('preferences.muted.remove'), value: word })}
                      className="flex-shrink-0 flex items-center justify-center w-9 h-9 prefs-tap-btn"
                      style={{ color: 'var(--list-summary)' }}
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        }
      />
      <PrefRow
        stacked
        label={t('preferences.muted.where')}
        control={
          <Segmented
            label={t('preferences.muted.where')}
            value={where}
            onChange={setMutedWhere}
            options={[
              { value: 'title', label: t('preferences.muted.whereTitle') },
              { value: 'all', label: t('preferences.muted.whereAll') },
            ]}
          />
        }
      />
      {words.length > 0 && (
        <PrefRow
          label={t('preferences.muted.received')}
          hint={t('preferences.muted.receivedHint')}
          control={
            <button
              type="button"
              onClick={() => void search()}
              aria-disabled={searching}
              className="px-3 py-2 text-[13px] font-medium rounded-lg aria-disabled:opacity-50 prefs-tap-btn"
              style={{ border: '1px solid var(--panel-border)', color: 'var(--list-title)' }}
            >
              {t(searching ? 'preferences.muted.searching' : 'preferences.muted.search')}
            </button>
          }
        />
      )}
      {found && (
        <ConfirmDialog
          open
          title={t('preferences.muted.markTitle', { count: found.length })}
          confirmLabel={t('preferences.muted.mark')}
          onConfirm={async () => {
            try {
              await useFeedStore.getState().markMuted(found);
            } catch {
              pushToast(t('preferences.muted.failed'), { tone: 'error' });
            }
            setFound(null);
          }}
          onCancel={() => setFound(null)}
        >
          <ul className="mt-2 space-y-1 text-[13px]" style={{ color: 'var(--list-summary)' }}>
            {found.slice(0, TITLES_SHOWN).map((a) => <li key={a.id} dir="auto" className="truncate" title={a.title}>{a.title}</li>)}
            {found.length > TITLES_SHOWN && <li>{t('preferences.muted.more', { count: found.length - TITLES_SHOWN })}</li>}
          </ul>
        </ConfirmDialog>
      )}
    </>
  );
}
