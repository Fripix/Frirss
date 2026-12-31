// @vitest-environment jsdom
//
// Dans l'article : nom du flux et mots-clés cliquables, note en bulle, raison
// d'un article complet manquant.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, cleanup, act, fireEvent, waitFor } from '@testing-library/react';
import type { Article } from '../../types';

const extractMock = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}${JSON.stringify(o)}` : k), i18n: { language: 'fr' } }),
}));
vi.mock('../../api/backend', () => ({ startActualize: vi.fn(), getActualizeStatus: vi.fn(), getAiConfig: vi.fn(), requestAiSummary: vi.fn() }));
vi.mock('../../lib/offlineStore', () => ({
  listsPatch: vi.fn(async () => {}), listGet: vi.fn(async () => undefined), listPut: vi.fn(async () => {}),
  listEvictOlderThan: vi.fn(async () => {}), subsGet: vi.fn(async () => undefined), subsPut: vi.fn(async () => {}),
  queueGet: vi.fn(async () => []), queuePut: vi.fn(async () => {}),
}));
vi.mock('../../lib/extractStore', () => ({
  dbGet: vi.fn(async () => undefined), dbPut: vi.fn(async () => {}), dbRecent: vi.fn(async () => []),
  dbEvictOlderThan: vi.fn(async () => {}), dbSetPinned: vi.fn(async () => {}),
}));
vi.mock('../../utils/extractContent', async (orig) => ({
  ...(await orig<typeof import('../../utils/extractContent')>()),
  extractFullContent: (...a: unknown[]) => extractMock.fn(...a),
}));
vi.mock('../../i18n', () => ({ default: { t: (k: string) => k } }));

import ReadingPane from './ReadingPane';
import { useKeyboardNav } from '../../hooks/useKeyboardNav';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import { UpstreamRefusedError } from '../../utils/extractContent';

const FEED = { id: 'feed/1', title: 'Le Flux', categories: [] };
const selectView = vi.fn(); const search = vi.fn(async () => {}); const selectArticle = vi.fn();
const base = { id: 'e1', title: 'Titre', summary: 's', source: 'Le Flux', sourceId: 'feed/1', url: 'https://ex.org/a', published: 1, read: true, starred: false, labels: [], tags: ['Nucléaire'], content: '<p>corps</p>' } as unknown as Article;
async function open(over: Partial<Article> = {}, state: Record<string, unknown> = {}, showBack = false) {
  const article = { ...base, ...over };
  useFeedStore.setState({ selectedArticle: article, articles: [article], subscriptions: [FEED], selectedFeed: null, searchQuery: '', selectView, search, selectArticle, ...state } as never);
  const view = render(<ReadingPane showBack={showBack} />);
  await act(async () => { await Promise.resolve(); });
  return view;
}

beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); extractMock.fn.mockReset(); useUiStore.setState({ feedSettings: {}, autoExtractDefault: false } as never); });
afterEach(cleanup);

describe('nom du flux', () => {
  it('ouvre le flux', async () => {
    const c = await open();
    fireEvent.click(c.getByRole('button', { name: 'Le Flux' }));
    expect(selectView).toHaveBeenCalledExactlyOnceWith(FEED);
  });

  it('reste du texte dans ce flux même, ou sans abonnement', async () => {
    for (const s of [{ selectedFeed: FEED }, { subscriptions: [] }]) {
      const c = await open({}, s);
      expect(c.queryByRole('button', { name: 'Le Flux' })).toBeNull();
      expect(c.getByText('Le Flux')).toBeTruthy();
      cleanup();
    }
  });
});

describe('mot-clé', () => {
  it.each([[false, 0], [true, 1]])('se cherche ; l’article ne se referme que s’il cache la liste (%s)', async (hidesList, closed) => {
    const c = await open({}, {}, hidesList);
    fireEvent.click(c.getByRole('button', { name: /Nucléaire/ }));
    expect(selectArticle).toHaveBeenCalledTimes(closed);
    expect(search).toHaveBeenCalledExactlyOnceWith('Nucléaire');
  });
});

describe('note de bas de page', () => {
  const content = '<p>Texte<sup><a href="#fn1">1</a></sup></p><ol><li id="fn1">Le détail.</li></ol>';
  it('s’ouvre en bulle, Échap la ferme et rend le focus à l’appel', async () => {
    const c = await open({ content });
    const call = c.container.querySelector<HTMLElement>('sup a')!;
    call.focus(); fireEvent.click(call);
    const bubble = c.getByRole('dialog', { name: 'readingPane.note' });
    expect(bubble.textContent).toContain('Le détail.');
    expect(document.activeElement).toBe(bubble);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(c.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(call));
  });

  it('ouverte, aucun raccourci n’agit sur l’article derrière', async () => {
    const next = vi.fn();
    const c = await open({ content }, { selectNextArticle: next });
    const keys = renderHook(() => useKeyboardNav());
    fireEvent.click(c.container.querySelector('sup a')!);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(next).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(next).toHaveBeenCalledTimes(1);
    keys.unmount();
  });

  it('se ferme quand l’article change', async () => {
    const c = await open({ content });
    fireEvent.click(c.container.querySelector('sup a')!);
    act(() => { useFeedStore.setState({ selectedArticle: { ...base, id: 'e2' } } as never); });
    expect(c.queryByRole('dialog')).toBeNull();
  });
});

describe('article complet manquant : la raison', () => {
  it('demandé : elle remplace le message général', async () => {
    extractMock.fn.mockRejectedValue(new UpstreamRefusedError(403));
    const c = await open();
    fireEvent.click(c.getAllByRole('button', { name: /fullContent/ })[0]);
    await waitFor(() => expect(c.container.textContent).toContain('readingPane.extractReason.refused{"status":403}'));
    expect(c.container.textContent).not.toContain('readingPane.extractError');
  });

  it('automatique : elle suit la ligne discrète', async () => {
    useUiStore.setState({ autoExtractDefault: true } as never);
    extractMock.fn.mockRejectedValue(new UpstreamRefusedError(404));
    const c = await open();
    await waitFor(() => expect(c.container.textContent).toContain('readingPane.extractUnavailable'));
    expect(c.container.textContent).toContain('readingPane.extractReason.gone{"status":404}');
  });
});
