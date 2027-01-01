import { useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import BottomSheet from '../BottomSheet';
import { useFloatingMenu } from '../../hooks/useFloatingMenu';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { MenuSheetContext, useInMenuSheet } from './menuSheet';

/** Point d'ouverture, en coordonnées de fenêtre (ignoré en feuille du bas), et la forme du menu. */
export interface MenuPlacement {
  x: number;
  y: number;
  /** Téléphone : feuille du bas. Ailleurs : menu flottant. */
  sheet?: boolean;
  onClose: () => void;
}

interface SidebarMenuProps extends MenuPlacement {
  /** Titre de la feuille ; le menu flottant porte le sien (`MenuHeader`). */
  title: string;
  /** Une boîte a pris sa place (« Se désabonner ? ») : il s'efface, et lui laisse clic et Échap. */
  locked?: boolean;
  /** Ce que le menu montre à la place de ses entrées (renommage, couleur). */
  shape?: string | null;
  children: ReactNode;
}

/**
 * La coque des menus de la barre latérale (flux, catégorie, recherche,
 * étiquette). La même reste montée d'un état à l'autre, confirmation
 * comprise : c'est elle qui rend le focus à la ligne en partant.
 */
export function SidebarMenu(props: SidebarMenuProps) {
  return (
    <MenuSheetContext.Provider value={!!props.sheet}>
      {props.sheet ? <SheetMenu {...props} /> : <FloatingMenu {...props} />}
    </MenuSheetContext.Provider>
  );
}

function FloatingMenu({ x, y, onClose, locked = false, shape, children }: SidebarMenuProps) {
  const { menuRef, style } = useFloatingMenu({ x, y, onClose, locked });
  if (locked) return null;
  return createPortal(
    <div ref={menuRef} style={style} className={shape ? 'p-3' : 'py-1'} data-floating-surface>{children}</div>,
    document.body,
  );
}

function SheetMenu({ title, onClose, locked = false, shape, children }: SidebarMenuProps) {
  // La feuille rend elle aussi le focus, mais elle part avant la confirmation,
  // qui n'a alors plus à qui le rendre.
  useReturnFocus(true);
  return <BottomSheet open={!locked} onClose={onClose} title={title} content={shape}>{children}</BottomSheet>;
}

/** Le nom en tête du menu : tout ce qui suit s'y rapporte. En feuille, c'est le titre ; il ne reste que la note. */
export function MenuHeader({ name, note }: { name: string; note?: string }) {
  if (useInMenuSheet()) {
    return note ? <p className="px-4 pb-2 -mt-1 text-[13px]" style={{ color: 'var(--list-summary)' }}>{note}</p> : null;
  }
  return (
    <>
      <div dir="auto" className="px-3 pt-1 pb-1.5 text-[11px] font-semibold truncate" style={{ color: 'var(--list-title)' }} title={name}>
        {name}
        {note && <div className="font-normal truncate" style={{ color: 'var(--list-summary)' }}>{note}</div>}
      </div>
      <div className="h-px mx-2 mb-1" style={{ background: 'var(--panel-border)' }} />
    </>
  );
}

export function MenuDivider() {
  return <div className="h-px mx-2 my-1" style={{ background: 'var(--panel-border)' }} />;
}

interface ContextMenuItemProps {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}

export function ContextMenuItem({ icon, label, onClick, danger }: ContextMenuItemProps) {
  const sheet = useInMenuSheet();
  return (
    <button
      type="button"
      onClick={onClick}
      className={sheet
        ? 'sheet-row w-full flex items-center gap-3 px-4 py-2.5 text-left font-medium transition-colors hover-tint'
        : 'context-menu-item w-full flex items-center gap-2.5 px-3 py-2 text-xs transition-colors hover-tint'}
      style={{ color: danger ? 'var(--danger)' : 'var(--list-title)' }}
    >
      {sheet
        ? <span aria-hidden="true" className="w-5 h-5 flex-shrink-0 flex items-center justify-center [&>svg]:w-4 [&>svg]:h-4">{icon}</span>
        : icon}
      <span>{label}</span>
    </button>
  );
}

export function RenameItem({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <ContextMenuItem
      icon={
        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L6.832 19.82a4.5 4.5 0 01-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 011.13-1.897L16.863 4.487z" />
        </svg>
      }
      label={label}
      onClick={onClick}
    />
  );
}

export function DeleteItem({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <ContextMenuItem
      icon={
        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
        </svg>
      }
      label={label}
      danger
      onClick={onClick}
    />
  );
}

export function MarkAllReadItem({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <ContextMenuItem
      icon={
        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      }
      label={t('preferences.shortcuts.markAllRead')}
      onClick={onClick}
    />
  );
}

/** Une ligne « libellé, puis son choix ». En feuille, elle a la hauteur des autres ; `toggle` la rend touchable en entier. */
export function MenuChoice({ label, toggle = false, children }: { label: string; toggle?: boolean; children: ReactNode }) {
  const sheet = useInMenuSheet();
  const Row = sheet && toggle ? 'label' : 'div';
  // `flex-wrap` : le libellé traduit et les quatre boutons ne tiennent pas
  // toujours sur une ligne, et le menu coupait les boutons. Ils passent dessous
  // plutôt que d'imposer un menu plus large à tout le monde.
  const row = sheet ? 'sheet-row px-4 py-1 gap-x-3 flex-wrap' : toggle ? 'px-3 pb-2 gap-3' : 'px-3 py-2 gap-2 flex-wrap';
  return (
    <Row className={`flex items-center justify-between ${row}`}>
      <span className={`font-medium ${sheet ? '' : 'text-[13px]'}`} style={{ color: 'var(--list-title)' }}>{label}</span>
      {children}
    </Row>
  );
}

interface RenameFormProps {
  /** Le nom du champ ; écrit au-dessus dans le menu flottant, déjà dans le titre de la feuille. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Ne se répond qu'une fois : le formulaire attend la fin de l'envoi. */
  onSubmit: () => void | Promise<void>;
  onCancel: () => void;
  /** Le nom est refusé, et la région qui dit pourquoi. */
  invalid?: boolean;
  describedBy?: string;
  children?: ReactNode;
}

/** Le champ de renommage, à la place des entrées du menu. */
export function RenameForm({ label, value, onChange, onSubmit, onCancel, invalid, describedBy, children }: RenameFormProps) {
  const { t } = useTranslation();
  const sheet = useInMenuSheet();
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try { await onSubmit(); } finally { setBusy(false); }
  }
  const button = sheet ? 'min-h-11 px-4 text-[15px] rounded-lg' : 'px-2.5 py-1 text-xs rounded-lg';
  return (
    <form onSubmit={submit} className={sheet ? 'px-4 pb-3' : undefined}>
      {!sheet && (
        <label className="text-[10px] font-semibold uppercase tracking-wide mb-1.5 block" style={{ color: 'var(--list-summary)' }}>
          {label}
        </label>
      )}
      <input
        autoFocus
        type="text"
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        // 16 px en feuille : en dessous, iOS zoome sur le champ.
        className={`w-full rounded-lg border outline-none ${sheet ? 'text-base min-h-11 px-3' : 'text-sm px-2.5 py-1.5'}`}
        style={{ borderColor: 'var(--accent)', color: 'var(--list-title)', background: 'var(--panel-bg)' }}
      />
      {children}
      <div className={`flex gap-1.5 justify-end ${sheet ? 'mt-3' : 'mt-2'}`}>
        <button type="button" onClick={onCancel} className={`${button} transition-colors hover-tint`} style={{ color: 'var(--list-summary)' }}>
          {t('sidebar.cancel')}
        </button>
        <button type="submit" aria-busy={busy || undefined} className={`${button} font-medium`} style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}>
          {t('sidebar.rename')}
        </button>
      </div>
    </form>
  );
}
