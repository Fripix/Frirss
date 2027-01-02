// @vitest-environment jsdom
//
// Supprimer un fournisseur retire sa ligne, donc le bouton « ⋯ » d'où la
// suppression est partie : le focus tombait sur <body>, et Tab repartait du
// choix du thème, tout en haut. Et « Nom, adresse et modèle sont obligatoires »
// restait affiché une fois les champs remplis.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act, within } from '@testing-library/react';
import AdminProviders from './AdminProviders';
import { CONFIRM_GRACE_MS } from '../../ConfirmDialog';
import { createAiProvider, deleteAiProvider, getAiProviders, listAiModels, reorderAiProviders, updateAiProvider, type AiProviderAdmin } from '../../../api/backend';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }) }));
vi.mock('../../../api/backend', () => ({
  getAiProviders: vi.fn(), createAiProvider: vi.fn(), updateAiProvider: vi.fn(), deleteAiProvider: vi.fn(),
  reorderAiProviders: vi.fn(), testAiProvider: vi.fn(), updateAiSettings: vi.fn(), listAiModels: vi.fn(),
  getAiConfig: vi.fn(() => new Promise(() => {})),
}));

const mk = (id: number, name: string): AiProviderAdmin =>
  ({ id, name, type: 'openai', baseUrl: 'http://o', model: 'm', hasAdminKey: false, shared: false, position: id }) as AiProviderAdmin;
const list = (...providers: AiProviderAdmin[]) =>
  vi.mocked(getAiProviders).mockResolvedValue({ providers, settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: null } });

const width = window.innerWidth;
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(deleteAiProvider).mockResolvedValue(undefined as never);
  list(mk(1, 'Ollama'), mk(2, 'Mistral'), mk(3, 'Claude'));
});
afterEach(() => { cleanup(); window.innerWidth = width; });

const more = (name: string) => screen.getByRole('button', { name: `ai.admin.more — ${name}` });

/** « ⋯ » › Supprimer › (la boîte) Supprimer, comme au clavier. */
async function remove(name: string, meanwhile?: () => void) {
  const btn = await screen.findByRole('button', { name: `ai.admin.more — ${name}` });
  btn.focus();
  fireEvent.click(btn);
  fireEvent.click(await screen.findByLabelText(`ai.admin.delete — ${name}`));
  await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
  meanwhile?.();
  const dialog = screen.getAllByRole('dialog').at(-1)!;
  const confirm = within(dialog).getByRole('button', { name: 'ai.admin.delete' });
  confirm.focus();
  await act(async () => { fireEvent.click(confirm); });
}

describe('le focus après la suppression d’un fournisseur', () => {
  it('va au menu de la ligne qui prend sa place', async () => {
    render(<AdminProviders active />);
    await remove('Mistral');
    expect(screen.queryByText('Mistral')).toBeNull();
    expect(document.activeElement).toBe(more('Claude'));
  });

  it('la dernière ligne supprimée : la précédente', async () => {
    render(<AdminProviders active />);
    await remove('Claude');
    expect(document.activeElement).toBe(more('Mistral'));
  });

  it('le dernier fournisseur supprimé : le bouton d’ajout', async () => {
    list(mk(1, 'Ollama'));
    render(<AdminProviders active />);
    await remove('Ollama');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'ai.admin.add' }));
  });

  it('le dernier supprimé, un ajout en cours : l’éditeur garde sa saisie, le focus y reste, hors des champs', async () => {
    list(mk(1, 'Ollama'));
    render(<AdminProviders active />);
    await screen.findByText('Ollama');
    fireEvent.click(screen.getByRole('button', { name: 'ai.admin.add' }));
    fireEvent.change(screen.getByLabelText('ai.admin.name'), { target: { value: 'Neuf' } });
    await remove('Ollama');
    expect((screen.getByLabelText('ai.admin.name') as HTMLInputElement).value).toBe('Neuf');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'ai.admin.close' }));
  });

  it('celui qui est ouvert en modification : l’éditeur se ferme, le focus va au voisin', async () => {
    render(<AdminProviders active />);
    fireEvent.click(await screen.findByRole('button', { name: 'ai.admin.edit — Mistral' }));
    await remove('Mistral');
    expect(screen.queryByLabelText('ai.admin.name')).toBeNull();
    expect(document.activeElement).toBe(more('Claude'));
  });

  it('un autre ouvert en modification : il le reste', async () => {
    render(<AdminProviders active />);
    fireEvent.click(await screen.findByRole('button', { name: 'ai.admin.edit — Claude' }));
    await remove('Mistral');
    expect((screen.getByLabelText('ai.admin.name') as HTMLInputElement).value).toBe('Claude');
    expect(document.activeElement).toBe(more('Claude'));
  });

  it('suppression refusée : la ligne reste, le focus revient à son menu, le message s’affiche', async () => {
    vi.mocked(deleteAiProvider).mockRejectedValue(new Error('HTTP 500'));
    render(<AdminProviders active />);
    await remove('Mistral');
    expect(screen.getByRole('alert').textContent).toBe('ai.admin.saveError');
    expect(document.activeElement).toBe(more('Mistral'));
  });

  it('annulée : le focus revient à son menu', async () => {
    render(<AdminProviders active />);
    const btn = await screen.findByRole('button', { name: 'ai.admin.more — Mistral' });
    btn.focus();
    fireEvent.click(btn);
    fireEvent.click(await screen.findByLabelText('ai.admin.delete — Mistral'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'dialog.cancel' })); });
    expect(deleteAiProvider).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(more('Mistral'));
  });

  it('un focus déjà parti ailleurs n’est pas repris', async () => {
    let done!: () => void;
    vi.mocked(deleteAiProvider).mockReturnValue(new Promise<void>((r) => { done = r; }) as never);
    render(<><AdminProviders active /><input aria-label="ailleurs" /></>);
    await remove('Mistral');
    screen.getByLabelText('ailleurs').focus();
    await act(async () => { done(); });
    expect(screen.queryByText('Mistral')).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('ailleurs'));
  });

  it('au téléphone : un bouton, jamais un champ (le clavier ne s’ouvre pas)', async () => {
    window.innerWidth = 390;
    render(<AdminProviders active />);
    await remove('Mistral');
    expect(document.activeElement).toBe(more('Claude'));
  });
});

describe('le message « champs obligatoires »', () => {
  const alert = () => screen.queryByRole('alert')?.textContent ?? null;
  const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const save = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'ai.admin.save' })); });
  async function emptyEditor() {
    render(<AdminProviders active />);
    await screen.findByText('Ollama');
    fireEvent.click(screen.getByRole('button', { name: 'ai.admin.add' }));
    await save();
    expect(alert()).toBe('ai.admin.missingFields');
  }

  it.each([['ai.admin.name', 'X'], ['ai.admin.baseUrl', 'http://x'], ['ai.admin.model', 'm']])(
    'part dès la saisie (%s), et revient si on enregistre encore incomplet', async (label, value) => {
      await emptyEditor();
      type(label, value);
      expect(alert()).toBeNull();
      await save();
      expect(alert()).toBe('ai.admin.missingFields');
      expect(createAiProvider).not.toHaveBeenCalled();
    });

  it('part aussi quand le modèle est choisi dans la liste', async () => {
    vi.mocked(listAiModels).mockResolvedValue({ ok: true, models: ['gpt-x'] } as never);
    await emptyEditor();
    type('ai.admin.baseUrl', 'http://x');
    await save();
    expect(alert()).toBe('ai.admin.missingFields');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'ai.admin.models.list' })); });
    fireEvent.click(screen.getByText('gpt-x'));
    expect(alert()).toBeNull();
  });

  it('un échec d’enregistrement reste affiché pendant qu’on corrige', async () => {
    vi.mocked(updateAiProvider).mockRejectedValue(new Error('HTTP 500'));
    render(<AdminProviders active />);
    fireEvent.click(await screen.findByRole('button', { name: 'ai.admin.edit — Mistral' }));
    await save();
    expect(alert()).toBe('ai.admin.saveError');
    type('ai.admin.name', 'Mistral 2');
    expect(alert()).toBe('ai.admin.saveError');
  });

  it('l’échec d’une autre ligne (déplacer) aussi', async () => {
    vi.mocked(reorderAiProviders).mockRejectedValue(new Error('HTTP 500'));
    render(<AdminProviders active />);
    fireEvent.click(await screen.findByRole('button', { name: 'ai.admin.edit — Mistral' }));
    fireEvent.click(more('Ollama'));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'ai.admin.moveDown' })); });
    expect(alert()).toBe('ai.admin.saveError');
    type('ai.admin.name', 'Mistral 2');
    expect(alert()).toBe('ai.admin.saveError');
  });

  it('une frappe pendant l’enregistrement ne cache pas l’échec qui suit', async () => {
    let fail!: (e: Error) => void;
    vi.mocked(updateAiProvider).mockReturnValue(new Promise((_, r) => { fail = r; }) as never);
    render(<AdminProviders active />);
    fireEvent.click(await screen.findByRole('button', { name: 'ai.admin.edit — Mistral' }));
    await save();
    type('ai.admin.name', 'Mistral 2');
    await act(async () => { fail(new Error('HTTP 500')); });
    expect(alert()).toBe('ai.admin.saveError');
  });

  it('un échec de chargement n’est pas effacé par la saisie', async () => {
    vi.mocked(getAiProviders).mockRejectedValue(new Error('HTTP 500'));
    render(<AdminProviders active />);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'ai.admin.add' }));
    type('ai.admin.name', 'X');
    expect(alert()).toBe('ai.admin.loadError');
  });
});

// Texte du navigateur à 150 %, tablette : « clé enregistrée » s'écrivait par-dessus
// « Tester ». La rangée tenait sur deux colonnes d'après la largeur de la fenêtre,
// pas celle du panneau. jsdom ne mesure rien : on garde ce qui la décide.
describe('la ligne d’un fournisseur dans un panneau étroit', () => {
  it('ses deux colonnes dépendent de sa propre largeur, pas seulement de la fenêtre', async () => {
    render(<AdminProviders active />);
    const actions = (await screen.findByRole('button', { name: 'ai.admin.more — Ollama' })).parentElement!;
    const model = actions.previousElementSibling!;
    expect(actions.closest('li')!.className).toContain('[container-type:inline-size]');
    for (const half of [model, actions]) {
      expect(half.classList.contains('col-span-2')).toBe(true);
      expect(half.classList.contains('sm:col-span-1')).toBe(false);
      expect(half.className).toContain('sm:[@container(min-width:22rem)]:col-span-1');
    }
  });
});
