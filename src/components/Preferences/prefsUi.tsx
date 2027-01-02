import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type InputHTMLAttributes, type ReactNode } from 'react';
import { useThemeStore } from '../../stores/themeStore';
import { contrastRatio } from '../../lib/readableText';
import { UNFOLD } from './prefsFold';

/**
 * Briques communes du panneau Préférences.
 *
 * Trois niveaux de titre, et pas un de plus :
 * - `h2` : le nom de la section, posé par `Preferences` en tête de chaque page ;
 * - `PrefHeading` (`h3`) : une sous-partie. C'est elle que la navigation de
 *   gauche liste sous la section ouverte (attribut `data-pref-sub`), et vers
 *   laquelle un clic fait défiler. Une sous-partie qui n'est pas rendue (compte
 *   SSO sans mot de passe, bloc réservé à l'admin) disparaît donc d'elle-même
 *   de la navigation : la liste est lue dans la page, pas recopiée à côté ;
 * - `PrefGroupTitle` (`h4`) : un groupe à l'intérieur d'une sous-partie.
 *
 * Les anciens titres en capitales grises de 11 px étaient le texte le plus
 * petit et le plus pâle de la page : la hiérarchie se fait maintenant par la
 * taille, la graisse et l'espace au-dessus des titres.
 */

export function PrefHeading({ children, navLabel, action, tag, id }: {
  children: ReactNode;
  /** Libellé dans la navigation, quand le titre porte plus que son nom (un compteur). */
  navLabel?: string;
  /** Une action discrète alignée à droite du titre (« Tout réafficher »…). */
  action?: ReactNode;
  /** Une courte précision accolée au titre (« Sur ordinateur »). */
  tag?: string;
  id?: string;
}) {
  const heading = (
    <h3
      id={id}
      data-pref-sub=""
      data-pref-label={navLabel}
      tabIndex={-1}
      className="prefs-h3 flex items-baseline gap-2 min-w-0 outline-none"
    >
      <span className="min-w-0" data-pref-title="">{children}</span>
      {tag && <span className="prefs-tag">{tag}</span>}
    </h3>
  );
  if (!action) return heading;
  return (
    <div className="prefs-h3-row flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      {heading}
      <div className="min-w-0">{action}</div>
    </div>
  );
}

export function PrefGroupTitle({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h4 id={id} className="prefs-h4">
      {children}
    </h4>
  );
}

/** Le texte d'aide d'une sous-partie, sous son titre. */
export function PrefIntro({ children }: { children: ReactNode }) {
  return <p className="prefs-intro">{children}</p>;
}

/**
 * Un bloc de réglages : un cadre, des lignes séparées par un filet. Les
 * réglages d'une même sous-partie se lisent ensemble ; l'œil n'a plus à
 * deviner où s'arrête un réglage et où commence le suivant.
 */
export function PrefCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`prefs-card ${className}`}>{children}</div>;
}

/**
 * Une ligne de réglage : libellé et aide à gauche, commande à droite. Avec
 * `stacked`, la commande passe sous le texte (contrôles segmentés, champs) :
 * à 320 px, trois choix côte à côte ne tiennent pas à droite d'un libellé.
 */
export function PrefRow({ label, hint, control, stacked, disabled, labelFor, hintId }: {
  label: ReactNode;
  hint?: ReactNode;
  control: ReactNode;
  stacked?: boolean;
  disabled?: boolean;
  /** Relie le libellé à un champ (`<label htmlFor>`). */
  labelFor?: string;
  hintId?: string;
}) {
  const Label = labelFor ? 'label' : 'span';
  const text = (
    <span className="min-w-0 flex-1" style={{ opacity: disabled ? 0.5 : 1 }}>
      <Label htmlFor={labelFor} className="prefs-label block">{label}</Label>
      {hint && <span id={hintId} className="prefs-hint block">{hint}</span>}
    </span>
  );
  if (stacked) {
    return (
      <div className="prefs-row select-none">
        {text}
        <div className="mt-2.5">{control}</div>
      </div>
    );
  }
  return (
    <div className="prefs-row flex items-start justify-between gap-4 select-none">
      {text}
      <span className="prefs-row-control flex-shrink-0 mt-0.5">{control}</span>
    </div>
  );
}

/**
 * Une partie repliée, fermée au départ : un bouton à chevron, et son contenu
 * dessous. Ce qu'on règle rarement (38 couleurs, un jeton) ne s'étale plus sous
 * ce qu'on règle souvent. Le contenu reste monté (`prefsFold.ts`).
 */
export function PrefFold({ label, hint, value, lead, action, below, children, onToggle }: {
  label: string;
  hint?: string;
  /** L'état en un mot, à droite (« enregistré »). */
  value?: string;
  /** Un aperçu sous le libellé (les couleurs du thème). */
  lead?: ReactNode;
  /** Le geste écrit en toutes lettres, pour une partie que le seul chevron ne montrait pas. */
  action?: { open: string; close: string };
  /** Dans le même cadre, sous le bouton : reste visible une fois replié. */
  below?: ReactNode;
  children: ReactNode;
  onToggle?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  // Avant la peinture : une section qui s'ouvre sur un réglage replié envoie
  // l'événement dans son propre effet de mise en page, dès le premier rendu.
  useLayoutEffect(() => {
    const el = body.current;
    const unfold = () => setOpen(true);
    el?.addEventListener(UNFOLD, unfold);
    return () => el?.removeEventListener(UNFOLD, unfold);
  }, []);
  return (
    <div>
      <div className="prefs-card">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => { setOpen(!open); onToggle?.(!open); }}
          className="w-full flex items-center justify-between gap-3 px-3 py-2 min-h-[44px] text-left transition-colors hover-tint"
          style={{ outlineOffset: -2 }} // le cadre rogne ce qui dépasse
        >
          <span className="min-w-0">
            <span className="prefs-label block">{label}</span>
            {hint && <span className="prefs-hint block">{hint}</span>}
            {lead}
          </span>
          <span
            className={`flex items-center gap-2 flex-shrink-0 text-[13px] ${action ? 'px-3 py-1.5 rounded-md font-medium' : ''}`}
            style={action
              ? { color: 'var(--list-title)', background: 'var(--accent-glow)', border: '1px solid var(--accent)' }
              : { color: 'var(--list-summary)' }}
          >
            {value}
            {action && (open ? action.close : action.open)}
            <svg className={`w-3 h-3 transition-transform ${action ? (open ? '-rotate-90' : 'rotate-90') : open ? 'rotate-90' : 'rtl:rotate-180'}`} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
            </svg>
          </span>
        </button>
        {below}
      </div>
      <div ref={body} id={id} data-pref-fold="" hidden={!open} className="pt-3">{children}</div>
    </div>
  );
}

/**
 * Choix exclusif en segments. Des boutons simples (rôle radio) : un clic
 * compte toujours, sans la double sélection d'un vrai groupe de radios.
 *
 * Largeurs égales tant que les mots y tiennent. Un mot long (« Nieprzeczytane »,
 * « Veröffentlichungsdatum ») prend sa largeur sur ses voisins, et à 320 px
 * passe à la ligne : jamais de `min-w-0` ici, il débordait de son bouton.
 */
export function Segmented<T extends string>({ label, value, options, onChange, className = '' }: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  const id = useId();
  return (
    <div
      id={id}
      className={`flex flex-wrap gap-1 p-0.5 rounded-lg ${className}`}
      role="radiogroup"
      aria-label={label}
      style={{ background: 'var(--panel-header-bg)', border: '1px solid var(--panel-border)' }}
    >
      {options.map((opt) => {
        const selected = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(opt.value)}
            className="flex-1 px-3 py-1.5 text-[13px] font-medium rounded-md transition-colors"
            style={{
              background: selected ? 'var(--accent)' : 'transparent',
              color: selected ? 'var(--on-accent)' : 'var(--list-title)',
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Un curseur. Chromium peint lui-même la partie vide, et la fait presque noire
 * dès que l'accent est clair : elle se voyait plus que la partie choisie. La
 * piste est donc dessinée ici (`.prefs-range`, `index.css`). WebKit et Chromium
 * n'ont pas d'accroche pour la partie remplie : sa longueur passe par `--fill`.
 *
 * Bordures foncées (thème à fort contraste, ou réglé ainsi) : pleine de leur
 * couleur, la partie vide redeviendrait la plus voyante. Elle reste alors
 * claire, cernée du filet (`data-hollow`).
 */
export function RangeInput({ min, max, value, className = '', ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'min' | 'max' | 'value' | 'style'> & {
  min: number; max: number; value: number | string;
}) {
  const hollow = useThemeStore((s) => contrastRatio(s.theme.colors['panel-border'], s.theme.colors['panel-bg']) >= 3);
  const share = max > min ? Math.min(1, Math.max(0, (Number(value) - min) / (max - min))) : 0;
  return (
    <input
      {...rest} type="range" min={min} max={max} value={value}
      data-hollow={hollow || undefined}
      className={`prefs-range accent-[var(--accent)] ${className}`}
      style={{ '--fill': Number.isFinite(share) ? share : 0 } as CSSProperties}
    />
  );
}
