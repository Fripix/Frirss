import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

// Chaque nuance porte un nom (`preferences.labelSwatches.*`) : un lecteur
// d'écran annonçait « dièse e f 4 4 4 4 » pour chacune des 24.
const LABEL_SWATCHES = [
  // Row 1 — reds / pinks
  ['#ef4444', 'red'], ['#f97316', 'orange'], ['#f59e0b', 'amber'], ['#eab308', 'yellow'],
  ['#84cc16', 'lime'], ['#22c55e', 'green'], ['#10b981', 'emerald'], ['#14b8a6', 'teal'],
  // Row 2 — blues / purples
  ['#06b6d4', 'cyan'], ['#0ea5e9', 'sky'], ['#3b82f6', 'blue'], ['#6366f1', 'indigo'],
  ['#8b5cf6', 'violet'], ['#a855f7', 'purple'], ['#d946ef', 'fuchsia'], ['#ec4899', 'pink'],
  // Row 3 — neutrals / earth
  ['#78716c', 'taupe'], ['#737373', 'midGray'], ['#71717a', 'zinc'], ['#6b7280', 'blueGray'],
  ['#92400e', 'brown'], ['#991b1b', 'maroon'], ['#1e3a5f', 'navy'], ['#064e3b', 'forest'],
] as const;

interface LabelColorPaletteProps {
  /** La couleur propre de l'étiquette, vide si elle n'en a pas. */
  color: string;
  /** Celle qu'on voit : la sienne, sinon celle de son groupe. */
  effectiveColor: string | null;
  onChangeColor: (color: string) => void;
  /** Une nuance de la grille vient d'être choisie (ni le champ, ni le sélecteur du système). */
  onPicked?: () => void;
  /** Feuille du bas : des cibles de 44 px, sur six colonnes. */
  large?: boolean;
}

/** Les nuances d'une étiquette, puis une couleur libre : fenêtre des Préférences et menu de la barre latérale. */
export default function LabelColorPalette({ color, effectiveColor, onChangeColor, onPicked, large = false }: LabelColorPaletteProps) {
  const { t } = useTranslation();
  const pickerRef = useRef<HTMLInputElement>(null);
  const shown = color || effectiveColor || '';
  const current = shown || '#4cd4a1';
  const [hex, setHex] = useState(current);

  // Sync hex field when color prop changes
  useEffect(() => { setHex(current); }, [current]);

  function applyHex(v: string) {
    const clean = v.startsWith('#') ? v : `#${v}`;
    if (/^#[0-9a-fA-F]{6}$/.test(clean)) {
      onChangeColor(clean.toLowerCase());
      setHex(clean.toLowerCase());
    }
  }

  return (
    <>
      {/* Swatches grid */}
      <div className={`label-swatch-grid grid gap-1 mb-3 ${large ? 'grid-cols-6' : 'grid-cols-8'}`}>
        {LABEL_SWATCHES.map(([sw, swatchName]) => (
          <button
            key={sw}
            type="button"
            onClick={() => { onChangeColor(sw); setHex(sw); onPicked?.(); }}
            className={`rounded-md border transition-transform ${large ? '' : 'w-5 h-5 hover:scale-125'}`}
            style={{
              // En ligne : la règle du doigt (28 px, `index.css`) vise la fenêtre des Préférences.
              ...(large ? { width: '100%', height: 44 } : {}),
              background: sw,
              borderColor: shown === sw ? 'var(--list-title)' : 'rgba(0,0,0,0.1)',
              boxShadow: shown === sw ? '0 0 0 2px var(--panel-bg), 0 0 0 3px var(--list-title)' : 'none',
            }}
            title={t(`preferences.labelSwatches.${swatchName}`)}
            aria-label={t(`preferences.labelSwatches.${swatchName}`)}
            aria-pressed={shown === sw}
          />
        ))}
      </div>

      {/* Hex input + native picker */}
      <div className="flex items-center gap-2">
        <div
          className={`prefs-keep-colors prefs-tap-swatch rounded-md border flex-shrink-0 relative overflow-hidden cursor-pointer ${large ? 'w-11 h-11' : 'w-7 h-7'}`}
          style={{ background: current, borderColor: 'rgba(0,0,0,0.1)' }}
          onClick={() => pickerRef.current?.click()}
          title={t('preferences.labels.customColor')}
        >
          <input
            ref={pickerRef}
            type="color"
            value={current.startsWith('#') ? current : '#4cd4a1'}
            onChange={(e) => { onChangeColor(e.target.value); setHex(e.target.value); }}
            aria-label={t('preferences.labels.customColor')}
            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
          />
        </div>
        <div className="flex-1 min-w-0 flex items-center rounded-md border overflow-hidden"
          style={{ borderColor: 'var(--panel-border)', background: 'var(--panel-header-bg)' }}
        >
          <span className="pl-2 text-xs font-mono" style={{ color: 'var(--list-summary)' }}>#</span>
          <input
            type="text"
            value={hex.replace('#', '')}
            onChange={(e) => {
              const v = e.target.value.replace(/[^0-9a-fA-F]/g, '').slice(0, 6);
              setHex(`#${v}`);
              if (v.length === 6) applyHex(`#${v}`);
            }}
            onBlur={() => applyHex(hex)}
            onKeyDown={(e) => { if (e.key === 'Enter') { applyHex(hex); e.currentTarget.blur(); } }}
            className={`flex-1 min-w-0 font-mono px-1 py-1.5 bg-transparent outline-none ${large ? 'text-base' : 'text-xs'}`}
            style={{ color: 'var(--list-title)' }}
            maxLength={6}
            aria-label={t('preferences.labels.hexColor')}
            placeholder="4cd4a1"
          />
        </div>
      </div>
    </>
  );
}
