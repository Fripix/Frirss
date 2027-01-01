import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useMenuKeys } from '../../hooks/useMenuKeys';
import { useKeyboardInset } from '../../hooks/useKeyboardInset';
import { useFloatingLayer } from '../../hooks/useFloatingLayer';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useFeedStore } from '../../stores/feedStore';
import { clampToViewport, MENU_MARGIN } from '../../lib/clampToViewport';
import { savedCategories, categoryLabelId } from '../../lib/savedCategories';
import { useUiStore } from '../../stores/uiStore';
import type { Article } from '../../types';

interface Props {
  prefix: string;
  article: Article;
  /** Where to anchor the popover, in viewport coordinates. */
  anchor: {
    x: number;
    y: number;
    /** Haut du bouton : présent, le sélecteur s'ouvre au-dessus (barre du bas d'un article). */
    above?: number;
  };
  onClose: () => void;
}

/**
 * File a saved article into a category, or create one on the spot — the
 * Instagram-style gesture the request was really about. Categories are prefixed
 * labels, so this only ever calls toggleArticleLabel.
 */
export default function SavedCategoryPicker({ prefix, article, anchor, onClose }: Props) {
  const { t } = useTranslation();
  const labels = useFeedStore((s) => s.labels);
  const toggleArticleLabel = useFeedStore((s) => s.toggleArticleLabel);
  const names = useUiStore((s) => s.savedCategoryNames[prefix]);
  const addSavedCategory = useUiStore((s) => s.addSavedCategory);
  const [name, setName] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // iPhone : le clavier recouvre le bas de la page sans la raccourcir.
  const keyboard = useKeyboardInset(rootRef, true);
  useMenuKeys(menuRef);
  // Android : le retour ferme cette surface, elle seule (M-08).
  useFloatingLayer(true, onClose);
  const cats = savedCategories(labels, prefix, names);

  const file = (labelId: string) => {
    toggleArticleLabel(article, labelId);
    onClose();
  };

  // Échap ferme : la garde de `useKeyboardNav` se tait tant que le sélecteur
  // est ouvert (`data-floating-surface`), donc rien d'autre n'écouterait la
  // touche. Capture + stopPropagation, comme ArticleContextMenu et Popover : un
  // seul effet par pression (Échap ne quitte pas aussi le mode Focus).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
    }
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  // A portal, not an inline popover: inside the toolbar it was clipped by the
  // surrounding flex row and pushed the buttons around.
  const WIDTH = 210;
  const GAP = 6;
  const [pos, setPos] = useState({ left: anchor.x - WIDTH / 2, top: anchor.y + GAP });
  // Sa hauteur dépend du nombre de catégories : mesurée, puis replacée avant la
  // peinture, comme le menu d'article.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const place = () => {
      const h = menu?.getBoundingClientRect().height ?? 0;
      // La hauteur du calque, pas `innerHeight` : Safari réduit celle-ci en remontant la
      // page sous le clavier, et le sélecteur montait deux fois.
      const page = rootRef.current?.offsetHeight || window.innerHeight;
      setPos(clampToViewport({
        x: anchor.x - WIDTH / 2, y: anchor.above === undefined ? anchor.y + GAP : anchor.above - GAP - h, w: WIDTH, h,
        vw: window.innerWidth, vh: page - (keyboard?.bottom ?? 0),
      }));
    };
    place();
    // Une longue liste rétrécie par le clavier : le champ, en bas, reste en vue.
    if (menu && keyboard) menu.scrollTop = menu.scrollHeight;
    // App installée sur iPhone : le clavier ne se signale qu'en raccourcissant le calque.
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', place);
    return () => viewport?.removeEventListener('resize', place);
  }, [anchor.x, anchor.y, anchor.above, cats.length, keyboard]);

  return createPortal(
    // Le calque : `useKeyboardInset` mesure la page sur lui, et aucun clic n'atteint la ligne d'article.
    <div ref={rootRef} className="fixed inset-0 z-[60]" onClick={(e) => e.stopPropagation()}>
      {/* Le voile est à côté du menu, pas autour : un texte sélectionné en relâchant dehors le fermait. */}
      <div className="absolute inset-0" onClick={onClose} />
      <div
        ref={menuRef}
        className="fixed rounded-lg shadow-xl py-1 select-none"
        data-floating-surface
        style={{
          ...pos, width: WIDTH,
          maxHeight: keyboard ? keyboard.height - 2 * MENU_MARGIN : anchor.above === undefined
            ? `calc(100dvh - ${2 * MENU_MARGIN}px)`
            : `calc(${anchor.above - GAP}px - max(${MENU_MARGIN}px, env(safe-area-inset-top, 0px)))`,
          overflowX: 'hidden', overflowY: 'auto', overscrollBehavior: 'contain',
          background: 'var(--panel-bg)', border: '1px solid var(--panel-border)',
        }}
      >
        <div
          className="px-3 pt-1 pb-1.5 text-[10px] font-semibold uppercase tracking-widest"
          style={{ color: 'var(--list-time)' }}
        >
          {t('saved.fileInto')}
        </div>

        {cats.map((cat) => {
          const inIt = article.labels?.includes(cat.id);
          return (
            <button
              key={cat.id}
              aria-pressed={!!inIt}
              onClick={() => file(cat.id)}
              className="w-full text-left px-3 py-1.5 text-xs flex items-center gap-2 hover-tint"
              style={{ color: inIt ? 'var(--accent)' : 'var(--list-title)' }}
            >
              <span className="w-3" aria-hidden="true">{inIt ? '✓' : ''}</span>
              <span dir="auto" className="truncate">{cat.name}</span>
            </button>
          );
        })}

        {!cats.length && (
          <div className="px-3 py-1.5 text-[11px]" style={{ color: 'var(--list-summary)' }}>
            {t('saved.noCategory')}
          </div>
        )}

        {/* Creating from here too: filing an article is exactly when the need
            for a new category shows up. */}
        <div className="h-px mx-2 my-1" style={{ background: 'var(--panel-border)' }} />
        <form
          className="px-2 pb-1 flex gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            const clean = name.trim();
            if (!clean) return;
            addSavedCategory(prefix, clean);
            file(categoryLabelId(prefix, clean));
          }}
        >
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label={t('saved.newCategory')}
            placeholder={t('saved.newCategory')}
            className="flex-1 min-w-0 px-2 py-1 rounded text-xs"
            style={{ border: '1px solid var(--panel-border)', background: 'var(--panel-header-bg)', color: 'var(--list-title)' }}
          />
          <button
            type="submit"
            disabled={!name.trim()}
            aria-label={t('app.create')}
            className="px-2 py-1 rounded text-xs disabled:opacity-40"
            style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
          >
            +
          </button>
        </form>
      </div>
    </div>,
    document.body,
  );
}
