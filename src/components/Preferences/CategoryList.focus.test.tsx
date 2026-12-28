// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';
import CategoryList from './CategoryList';
import { useFeedStore } from '../../stores/feedStore';
import { useUiStore } from '../../stores/uiStore';
import type { Subscription } from '../../types';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { name?: string; label?: string; value?: string }) => (k === 'app.labelValue' ? `${o?.label} : ${o?.value}` : o?.name ? `${k}:${o.name}` : k) }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

const cat = (name: string) => [{ id: `user/-/label/${name}`, label: name }];
const sub = (id: string, title: string, category?: string) =>
  ({ id, title, categories: category ? cat(category) : [] }) as unknown as Subscription;
const subs = () => useFeedStore.getState().subscriptions;
/** Ce que fait un vrai navigateur quand le bouton focalisé se désactive pendant l'envoi. */
const dropFocus = () => (document.activeElement as HTMLElement | null)?.blur();

// Campagne r3, B3 : après « Renommer » ou « Déplacer », la ligne est
// redessinée (nouvel identifiant) ou part ailleurs, et le focus tombait sur
// <body> — Tab repartait de « Thème », en haut des Préférences.
describe('Préférences › Flux › Catégories — le focus après Renommer et Déplacer', () => {
  beforeEach(() => {
    useUiStore.setState({ toasts: [] });
    useFeedStore.setState({
      subscriptions: [sub('feed/1', 'Un', 'Tech'), sub('feed/2', 'Deux', 'Tech'), sub('feed/3', 'Trois', 'Tech'), sub('feed/9', 'Neuf', 'Zoo')],
      labels: [], categoryIds: [], folderIds: [],
      renameCategory: vi.fn(async (id: string, name: string) => {
        dropFocus();
        useFeedStore.setState({ subscriptions: subs().map((s) => (s.categories?.[0]?.id === id ? { ...s, categories: cat(name.trim()) } : s)) });
        return true;
      }),
      moveFeedToCategory: vi.fn(async (feedId: string, name: string) => {
        dropFocus();
        useFeedStore.setState({ subscriptions: subs().map((s) => (s.id === feedId ? { ...s, categories: cat(name.trim()) } : s)) });
        return true;
      }),
    } as never);
  });

  const renameBtn = (name: string) => screen.getByRole('button', { name: `preferences.categories.rename : ${name}` });
  const moveSelect = (title: string) => screen.getByRole('combobox', { name: `preferences.categories.moveTo : ${title}` });
  const expand = (name: string) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }));

  it('Renommer → Enregistrer : le focus va au bouton Renommer de la catégorie sous son nouveau nom', async () => {
    render(<CategoryList />);
    fireEvent.click(renameBtn('Tech'));
    fireEvent.change(screen.getByRole('textbox', { name: 'preferences.categories.rename' }), { target: { value: 'Tech EN' } });
    const save = screen.getByRole('button', { name: 'preferences.categories.save' });
    save.focus();
    await act(async () => { fireEvent.click(save); });
    expect(document.activeElement).toBe(renameBtn('Tech EN'));
  });

  it('Renommer par Entrée dans le champ : même retour', async () => {
    render(<CategoryList />);
    fireEvent.click(renameBtn('Tech'));
    const field = screen.getByRole('textbox', { name: 'preferences.categories.rename' });
    fireEvent.change(field, { target: { value: 'Tech EN' } });
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }); });
    expect(document.activeElement).toBe(renameBtn('Tech EN'));
  });

  it('Annuler le renommage, ou Échap : le focus revient au bouton Renommer', async () => {
    render(<CategoryList />);
    fireEvent.click(renameBtn('Tech'));
    fireEvent.click(screen.getByRole('button', { name: 'preferences.categories.cancel' }));
    expect(document.activeElement).toBe(renameBtn('Tech'));
    fireEvent.click(renameBtn('Tech'));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'preferences.categories.rename' }), { key: 'Escape' });
    expect(document.activeElement).toBe(renameBtn('Tech'));
  });

  // Le texte abandonné revenait à la réouverture, prêt à être enregistré.
  it.each([
    ['Annuler', () => fireEvent.click(screen.getByRole('button', { name: 'preferences.categories.cancel' }))],
    ['Échap', () => fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })],
  ])('%s, puis rouvrir : le champ repart du nom actuel', (_name, cancel) => {
    render(<CategoryList />);
    fireEvent.click(renameBtn('Tech'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Abandonné' } });
    cancel();
    fireEvent.click(renameBtn('Tech'));
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Tech');
  });

  it('deux Entrée rapides : une seule demande, un seul message', async () => {
    let done: (ok: boolean) => void = () => {};
    const renameCategory = vi.fn(() => new Promise<boolean>((r) => { done = r; }));
    useFeedStore.setState({ renameCategory } as never);
    render(<CategoryList />);
    fireEvent.click(renameBtn('Tech'));
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'Tech EN' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.keyDown(field, { key: 'Enter' });
    await act(async () => { done(true); });
    expect(renameCategory).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().toasts.map((x) => x.message)).toEqual(['preferences.categories.renamed']);
  });

  // Seul Échap sortait de « Nouvelle catégorie » : au doigt, on y restait bloqué.
  it.each([
    ['Annuler', () => fireEvent.click(screen.getByRole('button', { name: 'preferences.categories.cancel' }))],
    ['Échap', () => fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })],
  ])('Nouvelle catégorie → %s : rien ne bouge, le sélecteur du flux reprend le focus, le nom est oublié', (_name, cancel) => {
    render(<CategoryList />);
    expand('Tech');
    fireEvent.change(moveSelect('Un'), { target: { value: '__new__' } });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Abandonnée' } });
    cancel();
    expect(useFeedStore.getState().moveFeedToCategory).not.toHaveBeenCalled();
    expect((moveSelect('Un') as HTMLSelectElement).value).toBe('Tech');
    expect(document.activeElement).toBe(moveSelect('Un'));
    fireEvent.change(moveSelect('Un'), { target: { value: '__new__' } });
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('');
  });

  it('un renommage refusé laisse le champ ouvert, et le focus y revient', async () => {
    useFeedStore.setState({ renameCategory: vi.fn(async () => { dropFocus(); return false; }) } as never);
    render(<CategoryList />);
    fireEvent.click(renameBtn('Tech'));
    const field = screen.getByRole('textbox', { name: 'preferences.categories.rename' });
    fireEvent.change(field, { target: { value: 'Tech EN' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'preferences.categories.save' })); });
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'preferences.categories.rename' }));
  });

  it('un focus posé ailleurs pendant l’envoi n’est pas volé', async () => {
    const elsewhere = document.createElement('button');
    document.body.appendChild(elsewhere);
    try {
      useFeedStore.setState({ renameCategory: vi.fn(async (id: string, name: string) => {
        elsewhere.focus();
        useFeedStore.setState({ subscriptions: subs().map((s) => (s.categories?.[0]?.id === id ? { ...s, categories: cat(name) } : s)) });
        return true;
      }) } as never);
      render(<CategoryList />);
      fireEvent.click(renameBtn('Tech'));
      fireEvent.change(screen.getByRole('textbox', { name: 'preferences.categories.rename' }), { target: { value: 'Tech EN' } });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'preferences.categories.save' })); });
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  const toggle = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });

  it('Déplacer vers… : le flux part, le focus va à l’en-tête de sa catégorie de départ', async () => {
    render(<CategoryList />);
    expand('Tech');
    const select = moveSelect('Deux');
    select.focus();
    await act(async () => { fireEvent.change(select, { target: { value: 'Zoo' } }); });
    expect(document.activeElement).toBe(toggle('Tech'));
  });

  // Relecture D1 : sous Windows et Linux, ↑/↓ sur un sélecteur FERMÉ change la
  // valeur aussitôt. Le focus posé sur le sélecteur du flux suivant faisait
  // partir les flux l'un après l'autre, une écriture FreshRSS par touche.
  it('↓ sur un sélecteur fermé (Windows) : pas de déplacements en cascade', async () => {
    render(<CategoryList />);
    expand('Tech');
    const first = moveSelect('Un');
    first.focus();
    await act(async () => { fireEvent.change(first, { target: { value: 'Zoo' } }); });
    // La touche suivante va à ce qui a le focus.
    const now = document.activeElement as HTMLElement;
    expect(now.tagName).not.toBe('SELECT');
    await act(async () => { fireEvent.change(now, { target: { value: 'Zoo' } }); fireEvent.keyDown(now, { key: 'ArrowDown' }); });
    expect(useFeedStore.getState().moveFeedToCategory).toHaveBeenCalledTimes(1);
    expect(subs().filter((x) => x.categories?.[0]?.label === 'Tech').map((x) => x.title)).toEqual(['Deux', 'Trois']);
  });

  it('Déplacer le dernier flux de la liste : le focus va aussi à l’en-tête de départ', async () => {
    render(<CategoryList />);
    expand('Tech');
    await act(async () => { fireEvent.change(moveSelect('Trois'), { target: { value: 'Zoo' } }); });
    expect(document.activeElement).toBe(toggle('Tech'));
  });

  it('Déplacer le seul flux d’une catégorie (elle disparaît) : le focus va à la catégorie d’arrivée', async () => {
    render(<CategoryList />);
    expand('Zoo');
    await act(async () => { fireEvent.change(moveSelect('Neuf'), { target: { value: 'Tech' } }); });
    expect(screen.queryByRole('button', { name: /^Zoo/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Tech/ }));
  });

  it('Nouvelle catégorie → nom → Déplacer : le focus va à l’en-tête de départ', async () => {
    render(<CategoryList />);
    expand('Tech');
    fireEvent.change(moveSelect('Un'), { target: { value: '__new__' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'preferences.categories.newName' }), { target: { value: 'Neuve' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'preferences.categories.move' })); });
    expect(useFeedStore.getState().moveFeedToCategory).toHaveBeenCalledWith('feed/1', 'Neuve');
    expect(document.activeElement).toBe(toggle('Tech'));
  });

  it('un déplacement refusé : le flux reste, le focus revient à son sélecteur', async () => {
    useFeedStore.setState({ moveFeedToCategory: vi.fn(async () => { dropFocus(); return false; }) } as never);
    render(<CategoryList />);
    expand('Tech');
    await act(async () => { fireEvent.change(moveSelect('Deux'), { target: { value: 'Zoo' } }); });
    expect(document.activeElement).toBe(moveSelect('Deux'));
  });

  it('un flux sans catégorie déplacé : le focus va à l’en-tête « Sans catégorie »', async () => {
    useFeedStore.setState({ subscriptions: [...subs(), sub('feed/20', 'Libre A'), sub('feed/21', 'Libre B')] });
    render(<CategoryList />);
    expand('preferences.categories.none');
    await act(async () => { fireEvent.change(moveSelect('Libre A'), { target: { value: 'Tech' } }); });
    expect(document.activeElement).toBe(toggle('preferences.categories.none'));
  });
});

// Relecture D1 (B3, cas voisin) : la ligne de la catégorie supprimée part avec
// son bouton, et le focus tombait sur <body>.
describe('Préférences › Flux › Catégories — le focus après Supprimer la catégorie', () => {
  const toggle = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });
  beforeEach(() => {
    useUiStore.setState({ toasts: [] });
    useFeedStore.setState({
      subscriptions: [sub('feed/1', 'Un', 'Alpha'), sub('feed/2', 'Deux', 'Tech'), sub('feed/3', 'Trois', 'Zoo')],
      labels: [], categoryIds: [], folderIds: [],
      deleteCategory: vi.fn(async (id: string) => {
        dropFocus();
        useFeedStore.setState({ subscriptions: subs().map((s) => (s.categories?.[0]?.id === id ? { ...s, categories: [] } : s)) });
        return true;
      }),
    } as never);
  });
  async function supprimer(name: string) {
    const trigger = screen.getByRole('button', { name: `preferences.categories.delete : ${name}` });
    trigger.focus();
    fireEvent.click(trigger);
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'preferences.categories.confirmDelete' })); });
  }

  it('le focus va à l’en-tête de la catégorie suivante', async () => {
    render(<CategoryList />);
    await supprimer('Tech');
    expect(screen.queryByRole('button', { name: /^Tech/ })).toBeNull();
    expect(document.activeElement).toBe(toggle('Zoo'));
  });

  it('la dernière catégorie : la précédente', async () => {
    render(<CategoryList />);
    await supprimer('Zoo');
    expect(document.activeElement).toBe(toggle('Tech'));
  });

  it('la seule catégorie : l’en-tête « Sans catégorie », où sont passés ses flux', async () => {
    useFeedStore.setState({ subscriptions: [sub('feed/1', 'Un', 'Alpha')] });
    render(<CategoryList />);
    await supprimer('Alpha');
    expect(document.activeElement).toBe(toggle('preferences.categories.none'));
  });

  it('une suppression refusée : la ligne reste, le focus revient à son bouton Supprimer', async () => {
    useFeedStore.setState({ deleteCategory: vi.fn(async () => { dropFocus(); return false; }) } as never);
    render(<CategoryList />);
    await supprimer('Tech');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'preferences.categories.delete : Tech' }));
  });
});
