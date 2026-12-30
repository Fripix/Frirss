import { useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import BottomSheet from '../../BottomSheet';
import Popover from '../../ReadingPane/Popover';

/**
 * Un réglage en oui / non d'une ligne : son mot, avec une coche et du vert
 * quand il est allumé. `own` : réglé sur cette ligne (couleur pleine) ; sinon
 * la ligne suit ce qui est au-dessus (couleur pâle).
 */
export function SettingToggle({ word, name, title, on, own, inert, onToggle }: {
  /** Ce qui est écrit : le nom court du réglage. */
  word: string;
  /** Nom accessible : le mot écrit, puis la ligne. */
  name: string;
  /** Ce que vaut le réglage et d'où il vient, puis ce qu'il fait. */
  title: string;
  on: boolean; own: boolean; inert?: boolean; onToggle: () => void;
}) {
  return (
    <button
      type="button" role="switch" aria-checked={on} aria-label={name} title={title} aria-disabled={inert || undefined}
      data-own={own || undefined} onClick={onToggle} className="ai-routing__toggle"
    >
      {on && <svg className="ai-routing__tick" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3.2} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>}
      <span data-word={word}>{word}</span>
    </button>
  );
}

/**
 * Le choix de l'IA d'une ligne : un bouton qui porte la valeur en toutes
 * lettres et ouvre la liste — en popover sous le bouton à la souris, en
 * feuille du bas au doigt, les deux rendus par portail sous `<body>` (le
 * tiroir mobile rognerait un `fixed` rendu ici).
 *
 * `own` : la ligne a sa propre valeur (texte de titre, demi-gras) ; sinon elle
 * suit ce qui est au-dessus (gris).
 */
export interface Choice<T> { value: T; label: string; disabled?: boolean }

export function ChoicePicker<T extends string | number | boolean | null>({ name, menuLabel, text, own, choices, value, touch, onPick }: {
  /** Nom accessible du bouton : il dit la ligne, le réglage ET la valeur. */
  name: string;
  /** Titre de la liste : le réglage et la ligne. */
  menuLabel: string;
  text: ReactNode; own: boolean; choices: Choice<T>[]; value: T; touch: boolean;
  onPick: (value: T) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
    // Le focus revient d'où il est parti, choix fait ou non.
    ref.current?.focus();
  };
  // Fermer d'abord : un choix peut ouvrir une confirmation, qui prend le focus.
  const choose = (v: T) => {
    close();
    if (v !== value) onPick(v);
  };

  const rowClass = `flex items-center gap-2 w-full text-left rounded-md ${touch ? 'sheet-row px-4 text-[15px]' : 'px-3 py-1.5 text-[13px] hover-tint'}`;
  // Comme `TranslateMenu` : des `menuitemradio` dans le popover, de simples
  // boutons (`aria-current`) dans la feuille, qui est une boîte de dialogue.
  // Un choix inerte est `aria-disabled` et non `disabled` : il reste
  // atteignable aux flèches du popover, qui sinon s'y bloqueraient.
  const rows = choices.map((c) => {
    const checked = c.value === value;
    return (
      <button
        key={String(c.value)} type="button" className={rowClass}
        style={{ color: 'var(--list-title)', opacity: c.disabled ? 0.5 : undefined, cursor: c.disabled ? 'default' : undefined }}
        role={touch ? undefined : 'menuitemradio'}
        aria-checked={touch ? undefined : checked}
        aria-current={touch && checked ? 'true' : undefined}
        aria-disabled={c.disabled || undefined}
        onClick={() => { if (!c.disabled) choose(c.value); }}
      >
        <span aria-hidden="true" className="w-3.5 flex-shrink-0">
          {checked && <svg className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>}
        </span>
        <span className="min-w-0 [overflow-wrap:anywhere]">{c.label}</span>
      </button>
    );
  });

  return (
    <>
      <button
        ref={ref} type="button" aria-label={name} title={name}
        aria-haspopup={touch ? 'dialog' : 'menu'} aria-expanded={open} data-own={own || undefined}
        onClick={() => setOpen(true)}
        className="ai-routing__pick prefs-tap-row hover-tint"
      >
        <span className="truncate">{text}</span>
        <ChevronDown />
      </button>
      {open && (touch
        ? <BottomSheet open onClose={close} title={menuLabel}>{rows}</BottomSheet>
        : createPortal(<Popover anchor={ref.current} onClose={close} label={menuLabel}>{rows}</Popover>, document.body))}
    </>
  );
}

function ChevronDown() {
  return <svg className="w-3 h-3 flex-shrink-0" fill="none" viewBox="0 0 16 16" stroke="currentColor" strokeWidth={2} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M4 6l4 4 4-4" /></svg>;
}
