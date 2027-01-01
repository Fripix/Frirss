import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { Article } from '../types';
import { useFeedStore } from '../stores/feedStore';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { useMenuKeys } from '../hooks/useMenuKeys';
import { useFloatingLayer } from '../hooks/useFloatingLayer';
import { repeatsLastClick } from '../hooks/useOpeningClick';
import { clampToViewport } from '../lib/clampToViewport';
import { absorbOutsideTap } from '../lib/outsideTap';
import { nameOf, nameOwners, takenBy } from '../lib/labelNames';
import { normalizeForSearch } from '../lib/searchMatch';
import { isCoarsePointer } from '../lib/swatchPopover';
import { userLabelsOf } from '../lib/userLabels';
import BottomSheet from './BottomSheet';
import NameRefusal from './NameRefusal';
import { useMenuResize } from '../hooks/useMenuResize';

interface LabelPickerProps {
  /** L'article À JOUR : les cases suivent ses étiquettes. */
  article: Article;
  open: boolean;
  onClose: () => void;
  /** Ordinateur : coin haut gauche de la liste, en coordonnées de la fenêtre. */
  at: { x: number; y: number };
  /** Le bouton qui ouvre la liste : un clic dessus n'est pas un clic dehors. */
  triggerRef?: RefObject<HTMLElement | null>;
}

/**
 * Les étiquettes d'un article, à cocher, sous le champ qui les trouve et qui en
 * crée une : liste flottante sur ordinateur, feuille du bas ailleurs. Ouverte
 * par le bouton du volet de lecture (`LabelMenu`) et par le menu d'un article
 * de la liste.
 */
export default function LabelPicker({ article, open, onClose, at, triggerRef }: LabelPickerProps) {
  const { t } = useTranslation();
  const { labels, loadLabels, toggleArticleLabel, categoryIds, folderIds } = useFeedStore();
  const [newLabel, setNewLabel] = useState('');
  // Hauteur minimale de la liste une fois le champ utilisé, jusqu'à la fermeture :
  // elle ne saute pas à chaque lettre.
  const [minHeight, setMinHeight] = useState<string | undefined>(undefined);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    setNewLabel('');
    setMinHeight(undefined);
  }
  const dropdownRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  useMenuKeys(dropdownRef, open);
  const isMobile = useBreakpoint() !== 'desktop';
  // À la souris, prêt à écrire. Pas au doigt (un iPad couché a cette disposition
  // aussi) : le clavier virtuel s'ouvrirait. Après `useMenuKeys`, qui a retenu à
  // qui rendre le focus.
  useEffect(() => {
    if (open && !isMobile && !isCoarsePointer()) fieldRef.current?.focus({ preventScroll: true });
  }, [open, isMobile]);
  // Android : le retour ferme la liste déroulante (la feuille du bas, au
  // format mobile, porte sa propre couche) (M-08).
  useFloatingLayer(open && !isMobile, onClose);

  // Relue à chaque ouverture, pas seulement vide : la liste n'est sinon relue
  // qu'au démarrage et au retour sur l'onglet, et un appareil resté affiché
  // proposait une étiquette supprimée ailleurs — la cocher la recréait sur
  // FreshRSS. La liste connue reste affichée pendant la relecture ; les comptes
  // ne sont redemandés que pour une étiquette nouvelle.
  useEffect(() => {
    if (open) void loadLabels({ newCountsOnly: true });
  }, [open, loadLabels]);

  // Ordinateur : un clic dehors ferme. La liste vit dans un portail : un clic
  // sur elle, ou sur son bouton, n'est pas dehors.
  useEffect(() => {
    if (!open || isMobile) return;
    function handleClick(e: MouseEvent) {
      // Ouverte par le menu d'un article, elle n'est pas sous le pointeur : un
      // double-clic sur l'entrée la refermait.
      if (repeatsLastClick(e)) return;
      const node = e.target as Node;
      if (triggerRef?.current?.contains(node) || dropdownRef.current?.contains(node)) return;
      absorbOutsideTap(e);
      onClose();
    }
    // Échap ferme aussi : la liste coupe les raccourcis tant qu'elle est ouverte
    // (`data-floating-surface`), donc plus rien d'autre n'écouterait la touche.
    // Capture + stopPropagation, comme Popover : un seul effet par pression
    // (Échap ne quitte pas aussi le mode Focus).
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
    }
    document.addEventListener('pointerdown', handleClick);
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('pointerdown', handleClick);
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [open, isMobile, onClose, triggerRef]);

  // Lock body scroll when mobile sheet is open
  useEffect(() => {
    if (open && isMobile) document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, [open, isMobile]);

  const resized = useMenuResize(dropdownRef);
  // Replacée dans la fenêtre après mesure, avant la peinture : ouverte depuis
  // le bas de la liste d'articles, elle sortirait de l'écran.
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  useLayoutEffect(() => {
    const r = dropdownRef.current?.getBoundingClientRect();
    if (!open || isMobile || !r) return;
    setPos(clampToViewport({ x: at.x, y: at.y, w: r.width, h: r.height, vw: window.innerWidth, vh: window.innerHeight }));
  }, [open, isMobile, at.x, at.y, labels.length, resized]);

  const articleLabels = userLabelsOf(article, categoryIds, folderIds);

  // Un nom de catégorie (même vide) est refusé, et dit : FreshRSS ignorait
  // l'étiquette, la case se cochait sans rien enregistrer (L-14). Le nom
  // d'une étiquette existante, quelle que soit sa casse, pose celle-ci.
  const newName = newLabel.trim();
  const clash = takenBy(newName, nameOwners({ labels, categoryIds, folderIds }));
  const refusalId = `label-refusal-${article.id}`;
  const query = normalizeForSearch(newName);
  const found = query ? labels.filter((l) => normalizeForSearch(nameOf(l.id)).includes(query)) : labels;

  // « À lire plus tard » est un nom pris sans être dans la liste.
  const missing = !!query && !found.length && !clash;

  function handleType(value: string) {
    const list = listRef.current;
    if (!minHeight && list) setMinHeight(`${list.offsetHeight}px`);
    if (list) list.scrollTop = 0;
    setNewLabel(value);
  }

  async function handleAddNew(e: FormEvent) {
    e.preventDefault();
    if (!newName || clash === 'category') return;
    const existing = labels.find((l) => nameOf(l.id).toLowerCase() === newName.toLowerCase());
    const labelId = existing?.id ?? `user/-/label/${newName}`;
    if (!articleLabels.includes(labelId)) await toggleArticleLabel(article, labelId);
    setNewLabel('');
  }

  // Shared label list rendering
  const labelSize = isMobile ? 'px-4 py-3 text-sm' : 'px-3 py-1.5 text-xs';
  const checkSize = isMobile ? 'w-5 h-5' : 'w-4 h-4';
  const checkIcon = isMobile ? 'w-3.5 h-3.5' : 'w-3 h-3';

  function renderLabelList() {
    return (
      <>
        <form
          onSubmit={handleAddNew}
          className={isMobile ? 'px-4 py-3' : 'px-3 py-2'}
          style={{ borderBottom: '1px solid var(--panel-border)' }}
        >
          <div className="flex gap-1.5">
          <input
            ref={fieldRef}
            type="text"
            value={newLabel}
            onChange={(e) => handleType(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowDown' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              listRef.current?.querySelector('button')?.focus();
            }}
            aria-invalid={clash === 'category' || undefined}
            aria-describedby={refusalId}
            aria-label={t('readingPane.findLabel')}
            placeholder={t('readingPane.findLabel')}
            className={`flex-1 ${isMobile ? 'text-sm px-3 py-2' : 'text-xs px-2 py-1'} rounded border outline-none`}
            style={{
              borderColor: 'var(--panel-border)',
              color: 'var(--list-title)',
              background: 'var(--panel-bg)',
            }}
            onFocus={(e) => e.target.style.borderColor = 'var(--accent)'}
            onBlur={(e) => e.target.style.borderColor = 'var(--panel-border)'}
          />
          <button
            type="submit"
            disabled={!newName || clash === 'category'}
            aria-label={t('app.create')}
            className={`${isMobile ? 'p-2' : 'p-1'} rounded transition-colors disabled:opacity-30`}
            style={{ color: 'var(--accent)' }}
          >
            <svg className={`${isMobile ? 'w-5 h-5' : 'w-4 h-4'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
            </svg>
          </button>
          </div>
          <NameRefusal id={refusalId} issue={clash === 'category' ? 'category' : null} name={newName}
            className={isMobile ? 'text-xs' : ''} />
        </form>

        <div ref={listRef} className={`overflow-y-auto py-1 ${isMobile ? 'max-h-[50vh]' : 'max-h-48'}`} style={{ minHeight }}>
          <p role="status" className={`break-words ${missing ? `px-3 py-2 ${isMobile ? 'text-sm' : 'text-xs'}` : ''}`} style={{ color: 'var(--list-summary)' }}>
            {missing && t('readingPane.labelMissing', { name: newName })}
          </p>
          {!query && labels.length === 0 && articleLabels.length === 0 && (
            <p className={`px-3 py-2 ${isMobile ? 'text-sm' : 'text-xs'}`} style={{ color: 'var(--list-summary)' }}>
              {t('preferences.labels.noLabels')}
            </p>
          )}
          {found.map((tag) => {
            const isActive = articleLabels.includes(tag.id);
            const name = nameOf(tag.id);
            return (
              <button
                key={tag.id}
                aria-pressed={isActive}
                onClick={() => toggleArticleLabel(article, tag.id)}
                className={`w-full flex items-center gap-2 ${labelSize} transition-colors hover-tint`}
                style={{ color: 'var(--list-title)' }}
              >
                <span
                  className={`${checkSize} rounded flex items-center justify-center flex-shrink-0`}
                  style={{
                    border: isActive ? 'none' : '1.5px solid var(--panel-border)',
                    background: isActive ? 'var(--accent)' : 'transparent',
                    color: 'var(--on-accent)',
                  }}
                >
                  {isActive && (
                    <svg className={checkIcon} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  )}
                </span>
                <span dir="auto" className="truncate">{name}</span>
              </button>
            );
          })}
        </div>
      </>
    );
  }

  if (isMobile) {
    return (
      <BottomSheet open={open} onClose={onClose} title={t('readingPane.labels')}>
        {renderLabelList()}
      </BottomSheet>
    );
  }

  return open ? createPortal(
    <div
      ref={dropdownRef}
      data-floating-surface
      tabIndex={-1}
      role="group"
      aria-label={t('readingPane.labels')}
      className="label-menu fixed w-56 rounded-xl shadow-xl z-[200] overflow-hidden"
      style={{ background: 'var(--panel-bg)', border: '1px solid var(--panel-border)', ...pos }}
    >
      {renderLabelList()}
    </div>,
    document.body,
  ) : null;
}
