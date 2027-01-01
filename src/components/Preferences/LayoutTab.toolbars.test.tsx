// @vitest-environment jsdom
// Préférences → Mise en page : les barres personnalisables sur desktop.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
const bp = vi.hoisted(() => ({ value: 'desktop' as 'desktop' | 'tablet' | 'mobile' }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => bp.value }));

import LayoutTab from './LayoutTab';
import { useUiStore } from '../../stores/uiStore';
import { DEFAULT_TOOLBAR_VISIBILITY, TOOLBAR_ITEMS } from '../../lib/toolbarItems';

const toggle = (c: ReturnType<typeof render>, key: string) => c.getByRole('switch', { name: key }) as HTMLButtonElement;
const itemSwitches = (c: ReturnType<typeof render>, zone: 'list' | 'reading') =>
  TOOLBAR_ITEMS.filter((i) => i.zone === zone).map((i) => toggle(c, `preferences.toolbars.items.${i.id}`));

beforeEach(() => {
  bp.value = 'desktop';
  localStorage.clear();
  useUiStore.setState({ toolbarVisibility: { ...DEFAULT_TOOLBAR_VISIBILITY }, topbarVisible: true, topbarChosen: false });
});
afterEach(cleanup);

describe('LayoutTab — barres sur ordinateur', () => {
  it('un interrupteur par élément du registre : 12 pour la liste, 13 pour le volet', () => {
    const c = render(<LayoutTab />);
    expect(itemSwitches(c, 'list')).toHaveLength(12);
    expect(itemSwitches(c, 'reading')).toHaveLength(13);
  });

  it('un interrupteur masque son élément', () => {
    const c = render(<LayoutTab />);
    fireEvent.click(toggle(c, 'preferences.toolbars.items.random'));
    expect(useUiStore.getState().toolbarVisibility.random).toBe(false);
  });

  it('barre de la liste masquée : ses boutons sont grisés, pas ceux du volet', () => {
    useUiStore.setState({ toolbarVisibility: { ...DEFAULT_TOOLBAR_VISIBILITY, listBar: false } });
    const c = render(<LayoutTab />);
    expect(itemSwitches(c, 'list').every((s) => s.disabled)).toBe(true);
    expect(itemSwitches(c, 'reading').some((s) => s.disabled)).toBe(false);
  });

  it('« Tout réafficher » de la liste remet sa zone et elle seule ; inactif sans rien de masqué', () => {
    useUiStore.setState({ toolbarVisibility: { ...DEFAULT_TOOLBAR_VISIBILITY, listBar: false, random: false, star: false } });
    const c = render(<LayoutTab />);
    const [listReset, readingReset, shortcutsReset] = c.getAllByText('preferences.toolbars.showAll') as HTMLButtonElement[];
    expect(shortcutsReset.disabled).toBe(true);
    fireEvent.click(listReset);
    const v = useUiStore.getState().toolbarVisibility;
    expect(v.listBar).toBe(true);
    expect(v.random).toBe(true);
    expect(v.star).toBe(false);
    expect(readingReset.disabled).toBe(false);
  });

  it('la barre des raccourcis a son interrupteur', () => {
    const c = render(<LayoutTab />);
    fireEvent.click(toggle(c, 'preferences.toolbars.shortcutBarWhole'));
    expect(useUiStore.getState().toolbarVisibility.shortcutBar).toBe(false);
  });

  it('hors desktop, la section dit qu’elle ne vaut que pour l’ordinateur', () => {
    expect(render(<LayoutTab />).queryByText('preferences.toolbars.desktopOnly')).toBeNull();
    cleanup();
    bp.value = 'tablet';
    expect(render(<LayoutTab />).getByText('preferences.toolbars.desktopOnly')).toBeTruthy();
  });
});

describe('LayoutTab — sur tous les écrans', () => {
  it('la barre des serveurs se règle ici aussi : automatique, toujours ou jamais', () => {
    const c = render(<LayoutTab />);
    const choice = (k: string) => c.getByRole('radio', { name: `preferences.toolbars.serverBar${k}` });
    const stored = () => { const { topbarVisible, topbarChosen } = useUiStore.getState(); return { topbarVisible, topbarChosen }; };
    expect(choice('Auto').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(choice('Never'));
    expect(stored()).toEqual({ topbarVisible: false, topbarChosen: true });
    fireEvent.click(choice('Always'));
    expect(choice('Always').getAttribute('aria-checked')).toBe('true');
    expect(stored()).toEqual({ topbarVisible: true, topbarChosen: true });
    fireEvent.click(choice('Auto'));
    expect(stored()).toEqual({ topbarVisible: true, topbarChosen: false });
  });

  it('les quatre icônes des lignes restent là', () => {
    const c = render(<LayoutTab />);
    for (const k of ['star', 'readLater', 'openSource', 'markRead']) expect(toggle(c, `preferences.layout.${k}`)).toBeTruthy();
  });
});

describe('LayoutTab — bandeaux des sous-parties', () => {
  // Un bandeau colle en haut tant que son conteneur est à l'écran. Posé à
  // même la page, celui de « Barre des serveurs » restait collé sur toute la
  // suite et réapparaissait sous « Colonne de lecture » (campagne 1.10.1, M4).
  const bands = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>('h3[data-pref-sub]')].map((h) => h.closest<HTMLElement>('.prefs-h3-row') ?? h);

  it('chaque bandeau est seul dans son conteneur : il cesse de coller à la fin de sa sous-partie', () => {
    const c = render(<LayoutTab />);
    const all = bands(c.container);
    for (const band of all) {
      const inParent = all.filter((b) => band.parentElement!.contains(b));
      expect(inParent, band.textContent ?? '').toEqual([band]);
    }
  });

  it('garde ses sept sous-parties, dans l’ordre', () => {
    const c = render(<LayoutTab />);
    expect([...c.container.querySelectorAll('h3[data-pref-sub] [data-pref-title]')].map((s) => s.textContent)).toEqual([
      'preferences.toolbars.listBar', 'preferences.toolbars.readingBar', 'preferences.toolbars.shortcutBar',
      'preferences.toolbars.serverBar', 'preferences.readingColumn.title', 'preferences.layout.title', 'preferences.prefsNav.title',
    ]);
  });
});
