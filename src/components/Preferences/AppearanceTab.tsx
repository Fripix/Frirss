import { useState, useRef, useEffect, useId, type ChangeEvent, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useThemeStore, replacesAnother, sameLook, SHIPPED_THEMES } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { useModeThemeNotice } from './useModeThemeNotice';
import { TabResetButton } from './TabResetButton';
import { PrefFold, PrefGroupTitle, PrefHeading, RangeInput } from './prefsUi';
import ConfirmDialog from '../ConfirmDialog';
import { COLOR_SECTIONS, FONT_SECTIONS } from './appearanceKeys';
import ThemePreview from './ThemePreview';
import ToggleSwitch from '../ToggleSwitch';
import { hasRealHighlight, PREVIEW_ZONES } from './colorHighlight';
import { READING_BODY_BOUNDS, MOBILE_READING_DEFAULT } from '../../lib/readingFontSize';
import { GRID_CARD_WIDTH_MAX, GRID_CARD_WIDTH_MIN, GRID_CARD_WIDTH_STEP, GRID_IMAGE_RATIOS } from '../../lib/gridCards';
import { LIST_THUMB_WIDTH_MAX, LIST_THUMB_WIDTH_MIN, LIST_THUMB_WIDTH_STEP } from '../../lib/listThumbnail';

export default function AppearanceTab({ onHighlight, active = true, fullScreen = false }: { onHighlight: (key: string | null) => void; active?: boolean; fullScreen?: boolean }) {
  const { t } = useTranslation();
  // Identité, Thème, Couleurs, Tailles se suivent sur une même page ; la
  // navigation de gauche les liste et y fait défiler. Ils étaient des onglets
  // dans l'onglet. Identité ouvre la page (décision du propriétaire,
  // 2026-11-25) : le nom et le logo de l'instance avant son habillage.
  // Survol (transitoire) et sélection (persistante au clic/tap) — un seul
  // aperçu au sommet des sous-sections Couleurs et Tailles sert les deux.
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);
  // Une seule couleur « montrée » à la fois, quelle que soit la façon dont on
  // l'a désignée.
  const shown = focusedKey ?? pinnedKey;

  // L'encadrement de l'élément réel suit `shown`, pas les événements souris.
  // Branché sur le survol seul, il disparaissait dès que le pointeur quittait
  // la ligne épinglée — la légende affirmait alors un encadrement qui n'existait
  // plus — et au doigt, où le survol n'a pas lieu, il était inatteignable.
  // `active` : la section reste montée une fois visitée, pour que revenir
  // dessus soit instantané. L'encadrement ne peut donc plus dépendre du
  // démontage — sans ce garde, quitter Apparence avec une couleur épinglée
  // laissait le voile et le cadre pointillé à l'écran depuis une autre
  // section. Revenir sur la section rétablit l'encadrement épinglé.
  useEffect(() => {
    onHighlight(active ? shown : null);
  }, [shown, active, onHighlight]);
  useEffect(() => () => onHighlight(null), [onHighlight]);

  // Plein écran : le panneau couvre l'interface, il n'y a rien à encadrer
  // derrière lui. L'aperçu devient le seul retour possible.
  const isFullScreen = useBreakpoint() === 'mobile' || fullScreen;

  return (
    <div>
      <PrefHeading>{t('preferences.appearance.identity')}</PrefHeading>
      <IdentitySection />
      <PrefHeading>{t('preferences.appearance.theme')}</PrefHeading>
      <ThemeSection />
      <PrefHeading>{t('preferences.appearance.colors')}</PrefHeading>
      <PrefFold
        label={t('preferences.appearance.customColors')}
        hint={t('preferences.appearance.customColorsHint', { n: COLOR_SECTIONS.reduce((sum, s) => sum + s.keys.length, 0) })}
        lead={<ThemeSwatches />}
        action={{ open: t('preferences.appearance.customize'), close: t('preferences.appearance.hideColors') }}
        below={<SaveTheme />}
        // Repliées, aucune couleur ne reste encadrée dans l'interface.
        onToggle={(open) => { if (!open) { setFocusedKey(null); setPinnedKey(null); } }}
      >
        <ColorsSection
          shown={shown}
          isFullScreen={isFullScreen}
          setFocusedKey={setFocusedKey}
          pinnedKey={pinnedKey}
          setPinnedKey={setPinnedKey}
        />
      </PrefFold>
      <PrefHeading>{t('preferences.appearance.sizes')}</PrefHeading>
      <SizesSection />
    </div>
  );
}

/* ── Theme sub-section — presets, saved themes, import/export ──────── */

function ThemeSection() {
  const { t } = useTranslation();
  const {
    theme,
    savedThemes,
    loadSavedTheme,
    deleteSavedTheme,
    exportTheme,
    importTheme,
  } = useThemeStore();
  const sayMode = useModeThemeNotice();
  const [importError, setImportError] = useState('');
  // Le thème dont la suppression attend confirmation (elle se faisait d'un clic).
  const [deleting, setDeleting] = useState<string | null>(null);
  // Les thèmes livrés, toujours dans `savedThemes`, ont déjà leur vignette plus
  // haut : ils se montraient deux fois. Aucun réglage n'y est caché, une
  // retouche s'enregistre sous un autre nom (`saveCurrentTheme`).
  const ownThemes = savedThemes.filter((st) => !SHIPPED_THEMES.some((sh) => sh.name === st.name));
  const fileInputRef = useRef<HTMLInputElement>(null);

  function handleImport(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const res = ev.target?.result;
      let ok = false;
      sayMode(
        () => { ok = typeof res === 'string' && importTheme(res, t('preferences.themes.importedName')); },
        () => (ok ? t('preferences.themes.imported', { name: useThemeStore.getState().theme.name }) : null),
      );
      setImportError(ok ? '' : t('preferences.themes.importError'));
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  return (
    <div className="space-y-5">
      <ThemePresets />
      <FollowSystem />

      {/* Saved themes list */}
      {ownThemes.length > 0 && (
        <div>
          <PrefGroupTitle>
            {t('preferences.themes.savedThemes', { count: ownThemes.length })}
          </PrefGroupTitle>
          <div className="space-y-1">
            {ownThemes.map((st) => {
              const isActive = st.name === theme.name;
              return (
                <div
                  key={st.name}
                  className="flex items-center gap-2 px-3 py-2 rounded-md"
                  style={{
                    background: isActive ? 'var(--accent-glow)' : 'var(--panel-header-bg)',
                    border: isActive ? '1px solid var(--accent)' : '1px solid transparent',
                  }}
                >
                  {/* Color preview dots */}
                  <div className="prefs-keep-colors flex gap-0.5 flex-shrink-0">
                    <div className="w-3 h-3 rounded-full" style={{ background: st.colors?.['sidebar-bg'] || '#201f1b' }} />
                    <div className="w-3 h-3 rounded-full" style={{ background: st.colors?.accent || '#4cd4a1' }} />
                    <div className="w-3 h-3 rounded-full" style={{ background: st.colors?.['panel-bg'] || '#ffffff' }} />
                  </div>
                  <span
                    className="flex-1 text-sm truncate"
                    style={{ color: 'var(--list-title)' }}
                  >
                    {st.name}
                  </span>
                  {!isActive && (
                    <button
                      onClick={() => sayMode(() => loadSavedTheme(st.name))}
                      className="text-[11px] font-medium px-2 py-0.5 rounded"
                      style={{ color: 'var(--accent)', background: 'var(--accent-glow)' }}
                    >
                      {t('preferences.themes.load')}
                    </button>
                  )}
                  {isActive && (
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded" style={{ color: 'var(--accent)' }}>
                      {t('preferences.themes.active')}
                    </span>
                  )}
                  <button
                    onClick={() => setDeleting(st.name)}
                    className="text-[11px] px-2 py-0.5 rounded hover:opacity-80"
                    style={{ color: 'var(--danger)' }}
                  >
                    {t('preferences.themes.delete')}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {/* Hors de la liste : elle part avec le dernier thème à soi. */}
      <ConfirmDialog
        open={deleting !== null}
        title={t('preferences.themes.deleteTitle', { name: deleting ?? '' })}
        message={t('preferences.themes.deleteMessage')}
        confirmLabel={t('preferences.themes.delete')}
        danger
        onConfirm={() => { if (deleting) deleteSavedTheme(deleting); setDeleting(null); }}
        onCancel={() => setDeleting(null)}
      />

      {/* Import / Export */}
      <div>
        <PrefGroupTitle>
          {t('preferences.themes.share')}
        </PrefGroupTitle>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={exportTheme}
            className="flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium rounded-md transition-colors hover-tint"
            style={{
              border: '1px solid var(--panel-border)',
              color: 'var(--list-title)',
            }}
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
            </svg>
            {t('preferences.themes.export')}
          </button>
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium rounded-md transition-colors hover-tint"
            style={{
              border: '1px solid var(--panel-border)',
              color: 'var(--list-title)',
            }}
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12M12 16.5V3" />
            </svg>
            {t('preferences.themes.import')}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".css,.json"
            onChange={handleImport}
            className="hidden"
          />
        </div>
        {importError && (
          <p className="text-danger text-[13px] mt-1">{importError}</p>
        )}
      </div>
    </div>
  );
}

/* ── Préréglages livrés ─────────────────────────────────────────────
 * Le moteur de thèmes savait tout faire sauf proposer un point de départ :
 * atteindre un thème sombre demandait de régler 36 couleurs à la main.
 * Chaque vignette est un aperçu réel, peinte avec les couleurs du préréglage. */

function ThemePresets() {
  const { t } = useTranslation();
  const theme = useThemeStore((s) => s.theme);
  const loadSavedTheme = useThemeStore((s) => s.loadSavedTheme);
  const sayMode = useModeThemeNotice();

  return (
    <div>
      <PrefGroupTitle>
        {t('preferences.themes.presets')}
      </PrefGroupTitle>
      <p className="text-xs mb-2.5" style={{ color: 'var(--list-summary)' }}>
        {t('preferences.themes.presetsHint', { n: Object.keys(SHIPPED_THEMES[0].colors).length })}
      </p>
      <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(116px, 1fr))' }}>
        {SHIPPED_THEMES.map((preset) => {
          const active = theme.name === preset.name;
          return (
            <button
              key={preset.name}
              onClick={() => sayMode(() => loadSavedTheme(preset.name))}
              aria-pressed={active}
              className="prefs-theme-preset prefs-tap-row rounded-lg overflow-hidden text-left transition-all"
              style={{
                border: active
                  ? '2px solid var(--accent)'
                  : '1px solid var(--panel-border)',
                boxShadow: active ? '0 0 0 3px var(--accent-glow)' : undefined,
              }}
            >
              {/* Aperçu : bande latérale + panneau, comme l'écran réel */}
              <div className="prefs-keep-colors flex h-11" aria-hidden="true">
                <div
                  className="w-1/3 flex items-end p-1"
                  style={{ background: preset.colors['sidebar-bg'] }}
                >
                  <span
                    className="block w-full h-1 rounded-full"
                    style={{ background: preset.colors['accent'] }}
                  />
                </div>
                <div
                  className="flex-1 flex flex-col justify-center gap-1 px-1.5"
                  style={{ background: preset.colors['panel-bg'] }}
                >
                  <span
                    className="block h-1 w-4/5 rounded-full"
                    style={{ background: preset.colors['list-title'] }}
                  />
                  <span
                    className="block h-1 w-3/5 rounded-full"
                    style={{ background: preset.colors['list-summary'] }}
                  />
                </div>
              </div>
              <div
                className="px-1.5 py-1 text-[11px] font-semibold truncate"
                style={{
                  color: active ? 'var(--accent)' : 'var(--list-title)',
                  background: 'var(--panel-header-bg)',
                }}
              >
                {preset.name.replace(/^FriRSS /, '')}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ── Suivre le thème du système ─────────────────────────────────────── */

function FollowSystem() {
  const { t } = useTranslation();
  const savedThemes = useThemeStore((s) => s.savedThemes);
  const followSystem = useThemeStore((s) => s.followSystem);
  const lightThemeName = useThemeStore((s) => s.lightThemeName);
  const darkThemeName = useThemeStore((s) => s.darkThemeName);
  const setFollowSystem = useThemeStore((s) => s.setFollowSystem);
  const setSchemeTheme = useThemeStore((s) => s.setSchemeTheme);

  const selectStyle = {
    border: '1px solid var(--panel-border)',
    color: 'var(--list-title)',
    background: 'var(--panel-header-bg)',
  };

  return (
    <div>
      <div className="prefs-tap-row flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13px] font-medium" style={{ color: 'var(--list-title)' }}>
            {t('preferences.themes.followSystem')}
          </p>
          <p className="text-xs" style={{ color: 'var(--list-summary)' }}>
            {t('preferences.themes.followSystemHint')}
          </p>
        </div>
        <ToggleSwitch
          checked={followSystem}
          onChange={setFollowSystem}
          ariaLabel={t('preferences.themes.followSystem')}
        />
      </div>

      {followSystem && (
        <div className="grid grid-cols-2 gap-2 mt-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium" style={{ color: 'var(--list-summary)' }}>
              {t('preferences.themes.lightTheme')}
            </span>
            <select
              value={lightThemeName}
              onChange={(e) => setSchemeTheme('light', e.target.value)}
              className="px-2 py-1.5 text-[13px] rounded-md"
              style={selectStyle}
            >
              {savedThemes.map((st) => (
                <option key={st.name} value={st.name}>{st.name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium" style={{ color: 'var(--list-summary)' }}>
              {t('preferences.themes.darkTheme')}
            </span>
            <select
              value={darkThemeName}
              onChange={(e) => setSchemeTheme('dark', e.target.value)}
              className="px-2 py-1.5 text-[13px] rounded-md"
              style={selectStyle}
            >
              {savedThemes.map((st) => (
                <option key={st.name} value={st.name}>{st.name}</option>
              ))}
            </select>
          </label>
        </div>
      )}
    </div>
  );
}

/* ── Enregistrer — sous « Couleurs », au-dessus d'elles ───────────────
 * Sous « Thème », rien ne disait qu'il gardait les couleurs d'en dessous. */

/** Les couleurs qu'on reconnaît d'un coup d'œil, une par zone de l'écran. */
const SWATCHES = ['accent', 'sidebar-bg', 'topbar-bg', 'panel-bg', 'list-title', 'list-summary', 'reading-link', 'star-color'];

function ThemeSwatches() {
  const colors = useThemeStore((s) => s.theme.colors);
  return (
    <span className="prefs-keep-colors flex flex-wrap gap-1 mt-2" aria-hidden="true">
      {SWATCHES.map((key) => (
        <span key={key} className="w-4 h-4 flex-shrink-0 rounded-full" style={{ background: colors[key], border: '1px solid var(--panel-border)' }} />
      ))}
    </span>
  );
}

function SaveTheme() {
  const { t } = useTranslation();
  const { theme, savedThemes, setThemeName, saveCurrentTheme } = useThemeStore();
  const pushToast = useUiStore((s) => s.pushToast);
  const sayMode = useModeThemeNotice();
  // Enregistrer sous le nom d'un AUTRE thème le remplacerait : on demande.
  const [replacing, setReplacing] = useState(false);
  const typedName = theme.name.trim();
  // Un thème livré, tel quel, n'est ni à enregistrer ni enregistré : rien à dire.
  const kept = savedThemes.filter((st) => sameLook(st, theme));
  const own = kept.some((st) => st.name === typedName && !SHIPPED_THEMES.some((sh) => sh.name === st.name));
  const state = kept.length === 0 ? 'unsaved' : own ? 'saved' : null;

  function save() {
    sayMode(() => {
      const name = saveCurrentTheme();
      if (name && name !== typedName) pushToast(t('preferences.themes.savedAs', { name }));
    });
  }

  return (
    <div className="px-3 py-3" style={{ borderTop: '1px solid var(--panel-border)' }}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="prefs-label">{t('preferences.themes.saveTitle')}</span>
        <span role="status" data-testid="theme-save-state" className="text-[12px] font-medium" style={{ color: 'var(--list-title)' }}>
          {state === 'unsaved' && (
            <span className="me-1.5 inline-block w-1.5 h-1.5 rounded-full align-middle" style={{ background: 'var(--accent)' }} />
          )}
          {state && t(`preferences.themes.${state}`)}
        </span>
      </div>
      <p className="prefs-hint mb-2.5">{t('preferences.themes.saveHint')}</p>
      <div className="flex gap-2">
        <input
          type="text"
          value={theme.name}
          onChange={(e) => setThemeName(e.target.value)}
          placeholder={t('preferences.themes.themeName')}
          aria-label={t('preferences.themes.themeName')}
          // `min-w-0` : sans lui, le champ garde sa largeur intrinsèque
          // (~200 px) et pousse « Enregistrer » hors de la ligne à 320 px.
          className="flex-1 min-w-0 px-3 py-1.5 text-sm rounded-md"
          style={{
            border: '1px solid var(--panel-border)',
            color: 'var(--list-title)',
            background: 'var(--panel-header-bg)',
          }}
        />
        <button
          onClick={() => (replacesAnother(useThemeStore.getState()) ? setReplacing(true) : save())}
          disabled={!typedName}
          className="flex-shrink-0 whitespace-nowrap px-3 py-1.5 text-[13px] font-medium rounded-md disabled:opacity-50"
          style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
        >
          {t('preferences.themes.save')}
        </button>
      </div>
      <ConfirmDialog
        open={replacing}
        title={t('preferences.themes.replaceTitle', { name: typedName })}
        message={t('preferences.themes.replaceMessage')}
        confirmLabel={t('preferences.themes.replace')}
        danger
        onConfirm={() => { setReplacing(false); save(); }}
        onCancel={() => setReplacing(false)}
      />
    </div>
  );
}

/* ── Colors sub-section ──────────────────────────────────────────── */

interface ColorsSectionProps {
  shown: string | null;
  isFullScreen: boolean;
  setFocusedKey: (key: string | null) => void;
  pinnedKey: string | null;
  setPinnedKey: (key: string | null) => void;
}
function ColorsSection({ shown, isFullScreen, setFocusedKey, pinnedKey, setPinnedKey }: ColorsSectionProps) {
  const { t } = useTranslation();
  const { theme, setColor, resetColors, resetColor, isColorModified } = useThemeStore();

  return (
    <div className="space-y-5">
      <div>
        <ThemePreview focusedKey={shown} />
        {/* Rien à dire en plein écran tant qu'aucune couleur n'est montrée : la
            ligne n'y réagit ni au survol ni au toucher (`selectable`). */}
        {(shown || !isFullScreen) && <p className="text-xs mb-3" style={{ color: 'var(--list-summary)' }}>
          {/* hasRealHighlight is checked before PREVIEW_ZONES: 16 of the 36 keys
              (topbar-*, list-hover, star-color…) have a real highlight but no
              preview-zone entry. Gating on PREVIEW_ZONES first would tell those
              users "neither mechanism shows it", which is false — the real
              element does light up.
              …sauf en plein écran : le panneau recouvre l'interface, donc
              l'encadrement réel n'existe pas. Ces 16 clés-là retombent alors sur
              previewNeither, et les 14 qui ont une zone gardent
              previewPreviewOnly — l'aperçu, lui, est bien visible. */}
          {!shown
            ? t('preferences.appearance.previewHint')
            : hasRealHighlight(shown) && !isFullScreen
              ? t('preferences.appearance.previewReal')
              : PREVIEW_ZONES[shown]
                ? t('preferences.appearance.previewPreviewOnly')
                : t('preferences.appearance.previewNeither')}
        </p>}
      </div>
      {COLOR_SECTIONS.map((section) => (
        <div key={section.titleKey} role="group" aria-labelledby={`color-section-${section.titleKey}`}>
          <PrefGroupTitle id={`color-section-${section.titleKey}`}>
            {t(`preferences.colorSections.${section.titleKey}`)}
          </PrefGroupTitle>
          <div className="space-y-0.5">
            {section.keys.map((key) => (
              <ColorRow
                key={key}
                label={t(`preferences.colorKeys.${key}`)}
                value={theme.colors[key]}
                onChange={(v) => setColor(key, v)}
                colorKey={key}
                isModified={isColorModified(key)}
                onReset={() => resetColor(key)}
                onFocus={setFocusedKey}
                pinned={pinnedKey === key}
                onTogglePin={() => setPinnedKey(pinnedKey === key ? null : key)}
                selectable={!isFullScreen}
              />
            ))}
          </div>
        </div>
      ))}
      <TabResetButton
        label={t('preferences.colors.resetColors')}
        title={t('preferences.colors.resetColorsTitle')}
        message={t('preferences.colors.resetColorsMessage')}
        onReset={resetColors}
      />
    </div>
  );
}

/**
 * La couleur d'une pastille : `<input type="color">` ne prend que `#rrggbb`, et
 * montrait en noir un blanc transparent. La transparence n'y est pas ; la valeur
 * écrite à côté la donne.
 */
function swatchHex(value: string | undefined): string {
  const hex = value?.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i)?.[1];
  if (hex) return `#${hex.length < 6 ? hex.slice(0, 3).replace(/./g, '$&$&') : hex.slice(0, 6)}`.toLowerCase();
  const rgb = value?.match(/^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\b/i)?.slice(1);
  return rgb ? `#${rgb.map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('')}` : '#000000';
}

/**
 * Un code tapé ou collé : espaces autour, dièse oublié. Trois chiffres ne valent
 * qu'une fois la frappe finie (`done`) : `#abc` est aussi le début de `#abcdef`.
 */
function typedHex(text: string, done: boolean): string | null {
  const digits = text.trim().match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i)?.[1];
  if (!digits || (digits.length === 3 && !done)) return null;
  return `#${digits.length === 3 ? digits.replace(/./g, '$&$&') : digits}`;
}

interface ColorRowProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  colorKey: string;
  isModified?: boolean;
  onReset?: () => void;
  onFocus: (key: string | null) => void;
  pinned: boolean;
  onTogglePin: () => void;
  /** Desktop/tablet: hover previews, tap pins — both stay. Mobile: neither —
      the panel is full-screen there and the pin gesture read as an unwanted
      highlight-on-tap ("ça donne mal"), so the row is inert and the live
      preview thumbnail is the only feedback. */
  selectable: boolean;
}
function ColorRow({ label, value, onChange, colorKey, isModified, onReset, onFocus, pinned, onTogglePin, selectable }: ColorRowProps) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [hex, setHex] = useState(value);
  const before = useRef(value);
  const shown = useRef<HTMLButtonElement>(null);
  const leaving = useRef(false);
  // Le champ disparaît : sa valeur reprend le focus, sinon Tab repartait du haut de la page.
  function leaveField() {
    leaving.current = true; // le champ retiré perd le focus : ce départ-là est déjà réglé
    flushSync(() => setEditing(false));
    leaving.current = false;
    shown.current?.focus();
  }

  function handleHexChange(e: ChangeEvent<HTMLInputElement>) {
    const v = e.target.value;
    setHex(v);
    const color = typedHex(v, false);
    if (color) onChange(color);
  }

  // La valeur de départ garde son écriture : rien de tapé, ou retapée telle quelle.
  function finishTyping() {
    const color = hex === before.current ? hex : typedHex(hex, true);
    if (color && color !== value) onChange(color);
  }

  function handlePickerChange(e: ChangeEvent<HTMLInputElement>) {
    const v = e.target.value;
    setHex(v);
    onChange(v);
  }

  return (
    <div
      className="group flex items-center gap-2 py-1 px-1.5 -mx-1.5 rounded-md transition-colors hover-tint prefs-tap-row"
      data-chosen={pinned || undefined}
      style={{ background: pinned ? 'var(--accent-glow)' : undefined }}
      onMouseEnter={selectable ? () => onFocus(colorKey) : undefined}
      onMouseLeave={selectable ? () => onFocus(null) : undefined}
      onClick={selectable ? onTogglePin : undefined}
    >
      {/* Un nom long passe à la ligne, et une valeur `rgba(…)` est bornée sur
          téléphone (`.prefs-color-value`) : elle ne laissait que 17 px au nom à
          320 px (« S… »). */}
      <label className="text-[13px] flex-1 min-w-0 break-words" style={{ color: 'var(--reading-text)' }}>
        {label}
        {isModified && (
          <span className="ml-1 inline-block w-1.5 h-1.5 rounded-full align-middle" style={{ background: 'var(--accent)' }} />
        )}
      </label>
      <div className="flex items-center gap-1 flex-shrink-0">
        {/* Remise à zéro — toujours rendue, sur tous les appareils, pour que
            l'affordance soit repérable même sur un thème encore intact (36
            lignes sans un seul indice, sinon). Désactivée et très effacée
            tant que la couleur n'a pas bougé, pleine opacité dès qu'elle
            diffère — l'état visuel ne ment jamais sur ce qu'un clic ferait. */}
        <button
          /* La ligne entière épingle la couleur : sans cette coupure, une
             remise à zéro épinglerait aussi, au moment où l'on vient de jeter
             la valeur. */
          onClick={(e) => {
            e.stopPropagation();
            const focused = document.activeElement === e.currentTarget;
            flushSync(() => onReset?.());
            if (focused) shown.current?.focus(); // éteint, le bouton perdait le focus
          }}
          disabled={!isModified}
          className={`p-0.5 rounded transition-all ${
            isModified ? 'opacity-60 hover:opacity-100 hover-tint' : 'opacity-20 cursor-default'
          }`}
          style={{ color: 'var(--list-summary)' }}
          title={t('preferences.colors.resetTooltip')}
          aria-label={t('app.labelValue', { label: t('preferences.colors.resetTooltip'), value: label })}
        >
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3" />
          </svg>
        </button>
        <div className="relative">
          {/* Nommé par aria-label, pas par un <label htmlFor> : un clic sur le
              libellé ouvrirait le sélecteur natif, alors que la ligne épingle. */}
          <input
            type="color"
            aria-label={label}
            value={swatchHex(value)}
            onChange={handlePickerChange}
            className="w-6 h-6 prefs-tap-swatch rounded cursor-pointer border-0 p-0"
            style={{ background: 'none' }}
          />
        </div>
        {editing ? (
          <input
            type="text"
            value={hex}
            onChange={handleHexChange}
            onBlur={() => { if (!leaving.current) finishTyping(); setEditing(false); }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== 'Escape') return;
              e.preventDefault(); // Échap : au champ, pas aux Préférences
              if (e.key === 'Enter') finishTyping();
              else if (value !== before.current) onChange(before.current);
              leaveField();
            }}
            aria-label={label}
            autoFocus
            className="w-20 text-xs px-1.5 py-0.5 rounded font-mono"
            style={{
              border: '1px solid var(--panel-border)',
              color: 'var(--list-title)',
              background: 'var(--panel-header-bg)',
            }}
          />
        ) : (
          <button
            ref={shown}
            onClick={() => { before.current = value; setHex(value); setEditing(true); }}
            aria-label={t('app.labelValue', { label, value })}
            title={value}
            className="prefs-color-value truncate text-xs font-mono px-1.5 py-0.5 rounded hover-tint transition-colors"
            style={{ color: 'var(--list-summary)' }}
          >
            {value}
          </button>
        )}
      </div>
    </div>
  );
}

/* ── Sizes sub-section ───────────────────────────────────────────── */

function SizesSection() {
  const { t } = useTranslation();
  const { theme, setFontSize, resetFontSizes } = useThemeStore();
  const resetGridCards = useUiStore((s) => s.resetGridCards);
  const resetListThumb = useUiStore((s) => s.resetListThumb);
  // Sur un appareil tactile, le corps de lecture suit une taille propre à
  // l'appareil (celle de A− / A+), pas celle du thème : le curseur la règle.
  const touch = useBreakpoint() !== 'desktop';
  const deviceBody = useUiStore((s) => s.mobileReadingFontSize);
  const setDeviceBody = useUiStore((s) => s.setMobileReadingFontSize);

  return (
    <div className="space-y-5">
      <div style={touch ? ({ '--fs-reading-body': deviceBody + 'px' } as CSSProperties) : undefined}>
        <ThemePreview focusedKey={null} />
      </div>
      {/* Groupes nommés par leur titre : « Titre » et « Nom du flux » existent
          deux fois, et un lecteur d'écran ne les distinguait pas. */}
      {FONT_SECTIONS.map((section) => (
        <div key={section.titleKey} role="group" aria-labelledby={`font-section-${section.titleKey}`}>
          <PrefGroupTitle id={`font-section-${section.titleKey}`}>
            {t(`preferences.fontSections.${section.titleKey}`)}
          </PrefGroupTitle>
          <div className="space-y-2">
            {section.keys.map(({ key, min, max }) =>
              touch && key === 'reading-body' ? (
                <div key={key}>
                  <FontRow
                    label={t(`preferences.fontKeys.${key}`)}
                    value={String(deviceBody)}
                    min={READING_BODY_BOUNDS.touch.min}
                    max={READING_BODY_BOUNDS.touch.max}
                    onChange={(v) => setDeviceBody(Number(v))}
                  />
                  <p className="text-xs mt-1" style={{ color: 'var(--list-summary)' }}>
                    {t('preferences.fonts.readingBodyDevice')}
                  </p>
                </div>
              ) : (
                <FontRow
                  key={key}
                  label={t(`preferences.fontKeys.${key}`)}
                  value={theme.fontSizes[key]}
                  min={min}
                  max={max}
                  onChange={(v) => setFontSize(key, v)}
                />
              ),
            )}
            {section.titleKey === 'articleList' && <ListThumbRow />}
          </div>
        </div>
      ))}
      <GridCardsSection />
      <TabResetButton
        label={t('preferences.fonts.resetFonts')}
        title={t('preferences.fonts.resetFontsTitle')}
        message={t('preferences.fonts.resetFontsMessage')}
        onReset={() => {
          resetFontSizes();
          resetGridCards();
          resetListThumb();
          setDeviceBody(MOBILE_READING_DEFAULT);
        }}
      />
    </div>
  );
}

/* Vignette des lignes (#34) : un réglage propre à l'appareil (la bonne taille
   n'est pas la même sur téléphone et sur grand écran), hors du thème, rangé
   avec les tailles de la liste qu'il touche. Elle ne se voit qu'en
   vue Aperçu : la ligne d'aide le dit, sans quoi le curseur semble sans effet. */
function ListThumbRow() {
  const { t } = useTranslation();
  const width = useUiStore((s) => s.listThumbWidth);
  const setWidth = useUiStore((s) => s.setListThumbWidth);
  return (
    <div>
      <FontRow
        label={t('preferences.listThumb.width')}
        value={String(width)}
        min={LIST_THUMB_WIDTH_MIN}
        max={LIST_THUMB_WIDTH_MAX}
        step={LIST_THUMB_WIDTH_STEP}
        onChange={(v) => setWidth(Number(v))}
      />
      <p className="text-xs mt-1" style={{ color: 'var(--list-summary)' }}>
        {t('preferences.listThumb.hint')}
      </p>
    </div>
  );
}

/* Vue grille (#26) : réglages de l'appareil d'affichage, pas du thème — ils
   restent quand on change de thème. Mêmes lignes que les tailles de texte : le
   sélecteur de format occupe exactement la place du curseur et de sa valeur. */
function GridCardsSection() {
  const { t } = useTranslation();
  const width = useUiStore((s) => s.gridCardWidth);
  const setWidth = useUiStore((s) => s.setGridCardWidth);
  const ratio = useUiStore((s) => s.gridImageRatio);
  const setRatio = useUiStore((s) => s.setGridImageRatio);
  const fill = useUiStore((s) => s.gridCardFill);
  const setFill = useUiStore((s) => s.setGridCardFill);

  // Groupe nommé comme les sections de tailles juste au-dessus : sans lui, un
  // lecteur d'écran annonçait « Largeur des cartes » hors de tout contexte.
  return (
    <div role="group" aria-labelledby="grid-cards-title">
      <PrefGroupTitle id="grid-cards-title">
        {t('preferences.fontSections.grid')}
      </PrefGroupTitle>
      <div className="space-y-2">
        <FontRow
          label={t('preferences.gridCards.width')}
          value={String(width)}
          min={GRID_CARD_WIDTH_MIN}
          max={GRID_CARD_WIDTH_MAX}
          step={GRID_CARD_WIDTH_STEP}
          onChange={(v) => setWidth(Number(v))}
        />
        <div className="flex items-start justify-between gap-3">
          <span className="text-[13px] min-w-0" style={{ color: 'var(--reading-text)' }}>
            {t('preferences.gridCards.fill')}
            <span id="grid-card-fill-hint" className="block text-xs mt-0.5" style={{ color: 'var(--list-summary)' }}>
              {t('preferences.gridCards.fillHint')}
            </span>
          </span>
          {/* Une ligne de libellé de haut : l'interrupteur est centré sur la première. */}
          <span className="shrink-0 flex items-center text-[13px] h-[1.5em]">
            <ToggleSwitch
              checked={fill}
              onChange={(v: boolean) => setFill(v)}
              ariaLabel={t('preferences.gridCards.fill')}
              describedBy="grid-card-fill-hint"
            />
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span id="grid-image-ratio-label" className="text-[13px] leading-snug flex-1 min-w-0 break-words" style={{ color: 'var(--reading-text)' }}>
            {t('preferences.gridCards.ratio')}
          </span>
          <div
            className="flex gap-0.5 p-0.5 rounded-md min-w-[148px] shrink-0"
            role="radiogroup"
            aria-labelledby="grid-image-ratio-label"
            style={{ background: 'var(--panel-header-bg)', border: '1px solid var(--panel-border)' }}
          >
            {GRID_IMAGE_RATIOS.map((r) => {
              const selected = ratio === r;
              return (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setRatio(r)}
                  className="flex-1 py-1 text-xs font-mono rounded [@media(pointer:coarse)]:min-h-[36px] transition-colors"
                  style={{
                    background: selected ? 'var(--accent)' : 'transparent',
                    color: selected ? 'var(--on-accent)' : 'var(--list-title)',
                  }}
                >
                  {r}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Une ligne à curseur (libellé, curseur, valeur en px). Aussi dans Mise en page. */
export function FontRow({ label, value, min, max, step, onChange }: { label: string; value: string; min: number; max: number; step?: number; onChange: (value: string) => void }) {
  const id = useId();
  return (
    // Le libellé passe à la ligne plutôt que d'être coupé : à 320 px,
    // « Larghezza della colonna » et « Larghezza delle schede » perdaient leur
    // fin (idée de la campagne 1.9.2). La valeur ne se coupe jamais : « 1200px »
    // tenait à 0,4 px près dans ses 40 px.
    <div className="flex items-center gap-3">
      <label htmlFor={id} className="text-[13px] leading-snug flex-1 min-w-0 break-words" style={{ color: 'var(--reading-text)' }}>
        {label}
      </label>
      <RangeInput
        id={id}
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={`${value}px`}
        onChange={(e) => onChange(e.target.value)}
        className="w-24"
      />
      <span
        aria-hidden="true"
        className="text-xs font-mono min-w-10 shrink-0 whitespace-nowrap text-right"
        style={{ color: 'var(--list-summary)' }}
      >
        {value}px
      </span>
    </div>
  );
}

/* ── Identity sub-section — app name & logo ──────────────────────── */

function IdentitySection() {
  const { t } = useTranslation();
  const appTitle = useUiStore((s) => s.appTitle);
  const appLogo = useUiStore((s) => s.appLogo);
  const logoMode = useUiStore((s) => s.logoMode);
  const setAppTitle = useUiStore((s) => s.setAppTitle);
  const setAppLogo = useUiStore((s) => s.setAppLogo);
  const setLogoMode = useUiStore((s) => s.setLogoMode);
  const [titleDraft, setTitleDraft] = useState(appTitle);
  // URL draft for logo — initialised from the current logo if it's a URL (not a data URI)
  const [logoUrlDraft, setLogoUrlDraft] = useState(
    appLogo && !appLogo.startsWith('data:') ? appLogo : ''
  );
  const logoInputRef = useRef<HTMLInputElement>(null);
  const [logoUnreadable, setLogoUnreadable] = useState(false);

  function applyLogoUrl() {
    const url = logoUrlDraft.trim();
    if (!url) return;
    setLogoUnreadable(false);
    setAppLogo(url);
  }

  function handleLogoUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setLogoUnreadable(false);
    const refuse = () => setLogoUnreadable(true);
    if (!file.type.startsWith('image/')) { refuse(); return; }
    // Limit size: resize to max 256x256 (recommended) for localStorage friendliness
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const MAX = 256;
        let w = img.width, h = img.height;
        if (w > MAX || h > MAX) {
          const scale = MAX / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/png');
        setAppLogo(dataUrl);
      };
      img.onerror = refuse;
      if (typeof ev.target?.result === 'string') img.src = ev.target.result;
    };
    reader.onerror = refuse;
    reader.readAsDataURL(file);
  }

  return (
    <div className="space-y-6">
      {/* Preview */}
      <div>
        <PrefGroupTitle>
          {t('preferences.branding.preview')}
        </PrefGroupTitle>
        <div
          className="rounded-xl p-4 flex items-center gap-3"
          style={{ background: 'var(--sidebar-header-bg)' }}
        >
          {appLogo && logoMode === 'large' ? (
            /* Full mode: the logo replaces the title + server name */
            <img
              src={appLogo}
              alt={titleDraft}
              className="h-8 object-contain rounded"
            />
          ) : (
            /* Compact mode (custom small logo) OR default: logo + title + server */
            <>
              {appLogo ? (
                <img src={appLogo} alt={titleDraft} className="w-9 h-9 rounded-lg object-contain flex-shrink-0" />
              ) : (
                <div className="w-9 h-9 rounded-lg flex items-center justify-center bg-white/20 backdrop-blur-sm flex-shrink-0">
                  <svg className="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 5c7.18 0 13 5.82 13 13M6 11a7 7 0 017 7m-6 0a1 1 0 110-2 1 1 0 010 2z" />
                  </svg>
                </div>
              )}
              <div className="min-w-0">
                <p className="text-white font-bold text-base leading-tight truncate">{titleDraft || 'FriRSS'}</p>
                <p className="text-xs text-white/70 truncate">rss.example.com</p>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Title — shown when there's no logo, or in compact mode (logo + title) */}
      {(!appLogo || logoMode === 'small') && (
        <div>
          <PrefGroupTitle>
            {t('preferences.branding.appName')}
          </PrefGroupTitle>
          <div className="flex gap-2">
            <input
              type="text"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => setAppTitle(titleDraft)}
              onKeyDown={(e) => { if (e.key === 'Enter') { setAppTitle(titleDraft); e.currentTarget.blur(); } }}
              placeholder="FriRSS"
              aria-label={t('preferences.branding.appName')}
              maxLength={30}
              className="flex-1 text-sm px-3 py-2 rounded-lg border outline-none transition-colors"
              style={{
                borderColor: 'var(--panel-border)',
                color: 'var(--list-title)',
                background: 'var(--panel-bg)',
              }}
            />
            {titleDraft !== 'FriRSS' && (
              <button
                onClick={() => { setTitleDraft('FriRSS'); setAppTitle('FriRSS'); }}
                className="px-3 py-2 text-[13px] rounded-lg transition-colors hover-tint"
                style={{ color: 'var(--list-summary)' }}
                title={t('preferences.branding.appNameResetTooltip')}
              >
                {t('preferences.branding.appNameReset')}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Logo */}
      <div>
        <PrefGroupTitle>
          {t('preferences.branding.logo')}
        </PrefGroupTitle>
        <p className="text-[13px] mb-1" style={{ color: 'var(--list-summary)' }}>
          {t('preferences.branding.logoHint')}
        </p>
        <p className="text-xs mb-3" style={{ color: 'var(--list-summary)', opacity: 0.8 }}>
          {t('preferences.branding.logoSizeHint')}
        </p>
        <div className="flex items-center gap-3">
          {appLogo && (
            <img
              src={appLogo}
              alt={t('preferences.branding.currentLogo')}
              className="w-12 h-12 rounded-lg object-contain border"
              style={{ borderColor: 'var(--panel-border)' }}
            />
          )}
          <input
            ref={logoInputRef}
            type="file"
            accept="image/*"
            onChange={handleLogoUpload}
            className="hidden"
          />
          <button
            onClick={() => logoInputRef.current?.click()}
            className="px-4 py-2 text-[13px] font-medium rounded-lg transition-colors"
            style={{
              background: 'var(--accent)',
              color: 'var(--on-accent)',
            }}
          >
            {appLogo ? t('preferences.branding.changeLogo') : t('preferences.branding.chooseLogo')}
          </button>
          {appLogo && (
            <button
              onClick={() => { setAppLogo(null); setLogoUrlDraft(''); setLogoUnreadable(false); }}
              className="px-3 py-2 text-[13px] rounded-lg transition-colors hover-tint"
              style={{ color: 'var(--list-summary)' }}
              title={t('preferences.branding.resetLogoTooltip')}
            >
              {t('preferences.branding.resetLogo')}
            </button>
          )}
        </div>
        {logoUnreadable && (
          <p role="alert" className="text-[13px] mt-2" style={{ color: 'var(--danger)' }}>{t('preferences.branding.logoUnreadable')}</p>
        )}

        {/* Logo display mode — only relevant once a logo is set */}
        {appLogo && (
          <div className="mt-3">
            <p className="text-[13px] mb-1.5" style={{ color: 'var(--list-summary)' }}>
              {t('preferences.branding.logoDisplay')}
            </p>
            <div className="flex gap-1.5">
              {(['small', 'large'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setLogoMode(m)}
                  data-chosen={logoMode === m || undefined}
                  className="flex-1 px-3 py-1.5 text-[13px] font-medium rounded-lg transition-colors"
                  style={{
                    background: logoMode === m ? 'var(--accent)' : 'var(--panel-header-bg)',
                    color: logoMode === m ? 'var(--on-accent)' : 'var(--list-title)',
                    border: logoMode === m ? '1px solid var(--accent)' : '1px solid var(--panel-border)',
                  }}
                >
                  {m === 'small' ? t('preferences.branding.logoCompact') : t('preferences.branding.logoFull')}
                </button>
              ))}
            </div>
            <p className="text-xs mt-1.5" style={{ color: 'var(--list-summary)' }}>
              {t('preferences.branding.logoModeHint')}
            </p>
          </div>
        )}

        {/* Logo by URL */}
        <div className="mt-3">
          <p className="text-[13px] mb-2" style={{ color: 'var(--list-summary)' }}>
            {t('preferences.branding.logoUrlHint')}
          </p>
          <div className="flex gap-2">
            <input
              type="url"
              value={logoUrlDraft}
              onChange={(e) => setLogoUrlDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { applyLogoUrl(); e.currentTarget.blur(); } }}
              placeholder={t('preferences.branding.logoUrlPlaceholder')}
              aria-label={t('preferences.branding.logo')}
              className="flex-1 min-w-0 text-sm px-3 py-2 rounded-lg border outline-none transition-colors"
              style={{
                borderColor: 'var(--panel-border)',
                color: 'var(--list-title)',
                background: 'var(--panel-bg)',
              }}
            />
            <button
              onClick={applyLogoUrl}
              disabled={!logoUrlDraft.trim()}
              className="flex-shrink-0 whitespace-nowrap px-4 py-2 text-[13px] font-medium rounded-lg transition-colors disabled:opacity-50"
              style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
            >
              {t('preferences.branding.applyLogoUrl')}
            </button>
          </div>
        </div>
      </div>

    </div>
  );
}
