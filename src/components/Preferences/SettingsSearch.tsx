import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { getOidcConfig } from '../../api/backend';
import { useBackLayer } from '../../hooks/useAndroidBack';
import { useAiStore } from '../../stores/aiStore';
import { useAuthStore } from '../../stores/authStore';
import { findSettings, indexSettings, type Setting } from './settingsIndex';

const NO_RESULTS: ReturnType<typeof findSettings> = [];

/**
 * Entrée ouvre un réglage et le focus passe sur sa commande : tenue enfoncée,
 * la touche s'y répète et l'allumait et l'éteignait. Entrée et Espace répétées
 * sont donc ignorées jusqu'à ce qu'on relâche, ou à la frappe suivante.
 */
function ignoreHeldKey() {
  const onDown = (e: globalThis.KeyboardEvent) => {
    if (!e.repeat) { stop(); return; }
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const stop = () => {
    window.removeEventListener('keydown', onDown, true);
    window.removeEventListener('keyup', stop, true);
  };
  window.addEventListener('keydown', onDown, true);
  window.addEventListener('keyup', stop, true);
}

/**
 * « Chercher un réglage », en haut de la navigation des Préférences. Même champ
 * que la recherche d'articles ; mêmes touches que la palette de commandes : le
 * focus reste dans le champ, ↑ ↓ choisissent, Entrée ouvre, Échap efface (une
 * seconde fois, il ferme le panneau).
 */
export default function SettingsSearch({ query, onQuery, sections, onPick }: {
  query: string;
  onQuery: (query: string) => void;
  /** Les sections que ce compte voit. */
  sections: readonly string[];
  /** `sso` : le nom du fournisseur, que porte le titre de sa sous-partie. */
  onPick: (setting: Setting, sso: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const uid = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState(0);
  const searching = query.trim() !== '';

  const isAdmin = useAuthStore((s) => s.backendUser?.role === 'admin');
  const isLocal = useAuthStore((s) => !!s.backendUser && (s.backendUser.auth_provider ?? 'local') === 'local');
  const ownKeys = useAiStore((s) => s.config?.userKeysAllowed === true);
  // L'instance a-t-elle un SSO ? Demandé à la première recherche seulement.
  const [sso, setSso] = useState<string | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (!searching || !isLocal || asked.current) return;
    asked.current = true;
    getOidcConfig().then((c) => { if (c?.enabled) setSso(c.buttonLabel || 'SSO'); }).catch(() => {});
  }, [searching, isLocal]);

  const seen = sections.join(' ');
  const index = useMemo(
    () => (searching ? indexSettings(t, (key) => i18n.exists(key), { sections: seen.split(' '), isAdmin, isLocal, ownKeys, sso }) : []),
    [searching, t, i18n, seen, isAdmin, isLocal, ownKeys, sso],
  );
  const results = useMemo(() => (searching ? findSettings(index, query) : NO_RESULTS), [searching, index, query]);
  const active = Math.min(cursor, results.length - 1);
  const optionId = (i: number) => `${uid}-option-${i}`;

  // Descendre au clavier garde la ligne à l'écran.
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  function type(value: string) {
    setCursor(0);
    onQuery(value);
  }

  // Android : le retour efface d'abord la recherche, comme Échap.
  useBackLayer(searching, () => type(''));

  function onKeyDown(e: KeyboardEvent) {
    // Entrée et Échap valident ou annulent d'abord une saisie en cours (chinois).
    if (!searching || e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') setCursor(Math.min(active + 1, results.length - 1));
    else if (e.key === 'ArrowUp') setCursor(Math.max(active - 1, 0));
    else if (e.key === 'Enter') { if (results[active] && !e.repeat) { ignoreHeldKey(); onPick(results[active].setting, sso); } }
    else if (e.key === 'Escape') type('');
    else return;
    // Échap est traité : le panneau reste ouvert.
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <div role="search" aria-label={t('preferences.search.label')}>
      <div className="prefs-find">
        <div className="prefs-find__field">
          <svg className="prefs-find__icon" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={results.length > 0}
            aria-controls={results.length > 0 ? `${uid}-list` : undefined}
            aria-activedescendant={results.length > 0 ? optionId(active) : undefined}
            aria-label={t('preferences.search.label')}
            placeholder={t('preferences.search.label')}
            dir="auto"
            enterKeyHint="go"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => type(e.target.value)}
            onKeyDown={onKeyDown}
            className="w-full text-xs pl-8 pr-8 py-1.5 rounded-lg border transition-colors"
            style={{ color: 'var(--list-title)', background: 'var(--panel-bg)' }}
          />
          {query && (
            <button
              type="button"
              onClick={() => { type(''); inputRef.current?.focus(); }}
              className="prefs-find__clear hover-tint transition-colors"
              title={t('preferences.search.clear')}
              aria-label={t('preferences.search.clear')}
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
      </div>
      {/* Région montée en permanence, vide au repos (liveRegions.test). */}
      <p role="status" className={searching && !results.length ? 'prefs-find__empty' : 'sr-only'}>
        {!searching ? '' : results.length ? t('preferences.search.count', { count: results.length }) : t('preferences.search.empty')}
      </p>
      {results.length > 0 && (
        <div ref={listRef} id={`${uid}-list`} role="listbox" aria-label={t('preferences.search.results')} className="flex flex-col gap-0.5">
          {results.map((r, i) => (
            <button
              key={r.id}
              type="button"
              // Hors de la tabulation : le focus reste dans le champ (`aria-activedescendant`).
              tabIndex={-1}
              id={optionId(i)}
              role="option"
              aria-selected={i === active}
              data-active={i === active}
              className="prefs-find__item"
              // `mousemove`, pas `mouseenter` : la liste change sous un pointeur immobile.
              onMouseMove={() => { if (i !== active) setCursor(i); }}
              onClick={() => onPick(r.setting, sso)}
            >
              {r.label}
              {r.path && <span className="prefs-find__path">{r.path}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
