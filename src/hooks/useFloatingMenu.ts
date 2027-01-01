import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { clampToViewport, MENU_MARGIN } from '../lib/clampToViewport';
import { absorbOutsideTap } from '../lib/outsideTap';
import { useMenuKeys } from './useMenuKeys';
import { useMenuResize } from './useMenuResize';
import { repeatsLastClick } from './useOpeningClick';
import { useFloatingLayer } from './useFloatingLayer';

/**
 * Un menu posé au point du clic dans la barre latérale (flux, catégorie) :
 * place, clavier, et ce qui le ferme. `locked` : une boîte est ouverte
 * par-dessus, clic et Échap sont à elle.
 */
export function useFloatingMenu({ x, y, onClose, locked = false }: {
  x: number; y: number; onClose: () => void; locked?: boolean;
}): { menuRef: RefObject<HTMLDivElement | null>; style: CSSProperties } {
  const menuRef = useRef<HTMLDivElement>(null);
  useMenuKeys(menuRef);
  useMenuResize(menuRef); // un rendu de plus suffit : le menu se replace à chacun
  // Lu par l'écouteur de clic extérieur, posé une seule fois : pendant la
  // confirmation, la boîte vit hors du menu, et un clic dedans ne le ferme pas.
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  // Android : le retour ferme le menu, pas le tiroir dessous (M-08). Pendant
  // « Se désabonner ? », la boîte pousse sa propre couche par-dessus.
  useFloatingLayer(true, () => {
    if (lockedRef.current) return false;
    onClose();
  });

  // Fermeture au clic en dehors. `pointerdown` et non `mousedown` : au doigt,
  // iOS n'émet pas de `mousedown` avant le `click`, si bien qu'une tape à côté
  // laissait le menu ouvert.
  useEffect(() => {
    function handleClick(e: Event) {
      // Le second clic d'un double-clic sur « Renommer » tombait sous le menu, devenu plus petit.
      if (lockedRef.current || repeatsLastClick(e as PointerEvent)) return;
      if (!menuRef.current || menuRef.current.contains(e.target as Node)) return;
      absorbOutsideTap(e);
      onClose();
    }
    // Échap ferme dans tous les états : la garde de `useKeyboardNav` se tait
    // tant que le menu est ouvert (`data-floating-surface`), et seul le champ
    // de renommage écoutait la touche. Capture + stopPropagation : un seul
    // effet par pression.
    // Pendant la confirmation, Échap appartient à la boîte : elle le refuse
    // tant qu'elle travaille, et cet écouteur, posé avant le sien sur le même
    // nœud, la refermait quand même en pleine requête.
    function handleKey(e: KeyboardEvent) {
      if (lockedRef.current) return;
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
    }
    document.addEventListener('pointerdown', handleClick);
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('pointerdown', handleClick);
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [onClose]);

  // Position ramenée dans la fenêtre APRÈS mesure : la hauteur dépend du mode
  // (menu, renommage, confirmation) et la largeur du plus long libellé traduit.
  // À chaque rendu : le motif d'un nom refusé, « Retirer la couleur » agrandissent
  // le menu sans changer de mode, et ses boutons passaient sous le bord.
  // `useLayoutEffect` corrige avant la peinture, donc sans saut visible.
  const [pos, setPos] = useState({ left: x, top: y });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- une place inchangée ne redemande pas de rendu
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const next = clampToViewport({
      x, y, w: r.width, h: r.height,
      vw: window.innerWidth, vh: window.innerHeight,
    });
    setPos((now) => (now.left === next.left && now.top === next.top ? now : next));
  });

  // Rendu par portail sous <body>, comme le menu des articles : sur mobile le
  // tiroir est `fixed`, transformé (glissement) et `overflow: hidden`, donc un
  // `position: fixed` rendu dedans s'ancre au tiroir et s'y rogne. Le menu
  // recalé sur la fenêtre (320 px) allait de 76 à 312 px dans un tiroir de
  // 272 px : les sélecteurs à droite des lignes « Article complet auto » et
  // « Ordre de ce flux » étaient coupés (iPhone, 2026-10-14). `max-content`
  // rend la largeur indépendante de `left`, donc la mesure du recalage vaut
  // pour la position finale ; le plafond garde une marge de chaque côté.
  const style: CSSProperties = {
    position: 'fixed', left: pos.left, top: pos.top, zIndex: 100,
    background: 'var(--panel-bg)', border: '1px solid var(--panel-border)',
    borderRadius: '10px', boxShadow: '0 8px 24px rgba(0,0,0,0.18)',
    width: 'max-content', minWidth: '236px', maxWidth: `calc(100vw - ${2 * MENU_MARGIN}px)`,
    // Téléphone couché : plus haut que l'écran, il défile. « Se désabonner » était dessous.
    maxHeight: `calc(100dvh - ${2 * MENU_MARGIN}px)`, overflowX: 'hidden', overflowY: 'auto', overscrollBehavior: 'contain',
  };
  return { menuRef, style };
}
