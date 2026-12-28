// @vitest-environment jsdom
// Barre du volet de lecture personnalisable sur desktop (Préférences → Mise en page).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';
import type { Article } from '../../types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
}));
vi.mock('../../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(), getStreamContents: vi.fn(),
  getStarredItems: vi.fn(), markAsRead: vi.fn(() => Promise.resolve()),
  markAsUnread: vi.fn(() => Promise.resolve()), markAsStarred: vi.fn(() => Promise.resolve()),
  removeStarred: vi.fn(() => Promise.resolve()), markAllAsRead: vi.fn(() => Promise.resolve()),
  fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(), editFeed: vi.fn(), unsubscribeFeed: vi.fn(),
  getTagList: vi.fn(), getStreamItemCount: vi.fn(), setArticleLabel: vi.fn(),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(),
}));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn(), getAiConfig: vi.fn(), requestAiSummary: vi.fn() }));
vi.mock('../../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}),
  listGet: vi.fn(() => Promise.resolve(undefined)), listPut: vi.fn(() => Promise.resolve()),
  listEvictOlderThan: vi.fn(() => Promise.resolve()), subsGet: vi.fn(() => Promise.resolve(undefined)),
  subsPut: vi.fn(() => Promise.resolve()), queueGet: vi.fn(() => Promise.resolve([])),
  queuePut: vi.fn(() => Promise.resolve()),
}));
vi.mock('../../lib/extractStore', () => ({
  dbGet: vi.fn(() => Promise.resolve(undefined)), dbPut: vi.fn(() => Promise.resolve()),
  dbRecent: vi.fn(() => Promise.resolve([])), dbEvictOlderThan: vi.fn(() => Promise.resolve()),
  dbSetPinned: vi.fn(() => Promise.resolve()),
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));
// Espion qui laisse passer : la vraie ouverture (et sa garde) reste exercée.
vi.mock('../../lib/openExternal', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/openExternal')>();
  return { openExternal: vi.fn(real.openExternal) };
});

let breakpoint: 'desktop' | 'tablet' | 'mobile' = 'desktop';
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => breakpoint, useRawBreakpoint: () => breakpoint }));

import ReadingPane from './ReadingPane';
import { useFeedStore, READ_LATER_LABEL } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { DEFAULT_TOOLBAR_VISIBILITY, TOOLBAR_ITEMS, type ToolbarVisibility } from '../../lib/toolbarItems';
import { probeToolbarCommands, runToolbarCommand } from '../../lib/toolbarCommands';
import { openExternal } from '../../lib/openExternal';

const LABEL = 'user/-/label/Tech';
const article = (over: Partial<Article> = {}) => ({
  id: 'r1', title: 'Titre', summary: 's', source: 'Src', sourceId: 'feed/1',
  content: '<p>rss</p>', url: 'https://example.com/1', published: Date.now(), read: true, starred: false, labels: [],
  ...over,
}) as unknown as Article;
const READING = TOOLBAR_ITEMS.filter((i) => i.zone === 'reading').map((i) => i.id);

function visibility(hidden: string[]): ToolbarVisibility {
  const v = { ...DEFAULT_TOOLBAR_VISIBILITY };
  for (const id of hidden) (v as Record<string, boolean>)[id] = false;
  return v;
}

async function show(opts: { hidden?: string[]; showBack?: boolean; art?: Article } = {}) {
  const a = opts.art ?? article();
  useUiStore.setState({ toolbarVisibility: visibility(opts.hidden ?? []), readingFocus: false } as never);
  useFeedStore.setState({ selectedArticle: a, articles: [a], labels: [{ id: LABEL }], categoryIds: [] } as never);
  const r = render(<ReadingPane showBack={opts.showBack} />);
  await act(async () => { await Promise.resolve(); });
  return r;
}
const toolbar = () => document.querySelector('.reading-toolbar');
const separators = () => [...(toolbar()?.children ?? [])].filter((e) => e.className.includes('w-px')).length;
const btn = (c: ReturnType<typeof render>, name: string) => c.queryAllByRole('button', { name })[0];

afterEach(() => { cleanup(); breakpoint = 'desktop'; });
beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); });

describe('barre du volet — séparateurs', () => {
  it('rien de masqué : deux séparateurs (témoin)', async () => {
    await show();
    expect(separators()).toBe(2);
  });

  it('Étiquettes masquées : un seul séparateur entre les deux groupes restants', async () => {
    const c = await show({ hidden: ['labels'] });
    expect(separators()).toBe(1);
    expect(btn(c, 'readingPane.labels')).toBeUndefined();
  });

  it('Lu, Favori et À lire plus tard masqués : rien avant Étiquettes', async () => {
    await show({ hidden: ['read', 'star', 'readLater'] });
    expect(separators()).toBe(1);
    const first = toolbar()!.children[0];
    expect(first.className.includes('w-px')).toBe(false);
  });

  it('A− / A+ masqués : plus de réglage de taille dans la barre', async () => {
    const c = await show({ hidden: ['fontSize'] });
    expect(btn(c, 'sidebar.reduceText (14px)')).toBeUndefined();
    expect(toolbar()!.querySelector('.font-size-value')).toBeNull();
  });
});

// L'étoile se remplissait, l'horloge non : « Plus tard » allumé ne se voyait
// qu'à la couleur, surtout quand la barre n'a plus que ses icônes.
describe('barre du volet — l’icône pleine dit l’état', () => {
  it.each(['desktop', 'tablet', 'mobile'] as const)('%s : étoile et horloge vides éteintes, pleines allumées', async (format) => {
    breakpoint = format;
    const icon = (c: ReturnType<typeof render>, name: string) => btn(c, name).querySelector('svg')!;
    const off = await show();
    expect(icon(off, 'readingPane.star').getAttribute('fill')).toBe('none');
    expect(icon(off, 'readingPane.readLater').getAttribute('fill')).toBe('none');
    off.unmount();
    const on = await show({ art: article({ starred: true, labels: [READ_LATER_LABEL] }) });
    expect(icon(on, 'readingPane.star').getAttribute('fill')).toBe('currentColor');
    expect(icon(on, 'readingPane.readLater').getAttribute('fill')).toBe('currentColor');
    expect(btn(on, 'readingPane.readLater').getAttribute('aria-pressed')).toBe('true');
  });
});

describe('barre du volet — tout masqué', () => {
  it('en 2 colonnes : pas de barre, la progression en liseré en haut, Retour dans la palette', async () => {
    await show({ hidden: READING, showBack: true });
    expect(toolbar()).toBeNull();
    const scroller = document.querySelector('.nice-scroll') as HTMLElement;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 });
    scroller.scrollTop = 750;
    await act(async () => {
      fireEvent.scroll(scroller);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    const line = document.querySelector('.reading-progress');
    expect(line?.className).toContain('top-0');
    expect(probeToolbarCommands().map((o) => o.command)).toContain('back');
  });

  it('tablette : rendu inchangé, pas de liseré ajouté hors progression', async () => {
    breakpoint = 'tablet';
    await show({ hidden: READING });
    expect(toolbar()).toBeNull();
  });
});

describe('barre du volet — commandes offertes à la palette', () => {
  const commands = () => probeToolbarCommands().map((o) => o.command);

  it('chaque bouton a sa commande, même masqué', async () => {
    await show({ hidden: READING, showBack: true });
    expect(commands()).toEqual(expect.arrayContaining([
      'back', 'read', 'star', 'readLater', `label:${LABEL}`, 'fullContent', 'original', 'share', 'focus', 'fontDown', 'fontUp',
    ]));
  });

  it('pas de Retour hors 2 colonnes, pas de Texte source sans traduction affichée', async () => {
    await show();
    expect(commands()).not.toContain('back');
    expect(commands()).not.toContain('showSource');
  });

  it('Favori bascule l’étoile de l’article ouvert', async () => {
    await show({ hidden: ['star'] });
    await act(async () => { runToolbarCommand('star'); await Promise.resolve(); });
    expect(useFeedStore.getState().selectedArticle?.starred).toBe(true);
  });

  it('une étiquette se pose depuis la palette, libellé « ajouter » puis « retirer »', async () => {
    const spy = vi.fn(async () => {});
    useFeedStore.setState({ toggleArticleLabel: spy } as never);
    await show();
    expect(probeToolbarCommands().find((o) => o.command === `label:${LABEL}`)?.label).toBe('palette.labelAdd');
    act(() => { runToolbarCommand(`label:${LABEL}`); });
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }), LABEL);
    cleanup();
    await show({ art: article({ labels: [LABEL] }) });
    expect(probeToolbarCommands().find((o) => o.command === `label:${LABEL}`)?.label).toBe('palette.labelRemove');
  });

  it('Mode Focus bascule depuis la palette', async () => {
    await show({ hidden: ['focus'] });
    act(() => { runToolbarCommand('focus'); });
    expect(useUiStore.getState().readingFocus).toBe(true);
  });

  it('Favori et À lire plus tard disent ce qu’ils vont faire', async () => {
    const label = (cmd: string) => probeToolbarCommands().find((o) => o.command === cmd)?.label;
    await show();
    expect(label('star')).toBe('articleRow.addStar');
    expect(label('readLater')).toBe('palette.readLaterAdd');
    cleanup();
    await show({ art: article({ starred: true, labels: ['user/-/state/com.google/read-later', 'user/-/label/À lire plus tard'] }) });
    expect(label('star')).toBe('articleRow.removeStar');
  });

  // L'ouverture gardée par REG-027 (noopener, URL http(s) seulement) est
  // `openExternal` : « Ouvrir l'original » de la palette avait sa propre copie.
  it('Ouvrir l’original passe par openExternal, comme la touche O', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await show({ hidden: ['original'] });
    act(() => { runToolbarCommand('original'); });
    expect(openExternal).toHaveBeenCalledWith('https://example.com/1');
    expect(open).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });

  it('une étiquette qui n’existe pas encore se crée depuis la palette', async () => {
    const spy = vi.fn(async () => {});
    useFeedStore.setState({ toggleArticleLabel: spy } as never);
    await show({ hidden: ['labels'] });
    expect(commands()).toContain('newLabel');
    act(() => { runToolbarCommand('newLabel', '  Neuve '); });
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }), 'user/-/label/Neuve');
  });
});

describe('barre du volet — repli des libellés après un remontage', () => {
  it('la barre qui réapparaît (Retour seul visible, passage en 2 colonnes) reçoit son repli', async () => {
    const hidden = READING.filter((id) => id !== 'back');
    const c = await show({ hidden });
    expect(toolbar()).toBeNull();
    c.rerender(<ReadingPane showBack />);
    await act(async () => { await Promise.resolve(); });
    expect((toolbar() as HTMLElement).dataset.fold).toBe('0');
  });
});

// L-10, relecture 1.9.0 : en 2 colonnes ou en grille, l'article ouvert cache
// la liste. « Retour » masqué et barre latérale fermée, plus aucune sortie sans
// clavier. Le volet porte alors le même ☰ de secours que la liste.
describe('☰ de secours dans le volet (L-10)', () => {
  const menus = (c: ReturnType<typeof render>) => c.queryAllByRole('button', { name: 'sidebar.showSidebar' });
  const setSidebar = (open: boolean) => useUiStore.setState({ sidebarVisible: open } as never);

  it('Retour masqué, liste cachée, barre latérale fermée : un ☰ qui la rouvre et y met le focus', async () => {
    setSidebar(false);
    function SidebarStub() {
      const open = useUiStore((s) => s.sidebarVisible);
      return open ? <div className="sidebar"><nav><button>tous</button></nav></div> : null;
    }
    const a = article();
    useUiStore.setState({ toolbarVisibility: visibility(['back']), readingFocus: false } as never);
    useFeedStore.setState({ selectedArticle: a, articles: [a], labels: [], categoryIds: [] } as never);
    const c = render(<><SidebarStub /><ReadingPane showBack /></>);
    await act(async () => { await Promise.resolve(); });
    expect(menus(c)).toHaveLength(1);
    act(() => { fireEvent.click(menus(c)[0]); });
    expect(useUiStore.getState().sidebarVisible).toBe(true);
    expect(menus(c)).toHaveLength(0);
    expect(document.activeElement).toBe(c.getByText('tous'));
  });

  it('barre du volet entièrement masquée : le ☰ flotte quand même', async () => {
    setSidebar(false);
    const c = await show({ hidden: READING, showBack: true });
    expect(toolbar()).toBeNull();
    expect(menus(c)).toHaveLength(1);
  });

  it('pas de ☰ quand Retour est là, en 3 colonnes (liste visible), barre latérale ouverte, ou en focus lecture', async () => {
    setSidebar(false);
    expect(menus(await show({ showBack: true }))).toHaveLength(0);
    cleanup();
    expect(menus(await show({ hidden: ['back'], showBack: false }))).toHaveLength(0);
    cleanup();
    setSidebar(true);
    expect(menus(await show({ hidden: ['back'], showBack: true }))).toHaveLength(0);
    cleanup();
    setSidebar(false);
    const c = await show({ hidden: ['back'], showBack: true });
    act(() => { useUiStore.setState({ readingFocus: true } as never); });
    expect(menus(c)).toHaveLength(0);
  });

  it('tablette et téléphone : jamais (Retour y est toujours)', async () => {
    setSidebar(false);
    breakpoint = 'tablet';
    expect(menus(await show({ hidden: ['back'], showBack: true }))).toHaveLength(0);
  });
});

// Sur téléphone, le mode Focus ne change rien à l'écran : un double toucher
// dans la marge l'allumait en douce, et une rotation (ou une fenêtre
// agrandie) le faisait apparaître sans article — un écran vide, et sur
// Android une entrée d'historique poussée sans geste, que Chrome sautait.
describe('double-clic dans la marge — mode Focus', () => {
  const pane = () => document.querySelector('.reading-pane') as HTMLElement;

  it('sur ordinateur, il allume puis éteint le Focus', async () => {
    await show();
    fireEvent.doubleClick(pane());
    expect(useUiStore.getState().readingFocus).toBe(true);
    fireEvent.doubleClick(pane());
    expect(useUiStore.getState().readingFocus).toBe(false);
  });

  it('sur tablette aussi', async () => {
    breakpoint = 'tablet';
    await show();
    fireEvent.doubleClick(pane());
    expect(useUiStore.getState().readingFocus).toBe(true);
  });

  it('dans le texte de l’article, il sélectionne un mot : pas de Focus', async () => {
    await show({ art: article({ content: '<p id="dbl-body">mot</p>' }) });
    const body = document.querySelector('.article-content p') as HTMLElement;
    fireEvent.doubleClick(body);
    expect(useUiStore.getState().readingFocus).toBe(false);
  });

  it('sur téléphone, où le Focus ne se voit pas, il ne l’allume pas', async () => {
    breakpoint = 'mobile';
    await show();
    fireEvent.doubleClick(pane());
    expect(useUiStore.getState().readingFocus).toBe(false);
  });

  it('sur téléphone, le bouton de la palette reste une commande explicite', async () => {
    breakpoint = 'mobile';
    await show();
    act(() => { runToolbarCommand('focus'); });
    expect(useUiStore.getState().readingFocus).toBe(true);
  });
});

// Filet : quel que soit le chemin, un Focus allumé sans article ne montrait
// qu'un volet vide, sans barre d'outils — seul Échap en sortait, rien au doigt
// sur un iPad en paysage. Le volet vide offre alors de quitter le Focus.
describe('volet vide en mode Focus — une sortie visible', () => {
  async function empty(focus: boolean) {
    useUiStore.setState({ toolbarVisibility: visibility([]), readingFocus: focus } as never);
    useFeedStore.setState({ selectedArticle: null, articles: [], labels: [], categoryIds: [] } as never);
    const r = render(<ReadingPane />);
    await act(async () => { await Promise.resolve(); });
    return r;
  }

  it('Focus allumé, aucun article : un bouton « Quitter le mode Focus » l’éteint', async () => {
    const c = await empty(true);
    const exit = c.getByRole('button', { name: 'readingPane.focusExit' });
    expect(exit.tagName).toBe('BUTTON');
    fireEvent.click(exit);
    expect(useUiStore.getState().readingFocus).toBe(false);
  });

  it('hors Focus, le volet vide reste tel quel : pas de bouton', async () => {
    const c = await empty(false);
    expect(c.queryByRole('button', { name: 'readingPane.focusExit' })).toBeNull();
    expect(c.getByText('readingPane.noArticle')).toBeTruthy();
  });

  it('un article ouvert en Focus : pas de bouton dans le volet vide (la barre a le sien)', async () => {
    await show();
    act(() => { useUiStore.setState({ readingFocus: true } as never); });
    expect(document.querySelector('[data-focus-exit]')).toBeNull();
  });
});
