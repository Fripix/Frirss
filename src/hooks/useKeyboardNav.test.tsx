// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { createPortal } from 'react-dom';
import ConfirmDialog from '../components/ConfirmDialog';

const store = vi.hoisted(() => ({
  selectedArticle: { id: 'a1', read: false, url: 'https://example.com/a' } as { id: string; read: boolean; url: string } | null,
  selectedFeed: null,
  articles: [],
  selectNextArticle: vi.fn(),
  selectPrevArticle: vi.fn(),
  selectArticle: vi.fn(),
  selectNextUnreadFeed: vi.fn(),
  toggleRead: vi.fn(),
  toggleStar: vi.fn(),
  toggleReadLater: vi.fn(),
  // Ce que lisent les surfaces flottantes rendues pour de bon plus bas.
  labels: [],
  toggleArticleLabel: vi.fn(),
  feedErrors: {},
  refreshResult: null,
  loadArticles: vi.fn(),
}));
vi.mock('../stores/feedStore', () => ({
  useFeedStore: Object.assign((sel: (s: unknown) => unknown) => sel(store), { getState: () => store }),
  READ_LATER_LABEL: 'user/-/label/Read later',
  getSampleArticleUrl: () => undefined,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../lib/openExternal', () => ({ openExternal: vi.fn() }));

import { useKeyboardNav } from './useKeyboardNav';
import { useUiStore } from '../stores/uiStore';
import { openExternal } from '../lib/openExternal';
import { useAiStore } from '../stores/aiStore';
import { useInstapaperStore, INSTAPAPER_SAVE_EVENT } from '../stores/instapaperStore';
import ArticleContextMenu from '../components/ArticleList/ArticleContextMenu';
import SavedCategoryPicker from '../components/ArticleList/SavedCategoryPicker';
import Popover from '../components/ReadingPane/Popover';
import { FeedContextMenu } from '../components/Sidebar/Sidebar';
import type { Article, Subscription } from '../types';

function Harness() {
  useKeyboardNav();
  return null;
}

function press(init: KeyboardEventInit): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { cancelable: true, bubbles: true, ...init });
  window.dispatchEvent(e);
  return e;
}

describe('useKeyboardNav — the browser keeps its keys', () => {
  beforeEach(() => {
    localStorage.clear();
    useUiStore.getState().resetShortcuts();
    useUiStore.setState({ shortcutHelpOpen: false, commandPaletteOpen: false, sidebarVisible: true });
    store.selectedArticle = { id: 'a1', read: false, url: 'https://example.com/a' };
    vi.clearAllMocks();
    render(<Harness />);
  });
  afterEach(cleanup);

  it('handles a plain shortcut key', () => {
    const e = press({ key: 'r' });
    expect(store.toggleRead).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  // Certains claviers d'écran envoient un événement sans nom de touche.
  it('une action sans touche ne part jamais, même sur un événement sans nom de touche', () => {
    act(() => {
      for (const action of Object.keys(useUiStore.getState().shortcuts)) useUiStore.getState().setShortcut(action, '');
    });
    const sidebarBefore = useUiStore.getState().sidebarVisible;
    for (const key of ['', 'r', 'ArrowDown', 'b']) expect(press({ key }).defaultPrevented).toBe(false);
    expect(store.selectNextArticle).not.toHaveBeenCalled();
    expect(store.toggleRead).not.toHaveBeenCalled();
    expect(useUiStore.getState().sidebarVisible).toBe(sidebarBefore);
  });

  it.each([
    ['metaKey', 'r'], ['ctrlKey', 'r'], ['altKey', 'r'],
    ['metaKey', 'l'], ['ctrlKey', 'd'], ['ctrlKey', 'b'], ['metaKey', 'o'], ['ctrlKey', 'u'], ['metaKey', 'f'],
  ])('leaves %s+%s to the browser', (mod, key) => {
    const listener = vi.fn();
    window.addEventListener('frirss:open-search', listener);
    const sidebarBefore = useUiStore.getState().sidebarVisible;
    const e = press({ key, [mod]: true });
    window.removeEventListener('frirss:open-search', listener);
    expect(e.defaultPrevented).toBe(false);
    expect(store.toggleRead).not.toHaveBeenCalled();
    expect(store.toggleStar).not.toHaveBeenCalled();
    expect(store.toggleReadLater).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    expect(useUiStore.getState().sidebarVisible).toBe(sidebarBefore);
  });

  describe('Maj+A — tout marquer comme lu (discussion #40)', () => {
    // La liste offre la commande quand son bouton « Tout lu » a un sens, et
    // l'exécute avec le gestionnaire de ce bouton (confirmation comprise).
    let offered = true;
    const ran = vi.fn();
    const onProbe = (e: Event) => {
      if (offered) (e as CustomEvent<{ offers: unknown[] }>).detail.offers.push({ command: 'markAllRead', item: 'markAllRead', label: 'Tout lu' });
    };
    const onCommand = (e: Event) => ran((e as CustomEvent<{ command: string }>).detail.command);
    beforeEach(() => {
      offered = true;
      ran.mockClear();
      window.addEventListener('frirss:toolbar-probe', onProbe);
      window.addEventListener('frirss:toolbar-command', onCommand);
    });
    afterEach(() => {
      window.removeEventListener('frirss:toolbar-probe', onProbe);
      window.removeEventListener('frirss:toolbar-command', onCommand);
    });

    it('lance la commande de la liste, une fois par appui', () => {
      const e = press({ key: 'A', shiftKey: true });
      expect(ran.mock.calls).toEqual([['markAllRead']]);
      expect(e.defaultPrevented).toBe(true);
      press({ key: 'A', shiftKey: true, repeat: true });
      expect(ran).toHaveBeenCalledTimes(1);
    });
    it('`a` seul ne marque rien, même avec le verrouillage des majuscules', () => {
      expect(press({ key: 'a' }).defaultPrevented).toBe(false);
      // Verrou allumé : le navigateur envoie « A » sans Maj.
      expect(press({ key: 'A' }).defaultPrevented).toBe(false);
      expect(ran).not.toHaveBeenCalled();
    });
    it('là où la liste n’offre pas « Tout lu » (Favoris, À lire plus tard), la touche reste au navigateur', () => {
      offered = false;
      const e = press({ key: 'A', shiftKey: true });
      expect(ran).not.toHaveBeenCalled();
      expect(e.defaultPrevented).toBe(false);
    });
    it('avec ⌘, Ctrl ou Alt, rien ne part', () => {
      for (const mod of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) press({ key: 'A', shiftKey: true, ...mod });
      expect(ran).not.toHaveBeenCalled();
    });
    it('une touche réglée par l’utilisateur remplace Maj+A', () => {
      // Dans `act` : le gestionnaire se réabonne avec les nouvelles touches au rendu suivant.
      act(() => { useUiStore.getState().setShortcut('markAllRead', 'm'); });
      press({ key: 'A', shiftKey: true });
      expect(ran).not.toHaveBeenCalled();
      press({ key: 'm' });
      expect(ran).toHaveBeenCalledTimes(1);
    });
    it('les raccourcis en minuscule marchent encore avec le verrouillage des majuscules', () => {
      press({ key: 'R' });
      expect(store.toggleRead).toHaveBeenCalledTimes(1);
    });
  });

  it('n opens the next feed with unread articles, once per press (issue #35)', () => {
    const e = press({ key: 'n' });
    expect(store.selectNextUnreadFeed).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
    press({ key: 'n', repeat: true });
    expect(store.selectNextUnreadFeed).toHaveBeenCalledTimes(1);
  });

  it('leaves a modified arrow to the browser', () => {
    const e = press({ key: 'ArrowDown', altKey: true });
    expect(store.selectNextArticle).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it('leaves a modified ? to the browser', () => {
    const e = press({ key: '?', metaKey: true, shiftKey: true });
    expect(useUiStore.getState().shortcutHelpOpen).toBe(false);
    expect(e.defaultPrevented).toBe(false);
  });

  it.each(['d', 'l', 'o', 'b', '?'])('does not repeat the toggle on %j when the key is held', (key) => {
    const sidebarBefore = useUiStore.getState().sidebarVisible;
    const e = press({ key, repeat: true });
    expect(e.defaultPrevented).toBe(false);
    expect(store.toggleStar).not.toHaveBeenCalled();
    expect(store.toggleReadLater).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
    expect(useUiStore.getState().sidebarVisible).toBe(sidebarBefore);
    expect(useUiStore.getState().shortcutHelpOpen).toBe(false);
  });

  it('keeps moving through the list while an arrow is held', () => {
    press({ key: 'ArrowDown', repeat: true });
    press({ key: 'ArrowDown', repeat: true });
    expect(store.selectNextArticle).toHaveBeenCalledTimes(2);
  });

  it('still opens the palette on ⌘K', () => {
    const e = press({ key: 'k', metaKey: true });
    expect(useUiStore.getState().commandPaletteOpen).toBe(true);
    expect(e.defaultPrevented).toBe(true);
  });
});

// Une surface flottante ouverte possède le clavier, QUEL QUE SOIT le focus.
// Le menu contextuel d'article n'a pas de role (boutons simples, voulu),
// FeedContextMenu et SavedCategoryPicker sont des portails nus, et un Popover
// peut rester ouvert pendant que le focus est ailleurs : la garde sur
// `[role="dialog"]` / `[role="menu"]` focalisé ne voyait aucun des quatre, et
// `s` / `t` lançaient un appel d'IA payant derrière le menu.
/*
 * Un tableau large de l'article défile de côté dans son enveloppe, que Tab
 * atteint dans Chrome. La flèche → y ouvrait un article au lieu de le faire
 * défiler.
 */
describe('useKeyboardNav — flèches dans un bloc de l’article qui défile de côté', () => {
  beforeEach(() => {
    localStorage.clear();
    useUiStore.getState().resetShortcuts();
    useUiStore.setState({ shortcutHelpOpen: false, commandPaletteOpen: false });
    store.selectedArticle = { id: 'a1', read: false, url: 'https://example.com/a' };
    vi.clearAllMocks();
    render(<Harness />);
  });
  afterEach(() => { cleanup(); document.querySelectorAll('.zone').forEach((n) => n.remove()); });

  /** Une touche partie de `#cible`, dans un bloc de `content` px montré sur 300. */
  function from(key: string, { content = 600, overflowX = 'auto', cls = 'article-content', tag = 'div', init = {} } = {}): KeyboardEvent {
    const zone = document.createElement('div');
    zone.className = 'zone';
    zone.innerHTML = `<div class="${cls}"><${tag} class="bloc" tabindex="0" style="overflow-x:${overflowX}"><a id="cible" href="https://e.org">x</a></${tag}></div>`;
    document.body.append(zone);
    const box = zone.querySelector('.bloc')!;
    Object.defineProperty(box, 'scrollWidth', { value: content });
    Object.defineProperty(box, 'clientWidth', { value: 300 });
    const e = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...init });
    zone.querySelector('#cible')!.dispatchEvent(e);
    return e;
  }

  it.each(['div', 'pre'])('→ et ← font défiler un tableau ou du code qui déborde (%s)', (tag) => {
    useUiStore.setState({ shortcuts: { ...useUiStore.getState().shortcuts, nextArticle: 'ArrowLeft' } });
    expect(from('ArrowRight', { tag }).defaultPrevented).toBe(false);
    expect(from('ArrowLeft', { tag }).defaultPrevented).toBe(false);
    expect(store.selectNextArticle).not.toHaveBeenCalled();
  });

  it('↓, ↑ et les lettres gardent leur raccourci depuis le tableau', () => {
    expect(from('ArrowDown').defaultPrevented).toBe(true);
    expect(store.selectNextArticle).toHaveBeenCalledTimes(1);
    expect(from('ArrowUp').defaultPrevented).toBe(true);
    expect(store.selectPrevArticle).toHaveBeenCalledTimes(1);
    from('r');
    expect(store.toggleRead).toHaveBeenCalledTimes(1);
  });

  it('un tableau qui tient, un bloc rogné sans défilement, un bloc hors de l’article : → reste le raccourci', () => {
    expect(from('ArrowRight', { content: 300 }).defaultPrevented).toBe(true);
    expect(from('ArrowRight', { overflowX: 'hidden' }).defaultPrevented).toBe(true);
    expect(from('ArrowRight', { cls: 'barre' }).defaultPrevented).toBe(true);
    expect(press({ key: 'ArrowRight' }).defaultPrevented).toBe(true);
  });
});

describe('useKeyboardNav — sous une surface flottante', () => {
  const noop = () => {};
  const yes = async () => true;
  const article = { id: 'a1', title: 'T', url: 'https://example.com/a', read: false, starred: false, labels: [] } as unknown as Article;
  const feed = { id: 'feed/1', title: 'The Register' } as Subscription;
  const provider = { id: 1, name: 'P', type: 'openai' as const, hasAdminKey: false, shared: false, hasUserKey: false, available: true };

  const SURFACES: Record<string, () => React.ReactElement> = {
    'le menu contextuel d\'article': () => (
      <ArticleContextMenu
        article={article} isReadLater={false} canMarkRange x={30} y={40} sheet={false}
        onClose={noop} onOpenSource={noop} onToggleRead={noop} onMarkRange={noop}
        onToggleStar={noop} onToggleReadLater={noop} onLabels={noop} onCopyLink={noop} onShare={noop}
      />
    ),
    'le menu d\'un flux': () => <FeedContextMenu feed={feed} x={20} y={20} onRename={yes} onDelete={yes} onClose={noop} />,
    'le sélecteur de catégorie': () => <SavedCategoryPicker prefix="saved/" article={article} anchor={{ x: 50, y: 50 }} onClose={noop} />,
    'un Popover': () => createPortal(
      <Popover anchor={null} onClose={noop} label="Traduire"><button role="menuitem">fr</button></Popover>,
      document.body,
    ),
  };

  // Trois touches qui agissent hors surface : suivant (flèche), résumer, traduire.
  function pressAll(): { next: number; ai: Event[] } {
    const ai: Event[] = [];
    const on = (e: Event) => { ai.push(e); };
    window.addEventListener('frirss:ai-summarize', on);
    window.addEventListener('frirss:ai-translate', on);
    store.selectNextArticle.mockClear();
    press({ key: 'ArrowDown' });
    press({ key: 's' });
    press({ key: 't' });
    window.removeEventListener('frirss:ai-summarize', on);
    window.removeEventListener('frirss:ai-translate', on);
    return { next: store.selectNextArticle.mock.calls.length, ai };
  }

  beforeEach(() => {
    localStorage.clear();
    useUiStore.getState().resetShortcuts();
    useUiStore.setState({ shortcutHelpOpen: false, commandPaletteOpen: false, sidebarVisible: true });
    vi.clearAllMocks();
    render(<Harness />);
    useAiStore.setState({
      config: { enabled: true, providers: [provider], userKeysAllowed: false, dailyCap: 0, usageToday: 0, defaultProvider: 1 },
    });
  });

  afterEach(cleanup);

  it('les touches agissent quand aucune surface n\'est ouverte (témoin)', () => {
    const { next, ai } = pressAll();
    expect(next).toBe(1);
    expect(ai).toHaveLength(2);
  });

  it.each(Object.keys(SURFACES))('coupe les raccourcis tant que %s est ouvert, focus ailleurs', (name) => {
    const view = render(SURFACES[name]());
    (document.activeElement as HTMLElement | null)?.blur?.();
    const open = pressAll();
    expect(open.next).toBe(0);
    expect(open.ai).toHaveLength(0);
    expect(document.querySelector('[data-floating-surface]')).not.toBeNull();
    view.unmount();
    // Refermée, plus rien ne retient les touches : une surface qui resterait
    // marquée après son démontage couperait le clavier pour toujours.
    expect(document.querySelector('[data-floating-surface]')).toBeNull();
    const closed = pressAll();
    expect(closed.next).toBe(1);
    expect(closed.ai).toHaveLength(2);
  });

  // Le corps d'un article peut porter l'attribut (DOMPurify garde les
  // `data-*`) : il ne doit pas couper le clavier tant que l'article est
  // ouvert — même piège que `role="dialog"` dans le corps.
  it('ignore un data-floating-surface venu du corps de l\'article', () => {
    const body = document.createElement('div');
    body.className = 'article-content';
    body.innerHTML = '<div data-floating-surface>pub</div>';
    document.body.appendChild(body);
    try {
      const { next, ai } = pressAll();
      expect(next).toBe(1);
      expect(ai).toHaveLength(2);
    } finally {
      body.remove();
    }
  });

  it('garde ⌘K au-dessus des surfaces flottantes', () => {
    render(SURFACES['un Popover']());
    press({ key: 'k', metaKey: true });
    expect(useUiStore.getState().commandPaletteOpen).toBe(true);
  });

  // La palette s'ouvrait SOUS la question, grisée, et y recevait la frappe : on
  // changeait de flux ou de serveur avec la question d'avant encore à l'écran.
  it('⌘K n\'ouvre rien sous une question, et reste retenu', () => {
    render(<ConfirmDialog open title="Se désabonner ?" confirmLabel="Oui" onConfirm={() => {}} onCancel={() => {}} />);
    const e = press({ key: 'k', metaKey: true });
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
    expect(e.defaultPrevented).toBe(true);
  });

  it('⌘K s\'ouvre malgré une classe de question venue du corps de l\'article', () => {
    const body = document.createElement('div');
    body.className = 'article-content';
    body.innerHTML = '<div class="confirm-dialog-root"></div>';
    document.body.appendChild(body);
    press({ key: 'k', metaKey: true });
    expect(useUiStore.getState().commandPaletteOpen).toBe(true);
    body.remove();
  });
});

// Discussion #36 : `i` enregistre l'article ouvert sur Instapaper, seulement si
// le compte a branché son jeton. Sinon la touche reste au navigateur.
describe('useKeyboardNav — Enregistrer sur Instapaper', () => {
  const saved: Event[] = [];
  const on = (e: Event) => { saved.push(e); };

  beforeEach(() => {
    localStorage.clear();
    useUiStore.getState().resetShortcuts();
    useUiStore.setState({ shortcutHelpOpen: false, commandPaletteOpen: false, sidebarVisible: true });
    store.selectedArticle = { id: 'a1', read: false, url: 'https://example.com/a' };
    useInstapaperStore.setState({ status: { connected: true, username: 'alice' } });
    saved.length = 0;
    window.addEventListener(INSTAPAPER_SAVE_EVENT, on);
    render(<Harness />);
  });
  afterEach(() => {
    window.removeEventListener(INSTAPAPER_SAVE_EVENT, on);
    useInstapaperStore.setState({ status: null });
    cleanup();
  });

  it('i demande l’enregistrement, une fois par appui', () => {
    const e = press({ key: 'i' });
    expect(saved).toHaveLength(1);
    expect(e.defaultPrevented).toBe(true);
    press({ key: 'i', repeat: true });
    expect(saved).toHaveLength(1);
  });

  it('sans compte Instapaper branché, la touche reste au navigateur', () => {
    useInstapaperStore.setState({ status: { connected: false, username: null } });
    const e = press({ key: 'i' });
    expect(saved).toHaveLength(0);
    expect(e.defaultPrevented).toBe(false);
  });

  it('sans article ouvert, rien ne part', () => {
    store.selectedArticle = null;
    const e = press({ key: 'i' });
    expect(saved).toHaveLength(0);
    expect(e.defaultPrevented).toBe(false);
  });

  it.each(['metaKey', 'ctrlKey', 'altKey'])('%s+i reste au navigateur', (mod) => {
    const e = press({ key: 'i', [mod]: true });
    expect(saved).toHaveLength(0);
    expect(e.defaultPrevented).toBe(false);
  });
});

// Relecture 1.11.1 : hors ligne ou sans adresse web, personne n'écoute
// l'événement ; la touche était quand même avalée, sans effet ni message.
describe('useKeyboardNav — i reste au navigateur quand rien ne peut partir', () => {
  const saved: Event[] = [];
  const on = (e: Event) => { saved.push(e); };
  beforeEach(() => {
    localStorage.clear();
    useUiStore.getState().resetShortcuts();
    useUiStore.setState({ shortcutHelpOpen: false, commandPaletteOpen: false, sidebarVisible: true });
    useInstapaperStore.setState({ status: { connected: true, username: 'alice' } });
    saved.length = 0;
    window.addEventListener(INSTAPAPER_SAVE_EVENT, on);
    render(<Harness />);
  });
  afterEach(() => {
    window.removeEventListener(INSTAPAPER_SAVE_EVENT, on);
    useInstapaperStore.setState({ status: null });
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    cleanup();
  });

  it('hors ligne', () => {
    store.selectedArticle = { id: 'a1', read: false, url: 'https://example.com/a' };
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    const e = press({ key: 'i' });
    expect(saved).toHaveLength(0);
    expect(e.defaultPrevented).toBe(false);
  });

  it('article sans adresse web', () => {
    store.selectedArticle = { id: 'a1', read: false, url: 'javascript:alert(1)' };
    const e = press({ key: 'i' });
    expect(saved).toHaveLength(0);
    expect(e.defaultPrevented).toBe(false);
  });
});
