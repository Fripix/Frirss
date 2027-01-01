import { useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { chooseListOrder, chooseSort } from '../../lib/chooseOrder';
import { useOrderChoices, type OrderProps } from '../../hooks/useOrderChoices';
import { noFocusOnPointer } from '../../lib/pointerFocus';
import { Segmented } from '../Preferences/prefsUi';
import Popover from '../ReadingPane/Popover';

/** Ordinateur et tablette : le dernier bouton de la piste d'options, et son menu. */
export function OrderButton(props: OrderProps) {
  const { t } = useTranslation();
  const choices = useOrderChoices(props);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);
  const { label, options, value } = choices.order;
  return (
    <>
      <button
        type="button"
        onClick={(e) => setAnchor(e.currentTarget)}
        data-tip={t('app.labelValue', { label, value: options.find((o) => o.value === value)?.label })}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        {...noFocusOnPointer}
        className={`option-toggle ${anchor ? 'option-toggle--on' : ''}`}
      >
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 7.5L7.5 3m0 0L12 7.5M7.5 3v13.5m13.5 0L16.5 21m0 0L12 16.5m4.5 4.5V7.5" />
        </svg>
      </button>
      {/* Hors de la colonne, qui rogne ce qui la dépasse. */}
      {anchor && createPortal(
        <Popover anchor={anchor} onClose={close} label={label}>
          <MenuGroup {...choices.order} onPick={(v) => { close(); chooseListOrder(v); }} />
          <div className="my-1 h-px -mx-1" style={{ background: 'var(--panel-border)' }} />
          <MenuGroup {...choices.sort} onPick={(v) => { close(); chooseSort(v); }} />
        </Popover>,
        document.body,
      )}
    </>
  );
}

function MenuGroup<T extends string>({ label, value, options, inert, onPick }: {
  label: string; value: T; options: readonly { value: T; label: string }[]; inert?: boolean; onPick: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} style={{ opacity: inert ? 0.5 : undefined }}>
      <div aria-hidden="true" className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-widest" style={{ color: 'var(--list-time)' }}>
        {label}
      </div>
      {options.map((o) => {
        const checked = o.value === value;
        return (
          // `aria-disabled` et non `disabled` : les flèches du menu s'y bloqueraient.
          <button
            key={o.value}
            type="button"
            role="menuitemradio"
            aria-checked={checked}
            aria-disabled={inert || undefined}
            onClick={() => { if (!inert) onPick(o.value); }}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs text-left rounded-md transition-colors ${inert ? '' : 'hover-tint'}`}
            style={{ color: checked ? 'var(--accent)' : 'var(--list-title)', cursor: inert ? 'default' : undefined }}
          >
            <span aria-hidden="true" className="w-4 flex-shrink-0">
              {checked && (
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              )}
            </span>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Téléphone : les deux rangées de la feuille « Options », qui reste ouverte. */
export function OrderRows(props: OrderProps) {
  const { order, sort } = useOrderChoices(props);
  const divider = <div className="my-1 h-px mx-2" style={{ background: 'var(--panel-border)' }} />;
  const title = 'block mb-2 text-[15px] font-medium';
  return (
    <>
      {divider}
      <div className="px-4 py-3">
        <span aria-hidden="true" className={title} style={{ color: 'var(--list-title)' }}>{order.label}</span>
        <Segmented label={order.label} value={order.value} options={order.options} onChange={chooseListOrder} />
      </div>
      {divider}
      {/* Inerte plutôt que retirée : la feuille changerait de hauteur sous le doigt. */}
      <fieldset disabled={sort.inert} className="px-4 py-3 min-w-0" style={{ opacity: sort.inert ? 0.5 : undefined }}>
        <span aria-hidden="true" className={title} style={{ color: 'var(--list-title)' }}>{sort.label}</span>
        <Segmented label={sort.label} value={sort.value} options={sort.options} onChange={chooseSort} />
      </fieldset>
    </>
  );
}
