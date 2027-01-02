import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useReturnFocus } from '../hooks/useReturnFocus';
import { useBackLayer } from '../hooks/useAndroidBack';
import { useServerKey } from '../hooks/useOnServerChange';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

/**
 * Le temps pendant lequel la validation refuse de répondre après l'ouverture.
 *
 * Même raison que la grâce du fond de `BottomSheet` : le geste qui OUVRE ne
 * doit pas pouvoir valider. C'est exactement ce qui s'est produit dans l'issue
 * #17 — un double-clic sur « Tout lu », dont le second clic tombait sur le
 * « Confirmer ? » posé à la place du bouton.
 */
export const CONFIRM_GRACE_MS = 350;

/**
 * Une boîte ouverte entre-temps (les Préférences, lentes à charger) recouvre-t-elle
 * le déclencheur ? Lui rendre le focus le mettrait derrière son voile.
 */
function covered(opener: HTMLElement, own: HTMLElement | null): boolean {
  if (opener.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [data-floating-surface]')) return false;
  return [...document.querySelectorAll('[aria-modal="true"]')].some((m) => !own?.contains(m) && !m.closest('.article-content'));
}

interface Props {
  open: boolean;
  title: string;
  /** Le périmètre, ou ce que l'action va toucher. */
  message?: string;
  /** Un choix à faire dans la question, entre le périmètre et les boutons. */
  children?: ReactNode;
  /** Ce dont elle parle (la vue, le flux) : s'il change sous elle, elle se referme. */
  subject?: string;
  confirmLabel: string;
  /** Prévient que l'action ne pourra pas être défaite. */
  warning?: string;
  /** Action destructive (supprimer, retirer un droit) : le bouton prend la couleur de danger. */
  danger?: boolean;
  /** Peut rendre une promesse : la boîte montre alors que ça travaille jusqu'à ce qu'elle se règle. */
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

/**
 * Une question à laquelle il faut répondre, rendue PAR l'application.
 *
 * Pas `window.confirm()` : le natif ne se thème pas, ne se traduit pas, ne se
 * teste pas, et sur iOS en plein écran il affiche le domaine du site. Ici tout
 * est sous contrôle — l'apparence, les libellés, le focus de départ, et les
 * deux gardes contre le double-clic.
 *
 * Le focus part sur ANNULER : dans une question dont une réponse est
 * irréversible, la touche Entrée réflexe doit tomber du côté qui ne casse rien.
 * Et il REVIENT à ce qui l'avait avant l'ouverture : sans cela il tombait sur
 * <body>, Tab repartait du haut de la page, et dans les Préférences Échap ne
 * fermait plus le panneau. Seulement si le focus s'est perdu (sur <body> ou
 * dans la boîte), si le déclencheur existe encore et si rien ne le recouvre.
 */
export default function ConfirmDialog({ open, title, message, children, subject, confirmLabel, warning, danger, onConfirm, onCancel }: Props) {
  const { t } = useTranslation();
  const titleId = useId();
  const messageId = useId();
  const warningId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useFocusTrap(rootRef, open);
  // Ouverte depuis une feuille ou un menu qui se ferme : son déclencheur disparaît
  // avec lui, le focus remonte au bouton d'avant.
  useReturnFocus(open);
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  // Lue par l'écouteur d'Échap, qui n'est posé qu'à l'ouverture.
  const busyRef = useRef(false);
  busyRef.current = busy;
  // La question vaut pour le serveur où elle a été posée : elle garde un numéro
  // de flux ou un nom, que l'autre FreshRSS a souvent aussi. Le serveur changé
  // dessous (lien d'article, ⌘K), valider supprimait chez l'autre. Pendant le
  // travail elle reste : supprimer le serveur actif le change.
  const about = `${useServerKey()} ${subject ?? ''}`;
  const askedAbout = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!open) askedAbout.current = null;
    else if (askedAbout.current === null) askedAbout.current = about;
    else if (askedAbout.current !== about && !busyRef.current) onCancel();
    // `onCancel` change à chaque rendu ; seul ce dont on parle compte.
  }, [open, about]); // eslint-disable-line react-hooks/exhaustive-deps
  // Android : le retour annule, comme Échap — et comme lui, il ne ferme rien
  // pendant le travail (la boîte revient alors à son entrée d'historique,
  // `HistoryLayers.onPop`).
  useBackLayer(open, () => {
    if (busyRef.current) return false;
    onCancel();
  });

  useEffect(() => {
    if (!open) { setArmed(false); setBusy(false); return; }
    const opener = document.activeElement as HTMLElement | null;
    const root = rootRef.current;
    cancelRef.current?.focus({ preventScroll: true });
    const timer = setTimeout(() => setArmed(true), CONFIRM_GRACE_MS);
    return () => {
      clearTimeout(timer);
      const now = document.activeElement;
      const lost = !now || now === document.body || !!root?.contains(now);
      if (lost && opener && opener !== document.body && opener.isConnected && !covered(opener, root)) opener.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      // Pendant le travail, Échap ne ferme rien — ni la boîte, ni ce qui est
      // derrière elle : la touche est retenue ici dans les deux cas.
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (!busyRef.current) onCancel();
    }
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, onCancel]);

  if (!open) return null;

  async function handleConfirm() {
    if (!armed || busy) return;
    const done = onConfirm();
    if (!(done instanceof Promise)) return;
    // Le travail a commencé : la boîte reste, elle montre qu'il tourne, et
    // elle n'accepte plus rien. Ce qui s'affiche est le travail — pas son
    // objet : annoncer ici ce qu'on pourra défaire parlerait d'un filet avant
    // même que l'action soit faite.
    setBusy(true);
    try { await done; } finally { setBusy(false); }
  }

  return createPortal(
    // Le fond est désarmé pendant la même grâce que la validation : le second
    // clic d'un double-clic sur le déclencheur y tombait et annulait aussitôt.
    <div ref={rootRef} className="confirm-dialog-root" onClick={busy || !armed ? undefined : onCancel} role="presentation">
      <div className="confirm-dialog__backdrop" />
      <div
        className="confirm-dialog"
        role={danger ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby={titleId}
        // Le focus part sur « Annuler », après eux : sans ce lien, un lecteur
        // d'écran ne lit que le titre.
        aria-describedby={[message && messageId, warning && warningId].filter(Boolean).join(' ') || undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="confirm-dialog__title">{title}</h2>
        {message && <p id={messageId} className="confirm-dialog__message">{message}</p>}
        {children && <fieldset disabled={busy}>{children}</fieldset>}
        {warning && <p id={warningId} className="confirm-dialog__warning">{warning}</p>}
        <div className="confirm-dialog__actions">
          <button type="button" ref={cancelRef} className="confirm-dialog__cancel" onClick={onCancel} disabled={busy}>
            {t('dialog.cancel')}
          </button>
          <button
            type="button"
            className={danger ? 'confirm-dialog__confirm confirm-dialog__confirm--danger' : 'confirm-dialog__confirm'}
            onClick={handleConfirm}
            disabled={busy}
            // Pendant la grâce il refuse de répondre : il le montre (estompé)
            // et le dit, au lieu de rester muet sous le doigt. Pas `disabled` :
            // il garde sa place dans l'ordre de tabulation.
            aria-disabled={armed ? undefined : true}
            aria-busy={busy}
          >
            {busy && (
              <svg className="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
            )}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
