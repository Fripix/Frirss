// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { ArticleRow } from './ArticleList';
import { DEFAULT_ROW_ACTIONS } from '../../lib/rowActions';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

const base: Article = {
  id: 'a1', title: 'Hello World', summary: 'A short summary', source: 'The Verge',
  content: '<p>body</p>', url: 'https://example.com/1', published: Date.now(),
  read: false, starred: false, labels: [],
} as unknown as Article;

const noop = () => {};

function renderCompact(over: Partial<Article> = {}, opts: {
  rowActions?: typeof DEFAULT_ROW_ACTIONS;
  onSelect?: () => void;
  onOpenSource?: (e: { stopPropagation: () => void }) => void;
} = {}) {
  return render(
    <ArticleRow
      article={{ ...base, ...over }}
      viewMode="compact"
      showSource
      rowActions={opts.rowActions ?? DEFAULT_ROW_ACTIONS}
      active={false}
      onSelect={opts.onSelect ?? noop}
      onToggleStar={noop}
      onToggleRead={noop}
      onToggleReadLater={noop}
      onOpenSource={opts.onOpenSource ?? noop}
    />
  );
}

/**
 * La barre d'actions est le DERNIER enfant de la ligne compacte, après le
 * titre et l'heure. Elle n'a pas de classe propre, contrairement à la carte de
 * la vue grille (`.article-card__actions`) : on la retrouve par sa position.
 */
function actionsOf(container: HTMLElement) {
  const row = container.querySelector('[data-article-id]');
  return row?.lastElementChild ?? null;
}

/**
 * Le `title` de la commande portée par un emplacement, ou `null` s'il est
 * vide. Une commande est un bouton, sauf « ouvrir à la source » qui est un
 * lien (issue #21).
 */
function kindOf(el: Element | null | undefined) {
  const control = el?.matches('button, a') ? el : el?.querySelector('button, a');
  return control?.getAttribute('title')?.split(' — ')[0] ?? null;
}

describe('ArticleRow — mode compact', () => {
  it('affiche les quatre actions, dans l’ordre étoile → à lire plus tard → ouvrir à la source → ✓', () => {
    const { container } = renderCompact();
    const actions = actionsOf(container);
    expect(actions?.children.length).toBe(4);
    expect(Array.from(actions?.children ?? []).map(kindOf)).toEqual([
      'articleRow.addStar', 'articleRow.addReadLater', 'articleRow.openSource', 'articleRow.markRead',
    ]);
  });

  it('réserve un emplacement vide en 3ᵉ position quand l’article n’a pas d’URL', () => {
    const { container } = renderCompact({ url: '' });
    const actions = actionsOf(container);
    // Toujours quatre emplacements : sans quoi le ✓ ne serait pas à la même
    // abscisse d'une ligne à l'autre, et on ne pourrait plus enchaîner les
    // clics de marquage sans bouger la souris (issue #10).
    expect(actions?.children.length).toBe(4);
    const third = actions?.children[2];
    expect(third?.querySelector('button')).toBeNull();
    expect(third?.getAttribute('aria-hidden')).toBe('true');
    expect(kindOf(actions?.children[3])).toBe('articleRow.markRead');
  });

  it('masquer une icône par réglage RETIRE son emplacement, sans le réserver', () => {
    const { container } = renderCompact({}, {
      rowActions: { ...DEFAULT_ROW_ACTIONS, openSource: false },
    });
    const actions = actionsOf(container);
    expect(actions?.children.length).toBe(3);
    expect(actions?.querySelector('[aria-hidden="true"]')).toBeNull();
    expect(Array.from(actions?.children ?? []).map(kindOf)).toEqual([
      'articleRow.addStar', 'articleRow.addReadLater', 'articleRow.markRead',
    ]);
  });

  // La sélection de l'article se fait désormais DANS `onOpenSource`, appelée
  // explicitement ; le clic, lui, ne doit toujours pas remonter jusqu'à la
  // ligne — c'est ce chemin-là que le test garde.
  it('le clic sur « ouvrir à la source » appelle onOpenSource, sans déclencher onSelect par propagation', () => {
    const onSelect = vi.fn();
    // Le gestionnaire réel d'`ArticleList` commence par `e.stopPropagation()` ;
    // le test reproduit ce point d'appel, sinon il ne prouverait rien de ce que
    // l'application fait vraiment.
    const onOpenSource = vi.fn((e: { stopPropagation: () => void }) => e.stopPropagation());
    const { container } = renderCompact({}, { onSelect, onOpenSource });
    const actions = actionsOf(container);
    const link = actions?.children[2] as HTMLElement;
    fireEvent.click(link);
    expect(onOpenSource).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
  });

  // Issue #21 : un lien, pas un bouton — les extensions de prévisualisation,
  // « copier l'adresse du lien » et le clic molette natif lisent le `href`.
  it('« ouvrir à la source » est un lien qui porte l’URL de l’article (issue #21)', () => {
    const { container } = renderCompact();
    const link = actionsOf(container)?.children[2] as HTMLAnchorElement;
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('https://example.com/1');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  // M-10 : la source avait `min-width: 80px` et `flex-shrink: 0`, le titre
  // seul cédait la place — 0 à 22 px de titre à 320 et 340 px, et une ligne
  // qui débordait de l'écran avec le ✓. jsdom ne calcule pas la mise en page :
  // ce test garde la RÈGLE de partage, la largeur réelle a été mesurée au
  // navigateur contre la feuille construite (voir docs/FEATURES.md).
  it('M-10 : la source cède la place la première, le titre garde au moins le double de sa part, et rien ne se masque', () => {
    const { container } = renderCompact({ source: 'Le Monde.fr - Actualités et Infos en France et dans le monde' });
    const row = container.querySelector('[data-article-id]') as HTMLElement;
    const source = row.querySelector('[data-theme="list-source"]') as HTMLElement;
    const title = row.querySelector('.article-title') as HTMLElement;
    // Rien ne se masque : la source et les quatre actions restent dans la ligne.
    expect(source).not.toBeNull();
    expect(actionsOf(container)?.children.length).toBe(4);
    // La source rétrécit (plus de largeur plancher ni de `flex-shrink-0`)…
    expect(source.className).not.toContain('flex-shrink-0');
    expect(source.style.minWidth).toBe('0px');
    expect(source.className).toContain('truncate');
    // … ne prend jamais plus que son texte…
    expect(source.style.maxWidth).toBe('max-content');
    // … et partage avec le titre à un contre deux, depuis une base nulle :
    // la part du titre est toujours au moins le double de celle de la source.
    expect(source.style.flexBasis).toBe('0px');
    expect(title.style.flexBasis).toBe('0px');
    expect(Number(title.style.flexGrow)).toBe(2 * Number(source.style.flexGrow));
    // Nulle à la taille normale, elle ne vaut que pour un texte agrandi (ci-dessous).
    expect(title.style.minWidth).toMatch(/^max\(0px, (8rem - 128px|-128px \+ 8rem)\)$/);
    // Écart de la ligne : 8 px, pas 12 — cinq écarts, vingt pixels rendus au titre.
    expect(row.className).toContain('gap-2');
    expect(row.className).not.toContain('gap-3');
  });

  // Texte du navigateur à 150-200 % : l'heure et les boutons grandissaient, le
  // titre tombait à 0 px. Sa largeur minimale les fait passer dessous ; à 100 %
  // elle est nulle, et rien ne bouge.
  it('texte agrandi : les boutons passent sous le titre au lieu de l’effacer', () => {
    const { container } = renderCompact();
    const row = container.querySelector('[data-article-id]') as HTMLElement;
    expect(row.classList.contains('flex-wrap')).toBe(true);
    expect(actionsOf(container)!.classList.contains('ml-auto')).toBe(true);
  });

  it('le clic sur le lien neutralise la navigation native : l’ouverture reste celle d’onOpenSource, une seule fois', () => {
    const onOpenSource = vi.fn((e: { stopPropagation: () => void }) => e.stopPropagation());
    const { container } = renderCompact({}, { onOpenSource });
    const link = actionsOf(container)?.children[2] as HTMLAnchorElement;
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(ev);
    expect(onOpenSource).toHaveBeenCalledOnce();
    expect(ev.defaultPrevented).toBe(true);
  });
});

describe('vignette de la vue Aperçu (issue #34)', () => {
  it('suit la taille réglée (variable CSS), sans taille fixe en classes', () => {
    const { container } = render(
      <ArticleRow
        article={{ ...base, content: '<p><img src="https://example.com/a.jpg"></p>' }}
        viewMode="preview"
        showSource
        rowActions={DEFAULT_ROW_ACTIONS}
        active={false}
        onSelect={noop}
        onToggleStar={noop}
        onToggleRead={noop}
        onToggleReadLater={noop}
        onOpenSource={noop}
      />,
    );
    const thumb = container.querySelector('.article-row__thumb') as HTMLElement;
    expect(thumb).toBeTruthy();
    expect(thumb.querySelector('img')?.getAttribute('src')).toBe('https://example.com/a.jpg');
    expect(thumb.className).not.toMatch(/\bw-20\b|\bh-16\b/);
  });
});

// M8 (campagne 1.9.2) : la ligne porte `text-left` ; un titre arabe ou persan
// (`dir="auto"`) héritait de cet alignement et restait collé à gauche.
// M6 : la vignette n'a plus de fond `bg-gray-100`, presque blanc en thème sombre.
describe('ArticleRow — titres de droite à gauche, fond de vignette', () => {
  const TITLE = 'عنوان المقال';
  const props = { showSource: true, rowActions: DEFAULT_ROW_ACTIONS, active: false, onSelect: noop, onToggleStar: noop, onToggleRead: noop, onToggleReadLater: noop, onOpenSource: noop };
  for (const viewMode of ['compact', 'preview'] as const) {
    it(`${viewMode} : le titre s’aligne selon son sens d’écriture`, () => {
      const { container } = render(<ArticleRow {...props} article={{ ...base, title: TITLE }} viewMode={viewMode} />);
      const auto = container.querySelectorAll('[dir="auto"]');
      expect(auto.length).toBeGreaterThan(0);
      for (const el of auto) expect(el.className).toContain('text-start');
    });
  }
  // 50 lignes montées = 50 images demandées d'un coup à l'ouverture d'un flux,
  // dont la plupart hors de l'écran. La carte de la grille les différait déjà.
  it('la vignette ne se charge qu’à l’approche de l’écran', () => {
    const { container } = render(
      <ArticleRow {...props} article={{ ...base, content: '<p><img src="https://example.com/i.jpg" width="600" height="400"></p><p>body</p>' }} viewMode="preview" />,
    );
    const img = container.querySelector('.article-row__thumb img')!;
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('decoding')).toBe('async');
  });
  it('la vignette n’a pas de fond clair figé', () => {
    const { container } = render(
      <ArticleRow {...props} article={{ ...base, content: '<p><img src="https://example.com/i.jpg" width="600" height="400"></p><p>body</p>' }} viewMode="preview" />,
    );
    const thumb = container.querySelector('.article-row__thumb');
    expect(thumb).toBeTruthy();
    expect(thumb!.className).not.toContain('bg-gray');
  });
});

// Idée de la campagne 1.9.2 : un petit logo recadré pour remplir la vignette
// était agrandi, donc flou. Une fois chargé, il est marqué pour s'afficher à
// sa taille (`index.css` : `object-fit: scale-down`).
describe('vignette d’un petit logo', () => {
  const props = { showSource: true, rowActions: DEFAULT_ROW_ACTIONS, active: false, onSelect: noop, onToggleStar: noop, onToggleRead: noop, onToggleReadLater: noop, onOpenSource: noop };
  it('est marquée au chargement', () => {
    const { container } = render(
      <ArticleRow {...props} article={{ ...base, content: '<p><img src="https://example.com/logo.png"></p><p>body</p>' }} viewMode="preview" />,
    );
    const el = container.querySelector('.article-row__thumb img') as HTMLImageElement;
    Object.defineProperties(el, {
      naturalWidth: { value: 56 }, naturalHeight: { value: 20 },
      clientWidth: { value: 80 }, clientHeight: { value: 64 },
    });
    fireEvent.load(el);
    expect(el.hasAttribute('data-small')).toBe(true);
  });
});
