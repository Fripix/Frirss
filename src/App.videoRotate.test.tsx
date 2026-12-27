// @vitest-environment jsdom
//
// Tourner le téléphone pendant une vidéo l'arrêtait (campagne 1.12.0-r5, A2
// Android) : chaque disposition a son arbre, donc son volet et son lecteur. Un
// `<iframe>` recréé, ou seulement déplacé, repart de zéro : le même nœud doit
// rester en place tant que le lecteur est à l'écran.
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
vi.mock('./components/ArticleList/ArticleList', () => ({ default: () => <p data-testid="list">liste</p> }));
vi.mock('./components/Sidebar/Sidebar', () => ({ default: () => <p data-testid="sidebar">flux</p> }));

import App from './App';
import { useAuthStore } from './stores/authStore';
import { useFeedStore } from './stores/feedStore';
import { useUiStore } from './stores/uiStore';
import { useThemeStore } from './stores/themeStore';

const video = (id: string) => ({
  id, title: 'Vidéo', summary: '', source: 'Src', sourceId: 'feed/1', content: '<p>description</p>',
  url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', published: 1_700_000_000_000, read: true, starred: false, labels: [],
});
const frame = () => document.querySelector<HTMLIFrameElement>('.yt-facade__frame');
const layout = () => document.documentElement.dataset.layout;
const list = () => document.querySelector('[data-testid="list"]');
const settle = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function turn(width: number) {
  window.innerWidth = width;
  fireEvent(window, new Event('resize'));
  await settle(500);
}
async function open(width: number, play = true) {
  window.innerWidth = width;
  render(<App />);
  await settle(50);
  act(() => useFeedStore.setState({ selectedArticle: video('v1'), articles: [video('v1'), video('v2')] } as never));
  await settle(500);
  if (play) fireEvent.click(document.querySelector('.yt-facade__play')!);
}

const usual = window.innerWidth;
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  useAuthStore.setState({ backendToken: null, isAuthenticated: true } as never);
  useFeedStore.setState({
    selectedArticle: null, loadSubscriptions: async () => {}, restoreSubscriptionsSnapshot: () => new Promise(() => {}),
  } as never);
  useUiStore.setState({ layoutMode: 'auto', panelLayout: '3', readingFocus: false, inlineVideos: true, autoExtractDefault: false, topbarVisible: false } as never);
});
afterEach(() => {
  cleanup();
  window.innerWidth = usual;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('App — tourner l’appareil pendant une vidéo', () => {
  it('téléphone droit puis couché, puis redressé : le même lecteur, l’article en plein écran', async () => {
    await open(412);
    const player = frame();
    expect(player).not.toBeNull();
    await turn(915);
    expect(frame()).toBe(player);
    expect(layout()).toBe('mobile');
    await turn(412);
    expect(frame()).toBe(player);
  });

  it('lancée téléphone couché, puis redressé : le même lecteur, et la liste lui laisse la largeur', async () => {
    await open(915);
    expect(list()).not.toBeNull();
    const player = frame();
    await turn(412);
    expect(frame()).toBe(player);
    expect(list()).toBeNull();
    await turn(915);
    expect(frame()).toBe(player);
    expect(list()).not.toBeNull();
  });

  it('tablette couchée puis droite : le même lecteur, la barre latérale reste, la liste s’efface', async () => {
    await open(1280);
    const player = frame();
    await turn(800);
    expect(frame()).toBe(player);
    expect(document.querySelector('[data-testid="sidebar"]')).not.toBeNull();
    expect(list()).toBeNull();
    // La liste cachée, il faut de quoi y revenir.
    expect(document.querySelector('[title="readingPane.back"]')).not.toBeNull();
  });

  it('sans vidéo lancée, la disposition suit l’écran comme avant', async () => {
    await open(412, false);
    await turn(915);
    expect(layout()).toBe('tablet');
    expect(list()).not.toBeNull();
    await turn(1280);
    expect(layout()).toBe('desktop');
  });

  it('article fermé : la bonne disposition revient, et plus aucun lecteur ne joue', async () => {
    await open(412);
    await turn(915);
    act(() => useFeedStore.getState().selectArticle(null));
    await settle(500);
    expect(frame()).toBeNull();
    expect(layout()).toBe('tablet');
    expect(list()).not.toBeNull();
  });

  it('article suivant : la bonne disposition revient, le nouvel article ouvert', async () => {
    await open(412);
    await turn(915);
    act(() => useFeedStore.setState({ selectedArticle: { ...video('v2'), url: 'https://example.com/x', content: '<p>texte</p>' } } as never));
    await settle(500);
    expect(frame()).toBeNull();
    expect(layout()).toBe('tablet');
    expect(document.querySelector('.reading-pane')?.textContent).toContain('texte');
  });

  // Relecture 1.12.0 : le menu gardait ses 240 px, il en restait 62 aux réglages.
  it('Préférences ouvertes, téléphone redressé : elles prennent tout l’écran, la vidéo continue', async () => {
    await import('./components/Preferences/Preferences');
    await open(915);
    const player = frame();
    act(() => useThemeStore.setState({ preferencesOpen: true } as never));
    await settle(500);
    const prefs = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="preferences.title"]')!;
    const nav = () => prefs().querySelector('.prefs-nav')!;
    expect(prefs().style.width).toBe('min(92vw, 720px)');
    const opened = prefs();
    await turn(412);
    expect(prefs()).toBe(opened);
    expect(prefs().style.width).toBe('100vw');
    expect(nav().className).toContain('w-full');
    // Les tailles du téléphone (`[data-layout="mobile"] .prefs-…`) avec.
    expect(prefs().dataset.layout).toBe('mobile');
    expect(frame()).toBe(player);
    await turn(915);
    expect(prefs().style.width).toBe('min(92vw, 720px)');
    expect(prefs().dataset.layout).toBeUndefined();
    act(() => useThemeStore.setState({ preferencesOpen: false } as never));
  });

  it('disposition choisie à la main : rien à retenir, le lecteur reste aussi', async () => {
    useUiStore.setState({ layoutMode: 'desktop' } as never);
    await open(1280);
    const player = frame();
    await turn(900);
    expect(frame()).toBe(player);
    expect(list()).not.toBeNull();
  });
});
