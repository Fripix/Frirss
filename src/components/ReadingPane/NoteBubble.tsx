import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { placeBeside, MENU_MARGIN } from '../../lib/clampToViewport';
import { useFloatingLayer } from '../../hooks/useFloatingLayer';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useOpeningClick } from '../../hooks/useOpeningClick';

/** Une note de bas de page, à côté de son appel : la lecture ne quitte pas sa ligne. */
export default function NoteBubble({ anchor, html, onClose }: { anchor: HTMLElement; html: string; onClose: () => void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const echo = useOpeningClick();
  useFloatingLayer(true, onClose);
  useFocusTrap(ref, true);
  // Mise en place avant la peinture. Jamais `visibility: hidden` en attendant :
  // un navigateur refuse le focus à un élément caché, et Tab passait derrière la bulle.
  const [pos, setPos] = useState<CSSProperties>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const m = box.getBoundingClientRect();
    const a = anchor.getBoundingClientRect();
    // Centrée sur l'appel, au milieu d'une ligne : `placeBeside` aligne des bords droits.
    setPos(placeBeside({ top: a.top, bottom: a.bottom, right: a.left + a.width / 2 + m.width / 2 }, { w: m.width, h: m.height, vw: window.innerWidth, vh: window.innerHeight }));
    box.focus({ preventScroll: true });
  }, [anchor]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  return createPortal(
    <>
      <div className="fixed inset-0 z-[60]" onClick={onClose} aria-hidden="true" {...echo} />
      <div
        ref={ref}
        role="dialog"
        aria-label={t('readingPane.note')}
        tabIndex={-1}
        data-floating-surface
        className="anchored-menu fixed z-[61] rounded-lg px-4 py-3 shadow-xl overflow-y-auto outline-none text-sm leading-relaxed"
        style={{
          ...pos, background: 'var(--panel-bg)', border: '1px solid var(--panel-border)', color: 'var(--reading-text)',
          width: 'max-content', maxWidth: `min(360px, calc(100vw - ${2 * MENU_MARGIN}px))`,
        }}
        dir="auto"
        {...echo}
      >
        {/* `article-content` à l'intérieur seulement : les raccourcis ignorent une boîte qui la porte (`useKeyboardNav`). */}
        <div className="article-content note-bubble" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </>,
    document.body,
  );
}
