// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useState } from 'react';
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react';

vi.hoisted(() => {
  // Constantes injectées par Vite au build.
  Object.assign(globalThis, { __APP_DEV_VERSION__: '', __APP_VERSION__: '0.0.0' });
  Object.defineProperty(window, 'matchMedia', { writable: true, value: (q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) });
});
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
}));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));
vi.mock('../../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []), getStreamContents: vi.fn(),
  getStarredItems: vi.fn(), markAsRead: vi.fn(), markAsUnread: vi.fn(), markAsStarred: vi.fn(),
  removeStarred: vi.fn(), markAllAsRead: vi.fn(), fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(),
  editFeed: vi.fn(), unsubscribeFeed: vi.fn(), getTagList: vi.fn(), setArticleLabel: vi.fn(),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), getStreamItemCount: vi.fn(async () => 0),
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));

import Sidebar from './Sidebar';
import ConfirmDialog, { CONFIRM_GRACE_MS } from '../ConfirmDialog';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';

const cat = (name: string) => [{ id: `user/-/label/${name}`, label: name }];
const A = { id: 'feed/1', title: 'A', categories: cat('News') } as never;
const B = { id: 'feed/2', title: 'B', categories: cat('Tech') } as never;
const row = (id: string) => document.querySelector(`[data-view-id="${id}"]`) as HTMLElement;
const grace = () => act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
const tick = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 5)); });
/** Quelques images : la barre suit la boîte image par image jusqu'à sa fermeture. */
const frames = () => act(async () => { await new Promise((r) => setTimeout(r, 80)); });

let openAsk: () => void = () => {};
/**
 * La boîte « Tout lu » de la liste, réduite à ce qui compte ici : le saut
 * vers le flux suivant arrive PENDANT qu'elle travaille (`markAllAsRead`
 * attend le serveur), puis elle se ferme et rend le focus à son déclencheur.
 */
function MarkAllDialog({ blurWhileBusy = false, zeroOld = false }: { blurWhileBusy?: boolean; zeroOld?: boolean }) {
  const [ask, setAsk] = useState(false);
  openAsk = () => setAsk(true);
  return (
    <ConfirmDialog
      open={ask}
      title="Marquer comme lus ?"
      confirmLabel="Marquer lu"
      onConfirm={async () => {
        // Un vrai navigateur retire le focus du bouton désactivé pendant le travail.
        if (blurWhileBusy) (document.activeElement as HTMLElement | null)?.blur();
        await Promise.resolve();
        useFeedStore.setState({ selectedFeed: B, ...(zeroOld ? { unreadCounts: { 'feed/1': 0, 'feed/2': 3 } } : {}) } as never);
        await Promise.resolve();
        setAsk(false);
      }}
      onCancel={() => setAsk(false)}
    />
  );
}

/** Une surface à `useReturnFocus` (la palette) : le saut se fait juste avant sa fermeture. */
let openPalette: () => void = () => {};
function PaletteLike() {
  const [open, setOpen] = useState(false);
  openPalette = () => setOpen(true);
  useReturnFocus(open);
  if (!open) return null;
  return (
    <div role="dialog" aria-modal="true">
      <input autoFocus aria-label="palette" />
      <button onClick={() => { useFeedStore.setState({ selectedFeed: B } as never); setOpen(false); }}>Aller à B</button>
    </div>
  );
}

function setup(extra?: React.ReactNode, hideReadFeeds = false) {
  useUiStore.setState({ collapsedCategories: {}, categoryOrder: [], feedOrder: {}, hideReadFeeds } as never);
  useFeedStore.setState({ subscriptions: [A, B], unreadCounts: { 'feed/1': 1, 'feed/2': 3 }, selectedFeed: A } as never);
  render(<><Sidebar />{extra}</>);
}

afterEach(cleanup);

// Campagne r3, B4 : Maj+A depuis une ligne de la barre, « passer au suivant »
// allumé. Le saut arrive pendant que la boîte a le focus, et la boîte le
// rendait ensuite à l'ANCIENNE ligne, parfois hors de vue.
describe('Sidebar — le focus suit le flux ouvert après une boîte', () => {
  it('« Tout lu » confirmé depuis une ligne : le focus va à la ligne du flux suivant', async () => {
    setup(<MarkAllDialog />);
    row('feed/1').focus();
    act(() => openAsk());
    await grace();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Marquer lu' })); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(row('feed/2'));
  });

  it('même chose quand le navigateur a retiré le focus du bouton pendant le travail', async () => {
    setup(<MarkAllDialog blurWhileBusy />);
    row('feed/1').focus();
    act(() => openAsk());
    await grace();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Marquer lu' })); });
    expect(document.activeElement).toBe(row('feed/2'));
  });

  it('ouverte par un bouton hors de la barre (« Tout lu » de la liste) : le focus lui revient', async () => {
    const outside = document.createElement('button');
    outside.textContent = 'Tout lu';
    document.body.appendChild(outside);
    try {
      setup(<MarkAllDialog />);
      outside.focus();
      act(() => openAsk());
      await grace();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Marquer lu' })); });
      expect(document.activeElement).toBe(outside);
      // Plus tard, l'ancienne ligne atteinte au clavier garde le focus.
      row('feed/1').focus();
      expect(document.activeElement).toBe(row('feed/1'));
    } finally {
      outside.remove();
    }
  });

  it('boîte annulée (pas de saut) : le focus revient à la ligne de départ', async () => {
    setup(<MarkAllDialog />);
    row('feed/1').focus();
    act(() => openAsk());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'dialog.cancel' })); });
    expect(document.activeElement).toBe(row('feed/1'));
  });

  it('la palette ouverte depuis une ligne, vers un autre flux : le focus suit aussi', async () => {
    setup(<PaletteLike />);
    row('feed/1').focus();
    act(() => openPalette());
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'palette' }));
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Aller à B' })); });
    await tick();
    expect(document.activeElement).toBe(row('feed/2'));
  });

  it('un saut sans boîte, focus perdu, puis une frappe : Tab vers une autre ligne n’est pas détourné', async () => {
    setup();
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => { useFeedStore.setState({ selectedFeed: B } as never); });
    fireEvent.keyDown(document, { key: 'Tab' });
    row('feed/1').focus();
    expect(document.activeElement).toBe(row('feed/1'));
  });

  it('un clic après le saut désarme aussi', async () => {
    setup();
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => { useFeedStore.setState({ selectedFeed: B } as never); });
    fireEvent.pointerDown(row('feed/1'));
    row('feed/1').focus();
    expect(document.activeElement).toBe(row('feed/1'));
  });

  it('le focus qui circule DANS la boîte encore ouverte n’est pas touché', async () => {
    function Prefs() {
      return (
        <div role="dialog" aria-modal="true">
          <button>Un</button><button>Deux</button>
        </div>
      );
    }
    setup(<Prefs />);
    screen.getByRole('button', { name: 'Un' }).focus();
    act(() => { useFeedStore.setState({ selectedFeed: B } as never); });
    screen.getByRole('button', { name: 'Deux' }).focus();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Deux' }));
  });
});

// Relecture D1, mineur 1 : avec « Masquer les flux lus », l'ancien flux, lu,
// quitte la barre avec le saut. Son bouton disparaît sous le focus, la boîte
// n'a plus de déclencheur à qui le rendre : il tombait sur <body>.
describe('Sidebar — « Masquer les flux lus » : la ligne focalisée disparaît avec le saut', () => {
  it('sans boîte (confirmation coupée) : le focus va à la ligne ouverte', () => {
    setup(undefined, true);
    row('feed/1').focus();
    act(() => { useFeedStore.setState({ unreadCounts: { 'feed/1': 0, 'feed/2': 3 }, selectedFeed: B } as never); });
    expect(row('feed/1')).toBeNull();
    expect(document.activeElement).toBe(row('feed/2'));
  });

  it('avec la boîte « Tout lu » : le focus va à la ligne ouverte quand elle se ferme', async () => {
    setup(<MarkAllDialog zeroOld />, true);
    row('feed/1').focus();
    act(() => openAsk());
    await grace();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Marquer lu' })); });
    await frames();
    expect(row('feed/1')).toBeNull();
    expect(document.activeElement).toBe(row('feed/2'));
  });

  it('boîte ouverte depuis un bouton hors de la barre : rien ne bouge vers la barre', async () => {
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    try {
      setup(<MarkAllDialog zeroOld />, true);
      outside.focus();
      act(() => openAsk());
      await grace();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Marquer lu' })); });
      await frames();
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });
});

// Relecture D1, mineur 2 : un focus sur <body> sans boîte armait le transfert
// jusqu'à la frappe suivante. Safari ne focalise pas un bouton cliqué : chaque
// flux ouvert au clic armait, et un lecteur d'écran qui déplace le focus sans
// touche se voyait renvoyé une fois à la ligne ouverte.
describe('Sidebar — pas de transfert retenu sans boîte', () => {
  it('flux ouvert sans qu’aucune ligne ait eu le focus (clic Safari) : rien n’est retenu', () => {
    setup();
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => { useFeedStore.setState({ selectedFeed: B } as never); });
    row('feed/1').focus();
    expect(document.activeElement).toBe(row('feed/1'));
  });

  it('après une ligne focalisée, le transfert sans boîte expire aussitôt la vague passée', async () => {
    setup();
    row('feed/1').focus();
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => { useFeedStore.setState({ selectedFeed: B } as never); });
    await tick();
    row('feed/1').focus();
    expect(document.activeElement).toBe(row('feed/1'));
  });
});

// Relecture D1 (B3, cas voisin) : « Se désabonner » emporte la ligne, et le
// focus tombait sur <body>.
describe('Sidebar — le focus après « Se désabonner »', () => {
  const C = { id: 'feed/3', title: 'C', categories: cat('News') } as never;
  function setupSubs(removeFeed: (id: string) => Promise<boolean>) {
    useUiStore.setState({ collapsedCategories: {}, categoryOrder: [], feedOrder: {}, hideReadFeeds: false } as never);
    useFeedStore.setState({ subscriptions: [A, C, B], unreadCounts: {}, selectedFeed: null, removeFeed } as never);
    render(<Sidebar />);
  }
  const removing = (id: string) => {
    useFeedStore.setState({ subscriptions: useFeedStore.getState().subscriptions.filter((x) => (x as { id: string }).id !== id) } as never);
    return true;
  };
  async function unsubscribe(id: string) {
    const target = row(id);
    target.focus();
    fireEvent.contextMenu(target);
    fireEvent.click(screen.getByText('sidebar.unsubscribe'));
    await grace();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'sidebar.unsubscribe' })); });
    await tick();
  }

  it('le focus va au flux suivant de la même catégorie', async () => {
    setupSubs(vi.fn(async (id: string) => removing(id)));
    await unsubscribe('feed/1');
    expect(row('feed/1')).toBeNull();
    expect(document.activeElement).toBe(row('feed/3'));
  });

  it('le dernier flux de la catégorie : le précédent', async () => {
    setupSubs(vi.fn(async (id: string) => removing(id)));
    await unsubscribe('feed/3');
    expect(document.activeElement).toBe(row('feed/1'));
  });

  it('le seul flux d’une catégorie (elle disparaît) : la catégorie voisine', async () => {
    setupSubs(vi.fn(async (id: string) => removing(id)));
    await unsubscribe('feed/2');
    expect(row('user/-/label/Tech')).toBeNull();
    expect(document.activeElement).toBe(row('user/-/label/News'));
  });

  it('un désabonnement refusé : la ligne reste, le focus lui revient', async () => {
    setupSubs(vi.fn(async () => false));
    await unsubscribe('feed/1');
    expect(document.activeElement).toBe(row('feed/1'));
  });
});
