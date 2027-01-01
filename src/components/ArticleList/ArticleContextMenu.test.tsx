// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import ArticleContextMenu from './ArticleContextMenu';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

const article = {
  id: 'a1', title: 'Hello World', url: 'https://example.com/1', read: false, starred: false, labels: [],
} as unknown as Article;

function setup(over: {
  article?: Partial<Article>;
  isReadLater?: boolean;
  sheet?: boolean;
  canMarkRange?: boolean;
  handlers?: { onMarkRange?: (direction: 'above' | 'below') => void };
} = {}) {
  const handlers = {
    onClose: vi.fn(), onOpenSource: vi.fn(), onToggleRead: vi.fn(),
    onToggleStar: vi.fn(), onToggleReadLater: vi.fn(), onLabels: vi.fn(), onCopyLink: vi.fn(), onShare: vi.fn(),
    onMarkRange: vi.fn(),
    ...over.handlers,
  };
  const { container } = render(
    <ArticleContextMenu
      article={{ ...article, ...over.article }}
      isReadLater={over.isReadLater ?? false}
      canMarkRange={over.canMarkRange ?? true}
      x={30}
      y={40}
      sheet={over.sheet ?? false}
      {...handlers}
    />,
  );
  return { ...handlers, container };
}

describe('ArticleContextMenu', () => {
  it('shows the eight entries in order', () => {
    setup();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'articleRow.openSource', 'articleRow.markRead', 'articleRow.markAboveRead', 'articleRow.markBelowRead',
      'articleRow.addStar', 'articleRow.addReadLater', 'articleRow.labels', 'articleRow.copyLink',
    ]);
  });

  // Retouche visuelle (décidée avec le propriétaire) : une icône par entrée,
  // et un filet entre deux entrées de groupes différents — jamais à
  // l'intérieur d'un même groupe.
  it('donne une icône à chaque entrée, dans les deux rendus', () => {
    setup();
    for (const button of screen.getAllByRole('button')) {
      expect(button.querySelector('svg')).not.toBeNull();
    }
    cleanup();
    setup({ sheet: true });
    for (const button of document.querySelectorAll('.sheet-row')) {
      expect(button.querySelector('svg')).not.toBeNull();
    }
  });

  // Le menu flottant est rendu dans un portail (`document.body`), hors du
  // conteneur local de `render()` : on interroge donc `document` plutôt que
  // `container`, ce qui couvre les deux présentations sans distinction.
  it('pose un filet entre les groupes 1→2 et 2→3, jamais ailleurs — menu flottant', () => {
    setup();
    expect(document.querySelectorAll('.article-menu-divider').length).toBe(2);
  });

  it('pose aussi le filet entre les groupes en feuille du bas', () => {
    setup({ sheet: true });
    expect(document.querySelectorAll('.article-menu-divider').length).toBe(2);
  });

  it('garde ses deux filets quand seuls les marquages de plage disparaissent (canMarkRange faux)', () => {
    // Les trois groupes restent représentés (ouvrir, marquer lu, favoris…) :
    // seules deux entrées internes au groupe 2 s'effacent, les deux
    // frontières 1→2 et 2→3 ne bougent pas.
    setup({ canMarkRange: false });
    expect(document.querySelectorAll('.article-menu-divider').length).toBe(2);
  });

  it('appelle onMarkRange avec « below » depuis l’entrée « en dessous »', () => {
    const onMarkRange = vi.fn();
    setup({ handlers: { onMarkRange } });

    fireEvent.click(screen.getByText('articleRow.markBelowRead'));
    expect(onMarkRange).toHaveBeenCalledTimes(1);
    expect(onMarkRange).toHaveBeenCalledWith('below');
  });

  it('appelle onMarkRange avec « above » depuis l’entrée « au-dessus »', () => {
    const onMarkRange = vi.fn();
    setup({ handlers: { onMarkRange } });

    fireEvent.click(screen.getByText('articleRow.markAboveRead'));
    expect(onMarkRange).toHaveBeenCalledTimes(1);
    expect(onMarkRange).toHaveBeenCalledWith('above');
  });

  it('gives every floating entry a 44pt touch target on coarse pointers', () => {
    // Sur pointeur grossier, `.context-menu-item` porte `min-height: 44px`
    // (src/styles/index.css) — les boutons du menu flottant en ont besoin,
    // contrairement aux rangées de la feuille du bas (`.sheet-row`, déjà 48px).
    setup();
    for (const button of screen.getAllByRole('button')) {
      expect(button.className.split(' ')).toContain('context-menu-item');
    }
  });

  it('runs each entry through its own handler, then closes', () => {
    const cases: [string, 'onOpenSource' | 'onToggleRead' | 'onToggleStar' | 'onToggleReadLater' | 'onLabels' | 'onCopyLink'][] = [
      ['articleRow.openSource', 'onOpenSource'],
      ['articleRow.markRead', 'onToggleRead'],
      ['articleRow.addStar', 'onToggleStar'],
      ['articleRow.addReadLater', 'onToggleReadLater'],
      ['articleRow.labels', 'onLabels'],
      ['articleRow.copyLink', 'onCopyLink'],
    ];
    for (const [label, handler] of cases) {
      const h = setup();
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(h[handler]).toHaveBeenCalledTimes(1);
      expect(h.onClose).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });

  it('labels follow the article state', () => {
    setup({ article: { read: true, starred: true }, isReadLater: true });
    expect(screen.getByRole('button', { name: 'articleRow.markUnread' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'articleRow.removeStar' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'articleRow.removeReadLater' })).toBeTruthy();
  });

  it('has no open-at-source nor copy-link without a URL', () => {
    setup({ article: { url: '' } });
    expect(screen.queryByRole('button', { name: 'articleRow.openSource' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'articleRow.copyLink' })).toBeNull();
  });

  // Décision du propriétaire : en Favoris et À lire plus tard, l'action du
  // store se refuse déjà — mais une entrée qui ne fait rien est plus
  // déroutante qu'une entrée absente.
  it('n’a ni « en dessous » ni « au-dessus » quand canMarkRange est faux — Favoris / À lire plus tard', () => {
    setup({ canMarkRange: false });
    expect(screen.queryByRole('button', { name: 'articleRow.markBelowRead' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'articleRow.markAboveRead' })).toBeNull();
  });

  /**
   * Le menu ne pose plus de question : « Tout lu au-dessus / en dessous »
   * appelle son action, et c'est la LISTE qui ouvre la boîte de dialogue si le
   * réglage la demande — la même que le bouton « Tout lu » (demande du
   * propriétaire, 2026-09-30). Un « Confirmer ? » posé dans le menu se validait
   * au second clic d'un double-clic, le défaut même de l'issue #17.
   */
  describe('marquages de plage', () => {
    it('agit et ferme au premier clic, quel que soit le réglage', () => {
      // Le réglage ne change plus rien ICI : le menu agit, la liste demande.
      for (const _ of [1, 2]) {
        const onMarkRange = vi.fn();
        const h = setup({ handlers: { onMarkRange } });
        fireEvent.click(screen.getByText('articleRow.markBelowRead'));
        expect(onMarkRange).toHaveBeenCalledWith('below');
        expect(h.onClose).toHaveBeenCalledTimes(1);
        cleanup();
      }
    });

    it('ne pose plus « Confirmer ? » dans le menu', () => {
      setup();
      fireEvent.click(screen.getByText('articleRow.markAboveRead'));
      expect(screen.queryByText('articleList.confirm')).toBeNull();
    });
  });

  it('closes on a pointerdown outside, not inside', () => {
    const h = setup();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'articleRow.markRead' }));
    expect(h.onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });

  // Revue du lot : le titre de la feuille n'était borné nulle part ; un titre
  // de 2 000 caractères repoussait les entrées hors de l'écran.
  it('sur téléphone, la feuille borne un titre démesuré, nom accessible compris', () => {
    setup({ sheet: true, article: { title: 'Titre démesuré '.repeat(140) } });
    const dialog = screen.getByRole('dialog');
    const name = dialog.getAttribute('aria-label') ?? '';
    expect(name.length).toBeLessThanOrEqual(301);
    expect(name.endsWith('…')).toBe(true);
    expect(dialog.textContent).not.toContain('Titre démesuré '.repeat(30));
  });

  it('on a phone, renders a bottom sheet titled with the article', () => {
    const h = setup({ sheet: true });
    expect(screen.getByRole('dialog', { name: 'Hello World' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'articleRow.addStar' }));
    expect(h.onToggleStar).toHaveBeenCalledTimes(1);
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });

  describe('clavier', () => {
    it('donne le focus à la première entrée du menu flottant, à l’ouverture', () => {
      setup();
      const buttons = screen.getAllByRole('button');
      expect(document.activeElement).toBe(buttons[0]);
    });

    it('rend le focus à l’élément qui l’avait avant l’ouverture, à la fermeture', () => {
      function Wrapper({ show }: { show: boolean }) {
        return (
          <div>
            <button type="button">outside</button>
            {show && (
              <ArticleContextMenu
                article={article}
                isReadLater={false}
                canMarkRange
                x={30}
                y={40}
                sheet={false}
                onClose={() => {}}
                onOpenSource={() => {}}
                onToggleRead={() => {}}
                onMarkRange={() => {}}
                onToggleStar={() => {}}
                onToggleReadLater={() => {}}
                onLabels={() => {}}
                onCopyLink={() => {}}
                onShare={() => {}}
              />
            )}
          </div>
        );
      }
      const { rerender } = render(<Wrapper show={false} />);
      const outside = screen.getByRole('button', { name: 'outside' });
      outside.focus();
      expect(document.activeElement).toBe(outside);

      rerender(<Wrapper show />);
      expect(document.activeElement).not.toBe(outside);

      rerender(<Wrapper show={false} />);
      expect(document.activeElement).toBe(outside);
    });

    // Tab sortait du menu sans le fermer : le menu restait affiché, les
    // raccourcis coupés (surface flottante), et Échap laissait ensuite le
    // focus dans la barre latérale au lieu de la ligne.
    it('Tab et Maj+Tab ferment le menu flottant, sans laisser le focus partir', () => {
      for (const shiftKey of [false, true]) {
        const h = setup();
        const first = document.activeElement as HTMLElement;
        const ev = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
        first.dispatchEvent(ev);
        expect(h.onClose).toHaveBeenCalledTimes(1);
        expect(ev.defaultPrevented).toBe(true);
        cleanup();
      }
    });

    it('les flèches, Entrée et les autres touches ne ferment pas le menu', () => {
      const h = setup();
      for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'a', 'Shift']) {
        fireEvent.keyDown(document.activeElement!, { key });
      }
      expect(h.onClose).not.toHaveBeenCalled();
    });

    it('Échap ferme toujours, une seule fois', () => {
      const h = setup();
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(h.onClose).toHaveBeenCalledTimes(1);
    });

    it('en feuille du bas, Tab ne ferme rien (la feuille gère son focus)', () => {
      const h = setup({ sheet: true });
      fireEvent.keyDown(document.body, { key: 'Tab' });
      expect(h.onClose).not.toHaveBeenCalled();
    });

    it('fermé par Tab, le menu rend le focus à ce qui l’avait (la ligne)', () => {
      function Wrapper() {
        const [show, setShow] = useState(false);
        return (
          <div>
            <button type="button" onClick={() => setShow(true)}>ligne</button>
            <button type="button">après</button>
            {show && (
              <ArticleContextMenu
                article={article} isReadLater={false} canMarkRange x={30} y={40} sheet={false}
                onClose={() => setShow(false)} onOpenSource={() => {}} onToggleRead={() => {}}
                onMarkRange={() => {}} onToggleStar={() => {}} onToggleReadLater={() => {}} onLabels={() => {}} onCopyLink={() => {}} onShare={() => {}}
              />
            )}
          </div>
        );
      }
      render(<Wrapper />);
      const row = screen.getByRole('button', { name: 'ligne' });
      row.focus();
      fireEvent.click(row);
      expect(document.activeElement).not.toBe(row);
      fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
      expect(screen.queryByRole('button', { name: 'articleRow.copyLink' })).toBeNull();
      expect(document.activeElement).toBe(row);
    });

    it('ne déplace pas le focus en feuille du bas', () => {
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      outside.focus();
      setup({ sheet: true });
      expect(document.activeElement).toBe(outside);
      outside.remove();
    });
  });
});
