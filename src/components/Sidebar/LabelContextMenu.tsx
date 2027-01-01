import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../ConfirmDialog';
import NameRefusal from '../NameRefusal';
import LabelColorPalette from '../Preferences/LabelColorPalette';
import { useOnServerChange } from '../../hooks/useOnServerChange';
import { useOpeningClick } from '../../hooks/useOpeningClick';
import { nameOf, takenBy, type NameOwners } from '../../lib/labelNames';
import { isCoarsePointer, swatchPopoverWidth } from '../../lib/swatchPopover';
import { useThemeStore } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';
import {
  ContextMenuItem, DeleteItem, MarkAllReadItem, MenuDivider, MenuHeader, RenameForm, RenameItem, SidebarMenu, type MenuPlacement,
} from './SidebarMenu';

/** L'étiquette dont la ligne a été touchée. */
export interface LabelTarget {
  id: string;
  /** Tel que la ligne le montre : « Tuto » pour « Tech/Tuto ». */
  name: string;
  /** Une étiquette parente : sa couleur peut valoir pour ses sous-étiquettes. */
  hasChildren?: boolean;
}

interface LabelContextMenuProps extends MenuPlacement {
  label: LabelTarget;
  /** Noms déjà pris, pour refuser un renommage avant l'envoi. */
  owners: NameOwners;
  /** Absent : rien à marquer dans cette étiquette. */
  onMarkAllRead?: () => void;
  onRename: (labelId: string, newName: string) => Promise<boolean>;
  onDelete: (labelId: string) => Promise<boolean>;
}

/**
 * Le menu d'une étiquette de la barre latérale : les actions de Préférences ›
 * Étiquettes, avec les mêmes contrôles et les mêmes phrases.
 */
export default function LabelContextMenu({ label, owners, onMarkAllRead, onRename, onDelete, onClose, ...placement }: LabelContextMenuProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'rename' | 'color' | 'confirmDelete' | null>(null);
  const [name, setName] = useState(label.name);
  const refusalId = useId();
  const pushToast = useUiStore((s) => s.pushToast);
  const entry = useThemeStore((s) => s.labelColors[label.id]);
  const effectiveColor = useThemeStore((s) => s.getLabelColor(label.id));
  const { setLabelColor, removeLabelColor, toggleLabelInherit } = useThemeStore.getState();
  const color = entry?.color || '';
  useOnServerChange(() => { if (mode !== 'confirmDelete') onClose(); });

  // Une étiquette d'un groupe ne montre que sa feuille : le nom contrôlé et
  // envoyé garde le groupe, sans quoi elle en sortait.
  const full = nameOf(label.id);
  const slash = full.indexOf('/');
  const wanted = (slash > 0 ? full.slice(0, slash + 1) : '') + name.trim();
  const changed = !!name.trim() && name.trim() !== label.name;
  const clash = changed ? takenBy(wanted, owners, label.id) : null;

  async function rename() {
    if (clash) return; // le champ reste ouvert, son motif dessous
    if (changed && !await onRename(label.id, wanted)) pushToast(t('preferences.labels.renameFailed'), { tone: 'error' });
    onClose();
  }

  // Le second toucher d'un double toucher sur « Choisir la couleur » tombait sur une nuance.
  const echo = useOpeningClick(mode === 'color');
  // Le bouton choisi vient de disparaître : le clavier entre dans la grille, sur
  // la nuance de l'étiquette, sinon la première.
  const paletteRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mode !== 'color') return;
    const grid = paletteRef.current;
    (grid?.querySelector<HTMLElement>('button[aria-pressed="true"]') ?? grid?.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
  }, [mode]);

  const heading = t(mode === 'color' ? 'preferences.labels.chooseColor' : 'preferences.labels.rename');
  const title = mode === 'rename' || mode === 'color' ? t('app.labelValue', { label: heading, value: label.name }) : label.name;

  return (
    <>
      <SidebarMenu {...placement} onClose={onClose} title={title} locked={mode === 'confirmDelete'} shape={mode}>
        {mode === 'rename' ? (
          <RenameForm label={heading} value={name} onChange={setName} onSubmit={rename} onCancel={onClose} invalid={!!clash} describedBy={refusalId}>
            <NameRefusal id={refusalId} issue={clash} name={name} className={placement.sheet ? 'text-[13px]' : undefined} />
          </RenameForm>
        ) : mode === 'color' ? (
          <div
            ref={paletteRef}
            {...echo}
            className={placement.sheet ? 'px-4 pb-3' : undefined}
            // La largeur de la fenêtre des Préférences, sans ses marges.
            style={placement.sheet ? undefined : { width: swatchPopoverWidth(isCoarsePointer()) - 24 }}
          >
            <LabelColorPalette
              large={placement.sheet}
              color={color}
              effectiveColor={effectiveColor}
              onChangeColor={(c) => setLabelColor(label.id, c)}
              onPicked={onClose}
            />
            {color && label.hasChildren && (
              <label className={`flex items-center gap-2 cursor-pointer select-none ${placement.sheet ? 'min-h-11 mt-2 text-[15px]' : 'mt-3 text-xs'}`} style={{ color: 'var(--list-summary)' }}>
                <input
                  type="checkbox"
                  checked={entry?.inherit !== false}
                  onChange={() => toggleLabelInherit(label.id)}
                  className={`accent-[var(--accent)] ${placement.sheet ? 'w-5 h-5' : 'w-3.5 h-3.5'}`}
                />
                {t('preferences.labels.applyToSub')}
              </label>
            )}
            {color && (
              <button
                type="button"
                onClick={() => { removeLabelColor(label.id); onClose(); }}
                className={`w-full rounded-lg font-medium transition-colors hover-tint ${placement.sheet ? 'min-h-11 mt-1 text-[15px]' : 'py-1.5 mt-2 text-xs'}`}
                style={{ color: 'var(--list-title)' }}
              >
                {t('preferences.labels.removeColor')}
              </button>
            )}
          </div>
        ) : (
          <>
            <MenuHeader name={label.name} />
            <RenameItem label={t('preferences.labels.rename')} onClick={() => setMode('rename')} />
            {onMarkAllRead && <MarkAllReadItem onClick={() => { onClose(); onMarkAllRead(); }} />}
            <ContextMenuItem
              icon={
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 3s6.5 6.6 6.5 11.3a6.5 6.5 0 01-13 0C5.5 9.6 12 3 12 3z" />
                </svg>
              }
              label={t('preferences.labels.chooseColor')}
              onClick={() => setMode('color')}
            />
            <MenuDivider />
            <DeleteItem label={t('preferences.labels.delete')} onClick={() => setMode('confirmDelete')} />
          </>
        )}
      </SidebarMenu>
      <ConfirmDialog
        open={mode === 'confirmDelete'}
        title={t('preferences.labels.confirmDelete', { name: label.name })}
        message={t('preferences.labels.confirmDeleteMessage')}
        confirmLabel={t('preferences.labels.delete')}
        danger
        onConfirm={async () => {
          if (!await onDelete(label.id)) pushToast(t('preferences.labels.deleteFailed'), { tone: 'error' });
          onClose();
        }}
        onCancel={onClose}
      />
    </>
  );
}
