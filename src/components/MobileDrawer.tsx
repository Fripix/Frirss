import { useRef, useEffect, useState, useCallback, type ReactNode, type TouchEvent as ReactTouchEvent } from 'react';
import { prefersReducedMotion } from '../lib/reducedMotion';
import { createVelocityTracker, swipeOutcome } from '../lib/swipeGesture';

interface DrawerTouch {
  startX?: number;
  startY?: number;
  decided?: boolean;
  active?: boolean;
  /** Course du doigt quand le sens du geste a été décidé : le tiroir part de
   *  sa place au lieu de sauter de ces quelques pixels. */
  offset?: number;
}

interface MobileDrawerProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  width?: number;
}

/**
 * iOS-style sidebar drawer.
 * - Slides in from the left with dark backdrop
 * - Interactive close: swipe left follows finger
 * - Backdrop opacity tracks drawer position
 * - Close via: backdrop tap, swipe left (dragged a third of the way, or a
 *   quick flick), Escape
 */
export default function MobileDrawer({ open, onClose, children, width = 280 }: MobileDrawerProps) {
  const drawerRef = useRef<HTMLElement>(null);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const touchRef = useRef<DrawerTouch>({});
  const speed = useRef(createVelocityTracker()).current;

  // Lock body scroll
  useEffect(() => {
    if (open) document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, [open]);

  // Reset drag on open/close
  useEffect(() => {
    setDragX(0);
    setDragging(false);
  }, [open]);

  // La page derrière est `inert` tant que le tiroir est ouvert (`App.tsx`) : le
  // bouton qui l'a ouvert perd le focus, et le retrouve à la fermeture, sauf si
  // le geste l'a déjà posé ailleurs.
  // Lu pendant le rendu qui ouvre : une fois `inert` posé, il est trop tard.
  const openerRef = useRef<Element | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) openerRef.current = document.activeElement;
  wasOpen.current = open;
  useEffect(() => {
    if (!open) return;
    const drawer = drawerRef.current;
    return () => {
      // La liste retire son bouton tant que le tiroir est ouvert, et en remet un
      // autre : c'est lui, reconnu à son nom.
      let opener = openerRef.current;
      const name = opener?.getAttribute('aria-label');
      if (opener && !opener.isConnected && name) {
        opener = [...document.querySelectorAll('button[aria-label]')].find((b) => b.getAttribute('aria-label') === name) ?? null;
      }
      const lost = !document.activeElement || document.activeElement === document.body || drawer?.contains(document.activeElement);
      if (lost && opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  // Escape key
  useEffect(() => {
    if (!open) return;
    // Pas un Échap déjà traité : les Préférences s'ouvrent par-dessus le
    // tiroir sans le fermer, et une seule pression fermait les deux.
    // Ni une boîte modale ouverte au-dessus (son propre Échap la ferme, et son
    // écouteur peut passer après celui-ci). Pas celles du corps d'un article :
    // DOMPurify garde `aria-modal`, et une newsletter embarquée suffisait.
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const modals = document.querySelectorAll('[aria-modal="true"]');
      if ([...modals].some((m) => !m.closest('.article-content'))) return;
      onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // ── Touch handlers (via native listener for passive:false) ───────
  const handleTouchStart = useCallback((e: ReactTouchEvent<HTMLDivElement>) => {
    const x = e.touches[0].clientX;
    speed.reset();
    touchRef.current = {
      startX: x,
      startY: e.touches[0].clientY,
      decided: false,
      active: false,
    };
  }, [speed]);

  useEffect(() => {
    const el = drawerRef.current;
    if (!el || !open) return;

    function handleMove(e: TouchEvent) {
      const t = touchRef.current;
      if (t.startX === undefined || t.startY === undefined) return;

      const dx = e.touches[0].clientX - t.startX;
      const dy = e.touches[0].clientY - t.startY;

      if (!t.decided) {
        if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
          t.decided = true;
          t.active = Math.abs(dx) > Math.abs(dy);
          t.offset = dx;
        }
        return;
      }
      if (!t.active) return;

      e.preventDefault();
      speed.add(e.touches[0].clientX, performance.now());
      setDragX(Math.min(0, dx - (t.offset ?? 0))); // Only leftward
      setDragging(true);
    }

    el.addEventListener('touchmove', handleMove, { passive: false });
    return () => el.removeEventListener('touchmove', handleMove);
  }, [open, speed]);

  const handleTouchEnd = useCallback(() => {
    if (!dragging) { touchRef.current = {}; return; }

    // Tiré de plus d'un tiers, ou lancé d'un coup vif vers la gauche.
    const closes = swipeOutcome({
      dx: dragX, width, velocity: speed.velocity(performance.now()), ratio: 0.35, minTravel: 20,
    }) === -1;
    if (closes) onClose();
    setDragX(0);
    setDragging(false);
    touchRef.current = {};
  }, [dragging, dragX, width, onClose, speed]);

  // iOS reprend le contact (`touchcancel`) : rien n'est décidé, le tiroir
  // revient. Sans cela il restait à moitié tiré, et la tape suivante dedans le
  // refermait.
  const handleTouchCancel = useCallback(() => {
    setDragX(0);
    setDragging(false);
    touchRef.current = {};
  }, []);

  // ── Computed styles ──────────────────────────────────────────────
  const progress = open ? Math.max(0, 1 + dragX / width) : 0; // 1 = fully open

  // These durations are inline styles, so no `@media (prefers-reduced-motion)`
  // rule can reach them — the preference has to be read in JS.
  const reduced = prefersReducedMotion();
  const transition = dragging || reduced
    ? 'none'
    : 'transform 0.28s var(--ease-drawer), opacity 0.28s ease';
  // L'ombre part une fois le tiroir hors de l'écran : fermé, elle débordait
  // sur la liste.
  const drawerTransition = transition === 'none' ? transition : `${transition}, box-shadow 0s linear ${open ? '0s' : '0.28s'}, visibility 0s linear ${open ? '0s' : '0.28s'}`;
  // Fermés, le voile et le tiroir sont masqués pour de bon une fois sortis :
  // Safari sur iPhone teinte la bande de l'heure d'après ce qui touche le bord
  // de l'écran, et un tiroir seulement poussé dehors y gardait la couleur du
  // thème d'avant.
  const visibility = open ? 'visible' : 'hidden';

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-50"
        style={{
          background: 'rgba(0,0,0,0.5)',
          opacity: open ? (dragging ? progress : 1) : 0,
          pointerEvents: open ? 'auto' : 'none',
          visibility,
          transition: dragging || reduced ? 'none' : `opacity 0.28s ease, visibility 0s linear ${open ? '0s' : '0.28s'}`,
        }}
        onClick={onClose}
      />
      {/* Drawer — un `aside`, comme la barre latérale du bureau : sans repère,
          son contenu (en-tête, boutons du bas) était hors de toute région. */}
      <aside
        ref={drawerRef}
        className={`fixed top-0 left-0 h-full z-50 overflow-hidden edge-r-inner${open ? ' shadow-2xl' : ''}`}
        style={{
          // L'encoche d'un téléphone couché s'ajoute, elle ne se prend pas sur
          // la place des flux.
          width: `calc(${width}px + var(--edge-l, 0px))`,
          transform: open
            ? `translateX(${dragging ? dragX : 0}px)`
            : `translateX(calc(-${width}px - var(--edge-l, 0px)))`,
          visibility,
          transition: drawerTransition,
          pointerEvents: open ? 'auto' : 'none',
        }}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
        inert={!open}
      >
        {children}
      </aside>
    </>
  );
}
