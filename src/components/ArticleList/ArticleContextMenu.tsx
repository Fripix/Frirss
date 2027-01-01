import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { Article } from '../../types';
import { listTitle } from '../../lib/articleTitle';
import BottomSheet from '../BottomSheet';
import { canShare } from '../../lib/shareArticle';
import { articleMenuItems, type ArticleMenuItem, type ArticleMenuKind } from '../../lib/articleMenu';
import { clampToViewport, MENU_MARGIN } from '../../lib/clampToViewport';
import { absorbOutsideTap } from '../../lib/outsideTap';
import { useMenuKeys } from '../../hooks/useMenuKeys';
import { useFloatingLayer } from '../../hooks/useFloatingLayer';
import { useMenuResize } from '../../hooks/useMenuResize';

/**
 * Icônes du menu — retouche visuelle décidée avec le propriétaire.
 *
 * Chaque entrée reprend le MÊME tracé SVG que le même geste sur une ligne
 * d'article (`ArticleActions.tsx` / `ReadingPane.tsx`) : on ne fabrique pas un
 * second vocabulaire pour désigner la même action. Les deux marquages de
 * plage n'ont pas d'icône existante : ils reprennent le ✓ de « Marquer lu »,
 * accompagné d'un chevron directionnel — elles doivent se lire comme des
 * variantes de « Marquer lu », pas comme des actions étrangères. Les groupes
 * scale/stroke-width des sous-tracés compensent la mise à l'échelle, pour
 * garder un trait visuellement proche des 1.75 px des icônes simples.
 */
function ArticleMenuIcon({ kind }: { kind: ArticleMenuKind }) {
  switch (kind) {
    case 'openSource':
      return (
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
        </svg>
      );
    case 'toggleRead':
      return (
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      );
    case 'markAboveRead':
    case 'markBelowRead':
      return (
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <g transform="translate(-1,5) scale(0.72)">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M5 13l4 4L19 7" />
          </g>
          <g transform="translate(9,-3) scale(0.62)">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2.6}
              d={kind === 'markAboveRead' ? 'M12 19V5m0 0l-6 6m6-6l6 6' : 'M12 5v14m0 0l-6-6m6 6l6-6'}
            />
          </g>
        </svg>
      );
    case 'toggleStar':
      return (
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z" />
        </svg>
      );
    case 'toggleReadLater':
      return (
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      );
    case 'labels':
      return (
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 6h.008v.008H6V6z" />
        </svg>
      );
    case 'share':
      return (
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 8.25H7.5a2.25 2.25 0 00-2.25 2.25v9a2.25 2.25 0 002.25 2.25h9a2.25 2.25 0 002.25-2.25v-9a2.25 2.25 0 00-2.25-2.25H15m0-3l-3-3m0 0l-3 3m3-3V15" />
        </svg>
      );
    case 'copyLink':
      return (
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 100 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186l9.566-5.314m-9.566 7.5l9.566 5.314m0 0a2.25 2.25 0 103.935 2.186 2.25 2.25 0 00-3.935-2.186zm0-12.814a2.25 2.25 0 103.933-2.185 2.25 2.25 0 00-3.933 2.185z" />
        </svg>
      );
  }
}

/** Largeur de la colonne d'icône : fixe, pour que les libellés s'alignent. */
const ICON_COLUMN: CSSProperties = {
  width: 20, height: 20, flex: '0 0 20px',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
};

interface ArticleContextMenuProps {
  article: Article;
  isReadLater: boolean;
  /** `canMarkAllRead(filter)` : porte jusqu'ici le refus de Favoris et À lire
   * plus tard — une entrée qui ne fait rien est plus déroutante qu'une entrée
   * absente. */
  canMarkRange: boolean;
  /** Réglage « Confirmer avant de tout marquer comme lu » (`uiStore`) : les
   * deux marquages de plage le respectent, comme le bouton « Tout lu ». */
  /** Point d'ouverture, en coordonnées de fenêtre (ignoré en feuille du bas). */
  x: number;
  y: number;
  /** Téléphone : feuille du bas. Ailleurs : menu flottant. */
  sheet: boolean;
  onClose: () => void;
  onOpenSource: () => void;
  onToggleRead: () => void;
  /** Marquage de plage (au-dessus/en dessous) : une seule prop, direction en paramètre —
   * la correspondance entrée→direction vit ici, là où ce fichier la teste, plutôt que
   * dans deux littéraux câblés côté appelant et jamais vérifiés. */
  onMarkRange: (direction: 'above' | 'below') => void;
  onToggleStar: () => void;
  onToggleReadLater: () => void;
  /** Ouvre la liste des étiquettes à la place du menu. */
  onLabels: () => void;
  onCopyLink: () => void;
  /** Appelé dans le clic même : `navigator.share` exige le geste. */
  onShare: () => void;
}

/**
 * Menu contextuel d'un article — clic droit, touche Menu, appui long.
 * Spec : docs/superpowers/specs/2026-09-13-article-context-menu-design.md
 *
 * Boutons simples, pas `role="menu"` : aucun menu de l'application ne l'a, et ce
 * rôle promet une navigation aux flèches qu'on ne fournit pas.
 * Le menu flottant est rendu dans un portail : un ancêtre transformé (les
 * animations de la liste) rendrait sinon `position: fixed` relatif à lui.
 */
export default function ArticleContextMenu({
  article, isReadLater, canMarkRange, x, y, sheet,
  onClose, onOpenSource, onToggleRead, onMarkRange,
  onToggleStar, onToggleReadLater, onLabels, onCopyLink, onShare,
}: ArticleContextMenuProps) {
  const { t } = useTranslation();
  const items = articleMenuItems(article, isReadLater, canMarkRange, canShare());
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  const actions: Record<ArticleMenuKind, () => void> = {
    openSource: onOpenSource,
    toggleRead: onToggleRead,
    markBelowRead: () => onMarkRange('below'),
    markAboveRead: () => onMarkRange('above'),
    toggleStar: onToggleStar,
    toggleReadLater: onToggleReadLater,
    labels: onLabels,
    copyLink: onCopyLink,
    share: onShare,
  };
  // Le menu n'interroge plus : il transmet. La question, quand le réglage la
  // demande, est posée par la LISTE, dans la même boîte de dialogue que le
  // bouton « Tout lu ». Un « Confirmer ? » posé ici se validait au second clic
  // d'un double-clic — le défaut de l'issue #17, à l'identique.
  const run = (kind: ArticleMenuKind) => {
    actions[kind]();
    onClose();
  };
  const labelFor = (item: (typeof items)[number]): string => t(item.labelKey);
  // Icône secondaire : plus aucune entrée du menu ne change d'état sur place
  // depuis que la confirmation est passée dans la boîte de dialogue.
  const iconColorFor = (_item: ArticleMenuItem): string => 'var(--list-summary)';
  // Un filet ne sépare que deux entrées de groupes DIFFÉRENTS — jamais à
  // l'intérieur d'un même groupe, et jamais avant la première entrée.
  const needsDividerBefore = (item: ArticleMenuItem, index: number): boolean =>
    index > 0 && items[index - 1].group !== item.group;
  const divider = <div className="article-menu-divider" style={{ height: 1, margin: '4px 0', background: 'var(--panel-border)' }} />;

  // Menu flottant : fermeture au `pointerdown` extérieur — pas `mousedown`, qu'iOS
  // n'émet pas avant le clic — à Échap, et à Tab (motif ARIA du menu) : Tab
  // en sortait sans le fermer, le menu restait affiché, les raccourcis coupés
  // (surface flottante), et le focus partait dans la barre latérale. Le focus
  // revient à ce qui l'avait (`useMenuKeys`). La feuille du bas gère les siens.
  useEffect(() => {
    if (sheet) return;
    function onPointerDown(e: Event) {
      if (!menuRef.current || menuRef.current.contains(e.target as Node)) return;
      absorbOutsideTap(e);
      onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        onClose();
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [sheet, onClose]);

  const resized = useMenuResize(menuRef);
  // Replacé dans la fenêtre APRÈS mesure : la largeur dépend du plus long libellé
  // traduit. `useLayoutEffect` corrige avant la peinture, sans saut visible.
  useLayoutEffect(() => {
    if (sheet) return;
    const el = menuRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos(clampToViewport({
      x, y, w: r.width, h: r.height,
      vw: window.innerWidth, vh: window.innerHeight,
    }));
  }, [sheet, x, y, items.length, resized]);

  // Menu flottant seulement (la feuille du bas n'a pas de `menuRef`) : ouvert
  // au clavier (touche Menu), il doit rester utilisable au clavier — focus sur
  // la première entrée, flèches, focus rendu à la fermeture (`useMenuKeys`).
  useMenuKeys(menuRef);
  // Android (tablette) : le retour ferme le menu flottant. La feuille du bas
  // porte sa propre couche.
  useFloatingLayer(!sheet, onClose);

  if (sheet) {
    return (
      <BottomSheet open onClose={onClose} title={listTitle(article, t)}>
        {items.map((item, index) => (
          <Fragment key={item.kind}>
            {needsDividerBefore(item, index) && divider}
            <button
              type="button"
              onClick={() => run(item.kind)}
              className="sheet-row w-full flex items-center gap-3 px-4 py-2.5 text-left font-medium transition-colors hover-tint"
              style={{ color: 'var(--list-title)' }}
            >
              <span aria-hidden="true" style={{ ...ICON_COLUMN, color: iconColorFor(item) }}>
                <ArticleMenuIcon kind={item.kind} />
              </span>
              {labelFor(item)}
            </button>
          </Fragment>
        ))}
      </BottomSheet>
    );
  }

  const style: CSSProperties = {
    position: 'fixed', left: pos.left, top: pos.top, zIndex: 100,
    background: 'var(--panel-bg)', border: '1px solid var(--panel-border)',
    borderRadius: '10px', boxShadow: '0 8px 24px rgba(0,0,0,0.18)',
    minWidth: '200px', maxHeight: `calc(100dvh - ${2 * MENU_MARGIN}px)`,
    overflowX: 'hidden', overflowY: 'auto', overscrollBehavior: 'contain',
  };

  return createPortal(
    <div ref={menuRef} style={style} className="py-1" data-floating-surface>
      {items.map((item, index) => (
        <Fragment key={item.kind}>
          {needsDividerBefore(item, index) && divider}
          <button
            type="button"
            onClick={() => run(item.kind)}
            className="context-menu-item w-full flex items-center gap-2.5 px-3 py-2 text-xs text-left transition-colors hover-tint"
            style={{ color: 'var(--list-title)' }}
          >
            <span aria-hidden="true" style={{ ...ICON_COLUMN, color: iconColorFor(item) }}>
              <ArticleMenuIcon kind={item.kind} />
            </span>
            {labelFor(item)}
          </button>
        </Fragment>
      ))}
    </div>,
    document.body,
  );
}
