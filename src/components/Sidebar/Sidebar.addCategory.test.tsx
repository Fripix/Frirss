// @vitest-environment jsdom
// « Nouvelle catégorie » : un « + » sur la ligne de Favoris et d'À lire plus
// tard, au lieu de deux lignes permanentes.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react';

vi.hoisted(() => {
  Object.assign(globalThis, { __APP_DEV_VERSION__: '', __APP_VERSION__: '0.0.0' });
  Object.defineProperty(window, 'matchMedia', { writable: true, value: (q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) });
});
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }) }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'mobile' }));
vi.mock('../../api/feeds', () => ({
  getSubscriptionList: vi.fn(), getUnreadCounts: vi.fn(async () => []), getStreamContents: vi.fn(),
  getStarredItems: vi.fn(), markAsRead: vi.fn(), markAsUnread: vi.fn(), markAsStarred: vi.fn(),
  removeStarred: vi.fn(), markAllAsRead: vi.fn(), fetchStreamPage: vi.fn(), subscribeFeed: vi.fn(),
  editFeed: vi.fn(), unsubscribeFeed: vi.fn(), getTagList: vi.fn(), setArticleLabel: vi.fn(),
  renameTag: vi.fn(), deleteTag: vi.fn(), clearWriteToken: vi.fn(), getStreamItemCount: vi.fn(async () => 0),
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));

import Sidebar from './Sidebar';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { STARRED_PREFIX, READ_LATER_PREFIX } from '../../lib/savedCategories';

const real = useFeedStore.getState();
const selectView = vi.fn();
const toggleStar = vi.fn();
// Le nom dit l'action, puis la section : deux « + » ne se confondent pas.
const add = (section: string) => screen.getByRole('button', { name: `saved.newCategory sidebar.${section}` });
const field = () => screen.queryByPlaceholderText('saved.newCategory') as HTMLInputElement | null;
const chevron = (section: string) => screen.queryByRole('button', { name: new RegExp(`(collapse|expand)Category sidebar.${section}$`) });

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  useUiStore.setState({ sidebarVisible: true, sidebarIsPreference: false, organizeMode: false, savedCollapsed: {}, savedCategoryNames: {} } as never);
  useFeedStore.setState({ subscriptions: [], unreadCounts: {}, selectedFeed: null, filter: 'all', labels: [], selectView, toggleStar } as never);
});
afterEach(() => { cleanup(); useFeedStore.setState({ selectView: real.selectView, toggleStar: real.toggleStar }); });

describe('barre latérale — ajouter une catégorie depuis la ligne de la section', () => {
  it('aucune ligne « Nouvelle catégorie » au repos, ni chevron qui ne déplierait rien', () => {
    render(<Sidebar />);
    expect(screen.queryByText('saved.newCategory')).toBeNull();
    expect(chevron('starred')).toBeNull();
    expect(chevron('readLater')).toBeNull();
    expect(add('starred').getAttribute('data-tip')).toBe('saved.newCategory');
  });

  it('« + » ouvre le champ de sa section sans ouvrir la vue ; Entrée la crée et rend le focus', () => {
    render(<Sidebar />);
    act(() => add('readLater').click());
    expect(selectView).not.toHaveBeenCalled();
    expect(useUiStore.getState().sidebarVisible).toBe(true);
    expect(document.activeElement).toBe(field());
    fireEvent.change(field()!, { target: { value: 'Week-end' } });
    fireEvent.submit(field()!.form!);
    expect(useUiStore.getState().savedCategoryNames[READ_LATER_PREFIX]).toEqual(['Week-end']);
    expect(field()).toBeNull();
    expect(document.activeElement).toBe(add('readLater'));
    expect(chevron('readLater')).not.toBeNull();
    expect(chevron('starred')).toBeNull();
  });

  it('section repliée : « + » la déplie', () => {
    useUiStore.setState({ savedCollapsed: { [STARRED_PREFIX]: true }, savedCategoryNames: { [STARRED_PREFIX]: ['Recettes'] } } as never);
    render(<Sidebar />);
    expect(screen.queryByText('Recettes')).toBeNull();
    act(() => add('starred').click());
    expect(screen.getByText('Recettes')).toBeTruthy();
    expect(field()).not.toBeNull();
  });

  it('Échap renonce, oublie la saisie et ne ferme pas le tiroir', () => {
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    render(<Sidebar />);
    act(() => add('starred').click());
    fireEvent.change(field()!, { target: { value: 'Rec' } });
    fireEvent.keyDown(field()!, { key: 'Escape' });
    document.removeEventListener('keydown', outside);
    expect(outside.mock.calls.every(([e]) => e.defaultPrevented)).toBe(true);
    expect(field()).toBeNull();
    expect(useUiStore.getState().savedCategoryNames).toEqual({});
    act(() => add('starred').click());
    expect(field()!.value).toBe('');
  });

  it('de l’une à l’autre : un seul champ, dans la section demandée', () => {
    render(<Sidebar />);
    act(() => add('starred').click());
    act(() => add('readLater').click());
    fireEvent.blur(screen.getAllByPlaceholderText('saved.newCategory')[0]);
    act(() => add('readLater').click());
    fireEvent.change(field()!, { target: { value: 'Plus' } });
    fireEvent.submit(field()!.form!);
    expect(useUiStore.getState().savedCategoryNames).toEqual({ [READ_LATER_PREFIX]: ['Plus'] });
  });

  it('un article lâché sur le « + » est rangé comme sur la ligne', () => {
    render(<Sidebar />);
    const article = { id: 'a', starred: false };
    fireEvent.drop(add('starred'), { dataTransfer: { getData: () => JSON.stringify(article), types: ['application/frirss-article'] } });
    expect(toggleStar).toHaveBeenCalledWith(article);
    expect(field()).toBeNull();
  });

  // jsdom ne met rien en page : ces tests gardent le mécanisme, la matrice
  // (dix langues, un à quatre chiffres) se mesure dans un navigateur.
  const css = fs.readFileSync(path.resolve(__dirname, '../../styles/index.css'), 'utf8');
  const rule = (sel: string) => css.match(new RegExp(`\\n${sel.replace(/[.>:*()[\]]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';

  it('au repos, le nom garde sa place de la 1.12.0 : le « + » ne lui réserve rien', () => {
    // Trois colonnes, icône | nom | comptes : aucune n'est au « + ».
    expect(rule('.sidebar-row--add')).toMatch(/grid-template-columns: auto minmax\(0, 1fr\) auto;/);
    expect(rule('.sidebar-row-main')).toMatch(/grid-template-columns: subgrid;\s*padding-inline: 1rem/);
    expect(rule('.sidebar-row-main > :nth-child(2):not(:last-child)')).toMatch(/margin-right: var\(--name-end, 0\.75rem\)/);
  });

  it('le « + » passe à la ligne, coupée, quand le nom ne lui laisse pas la place', () => {
    const slot = rule('.sidebar-row-slot');
    expect(slot).toMatch(/flex-wrap: var\(--slot-wrap, wrap\)/);
    // `clip`, pas `hidden` : le focus y ferait défiler ; ni `display: none`.
    expect(slot).toMatch(/overflow: clip/);
    // Invisible ou non, seul le « + » lui-même reçoit un clic.
    expect(slot).toMatch(/pointer-events: none/);
    expect(rule('.sidebar-row-slot::before')).toMatch(/content: attr\(data-name\)[^}]*visibility: hidden/);
    render(<Sidebar />);
    const box = add('starred').parentElement!;
    expect(box.className).toBe('sidebar-row-slot');
    expect(box.getAttribute('data-name')).toBe('sidebar.starred');
    expect(box.previousElementSibling!.className).toContain('sidebar-row-main');
  });

  it('survol, clavier, et section ouverte au doigt font la place au « + »', () => {
    const reveal = [...css.matchAll(/\n( *)(\.sidebar-row--add[^{},]*) \{ --slot-wrap: nowrap; --name-end: var\(--add\); \}/g)].map((m) => m[2]);
    expect(reveal).toEqual(['.sidebar-row--add:hover', '.sidebar-row--add:has(:focus-visible)', '.sidebar-row--add[data-open]']);
    act(() => { useFeedStore.setState({ filter: 'starred' } as never); });
    render(<Sidebar />);
    expect(add('starred').closest('.sidebar-row--add')!.hasAttribute('data-open')).toBe(true);
    expect(add('readLater').closest('.sidebar-row--add')!.hasAttribute('data-open')).toBe(false);
  });
});
