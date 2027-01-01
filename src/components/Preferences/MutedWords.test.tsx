// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act, within } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { count?: number; value?: string }) => (o ? `${k}:${o.value ?? o.count}` : k), i18n: { language: 'fr' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import MutedWords from './MutedWords';
import { useFeedStore } from '../../stores/feedStore';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';

const syncCounts = vi.fn(async () => {});
const markMuted = vi.fn(async () => {});
const findMuted = vi.fn();
const field = () => screen.getByRole('textbox') as HTMLInputElement;
const add = (word: string) => { fireEvent.change(field(), { target: { value: word } }); fireEvent.submit(field().form!); };
const words = () => screen.queryAllByRole('listitem').map((li) => li.textContent);
const toasts = () => useUiStore.getState().toasts.map((x) => x.message);

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ activeServerId: '1' } as never);
  useUiStore.setState({ mutedWords: [], mutedWhere: 'title', mutedUpTo: {}, toasts: [] });
  useFeedStore.setState({ syncCounts, markMuted, findMuted } as never);
});
afterEach(cleanup);

describe('Préférences › Lecture › Mots masqués', () => {
  it('ajoute un mot, vide le champ et part de maintenant', () => {
    render(<MutedWords />);
    add(' foot ');
    expect(words()).toEqual(['foot']);
    expect(field().value).toBe('');
    expect(syncCounts).toHaveBeenCalledOnce();
  });

  it('retire un mot, sans perdre le clavier', () => {
    useUiStore.setState({ mutedWords: ['foot', 'horoscope'] });
    render(<MutedWords />);
    fireEvent.click(screen.getByRole('button', { name: 'app.labelValue:foot' }));
    expect(words()).toEqual(['horoscope']);
    expect(document.activeElement).toBe(field());
  });

  it('au doigt, retirer un mot n’ouvre pas le clavier', () => {
    useUiStore.setState({ mutedWords: ['foot'] });
    const { container } = render(<MutedWords />);
    fireEvent.click(screen.getByRole('button', { name: 'app.labelValue:foot' }), { detail: 1 });
    expect(document.activeElement).not.toBe(field());
    expect(container.contains(document.activeElement)).toBe(true);
  });

  it('un champ vide ne s’ajoute pas', () => {
    render(<MutedWords />);
    add('   ');
    expect(words()).toEqual([]);
    expect(syncCounts).not.toHaveBeenCalled();
  });

  it('articles déjà reçus : combien, lesquels, puis marqués après confirmation', async () => {
    useUiStore.setState({ mutedWords: ['foot'] });
    const found = Array.from({ length: 7 }, (_, i) => ({ id: `${i}`, title: `Foot ${i}` }));
    findMuted.mockResolvedValue(found);
    render(<MutedWords />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'preferences.muted.search' })); });
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('preferences.muted.markTitle:7')).toBeTruthy();
    expect(dialog.textContent).toContain('Foot 0');
    expect(dialog.textContent).toContain('preferences.muted.more:2');
    expect(markMuted).not.toHaveBeenCalled();
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'preferences.muted.mark' })); });
    expect(markMuted).toHaveBeenCalledExactlyOnceWith(found);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('aucun article, ou FreshRSS muet : le dit', async () => {
    useUiStore.setState({ mutedWords: ['foot'] });
    render(<MutedWords />);
    const search = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'preferences.muted.search' })); });
    findMuted.mockResolvedValueOnce([]);
    await search();
    expect(toasts()).toEqual(['preferences.muted.none']);
    findMuted.mockRejectedValueOnce(new Error('502'));
    await search();
    expect(toasts()).toContain('preferences.muted.failed');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('la question se ferme si le serveur change', async () => {
    useUiStore.setState({ mutedWords: ['foot'] });
    findMuted.mockResolvedValue([{ id: '1', title: 'Foot' }]);
    render(<MutedWords />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'preferences.muted.search' })); });
    act(() => { useAuthStore.setState({ activeServerId: '2' } as never); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
