// @vitest-environment jsdom
// « Enregistrer sur Instapaper » dans le volet : présent seulement jeton branché.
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
vi.mock('../../api/backend', async (orig) => {
  const real = await orig<typeof import('../../api/backend')>();
  return {
    startActualize: vi.fn(), getActualizeStatus: vi.fn(), getAiConfig: vi.fn(), requestAiSummary: vi.fn(),
    getInstapaper: vi.fn(), saveToInstapaper: vi.fn(), instapaperErrorCode: real.instapaperErrorCode,
  };
});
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
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { DEFAULT_TOOLBAR_VISIBILITY } from '../../lib/toolbarItems';
import { probeToolbarCommands, runToolbarCommand } from '../../lib/toolbarCommands';
import { useInstapaperStore, INSTAPAPER_SAVE_EVENT } from '../../stores/instapaperStore';
import { saveToInstapaper } from '../../api/backend';

const article = (over: Partial<Article> = {}) => ({
  id: 'r1', title: 'Titre', summary: 's', source: 'Src', sourceId: 'feed/1',
  content: '<p>rss</p>', url: 'https://example.com/1', published: Date.now(), read: true, starred: false, labels: [],
  ...over,
}) as unknown as Article;

async function show(opts: { connected: boolean; art?: Article; hidden?: string[] }) {
  const a = opts.art ?? article();
  const v = { ...DEFAULT_TOOLBAR_VISIBILITY } as Record<string, boolean>;
  for (const id of opts.hidden ?? []) v[id] = false;
  useInstapaperStore.setState({ status: { connected: opts.connected, username: null } });
  useUiStore.setState({ toolbarVisibility: v, readingFocus: false, toasts: [] } as never);
  useFeedStore.setState({ selectedArticle: a, articles: [a], labels: [], categoryIds: [] } as never);
  const r = render(<ReadingPane />);
  await act(async () => { await Promise.resolve(); });
  return r;
}
const button = (c: ReturnType<typeof render>) => c.queryAllByRole('button', { name: 'instapaper.save' })[0];
const commands = () => probeToolbarCommands().map((o) => o.command);
const http = (status: number, error: string) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { error } } });

afterEach(() => { cleanup(); breakpoint = 'desktop'; });
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
});

describe('volet — Enregistrer sur Instapaper', () => {
  it('sans jeton branché : ni bouton ni commande', async () => {
    const c = await show({ connected: false });
    expect(button(c)).toBeUndefined();
    expect(commands()).not.toContain('instapaper');
  });

  it('sans adresse web : ni bouton ni commande', async () => {
    const c = await show({ connected: true, art: article({ url: 'javascript:alert(1)' }) });
    expect(button(c)).toBeUndefined();
    expect(commands()).not.toContain('instapaper');
  });

  it("jeton branché : le bouton envoie l'adresse et le titre brut, puis le dit", async () => {
    vi.mocked(saveToInstapaper).mockResolvedValue(undefined);
    const c = await show({ connected: true });
    await act(async () => { fireEvent.click(button(c)!); });
    expect(saveToInstapaper).toHaveBeenCalledWith('https://example.com/1', 'Titre');
    expect(useUiStore.getState().toasts.map((t) => t.message)).toContain('instapaper.saved');
  });

  it('masqué dans la barre, la commande de palette reste', async () => {
    vi.mocked(saveToInstapaper).mockResolvedValue(undefined);
    const c = await show({ connected: true, hidden: ['instapaper'] });
    expect(button(c)).toBeUndefined();
    expect(commands()).toContain('instapaper');
    await act(async () => { runToolbarCommand('instapaper'); await Promise.resolve(); });
    expect(saveToInstapaper).toHaveBeenCalledTimes(1);
  });

  it('un jeton refusé : bandeau d’erreur avec un accès aux Préférences', async () => {
    vi.mocked(saveToInstapaper).mockRejectedValue(http(422, 'token_invalid'));
    const c = await show({ connected: true });
    await act(async () => { fireEvent.click(button(c)!); });
    const toast = useUiStore.getState().toasts.at(-1)!;
    expect(toast.message).toBe('instapaper.errors.tokenInvalid');
    expect(toast.tone).toBe('error');
    expect(toast.action?.label).toBe('instapaper.openSettings');
  });

  it('pendant l’envoi, un second clic ne repart pas', async () => {
    let release!: () => void;
    vi.mocked(saveToInstapaper).mockImplementation(() => new Promise<void>((r) => { release = r; }));
    const c = await show({ connected: true });
    await act(async () => { fireEvent.click(button(c)!); });
    await act(async () => { fireEvent.click(button(c)!); });
    expect(saveToInstapaper).toHaveBeenCalledTimes(1);
    await act(async () => { release(); await Promise.resolve(); });
  });
});

// Le raccourci `i` passe par un événement que le volet écoute (useKeyboardNav
// le lance) : mêmes conditions que le bouton, même s'il est masqué.
describe('volet — raccourci Instapaper', () => {
  const fire = () => act(async () => { window.dispatchEvent(new CustomEvent(INSTAPAPER_SAVE_EVENT)); await Promise.resolve(); });

  it('enregistre l’article ouvert, bouton masqué ou non', async () => {
    vi.mocked(saveToInstapaper).mockResolvedValue(undefined);
    await show({ connected: true, hidden: ['instapaper'] });
    await fire();
    expect(saveToInstapaper).toHaveBeenCalledWith('https://example.com/1', 'Titre');
    expect(useUiStore.getState().toasts.map((t) => t.message)).toContain('instapaper.saved');
  });

  it('sans jeton, sans adresse web ou hors ligne : rien ne part', async () => {
    await show({ connected: false });
    await fire();
    cleanup();
    await show({ connected: true, art: article({ url: 'javascript:alert(1)' }) });
    await fire();
    cleanup();
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    await show({ connected: true });
    await fire();
    expect(saveToInstapaper).not.toHaveBeenCalled();
  });
});

// Relecture 1.11.1 : un envoi en cours bloquait tout nouvel envoi, mais seul le
// bouton de l'article parti était grisé — celui de l'article suivant semblait
// actif et un clic ne faisait rien, sans message.
describe('volet — un envoi en cours grise le bouton partout', () => {
  it('passer à un autre article pendant l’envoi : bouton grisé, puis rendu', async () => {
    let release!: () => void;
    vi.mocked(saveToInstapaper).mockImplementation(() => new Promise<void>((r) => { release = r; }));
    const a = article();
    const b = article({ id: 'r2', url: 'https://example.com/2', title: 'Autre' });
    const c = await show({ connected: true, art: a });
    await act(async () => { fireEvent.click(button(c)!); });
    await act(async () => { useFeedStore.setState({ selectedArticle: b, articles: [a, b] } as never); });
    expect((button(c) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { release(); await Promise.resolve(); });
    expect((button(c) as HTMLButtonElement).disabled).toBe(false);
  });
});
