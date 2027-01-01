import { useState, useRef, useEffect, useLayoutEffect, type ReactNode } from 'react';
import { placeBeside } from '../../lib/clampToViewport';
import { useMenuKeys } from '../../hooks/useMenuKeys';
import { useFloatingLayer } from '../../hooks/useFloatingLayer';
import { useOpeningClick } from '../../hooks/useOpeningClick';

const ITEMS = '[role="menuitem"], [role="menuitemradio"]';

/**
 * Menu ancré sous son déclencheur (au-dessus faute de place, jamais dessus :
 * `placeBeside`), ramené dans la fenêtre, fermé par Échap,
 * clic extérieur ou redimensionnement (pas celui du clavier virtuel, qui ne
 * change que la hauteur pendant la saisie du filtre). Flèches haut/bas entre
 * les éléments.
 *
 * `header` (un champ de filtre) se pose AU-DESSUS du `role="menu"` — un champ
 * de saisie n'est pas un enfant permis d'un menu. Avec lui, le focus part dans
 * le champ ; Flèche bas entre dans la liste, Flèche haut depuis le premier
 * élément y revient, et Tab passe du champ à la liste au lieu de fermer.
 * Sans lui, Tab ferme le menu.
 */
export default function Popover({ anchor, onClose, children, header, label }: {
  anchor: HTMLElement | null; onClose: () => void; children: ReactNode; header?: ReactNode; label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Flèches et focus de départ : ceux de Popover (qui connaît son champ de
  // filtre). Le hook n'ajoute que le retour du focus au déclencheur.
  useMenuKeys(ref);
  // Android (tablette) : le retour ferme le menu, lui seul (M-08).
  useFloatingLayer(true, onClose);
  // Le second clic d'un double-clic sur le déclencheur ne choisit ni ne ferme rien.
  const echo = useOpeningClick();
  const [pos, setPos] = useState<ReturnType<typeof placeBeside>>({ left: 0, top: 0 });
  // Largeur à l'ouverture : voir le `resize` plus bas.
  const openWidth = useRef(window.innerWidth);

  useLayoutEffect(() => {
    const box = ref.current;
    if (!anchor || !box) return;
    const r = anchor.getBoundingClientRect();
    const m = box.getBoundingClientRect();
    // Aligné sur le bord droit du déclencheur : il vit à droite de l'en-tête.
    setPos(placeBeside(r, { w: m.width, h: m.height, vw: window.innerWidth, vh: window.innerHeight }));
    (box.querySelector<HTMLElement>('[data-popover-header] input') ?? box.querySelector<HTMLElement>(ITEMS))?.focus();
  }, [anchor]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
      const filter = ref.current?.querySelector<HTMLElement>('[data-popover-header] input') ?? null;
      const items = Array.from(ref.current?.querySelectorAll<HTMLElement>(ITEMS) ?? []);
      const active = document.activeElement as HTMLElement | null;
      if (e.key === 'Tab') {
        if (!filter) { onClose(); return; }
        // Deux arrêts : le champ et la liste, dans les deux sens.
        e.preventDefault();
        (active === filter ? items[0] ?? filter : filter).focus();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (filter && active === filter) {
        if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); items[0].focus(); }
        return;
      }
      if (!items.length) return;
      e.preventDefault();
      const i = items.indexOf(active as HTMLElement);
      if (e.key === 'ArrowUp' && i === 0 && filter) { filter.focus(); return; }
      const next = i < 0
        ? (e.key === 'ArrowDown' ? 0 : items.length - 1)
        : (e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length);
      items[next].focus();
    };
    // Fenêtre redimensionnée, tournée : la position ne vaut plus, le menu se
    // ferme. Sauf le clavier virtuel d'un écran tactile (pointeur grossier),
    // ouvert pour le champ de filtre, qui ne fait que raccourcir la fenêtre :
    // sur une tablette Android tenue à l'horizontale (disposition bureau), le
    // menu de traduction se refermait aussitôt ouvert. Une fenêtre
    // d'ordinateur raccourcie ferme toujours le menu.
    const onResize = () => {
      const active = document.activeElement;
      const typing = active instanceof HTMLInputElement && !!ref.current?.contains(active);
      const touch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
      if (touch && typing && window.innerWidth === openWidth.current) return;
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
  }, [onClose]);

  // Trop haut pour l'écran : la liste défile, le champ de filtre reste en vue.
  const scroll = pos.maxHeight === undefined ? '' : 'min-h-0 overflow-y-auto';
  const boxClass = 'anchored-menu fixed z-[61] min-w-[180px] max-w-[min(280px,calc(100vw-16px))] rounded-lg p-1 shadow-xl';
  const boxStyle = { ...pos, background: 'var(--panel-bg)', border: '1px solid var(--panel-border)' };

  return (
    <>
      <div className="fixed inset-0 z-[60]" onClick={onClose} aria-hidden="true" {...echo} />
      {header ? (
        <div ref={ref} className={`${boxClass} ${scroll && 'flex flex-col'}`} style={boxStyle} data-floating-surface {...echo}>
          <div data-popover-header>{header}</div>
          <div role="menu" aria-label={label} className={scroll}>{children}</div>
        </div>
      ) : (
        <div ref={ref} role="menu" aria-label={label} className={`${boxClass} ${scroll}`} style={boxStyle} data-floating-surface {...echo}>
          {children}
        </div>
      )}
    </>
  );
}
