import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUiStore, type Toast } from '../stores/uiStore';
import { prefersReducedMotion } from '../lib/reducedMotion';

/** Durée d'affichage. Plus long quand une action est proposée : il faut le
 *  temps de lire, de décider, puis d'atteindre le bouton. */
const PLAIN_MS = 3800;
const WITH_ACTION_MS = 6500;
/** Au-delà, deux phrases : le temps court ne suffit pas à les lire. */
const LONG_MESSAGE = 90;

/** Sortie plus courte que l'entrée (260 ms) : ce qui part ne retient pas. */
const EXIT_MS = 160;

/**
 * Finit d'effacer un message qui vient d'être retiré.
 *
 * Retiré du magasin, il quitte le DOM dans la même image : il arrivait en
 * glissant et partait d'un coup. Même procédé que la feuille du bas : une copie
 * inerte, posée à la place qu'il occupait (`rect`, mesuré avant le retrait),
 * s'efface puis s'en va. Elle vit hors de la région `aria-live` — une copie
 * dedans serait relue — et ne prend ni clic ni focus.
 *
 * Rien sous « mouvement réduit », ni là où `Element.animate` n'existe pas : le
 * message disparaît alors comme avant, d'un coup.
 */
function leave(row: HTMLElement, rect: DOMRect) {
  if (prefersReducedMotion() || typeof row.animate !== 'function') return;
  const ghost = row.cloneNode(true) as HTMLElement;
  ghost.setAttribute('data-leaving', '');
  ghost.setAttribute('inert', '');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.left = `${rect.left}px`;
  ghost.style.top = `${rect.top}px`;
  ghost.style.width = `${rect.width}px`;
  document.body.appendChild(ghost);
  const done = () => ghost.remove();
  ghost.animate(
    [{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(6px)' }],
    { duration: EXIT_MS, easing: 'ease-out', fill: 'forwards' },
  ).finished.then(done, done);
}

/**
 * Messages transitoires, en bas de l'écran.
 *
 * L'application n'avait aucun retour de ce type : deux bandeaux fixes (hors
 * ligne, relève) et rien d'autre. Une action réussie ne se disait jamais.
 *
 * `aria-live="polite"` et non `assertive` : ce sont des confirmations, elles
 * ne doivent pas couper la lecture en cours d'un lecteur d'écran.
 *
 * La région reste montée, vide, quand il n'y a rien : montée en même temps que
 * son premier message, elle n'était souvent pas annoncée (liveRegions.test).
 */
export default function Toaster() {
  const toasts = useUiStore((s) => s.toasts);

  return (
    <div className="toaster" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <ToastRow key={toast.id} toast={toast} />
      ))}
    </div>
  );
}

function ToastRow({ toast }: { toast: Toast }) {
  const { t } = useTranslation();
  const dismissToast = useUiStore((s) => s.dismissToast);

  // Un bandeau qui porte un avancement appartient au travail en cours : il ne
  // s'efface pas tout seul, sans quoi l'annulation d'un « tout marquer comme
  // lu » disparaîtrait de l'écran en pleine besogne.
  const working = !!toast.progress;
  // Visé (survol ou focus dedans) : il attend. Il partait au bout de 6,5 s
  // même sous le focus — l'« Annuler » d'un « Tout lu » se perdait au clavier
  // et au lecteur d'écran (WCAG 2.2.1). Relâché, il repart pour sa durée.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;
  const rowRef = useRef<HTMLDivElement>(null);

  // Un élément retiré sous le focus n'émet pas de blur : l'« Annuler » d'un
  // « Tout lu », retiré quand l'annulation affiche son résultat, laissait le
  // bandeau tenu pour toujours. Le focus n'est plus dedans : il est relâché.
  // Le retrait vient d'une mise à jour du bandeau (`toast` change d'identité).
  useEffect(() => {
    if (focused && !rowRef.current?.contains(document.activeElement)) setFocused(false);
  }, [focused, toast]);

  // Au démontage, la mesure se prend tant que le message est encore en place ;
  // la copie n'est posée qu'une fois le retrait confirmé (le mode strict rejoue
  // ce nettoyage sans rien retirer). Un message encore dans le magasin n'est
  // pas retiré : c'est la disposition qui change (rotation, fenêtre
  // redimensionnée), et le `<Toaster/>` de la nouvelle le montre déjà.
  const id = toast.id;
  useLayoutEffect(() => {
    const row = rowRef.current;
    return () => {
      if (!row) return;
      const rect = row.getBoundingClientRect();
      queueMicrotask(() => {
        if (row.isConnected || useUiStore.getState().toasts.some((t) => t.id === id)) return;
        leave(row, rect);
      });
    };
  }, [id]);

  const slow = !!toast.action || toast.message.length > LONG_MESSAGE;
  useEffect(() => {
    if (working || held) return;
    const timer = setTimeout(
      () => dismissToast(toast.id),
      slow ? WITH_ACTION_MS : PLAIN_MS
    );
    return () => clearTimeout(timer);
  }, [toast.id, toast.action, slow, working, held, dismissToast]);

  const part = toast.progress && toast.progress.total > 0
    ? Math.min(100, Math.round((toast.progress.done / toast.progress.total) * 100))
    : 0;

  return (
    <div
      ref={rowRef}
      className="toast"
      data-tone={toast.tone}
      data-stack={toast.stack ? '' : undefined}
      data-working={working ? '' : undefined}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHovered(true); }}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false); }}
    >
      <span className="toast__message">{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          className="toast__action"
          onClick={() => {
            // Une action qui rend une promesse a du travail devant elle : le
            // bandeau reste, et c'est elle qui décidera de sa suite (elle y
            // affiche son avancement, puis son résultat).
            const running = toast.action?.run();
            if (!(running instanceof Promise)) dismissToast(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      )}
      {toast.progress && (
        <div
          className="toast__progress"
          style={{ width: `${part}%` }}
          role="progressbar"
          aria-valuenow={toast.progress.done}
          aria-valuemin={0}
          aria-valuemax={toast.progress.total}
        />
      )}
      <button
        type="button"
        className="toast__close"
        onClick={() => dismissToast(toast.id)}
        aria-label={t('toast.dismiss')}
        title={t('toast.dismiss')}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
  );
}
