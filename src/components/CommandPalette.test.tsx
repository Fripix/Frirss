// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, act, screen } from '@testing-library/react';
import CommandPalette from './CommandPalette';
import ConfirmDialog from './ConfirmDialog';
import ShortcutHelp from './ShortcutHelp';
import AddFeedDialog from './Sidebar/AddFeedDialog';
import { useUiStore } from '../stores/uiStore';
import { useFeedStore } from '../stores/feedStore';
import { useAiStore } from '../stores/aiStore';
import { useAuthStore } from '../stores/authStore';
import { useThemeStore } from '../stores/themeStore';
import { AI_TRANSLATE_PROBE, AI_SUMMARIZE_PROBE, answerTranslateProbe } from '../lib/aiTranslateProbe';
import { useToolbarCommands } from '../lib/toolbarCommands';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { label?: string; value?: string; name?: string }) => (k === 'app.labelValue' ? `${o!.label} : ${o!.value}` : k === 'palette.setting' ? o!.name! : k) }),
}));

const provider = { id: 1, name: 'P', type: 'openai' as const, hasAdminKey: false, shared: false, hasUserKey: false, available: true };
const ON = { enabled: true, providers: [provider], userKeysAllowed: false, dailyCap: 0, usageToday: 0, defaultProvider: 1 };
const article = { id: 'a1', title: 'T' } as never;
const LABEL = 'preferences.shortcuts.summarize';

beforeEach(() => {
  // jsdom has no layout: the palette scrolls its cursor row into view.
  Element.prototype.scrollIntoView = vi.fn();
  useUiStore.setState({ commandPaletteOpen: true });
  useFeedStore.setState({ selectedArticle: article });
  useAiStore.setState({ config: ON });
});
afterEach(cleanup);

describe('CommandPalette — summarize action', () => {
  // Le volet de lecture répond à la sonde tant que « Résumer » ferait quelque chose.
  beforeEach(() => { window.addEventListener(AI_SUMMARIZE_PROBE, answerTranslateProbe); });
  afterEach(() => { window.removeEventListener(AI_SUMMARIZE_PROBE, answerTranslateProbe); });

  it('is not offered when the reading pane would not summarise (a summary already shown, offline)', () => {
    window.removeEventListener(AI_SUMMARIZE_PROBE, answerTranslateProbe);
    const { queryByText } = render(<CommandPalette />);
    expect(queryByText(LABEL)).toBeNull();
  });

  it('is offered when an article is open and AI is usable', () => {
    const { getByText } = render(<CommandPalette />);
    expect(getByText(LABEL)).toBeTruthy();
  });

  it('is not offered without an open article', () => {
    useFeedStore.setState({ selectedArticle: null });
    const { queryByText } = render(<CommandPalette />);
    expect(queryByText(LABEL)).toBeNull();
  });

  it('is not offered while AI is off', () => {
    useAiStore.setState({ config: { ...ON, enabled: false } });
    const { queryByText } = render(<CommandPalette />);
    expect(queryByText(LABEL)).toBeNull();
  });

  it('is not offered while no provider is usable', () => {
    useAiStore.setState({ config: { ...ON, providers: [{ ...provider, available: false }] } });
    const { queryByText } = render(<CommandPalette />);
    expect(queryByText(LABEL)).toBeNull();
  });

  it('closes the palette and broadcasts the summarize event when chosen', () => {
    const heard = vi.fn();
    window.addEventListener('frirss:ai-summarize', heard);
    const { getByText } = render(<CommandPalette />);
    fireEvent.click(getByText(LABEL));
    window.removeEventListener('frirss:ai-summarize', heard);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
  });
});

describe('CommandPalette — translate action', () => {
  const TRANSLATE = 'preferences.shortcuts.translate';
  // Le volet de lecture répond à la sonde tant que « Traduire l'article »
  // ferait quelque chose (du texte à traduire, aucune traduction affichée).
  beforeEach(() => {
    window.addEventListener(AI_TRANSLATE_PROBE, answerTranslateProbe);
    window.addEventListener(AI_SUMMARIZE_PROBE, answerTranslateProbe);
  });
  afterEach(() => {
    window.removeEventListener(AI_TRANSLATE_PROBE, answerTranslateProbe);
    window.removeEventListener(AI_SUMMARIZE_PROBE, answerTranslateProbe);
  });

  it('is offered next to the summary when an article is open, AI is usable and the reading pane can translate', () => {
    const { getByText } = render(<CommandPalette />);
    expect(getByText(TRANSLATE)).toBeTruthy();
  });

  it('is not offered when the reading pane would do nothing (translation already shown, nothing to translate)', () => {
    window.removeEventListener(AI_TRANSLATE_PROBE, answerTranslateProbe);
    const { queryByText, getByText } = render(<CommandPalette />);
    expect(queryByText(TRANSLATE)).toBeNull();
    // Le résumé, lui, reste proposé.
    expect(getByText(LABEL)).toBeTruthy();
  });

  it.each([
    ['without an open article', () => useFeedStore.setState({ selectedArticle: null })],
    ['while AI is off', () => useAiStore.setState({ config: { ...ON, enabled: false } })],
    ['while no provider is usable', () => useAiStore.setState({ config: { ...ON, providers: [{ ...provider, available: false }] } })],
  ] as const)('is not offered %s', (_label, setup) => {
    setup();
    const { queryByText } = render(<CommandPalette />);
    expect(queryByText(TRANSLATE)).toBeNull();
  });

  it('closes the palette and broadcasts the translate event, not the summary one, when chosen', () => {
    const translate = vi.fn();
    const summarize = vi.fn();
    window.addEventListener('frirss:ai-translate', translate);
    window.addEventListener('frirss:ai-summarize', summarize);
    const { getByText } = render(<CommandPalette />);
    fireEvent.click(getByText(TRANSLATE));
    window.removeEventListener('frirss:ai-translate', translate);
    window.removeEventListener('frirss:ai-summarize', summarize);
    expect(translate).toHaveBeenCalledTimes(1);
    expect(summarize).not.toHaveBeenCalled();
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
  });
});

// Un clic dans la liste (hors d'une ligne) pose le focus sur <body> : Échap,
// écouté sur le seul champ, ne fermait plus la palette — et le tiroir se tait
// désormais tant qu'une boîte modale est ouverte.
describe('CommandPalette — Échap', () => {
  it('se ferme aussi quand le focus est retombé sur la page', () => {
    render(<CommandPalette />);
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.body.dispatchEvent(ev);
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
    expect(ev.defaultPrevented).toBe(true);
  });
});

// La boîte du dessous écoute Échap en capture : elle prenait la touche, se
// fermait sous la palette (l'adresse tapée avec elle) et rendait le focus à un
// bouton derrière le voile, d'où la palette ne répondait plus.
describe('CommandPalette — Échap par-dessus une boîte ouverte', () => {
  const escape = (target: Element | null = document.activeElement) => fireEvent.keyDown(target!, { key: 'Escape' });
  const openPalette = () => act(() => { useUiStore.setState({ commandPaletteOpen: true }); });
  const paletteOpen = () => useUiStore.getState().commandPaletteOpen;

  it('« Ajouter un flux » : la palette d’abord, la boîte et sa saisie restent ; la boîte ensuite', () => {
    useUiStore.setState({ commandPaletteOpen: false });
    const onClose = vi.fn();
    render(<><CommandPalette /><AddFeedDialog onClose={onClose} /></>);
    const url = screen.getByLabelText(/addFeed.urlLabel/) as HTMLInputElement;
    fireEvent.change(url, { target: { value: 'https://a.example/f' } });
    openPalette();
    escape();
    expect(paletteOpen()).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    expect(url.value).toBe('https://a.example/f');
    escape(url);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('l’aide des raccourcis : la palette d’abord', () => {
    useUiStore.setState({ commandPaletteOpen: false, shortcutHelpOpen: true });
    render(<><ShortcutHelp /><CommandPalette /></>);
    openPalette();
    escape();
    expect(paletteOpen()).toBe(false);
    expect(useUiStore.getState().shortcutHelpOpen).toBe(true);
    escape(document.body);
    expect(useUiStore.getState().shortcutHelpOpen).toBe(false);
  });

  it('focus resté sur un bouton derrière le voile : elle se ferme quand même', () => {
    const behind = document.createElement('button');
    document.body.appendChild(behind);
    render(<CommandPalette />);
    behind.focus();
    escape(behind);
    expect(paletteOpen()).toBe(false);
    behind.remove();
  });

  it('une question posée par-dessus elle garde Échap', () => {
    const onCancel = vi.fn();
    render(<><CommandPalette /><ConfirmDialog open title="?" confirmLabel="ok" onConfirm={() => {}} onCancel={onCancel} /></>);
    escape();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(paletteOpen()).toBe(true);
  });

  it('fermée, elle laisse Échap aux autres', () => {
    useUiStore.setState({ commandPaletteOpen: false });
    render(<CommandPalette />);
    const heard = vi.fn();
    document.addEventListener('keydown', heard);
    escape(document.body);
    document.removeEventListener('keydown', heard);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard.mock.calls[0][0].defaultPrevented).toBe(false);
  });
});

describe('CommandPalette — commandes offertes par les barres', () => {
  function Bar({ run }: { run: (c: string) => void }) {
    useToolbarCommands(() => [{ command: 'demo', item: 'random', label: 'Demo' }], run);
    return null;
  }

  it('liste l’offre sous Actions ; la choisir ferme la palette puis l’exécute', () => {
    const run = vi.fn(() => { expect(useUiStore.getState().commandPaletteOpen).toBe(false); });
    // Les barres sont montées bien avant qu'on ouvre la palette.
    useUiStore.setState({ commandPaletteOpen: false });
    const { getByText } = render(<><Bar run={run} /><CommandPalette /></>);
    act(() => { useUiStore.setState({ commandPaletteOpen: true }); });
    expect(getByText('Demo').closest('button')?.id).toBe('palette-toolbar:demo');
    fireEvent.click(getByText('Demo'));
    expect(run).toHaveBeenCalledWith('demo', undefined);
  });

  // Campagne r3, I1 : l'offre « Tout lu » de la liste porte le libellé du
  // bouton ; « tout marquer » (le nom du raccourci, et du bouton de fin de
  // liste) ne trouvait rien.
  it('« Tout lu » se trouve aussi sous le nom de son raccourci', () => {
    function List() {
      useToolbarCommands(() => [{ command: 'markAllRead', item: 'markAllRead', label: 'articleList.markAllRead' }], () => {});
      return null;
    }
    useUiStore.setState({ commandPaletteOpen: false });
    const { getByRole, queryByText } = render(<><List /><CommandPalette /></>);
    act(() => { useUiStore.setState({ commandPaletteOpen: true }); });
    fireEvent.change(getByRole('combobox'), { target: { value: 'preferences.shortcuts.markAllRead' } });
    expect(queryByText('articleList.markAllRead')?.closest('[role="option"]')?.id).toBe('palette-toolbar:markAllRead');
    expect(queryByText('palette.empty')).toBeNull();
  });

  it('une offre sans autre nom ne se trouve pas sous le nom d’un raccourci', () => {
    const { getByRole, queryByText } = render(<><Bar run={() => {}} /><CommandPalette /></>);
    fireEvent.change(getByRole('combobox'), { target: { value: 'preferences.shortcuts.markAllRead' } });
    expect(queryByText('Demo')).toBeNull();
  });

  it('propose d’afficher ou masquer la barre latérale (le ☰ peut être masqué avec la barre de la liste)', () => {
    useUiStore.setState({ sidebarVisible: false });
    const { getByText } = render(<CommandPalette />);
    fireEvent.click(getByText('preferences.shortcuts.toggleSidebar'));
    expect(useUiStore.getState().sidebarVisible).toBe(true);
  });
});

describe('CommandPalette — créer une étiquette depuis la saisie', () => {
  function Pane({ run }: { run: (c: string, arg?: string) => void }) {
    useToolbarCommands(() => [{ command: 'newLabel', item: 'labels', label: 'palette.labelCreate' }], run);
    return null;
  }
  const open = (run: (c: string, arg?: string) => void) => {
    useUiStore.setState({ commandPaletteOpen: false });
    useFeedStore.setState({ labels: [{ id: 'user/-/label/Tech' }] } as never);
    const c = render(<><Pane run={run} /><CommandPalette /></>);
    act(() => { useUiStore.setState({ commandPaletteOpen: true }); });
    return c;
  };
  const input = (c: ReturnType<typeof render>) => c.getByRole('combobox');

  it('propose « Créer l’étiquette » pour un nom tapé, et le transmet', () => {
    const run = vi.fn();
    const c = open(run);
    fireEvent.change(input(c), { target: { value: 'Neuve' } });
    fireEvent.click(c.getByText('palette.labelCreate'));
    expect(run).toHaveBeenCalledWith('newLabel', 'Neuve');
  });

  it('rien sans saisie, rien pour une étiquette qui existe déjà', () => {
    const c = open(vi.fn());
    expect(c.queryByText('palette.labelCreate')).toBeNull();
    fireEvent.change(input(c), { target: { value: 'tech' } });
    expect(c.queryByText('palette.labelCreate')).toBeNull();
  });

  // Une faute de frappe + Entrée posait une étiquette sur l'article ouvert :
  // « Créer l'étiquette … », seule entrée, était sous le curseur d'office
  // (campagne 1.9.0, L-17).
  it('seule entrée, « Créer l’étiquette » n’est pas choisie d’office : Entrée ne crée rien', () => {
    const run = vi.fn();
    const c = open(run);
    fireEvent.change(input(c), { target: { value: 'Tecj' } });
    expect(c.getByText('palette.labelCreate')).toBeTruthy();
    expect(c.getByText('palette.empty')).toBeTruthy();
    expect(input(c).getAttribute('aria-activedescendant')).toBeNull();
    fireEvent.keyDown(input(c), { key: 'Enter' });
    expect(run).not.toHaveBeenCalled();
    expect(useUiStore.getState().commandPaletteOpen).toBe(true);
  });

  it('↓ la choisit, puis Entrée la crée', () => {
    const run = vi.fn();
    const c = open(run);
    fireEvent.change(input(c), { target: { value: 'Neuve' } });
    fireEvent.keyDown(input(c), { key: 'ArrowDown' });
    expect(input(c).getAttribute('aria-activedescendant')).toBe('palette-toolbar:newLabel');
    fireEvent.keyDown(input(c), { key: 'Enter' });
    expect(run).toHaveBeenCalledWith('newLabel', 'Neuve');
  });

  it('avec d’autres résultats, le premier reste choisi et « Aucun résultat » ne s’affiche pas', () => {
    const c = open(vi.fn());
    fireEvent.change(input(c), { target: { value: 'sidebar.unread' } });
    expect(c.queryByText('palette.empty')).toBeNull();
    expect(input(c).getAttribute('aria-activedescendant')).toBe('palette-view:unread');
  });
});

// Atteinte par Tab, une option gardait le focus : Échap et les flèches,
// écoutés sur le seul champ, n'y faisaient plus rien (campagne 1.9.0, L-20).
describe('CommandPalette — clavier hors du champ', () => {
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];

  it('Échap ferme la palette quand le focus est sur une option', () => {
    render(<CommandPalette />);
    const option = options()[1];
    option.focus();
    fireEvent.keyDown(option, { key: 'Escape' });
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
  });

  it('↓ déplace le curseur quand le focus est sur une option', () => {
    render(<CommandPalette />);
    const option = options()[0];
    option.focus();
    fireEvent.keyDown(option, { key: 'ArrowDown' });
    expect(options()[1].getAttribute('aria-selected')).toBe('true');
  });

  it('Tab n’atteint pas les options : le focus reste dans le champ (curseur porté par aria-activedescendant)', () => {
    render(<CommandPalette />);
    expect(options().length).toBeGreaterThan(0);
    expect(options().every((o) => o.tabIndex === -1)).toBe(true);
  });

  // Relecture 1.9.0 : le piège de focus comptait les options (hors
  // tabulation) — Tab sortait de la boîte depuis le champ, Maj+Tab posait le
  // focus sur une option qu'Entrée n'exécutait pas.
  it('Tab et Maj+Tab laissent le focus dans le champ', () => {
    const c = render(<><button>dehors</button><CommandPalette /></>);
    const field = c.getByRole('combobox');
    act(() => { field.focus(); });
    fireEvent.keyDown(field, { key: 'Tab' });
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(field);
  });

  it('aria-activedescendant désigne une option qui existe, même pour un id avec blancs et barres', () => {
    useFeedStore.setState({ labels: [{ id: 'user/-/label/Mon étiquette' }] } as never);
    const c = render(<CommandPalette />);
    const field = c.getByRole('combobox');
    fireEvent.change(field, { target: { value: 'Mon étiquette' } });
    const target = field.getAttribute('aria-activedescendant');
    expect(target).toBeTruthy();
    expect(target).not.toMatch(/\s|\//);
    expect(document.getElementById(target!)?.getAttribute('role')).toBe('option');
  });
});

// axe : un <li> s'intercalait entre la liste et ses options, structure
// listbox/option invalide (campagne 1.9.0, L-29).
describe('CommandPalette — structure listbox', () => {
  it('la liste ne contient que des groupes nommés, et les groupes que des options', () => {
    render(<CommandPalette />);
    const listbox = document.querySelector('[role="listbox"]') as HTMLElement;
    expect(listbox.getAttribute('aria-label')).toBeTruthy();
    const children = [...listbox.children];
    expect(children.length).toBeGreaterThan(0);
    for (const group of children) {
      expect(group.getAttribute('role')).toBe('group');
      expect(group.getAttribute('aria-label')).toMatch(/^palette\.group\./);
      for (const child of group.children) {
        const role = child.getAttribute('role');
        const hidden = child.getAttribute('aria-hidden') === 'true';
        expect(role === 'option' || hidden).toBe(true);
      }
    }
    for (const option of document.querySelectorAll('[role="option"]')) {
      expect(option.parentElement?.getAttribute('role')).toBe('group');
    }
  });
});

describe('CommandPalette — vue choisie en mode Focus (M3)', () => {
  // En Focus, ni liste ni barre : la vue choisie ouvrait un écran vide. La
  // palette demande au store d'en ouvrir le premier article non lu.
  it('ouvrir un flux, une catégorie ou « Non lus » passe la main à openFirstUnreadInFocus, après la sélection', () => {
    const order: string[] = [];
    const feed = { id: 'feed/1', title: 'Flux A', categories: [{ id: 'user/-/label/News', label: 'News' }] } as never;
    useFeedStore.setState({
      subscriptions: [feed], unreadCounts: {}, labels: [],
      selectView: vi.fn(() => { order.push('select'); }),
      selectCategory: vi.fn(() => { order.push('select'); }),
      openFirstUnreadInFocus: vi.fn(() => { order.push('focus'); }),
    } as never);
    for (const name of ['Flux A', 'News', 'sidebar.unread']) {
      useUiStore.setState({ commandPaletteOpen: true });
      const { getByText, unmount } = render(<CommandPalette />);
      fireEvent.click(getByText(name));
      unmount();
    }
    expect(order).toEqual(['select', 'focus', 'select', 'focus', 'select', 'focus']);
  });
});

describe('CommandPalette — thèmes, réglages et pages des Préférences', () => {
  const ids = () => Array.from(document.querySelectorAll('[role="option"]')).map((o) => o.id.replace(/^palette-/, ''));
  const type = (value: string) => fireEvent.change(screen.getByRole('combobox'), { target: { value } });
  beforeEach(() => {
    useUiStore.setState({ commandPaletteOpen: true });
    useFeedStore.setState({ selectedArticle: null, subscriptions: [], labels: [] });
    useAuthStore.setState({ backendUser: { id: 1, username: 'alice', role: 'user' } as never, backendToken: 'tok' });
    useAiStore.setState({ config: null });
  });

  it('chaque thème, sans celui déjà à l’écran, se charge d’ici', () => {
    const load = vi.fn();
    const before = useThemeStore.getState();
    const [current, other] = before.savedThemes;
    useThemeStore.setState({ theme: { ...before.theme, name: current.name }, loadSavedTheme: load } as never);
    render(<CommandPalette />);
    type('preferences.appearance.theme');
    const shown = Array.from(document.querySelectorAll('[role="option"]')).map((o) => o.textContent);
    expect(shown.some((l) => l!.includes(other.name.replace(/^FriRSS /, '')))).toBe(true);
    expect(shown.some((l) => l!.endsWith(`: ${current.name.replace(/^FriRSS /, '')}`))).toBe(false);
    fireEvent.click(screen.getAllByRole('option').find((o) => o.textContent!.includes(other.name.replace(/^FriRSS /, '')))!);
    expect(load).toHaveBeenCalledWith(other.name);
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
    useThemeStore.setState(before);
  });

  it('« Suivre le thème du système » bascule, et dit s’il est actif', () => {
    const set = vi.fn();
    const before = useThemeStore.getState();
    useThemeStore.setState({ followSystem: true, setFollowSystem: set } as never);
    render(<CommandPalette />);
    type('preferences.themes.followSystem');
    const option = document.getElementById('palette-action:followSystem')!;
    expect(option.textContent).toContain('preferences.themes.active');
    fireEvent.click(option);
    expect(set).toHaveBeenCalledWith(false);
    useThemeStore.setState(before);
  });

  it('chaque page des Préférences, sauf celles que ce compte n’a pas', () => {
    render(<CommandPalette />);
    const pages = () => ids().filter((i) => i.startsWith('action:prefs:')).map((i) => i.slice('action:prefs:'.length));
    expect(pages()).toEqual(['reading', 'appearance', 'layout', 'keyboard', 'feeds', 'labels', 'offline', 'account']);
    cleanup();
    useAuthStore.setState({ backendUser: { id: 1, username: 'root', role: 'admin' } as never });
    render(<CommandPalette />);
    expect(pages()).toEqual(['reading', 'appearance', 'layout', 'keyboard', 'feeds', 'labels', 'offline', 'ai', 'account', 'admin']);
    fireEvent.click(document.getElementById('palette-action:prefs:admin')!);
    expect(useThemeStore.getState()).toMatchObject({ preferencesOpen: true, preferencesTab: 'admin' });
    useThemeStore.getState().closePreferences();
  });

  it('rafraîchir les flux, et en ajouter un', async () => {
    const refresh = vi.fn(async () => {});
    useFeedStore.setState({ refresh } as never);
    render(<CommandPalette />);
    fireEvent.click(document.getElementById('palette-action:refresh')!);
    expect(refresh).toHaveBeenCalledTimes(1);
    act(() => { useUiStore.setState({ commandPaletteOpen: true }); });
    fireEvent.click(document.getElementById('palette-action:addFeed')!);
    expect(screen.getByRole('dialog', { name: 'addFeed.title' })).toBeTruthy();
    // La palette se referme sous la boîte ; le focus reste dans la boîte.
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    // ⌘K par-dessus, puis Échap : ce qui est tapé reste.
    const url = screen.getByRole('dialog').querySelector('input')!;
    fireEvent.change(url, { target: { value: 'https://a.example/f' } });
    act(() => { useUiStore.setState({ commandPaletteOpen: true }); });
    act(() => { useUiStore.setState({ commandPaletteOpen: false }); });
    expect(screen.getByRole('dialog', { name: 'addFeed.title' }).querySelector('input')!.value).toBe('https://a.example/f');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
