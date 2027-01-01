import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/*
 * Le nom d'une icône, affiché dès que la souris arrive dessus.
 *
 * L'infobulle du navigateur (`title`) attend environ une seconde et ne se
 * règle pas. Un élément qui porte `data-tip="…"` reçoit celle-ci à la place :
 * un seul composant, monté une fois, écoute le document — pas d'enveloppe
 * autour de chaque bouton. Il se monte à la racine de l'app, à côté des toasts :
 * en `position: fixed` hors de tout parent qui la rognerait, la bulle n'a pas
 * besoin de portail — et ce n'est pas une couche à fermer par « Retour ».
 *
 * Souris seulement : un toucher émet lui aussi un `mouseover`, et la bulle
 * resterait affichée après la tape. Le nom accessible reste l'`aria-label` de
 * l'élément ; la bulle est masquée aux lecteurs d'écran pour ne pas le doubler.
 */

/** Durée pendant laquelle un `mouseover` est tenu pour l'écho d'un toucher. */
const TOUCH_ECHO_MS = 800;
const GAP = 6;
const MARGIN = 8;

interface Tip {
  text: string;
  anchor: DOMRect;
}

export default function HoverTip() {
  const [tip, setTip] = useState<Tip | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const bubble = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let lastTouch = -Infinity;
    let current: Element | null = null;
    const hide = () => { current = null; setTip(null); };

    function onOver(e: MouseEvent) {
      if (performance.now() - lastTouch < TOUCH_ECHO_MS) return;
      const el = (e.target as Element | null)?.closest?.('[data-tip]') ?? null;
      if (el === current) return;
      const text = el?.getAttribute('data-tip');
      if (!el || !text) { hide(); return; }
      current = el;
      // Mesurée depuis la gauche : la place de la bulle d'avant la pliait au bord.
      setPos(null);
      setTip({ text, anchor: el.getBoundingClientRect() });
    }
    function onOut(e: MouseEvent) {
      if (!current) return;
      const to = e.relatedTarget as Node | null;
      if (to && current.contains(to)) return;
      hide();
    }
    const onTouch = () => { lastTouch = performance.now(); hide(); };

    document.addEventListener('mouseover', onOver);
    document.addEventListener('mouseout', onOut);
    document.addEventListener('mousedown', hide);
    document.addEventListener('keydown', hide);
    document.addEventListener('touchstart', onTouch, { passive: true });
    window.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    return () => {
      document.removeEventListener('mouseover', onOver);
      document.removeEventListener('mouseout', onOut);
      document.removeEventListener('mousedown', hide);
      document.removeEventListener('keydown', hide);
      document.removeEventListener('touchstart', onTouch);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, []);

  // Placée une fois mesurée : sous l'élément, centrée, ramenée dans l'écran ;
  // au-dessus quand la place manque en bas.
  useLayoutEffect(() => {
    if (!tip || !bubble.current) { setPos(null); return; }
    const { width, height } = bubble.current.getBoundingClientRect();
    const a = tip.anchor;
    const left = Math.min(Math.max(MARGIN, a.left + a.width / 2 - width / 2), window.innerWidth - width - MARGIN);
    const below = a.bottom + GAP;
    const top = below + height > window.innerHeight - MARGIN ? a.top - GAP - height : below;
    setPos({ left, top });
  }, [tip]);

  if (!tip) return null;
  return (
    <div
      ref={bubble}
      className="hover-tip"
      aria-hidden="true"
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden' }}
    >
      {tip.text}
    </div>
  );
}
