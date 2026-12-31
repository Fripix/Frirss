// @vitest-environment jsdom
//
// Trois colonnes forcées sur un téléphone couché : l'article n'avait que 188 px,
// sa barre se faisait défiler et sa date était coupée (campagne 1.12.0-r5, A1 iOS).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('./api/backend', async (original) => ({
  ...(await original<object>()),
  getAuthStatus: () => new Promise(() => {}),
  getServers: () => new Promise(() => {}),
}));
vi.mock('./lib/extractCache', async (original) => ({ ...(await original<object>()), hydrateExtractCache: async () => {} }));
vi.mock('./components/ArticleList/ArticleList', () => ({
  default: ({ cramped }: { cramped?: boolean }) => <p data-testid="list" data-cramped={String(!!cramped)}>liste</p>,
}));
vi.mock('./components/Sidebar/Sidebar', () => ({ default: () => <p data-testid="sidebar">flux</p> }));

import App from './App';
import { useAuthStore } from './stores/authStore';
import { useFeedStore } from './stores/feedStore';
import { useUiStore } from './stores/uiStore';

const article = {
  id: 'a1', title: 'Titre', summary: '', source: 'Src', sourceId: 'feed/1', content: '<p>texte</p>',
  url: 'https://example.com/a1', published: 1_700_000_000_000, read: true, starred: false, labels: [],
};
const has = (id: string) => !!document.querySelector(`[data-testid="${id}"]`);
const pane = () => document.querySelector('.reading-pane');
const settle = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

const usual = window.innerWidth;
/** `screen` : le petit et le grand côté de l'écran ; `width` : la fenêtre. */
async function show(o: { width: number; screen: [number, number]; touch?: boolean; panels?: string; sidebar?: boolean; open?: boolean }) {
  window.innerWidth = o.width;
  vi.stubGlobal('screen', { width: o.screen[0], height: o.screen[1] });
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('coarse') && o.touch !== false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  if (o.sidebar === false) localStorage.setItem('frirss_sidebarVisible', 'false');
  useUiStore.setState({ panelLayout: o.panels ?? '3' } as never);
  render(<App />);
  await settle(50);
  if (o.open !== false) act(() => useFeedStore.setState({ selectedArticle: article, articles: [article] } as never));
  await settle(400);
}
async function turn(width: number) {
  window.innerWidth = width;
  fireEvent(window, new Event('resize'));
  await settle(200);
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  useAuthStore.setState({ backendToken: null, isAuthenticated: true } as never);
  useFeedStore.setState({
    selectedArticle: null, loadSubscriptions: async () => {}, restoreSubscriptionsSnapshot: () => new Promise(() => {}),
  } as never);
  useUiStore.setState({ layoutMode: 'desktop', readingFocus: false, autoExtractDefault: false, topbarVisible: false } as never);
});
afterEach(() => {
  cleanup();
  window.innerWidth = usual;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('App — trois colonnes forcées sur un téléphone', () => {
  it('couché, barre latérale ouverte : l’article remplace la liste, avec de quoi y revenir', async () => {
    await show({ width: 874, screen: [402, 874] });
    expect(has('sidebar')).toBe(true);
    expect(has('list')).toBe(false);
    expect(document.querySelector('[title="readingPane.back"]')).not.toBeNull();
    // Le choix du lecteur n'est pas touché.
    expect(useUiStore.getState().panelLayout).toBe('3');
    expect(localStorage.getItem('frirss_panelLayout')).toBeNull();
  });

  it('couché, aucun article ouvert : la liste prend la place, et le sait', async () => {
    await show({ width: 874, screen: [402, 874], open: false });
    expect(has('list')).toBe(true);
    expect(pane()).toBeNull();
    expect(document.querySelector('[data-testid="list"]')?.getAttribute('data-cramped')).toBe('true');
  });

  // Relecture 1.12.0 : liste écrasée à 169 px, le titre une lettre par ligne.
  it('droit, barre latérale ouverte : la liste garde sa largeur minimale', async () => {
    await show({ width: 390, screen: [390, 844], open: false });
    const list = document.querySelector('[data-testid="list"]')!.closest('section')!;
    expect(list.style.minWidth).toContain('340px');
  });

  it('deux colonnes choisies : la liste prend la place qu’il y a, comme avant', async () => {
    await show({ width: 390, screen: [390, 844], panels: '2', open: false });
    expect(document.querySelector('[data-testid="list"]')!.closest('section')!.style.minWidth).toBe('');
  });

  it('couché, barre latérale masquée : les colonnes tiennent, rien ne change', async () => {
    await show({ width: 874, screen: [402, 874], sidebar: false });
    expect(has('list')).toBe(true);
    expect(pane()).not.toBeNull();
    expect(document.querySelector('[data-testid="list"]')?.getAttribute('data-cramped')).toBe('false');
  });

  it('un petit téléphone qu’on tourne sans changer de format : la place est relue', async () => {
    await show({ width: 740, screen: [360, 740], sidebar: false });
    expect(has('list')).toBe(true);
    await turn(360);
    expect(has('list')).toBe(false);
    await turn(740);
    expect(has('list')).toBe(true);
  });

  it.each([
    ['iPad mini droit', { width: 744, screen: [744, 1133] as [number, number] }],
    ['iPad en écran partagé', { width: 507, screen: [820, 1180] as [number, number] }],
    ['petite fenêtre d’ordinateur', { width: 800, screen: [1440, 900] as [number, number], touch: false }],
    ['fenêtre basse et étroite d’ordinateur', { width: 700, screen: [1366, 768] as [number, number], touch: false }],
  ])('%s : trois colonnes, comme avant', async (_, o) => {
    await show(o);
    expect(has('sidebar')).toBe(true);
    expect(has('list')).toBe(true);
    expect(pane()).not.toBeNull();
  });

  it('la grille d’un téléphone reste une grille', async () => {
    await show({ width: 874, screen: [402, 874], panels: 'grid', open: false });
    expect(document.querySelector('[data-testid="list"]')?.getAttribute('data-cramped')).toBe('false');
  });
});

// Tiroir ouvert, la liste derrière restait lue par VoiceOver et atteinte par Tab.
describe('App — la page derrière le tiroir', () => {
  it.each(['mobile', 'tablet'] as const)('%s : hors d’atteinte tant qu’il est ouvert', async (layoutMode) => {
    useUiStore.setState({ layoutMode, sidebarVisible: false } as never);
    await show({ width: layoutMode === 'mobile' ? 402 : 834, screen: [402, 874], open: false });
    const behind = () => document.querySelector('[data-testid="list"]')!.closest('[inert]');
    act(() => useUiStore.setState({ sidebarVisible: false } as never));
    expect(behind()).toBeNull();
    act(() => useUiStore.setState({ sidebarVisible: true } as never));
    expect(behind()).not.toBeNull();
    expect(document.querySelector('[data-testid="sidebar"]')!.closest('[inert]')).toBeNull();
  });

  // La recherche s'ouvre dans la page inerte : son champ ne prenait pas le focus.
  it('une recherche demandée au clavier ferme le tiroir', async () => {
    useUiStore.setState({ layoutMode: 'tablet' } as never);
    await show({ width: 834, screen: [834, 1194], open: false });
    act(() => useUiStore.setState({ sidebarVisible: true } as never));
    act(() => { window.dispatchEvent(new CustomEvent('frirss:open-search')); });
    expect(useUiStore.getState().sidebarVisible).toBe(false);
  });
});
