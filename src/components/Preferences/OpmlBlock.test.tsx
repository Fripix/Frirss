// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ exportOpml: vi.fn(), importOpml: vi.fn() }));
vi.mock('../../api/feeds', async (original) => ({ ...(await original<object>()), ...api }));
const net = vi.hoisted(() => ({ offline: false }));
vi.mock('../../lib/network', async (original) => ({ ...(await original<object>()), isOffline: () => net.offline }));

import i18n from '../../i18n';
import OpmlBlock from './OpmlBlock';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';
import { useAuthStore } from '../../stores/authStore';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';

const t = (k: string, o?: Record<string, unknown>) => i18n.t(`preferences.opml.${k}`, o as never) as unknown as string;
const sub = (n: number) => ({ id: `feed/${n}`, title: `Flux ${n}`, url: `https://${n}.example/f`, categories: [] });
const file = (...ns: number[]) => {
  const text = `<opml version="2.0"><body>${ns.map((n) => `<outline text="${n}" xmlUrl="https://${n}.example/f"/>`).join('')}</body></opml>`;
  return Object.assign(new File([text], 'flux.opml'), { arrayBuffer: async () => new TextEncoder().encode(text).buffer });
};
/** Les abonnements que FreshRSS rendra à la relecture. */
let after: ReturnType<typeof sub>[];
const reload = vi.fn(async (): Promise<'failed' | void> => { useFeedStore.setState({ subscriptions: after } as never); });
const toasts = () => useUiStore.getState().toasts.map((x) => x.message);
const refusal = (status: number) => Object.assign(new Error(String(status)), { response: { status } });

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  vi.clearAllMocks();
  net.offline = false;
  api.importOpml.mockResolvedValue(undefined);
  useUiStore.setState({ toasts: [] });
  useAuthStore.setState({ activeServerId: '1', serverUrl: 'https://un.example', servers: [{ id: 1, name: 'Maison', url: 'https://un.example', freshrss_user: 'a' }] } as never);
  useFeedStore.setState({ subscriptions: [sub(1)], reloadAfterImport: reload } as never);
  after = [sub(1), sub(2), sub(3)];
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function choose(f: File) {
  await act(async () => { fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [f] } }); });
}
async function confirm() {
  await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: i18n.t('preferences.themes.import') })); });
}

describe('Préférences › Flux › OPML — importer', () => {
  it('laisse choisir un `.opml` sur iOS, qui grise tout type qu’il ne connaît pas', () => {
    render(<OpmlBlock />);
    const accept = document.querySelector<HTMLInputElement>('input[type="file"]')!.accept.split(',');
    expect(accept).toEqual(expect.arrayContaining(['.opml', '.xml', 'application/octet-stream']));
  });

  it('dit combien de flux, et combien sont déjà là, puis envoie le fichier et annonce ce qui est arrivé', async () => {
    render(<OpmlBlock />);
    await choose(file(1, 2, 3));
    const box = screen.getByRole('dialog');
    expect(box.textContent).toContain(t('ask', { count: 3 }));
    expect(box.textContent).toContain(t('known', { count: 1 }));
    expect(api.importOpml).not.toHaveBeenCalled();
    await confirm();
    expect(api.importOpml).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(toasts()).toEqual([t('added', { count: 2 })]));
  });

  it('annuler n’envoie rien', async () => {
    render(<OpmlBlock />);
    await choose(file(2));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('dialog.cancel') }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.importOpml).not.toHaveBeenCalled();
  });

  it('un fichier qui n’est pas de l’OPML : le dit, sans question', async () => {
    render(<OpmlBlock />);
    await choose(Object.assign(new File(['x'], 'x.opml'), { arrayBuffer: async () => new TextEncoder().encode('bonjour').buffer }));
    expect(screen.getByRole('alert').textContent).toBe(t('invalid'));
    expect(screen.queryByRole('dialog')).toBeNull();
    // Un bon fichier ensuite : l'erreur s'en va.
    await choose(file(2));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // FreshRSS répond 400 dès qu'un flux est refusé, les autres ajoutés ; et il
  // va chercher les articles avant de répondre, ce qui dépasse l'échéance.
  it.each([
    ['rien de neuf', null, 0, 'nothingNew'],
    ['refus d’une partie', refusal(400), 2, 'partial'],
    ['refus de tout', refusal(400), 0, 'refused'],
    ['trop gros pour un proxy', refusal(413), 0, 'tooLarge'],
    ['échéance passée, rien encore', refusal(504), 0, 'noAnswer'],
    ['échéance passée, des flux sont là', refusal(504), 2, 'noAnswer'],
    ['connexion coupée', new Error('Network Error'), 0, 'noAnswer'],
    ['FreshRSS en panne', refusal(502), 0, 'importFailed'],
    ['coupé en route par un proxy, des flux sont là', refusal(502), 2, 'noAnswer'],
  ])('%s', async (_, error, added, key) => {
    if (error) api.importOpml.mockRejectedValueOnce(error);
    if (!added) after = [sub(1)];
    render(<OpmlBlock />);
    await choose(file(1, 2, 3));
    await confirm();
    await waitFor(() => expect(toasts()).toEqual([t(key, { count: added })]));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('abonnements illisibles après l’import : n’invente pas de nombre', async () => {
    reload.mockResolvedValueOnce('failed');
    render(<OpmlBlock />);
    await choose(file(2));
    await confirm();
    await waitFor(() => expect(toasts()).toEqual([t('done')]));
  });

  it('serveur changé pendant l’import : le nombre de l’autre ne compte pas', async () => {
    let finish!: () => void;
    api.importOpml.mockReturnValueOnce(new Promise<void>((r) => { finish = r; }));
    render(<OpmlBlock />);
    await choose(file(2));
    await confirm();
    expect(screen.getByRole('status').textContent).toBe(t('importing'));
    act(() => { useAuthStore.setState({ activeServerId: '2' } as never); });
    await act(async () => { finish(); });
    await waitFor(() => expect(toasts()).toEqual([t('done')]));
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('Préférences › Flux › OPML — exporter', () => {
  it('enregistre le fichier au nom du jour', async () => {
    const saved: string[] = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(`${this.download} ${this.href}`); });
    api.exportOpml.mockResolvedValueOnce(new Blob(['<opml/>']));
    render(<OpmlBlock />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('export') })); });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatch(/^frirss-feeds-\d{4}-\d\d-\d\d\.opml blob:x$/);
    expect(screen.queryByRole('alert')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('en échec, le dit', async () => {
    api.exportOpml.mockRejectedValueOnce(refusal(502));
    render(<OpmlBlock />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('export') })); });
    expect(screen.getByRole('alert').textContent).toBe(t('exportFailed'));
  });

  it('hors ligne : le dit, sans rien demander', async () => {
    net.offline = true;
    render(<OpmlBlock />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('export') })); });
    expect(screen.getByRole('alert').textContent).toBe(t('offline'));
    fireEvent.click(screen.getByRole('button', { name: t('import') }));
    expect(api.exportOpml).not.toHaveBeenCalled();
  });
});

describe('Préférences › Flux › OPML — quel serveur', () => {
  it('le nomme dès qu’il y en a plusieurs', async () => {
    const { container } = render(<OpmlBlock />);
    expect(container.textContent).not.toContain('Maison');
    act(() => { useAuthStore.setState({ servers: [{ id: 1, name: 'Maison', url: 'https://un.example' }, { id: 2, name: 'Bureau', url: 'https://deux.example' }] } as never); });
    expect(container.textContent).toContain(t('server', { name: 'Maison' }));
    await choose(file(2));
    expect(screen.getByRole('dialog').textContent).toContain(t('server', { name: 'Maison' }));
  });
});
