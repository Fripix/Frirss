import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useFloatingLayer } from '../hooks/useFloatingLayer';
import { useOpeningClick } from '../hooks/useOpeningClick';
import { useKeyboardInset } from '../hooks/useKeyboardInset';
import { prefersReducedMotion } from '../lib/reducedMotion';
import { createVelocityTracker, releaseDuration, rubberBand, swipeOutcome } from '../lib/swipeGesture';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  /** Change quand la feuille montre autre chose : le second toucher d'un double toucher est alors ignoré. */
  content?: unknown;
  children: ReactNode;
}

/**
 * Fenêtre de grâce du fond, en ms — à peu près la durée de l'animation
 * d'entrée de la feuille (`sheetSlideUp`). Sur iOS, lever le doigt après
 * l'appui long qui ouvre la feuille émet un clic de compatibilité aux
 * coordonnées du doigt : il tombe sur le fond de la feuille qui vient de
 * s'ouvrir sous lui, et la refermait aussitôt. Personne ne peut viser
 * volontairement le fond avant que la feuille soit arrivée — tout clic sur le
 * fond dans cette fenêtre est un écho du geste qui l'a ouverte, pas une
 * demande de fermeture. Échap et les boutons de la feuille ne sont pas
 * concernés : seul le clic sur le fond est retardé.
 */
const BACKDROP_GRACE_MS = 300;

/** Durée de la sortie, en ms, quand la feuille se ferme sans avoir été lancée. */
const EXIT_MS = 200;
/** Course du doigt à partir de laquelle le sens du geste est décidé. */
const DECIDE_PX = 8;
/** Hauteur de repli quand la feuille n'est pas mesurable (jamais à l'écran). */
const FALLBACK_HEIGHT = 300;

/**
 * Nombre de contacts tactiles actuellement posés sur l'écran. Tenu à jour au
 * niveau du module — un seul jeu d'écouteurs, jamais réinstallé à chaque
 * ouverture de feuille — pour que n'importe quelle instance puisse savoir,
 * dès son ouverture, si un doigt est déjà sur l'écran.
 */
let activeTouchCount = 0;
function trackActiveTouches(e: Event) {
  const touches = (e as TouchEvent).touches;
  if (touches) activeTouchCount = touches.length;
}
if (typeof document !== 'undefined') {
  document.addEventListener('touchstart', trackActiveTouches, { capture: true, passive: true });
  document.addEventListener('touchend', trackActiveTouches, { capture: true, passive: true });
  document.addEventListener('touchcancel', trackActiveTouches, { capture: true, passive: true });
}

/**
 * Laisse une copie de la feuille finir de descendre, puis l'enlève.
 *
 * Rien sous « mouvement réduit », ni là où `Element.animate` n'existe pas : la
 * feuille disparaît alors comme avant, d'un coup.
 */
function leave(root: HTMLElement, ms: number) {
  if (prefersReducedMotion() || typeof root.animate !== 'function') return;
  const ghost = root.cloneNode(true) as HTMLElement;
  const sheet = ghost.querySelector<HTMLElement>('.bottom-sheet');
  const veil = ghost.querySelector<HTMLElement>('.bottom-sheet__backdrop');
  if (!sheet) return;
  // Plus une boîte : ni clic, ni focus, ni annonce.
  ghost.setAttribute('data-leaving', '');
  ghost.setAttribute('inert', '');
  ghost.setAttribute('aria-hidden', 'true');
  for (const name of ['role', 'aria-modal', 'aria-label']) sheet.removeAttribute(name);
  document.body.appendChild(ghost);

  // La courbe commune des panneaux, lue où elle est écrite (`:root`).
  const easing = getComputedStyle(document.documentElement).getPropertyValue('--ease-drawer').trim() || 'ease-out';
  const from = sheet.style.transform || 'translateY(0px)';
  veil?.animate([{ opacity: getComputedStyle(veil).opacity }, { opacity: 0 }], { duration: ms, easing: 'ease', fill: 'forwards' });
  const done = () => ghost.remove();
  sheet.animate([{ transform: from }, { transform: 'translateY(100%)' }], { duration: ms, easing, fill: 'forwards' })
    .finished.then(done, done);
}

/**
 * Feuille glissant depuis le bas, pour les menus du format mobile.
 *
 * Le motif existait déjà — le menu d'étiquettes du volet de lecture le posait
 * à la main, avec les animations `sheetSlideUp` / `backdropFadeIn` — mais les
 * menus d'options s'ouvraient, eux, en liste ancrée sous leur icône : donc en
 * HAUT de l'écran, hors de portée du pouce, avec des rangées de 13 px. Une
 * seule implémentation ici, utilisée par les trois.
 *
 * Échap ferme, le fond et la poignée aussi, et le retour d'Android (`useFloatingLayer`) ; le
 * contenu ne propage pas le clic.
 *
 * Armement du fond : pourquoi attendre le lever du doigt qui a ouvert la
 * feuille. L'appui long qui déclenche l'ouverture tient le doigt posé
 * pendant que la feuille glisse à l'écran ; iOS n'émet son clic de
 * compatibilité (celui que la grâce doit absorber) qu'au moment où ce doigt
 * se lève — pas à l'ouverture. Compter la grâce depuis l'ouverture suppose
 * donc que le lever suit de près, ce qui n'est vrai que si l'appui est bref :
 * dès que l'utilisateur garde le doigt posé une seconde de plus, le clic
 * d'écho arrive largement après la fenêtre et referme la feuille aussitôt
 * ouverte — le bug observé « la plupart du temps ». La seule garantie fiable
 * est différente : si un doigt est déjà sur l'écran à l'ouverture, c'est
 * forcément lui qui vient de l'ouvrir, donc on n'arme le fond qu'après SON
 * lever (`touchend`/`touchcancel`), et on ne compte la grâce qu'à partir de
 * là. Sans contact actif à l'ouverture (tape, clavier), rien ne change : la
 * grâce est comptée depuis l'ouverture, comme avant.
 *
 * Sortie : la feuille redescend par où elle est arrivée au lieu de disparaître
 * d'un coup (`leave`). La plupart des appelants la démontent en fermant, et
 * vident son contenu du même geste : c'est donc une COPIE de ce qui était à
 * l'écran qui finit de descendre (`data-leaving`), inerte et sans rôle, pendant
 * que React a déjà tout rendu à l'application.
 *
 * Glisser pour fermer : la feuille suit le doigt vers le bas (et résiste vers
 * le haut) ; tirée de plus d'un quart de sa hauteur, ou lancée d'un coup vif,
 * elle se ferme. Pas quand son contenu a défilé, ni vers le haut quand une
 * liste sous le doigt peut encore défiler : le geste est alors à elle.
 *
 * Clavier ouvert sur un champ de la feuille : elle se pose dessus
 * (`useKeyboardInset`), et défile dans la place qui reste.
 */
export default function BottomSheet({ open, onClose, title, content, children }: BottomSheetProps) {
  const { t } = useTranslation();
  const armed = useRef(false);
  // Le second toucher d'un double toucher tombe sur la feuille qui monte : il n'y choisit rien.
  const echo = useOpeningClick(open, content);
  // Android : le retour ferme la feuille, elle seule (M-08).
  useFloatingLayer(open, onClose);
  const sheetRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const keyboard = useKeyboardInset(rootRef, open);

  // Décalage sous le doigt pendant un glisser, et durée de la sortie.
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [pullHeight, setPullHeight] = useState(FALLBACK_HEIGHT);
  const exitMs = useRef(EXIT_MS);
  const speed = useRef(createVelocityTracker()).current;

  // À la fermeture — `open` repassé à faux, ou feuille démontée — ce qui était
  // à l'écran finit de descendre. Le nœud vient d'être retiré du document,
  // mais il est intact : c'est lui qu'on copie. Vérifié une micro-tâche plus
  // tard : le double montage du mode strict rejoue ce nettoyage alors que la
  // feuille est toujours là.
  useLayoutEffect(() => {
    if (!open) return;
    exitMs.current = EXIT_MS;
    setDragY(0);
    const root = rootRef.current;
    return () => {
      if (!root) return;
      const ms = exitMs.current;
      queueMicrotask(() => { if (!root.isConnected) leave(root, ms); });
    };
  }, [open]);

  // Glisser pour fermer. Écouteurs natifs : `touchmove` doit pouvoir appeler
  // `preventDefault` (passive: false), ce que React ne permet pas.
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  useEffect(() => {
    const el = sheetRef.current;
    if (!el || !open) return;
    let start: { y: number; x: number; decided: boolean; active: boolean; offset: number; scrollers: HTMLElement[] } | null = null;
    let travel = 0;
    const height = () => el.offsetHeight || FALLBACK_HEIGHT;

    /**
     * Les blocs qui défilent sous le doigt, de lui jusqu'à la feuille
     * comprise : une liste de la feuille (`max-h-[40vh]`, les 28 langues de
     * « Traduire en… »), ou la feuille elle-même en paysage. Ne regarder que
     * la feuille rendait ces listes immobiles (campagne 1.11.2, R1).
     */
    function scrollersUnder(target: EventTarget | null): HTMLElement[] {
      const found: HTMLElement[] = [];
      for (let node = target instanceof Element ? target : null; node; node = node.parentElement) {
        if (node instanceof HTMLElement && node.scrollHeight > node.clientHeight + 1) {
          const overflow = getComputedStyle(node).overflowY;
          if (overflow === 'auto' || overflow === 'scroll') found.push(node);
        }
        if (node === el) break;
      }
      return found;
    }

    function onStart(e: TouchEvent) {
      const scrollers = scrollersUnder(e.target);
      // Contenu défilé : le geste vers le bas le fait remonter, il est à lui.
      if (e.touches.length !== 1 || el!.scrollTop > 0 || scrollers.some((n) => n.scrollTop > 0)) { start = null; return; }
      speed.reset();
      travel = 0;
      start = { y: e.touches[0].clientY, x: e.touches[0].clientX, decided: false, active: false, offset: 0, scrollers };
    }
    function onMove(e: TouchEvent) {
      if (!start || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - start.y;
      const dx = e.touches[0].clientX - start.x;
      if (!start.decided) {
        if (Math.abs(dy) < DECIDE_PX && Math.abs(dx) < DECIDE_PX) return;
        start.decided = true;
        // Vers le haut, un contenu qui peut encore défiler le fait défiler :
        // le geste est à lui. Sinon la feuille résiste, comme avant.
        const contentScrolls = dy < 0 && start.scrollers.some((n) => n.scrollTop + n.clientHeight < n.scrollHeight - 1);
        start.active = Math.abs(dy) > Math.abs(dx) && !contentScrolls;
        start.offset = dy;   // la feuille part de sa place, sans saut
        if (!start.active) return;
      }
      if (!start.active) return;
      e.preventDefault();
      travel = dy - start.offset;
      speed.add(e.touches[0].clientY, performance.now());
      setDragging(true);
      setPullHeight(height());
      setDragY(travel > 0 ? travel : rubberBand(travel, height()));
    }
    function onEnd() {
      const s = start;
      start = null;
      if (!s?.active) return;
      const velocity = speed.velocity(performance.now());
      const h = height();
      setDragging(false);
      if (swipeOutcome({ dx: travel, width: h, velocity, ratio: 0.25 }) === 1) {
        // Le temps de finir la descente à la vitesse du doigt.
        exitMs.current = releaseDuration(h - travel, velocity, 160, 250);
        closeRef.current();
      } else {
        setDragY(0);
      }
    }
    function onCancel() {
      if (!start?.active) { start = null; return; }
      start = null;
      setDragging(false);
      setDragY(0);
    }

    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd, { passive: true });
    el.addEventListener('touchcancel', onCancel, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onCancel);
    };
  }, [open, speed]);
  useFocusTrap(sheetRef, open);

  useEffect(() => {
    armed.current = false;
    if (!open) return;

    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    function arm() {
      graceTimer = setTimeout(() => {
        armed.current = true;
      }, BACKDROP_GRACE_MS);
    }

    if (activeTouchCount === 0) {
      arm();
    } else {
      // Un doigt est encore posé : c'est l'appui long qui vient d'ouvrir la
      // feuille. On attend son lever avant de compter la grâce.
      document.addEventListener('touchend', arm, { once: true, capture: true });
      document.addEventListener('touchcancel', arm, { once: true, capture: true });
    }

    return () => {
      if (graceTimer) clearTimeout(graceTimer);
      document.removeEventListener('touchend', arm, true);
      document.removeEventListener('touchcancel', arm, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    }
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  function onBackdropClick() {
    // Pas encore armé : écho du geste d'ouverture, ignoré (voir plus haut).
    if (!armed.current) return;
    onClose();
  }

  // Relâchée sans être fermée, la feuille revient à sa place.
  const settle = dragging || prefersReducedMotion() ? 'none' : `${EXIT_MS}ms`;

  return createPortal(
    <div ref={rootRef} className="bottom-sheet-root" onClick={(e) => e.stopPropagation()} role="presentation" {...echo}>
      {/* Pendant un glisser, le voile s'éclaircit avec la feuille qui descend. C'est lui
          qui ferme, pas ce qui le contient avec la feuille : du texte sélectionné à la
          souris et relâché dehors y envoie son clic, et la saisie était perdue. */}
      <div
        className="bottom-sheet__backdrop"
        onClick={onBackdropClick}
        style={{ opacity: dragY > 0 ? Math.max(0, 1 - dragY / pullHeight) : 1, transitionDuration: settle }}
      />
      <div
        ref={sheetRef}
        className="bottom-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{
          transform: `translateY(${dragY}px)`, transitionDuration: settle,
          // 24 px au-dessus : le voile reste à portée du doigt. App installée sur iPhone :
          // cette hauteur comprend la barre d'état, la feuille s'arrête dessous.
          ...(keyboard ? { bottom: keyboard.bottom, maxHeight: `calc(${keyboard.height}px - max(24px, 8px + env(safe-area-inset-top, 0px)))` } : {}),
        }}
      >
        {/* Poignée : elle dit d'où vient la feuille, et par où elle repart
            quand on la tire. Un bouton, comme sur iOS : un lecteur d'écran ne
            sait pas la tirer, et rien d'autre ne nommait la fermeture. */}
        <button type="button" className="bottom-sheet__grip" aria-label={t('app.close')} onClick={() => onClose()} />
        {/* `h2` comme le titre d'une confirmation : un `h3` sans `h2` au-dessus
            sautait un niveau (axe). Le style tient à la classe, pas au niveau. */}
        {title && <h2 className="bottom-sheet__title">{title}</h2>}
        {children}
        {/* Zone de l'indicateur d'accueil. */}
        <div style={{ paddingBottom: 'env(safe-area-inset-bottom)' }} />
      </div>
    </div>,
    document.body
  );
}
