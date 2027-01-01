// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react';

// Les clés qui portent une valeur la rendent après elles : c'est elle qu'on vérifie.
const tMock = (k: string, o?: Record<string, unknown>) => {
  if (o?.count !== undefined) return `${k}:${String(o.count)}`;
  if (o?.name !== undefined) return `${k}:${String(o.name)}`;
  if (o?.max !== undefined) return `${k}:${String(o.max)}`;
  return k;
};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: tMock, i18n: { language: 'fr' } }) }));
vi.mock('../../../api/backend', () => ({
  getAiSummaryProfiles: vi.fn(), createAiSummaryProfile: vi.fn(), updateAiSummaryProfile: vi.fn(),
  deleteAiSummaryProfile: vi.fn(), assignAiSummaryProfile: vi.fn(), getAdminUsers: vi.fn(), getAiConfig: vi.fn(),
}));
import {
  getAiSummaryProfiles, createAiSummaryProfile, updateAiSummaryProfile, deleteAiSummaryProfile, assignAiSummaryProfile,
  getAdminUsers, getAiConfig, type AiSummaryProfilesAdmin,
} from '../../../api/backend';
import { useAuthStore } from '../../../stores/authStore';
import { CONFIRM_GRACE_MS } from '../../ConfirmDialog';
import type { User } from '../../../types';
import SummaryInstructions from './SummaryInstructions';

const LIMITS = { maxProfiles: 20, maxNameChars: 40, maxTextChars: 2000 };
const DEFAULT_TEXT = 'Write the summary in the same language as the article.';
const state = (over: Partial<AiSummaryProfilesAdmin> = {}): AiSummaryProfilesAdmin =>
  ({ profiles: [], assignments: {}, defaultText: DEFAULT_TEXT, limits: LIMITS, ...over });
const P = (id: string, name: string, text = 'Texte.') => ({ id, name, text });
const users: User[] = [
  { id: 1, username: 'root', display_name: 'Root', role: 'admin', active: 1 },
  { id: 2, username: 'alice', role: 'user', active: 1 },
  { id: 3, username: 'bob', role: 'user', active: 0 },
];
/** Une erreur telle qu'axios la lève pour une réponse 400 du serveur. */
const httpError = (error: string) => Object.assign(new Error('400'), { isAxiosError: true, response: { status: 400, data: { error } } });

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ backendUser: { id: 1, username: 'root', role: 'admin' }, backendToken: 'tok' });
  vi.mocked(getAdminUsers).mockResolvedValue(users);
  vi.mocked(getAiSummaryProfiles).mockResolvedValue(state());
  vi.mocked(getAiConfig).mockReturnValue(new Promise(() => {}));
});
afterEach(cleanup);

describe('SummaryInstructions — bloc admin des consignes de résumé', () => {
  it('ne charge rien tant que la section est masquée, puis charge à chaque affichage', async () => {
    const r = render(<SummaryInstructions active={false} />);
    expect(getAiSummaryProfiles).not.toHaveBeenCalled();
    r.rerender(<SummaryInstructions active />);
    await waitFor(() => expect(getAiSummaryProfiles).toHaveBeenCalledTimes(1));
    r.rerender(<SummaryInstructions active={false} />);
    r.rerender(<SummaryInstructions active />);
    await waitFor(() => expect(getAiSummaryProfiles).toHaveBeenCalledTimes(2));
  });

  it('liste les consignes avec le nombre de comptes qui les utilisent', async () => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({
      profiles: [P('a', 'Points clés'), P('b', 'Court'), P('c', 'Libre')],
      assignments: { 1: 'a', 2: 'a', 3: 'b' },
    }));
    const { findByText, getAllByRole } = render(<SummaryInstructions active />);
    await findByText('Points clés', { selector: 'span' });
    const rows = getAllByRole('listitem').slice(0, 3).map((li) => li.textContent);
    expect(rows[0]).toContain('ai.instructions.usedBy:2');
    expect(rows[1]).toContain('ai.instructions.usedBy:1');
    expect(rows[2]).toContain('ai.instructions.usedByNone');
  });

  it('sans consigne : l’explication et « Nouvelle consigne », pas de liste des comptes', async () => {
    const { findByRole, getByText, queryByText } = render(<SummaryInstructions active />);
    await findByRole('button', { name: 'ai.instructions.add' });
    expect(getByText('ai.instructions.intro')).toBeTruthy();
    expect(queryByText('ai.instructions.whoTitle')).toBeNull();
  });

  it('une nouvelle consigne part du texte d’origine et ne se crée qu’une fois malgré deux clics', async () => {
    let done: (p: { id: string; name: string; text: string }) => void = () => {};
    vi.mocked(createAiSummaryProfile).mockReturnValue(new Promise((r) => { done = r; }));
    const { findByRole, getByLabelText, getByRole, findByText, queryByRole } = render(<SummaryInstructions active />);
    fireEvent.click(await findByRole('button', { name: 'ai.instructions.add' }));
    const text = getByLabelText('ai.instructions.text') as HTMLTextAreaElement;
    expect(text.value).toBe(DEFAULT_TEXT);
    fireEvent.change(getByLabelText('ai.instructions.name'), { target: { value: ' Points clés ' } });
    fireEvent.change(text, { target: { value: 'Résume en français.' } });
    const save = getByRole('button', { name: 'ai.admin.save' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(createAiSummaryProfile).toHaveBeenCalledTimes(1);
    expect(createAiSummaryProfile).toHaveBeenCalledWith({ name: 'Points clés', text: 'Résume en français.' });
    await act(async () => { done(P('n1', 'Points clés', 'Résume en français.')); });
    expect(await findByText('Points clés', { selector: 'span' })).toBeTruthy();
    // L'éditeur se referme, le bouton d'ajout revient.
    expect(queryByRole('group')).toBeNull();
    expect(getByRole('button', { name: 'ai.instructions.add' })).toBeTruthy();
  });

  it('« Reprendre le texte d’origine » remplace la zone de texte sans rien enregistrer', async () => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: [P('a', 'Points clés', 'Mon texte.')] }));
    const { findByRole, getByLabelText, getByRole } = render(<SummaryInstructions active />);
    fireEvent.click(await findByRole('button', { name: 'ai.admin.edit — Points clés' }));
    const text = getByLabelText('ai.instructions.text') as HTMLTextAreaElement;
    expect(text.value).toBe('Mon texte.');
    expect((getByLabelText('ai.instructions.name') as HTMLInputElement).value).toBe('Points clés');
    fireEvent.click(getByRole('button', { name: 'ai.instructions.reset' }));
    expect(text.value).toBe(DEFAULT_TEXT);
    expect(updateAiSummaryProfile).not.toHaveBeenCalled();
  });

  it('modifier n’envoie que ce qui a changé et garde l’identifiant', async () => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: [P('a', 'Points clés', 'Mon texte.')] }));
    vi.mocked(updateAiSummaryProfile).mockResolvedValue(P('a', 'Points clés', 'Autre texte.'));
    const { findByRole, getByLabelText, getByRole } = render(<SummaryInstructions active />);
    fireEvent.click(await findByRole('button', { name: 'ai.admin.edit — Points clés' }));
    fireEvent.change(getByLabelText('ai.instructions.text'), { target: { value: 'Autre texte.' } });
    fireEvent.click(getByRole('button', { name: 'ai.admin.save' }));
    await waitFor(() => expect(updateAiSummaryProfile).toHaveBeenCalledWith('a', { name: 'Points clés', text: 'Autre texte.' }));
    await waitFor(() => expect(getAiConfig).toHaveBeenCalled());
  });

  // Annuler puis ouvrir une autre consigne pendant l'enregistrement : la réponse
  // fermait la seconde et perdait ce qui venait d'y être tapé.
  it.each([
    ['réussie', true],
    ['refusée', false],
  ])('une réponse lente (%s) ne touche pas l’éditeur ouvert depuis', async (_name, ok) => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: [P('a', 'Un'), P('b', 'Deux')] }));
    let done: (p: { id: string; name: string; text: string }) => void = () => {};
    let fail: (e: unknown) => void = () => {};
    vi.mocked(updateAiSummaryProfile).mockReturnValueOnce(new Promise((res, rej) => { done = res; fail = rej; }));
    const { findByRole, getByLabelText, getByRole, queryByRole } = render(<SummaryInstructions active />);
    fireEvent.click(await findByRole('button', { name: 'ai.admin.edit — Un' }));
    fireEvent.click(getByRole('button', { name: 'ai.admin.save' }));
    fireEvent.click(getByRole('button', { name: 'ai.instructions.cancel' }));
    fireEvent.click(getByRole('button', { name: 'ai.admin.edit — Deux' }));
    fireEvent.change(getByLabelText('ai.instructions.text'), { target: { value: 'Un long texte.' } });
    await act(async () => { if (ok) done(P('a', 'Un bis')); else fail(httpError('duplicate_name')); });
    expect((getByLabelText('ai.instructions.text') as HTMLTextAreaElement).value).toBe('Un long texte.');
    const group = getByRole('group');
    if (ok) {
      expect(getByRole('button', { name: 'ai.admin.edit — Un bis' })).toBeTruthy();
      expect(queryByRole('alert')).toBeNull();
    } else {
      // L'échec se dit, mais hors de l'éditeur, qui n'y est pour rien.
      expect(group.contains(getByRole('alert'))).toBe(false);
    }
    expect((getByRole('button', { name: 'ai.admin.save' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('le compteur suit la saisie, et un texte trop long ou vide ne s’enregistre pas', async () => {
    const { findByRole, getByLabelText, getByRole, getByText } = render(<SummaryInstructions active />);
    fireEvent.click(await findByRole('button', { name: 'ai.instructions.add' }));
    const text = getByLabelText('ai.instructions.text');
    const save = getByRole('button', { name: 'ai.admin.save' }) as HTMLButtonElement;
    fireEvent.change(getByLabelText('ai.instructions.name'), { target: { value: 'N' } });
    fireEvent.change(text, { target: { value: 'x'.repeat(1240) } });
    expect(getByText('1 240 / 2 000')).toBeTruthy();
    expect(save.disabled).toBe(false);
    fireEvent.change(text, { target: { value: 'x'.repeat(2001) } });
    expect(getByText('2 001 / 2 000')).toBeTruthy();
    expect(save.disabled).toBe(true);
    fireEvent.change(text, { target: { value: '   ' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(text, { target: { value: 'ok' } });
    fireEvent.change(getByLabelText('ai.instructions.name'), { target: { value: '  ' } });
    expect(save.disabled).toBe(true);
  });

  it('un nom déjà pris est dit clairement, et la saisie reste', async () => {
    vi.mocked(createAiSummaryProfile).mockRejectedValue(httpError('duplicate_name'));
    const { findByRole, getByLabelText, getByRole } = render(<SummaryInstructions active />);
    fireEvent.click(await findByRole('button', { name: 'ai.instructions.add' }));
    fireEvent.change(getByLabelText('ai.instructions.name'), { target: { value: 'Points' } });
    fireEvent.click(getByRole('button', { name: 'ai.admin.save' }));
    expect((await findByRole('alert')).textContent).toBe('ai.instructions.errors.duplicate_name');
    expect((getByLabelText('ai.instructions.name') as HTMLInputElement).value).toBe('Points');
    // Une seconde tentative repart : le bouton n'est pas resté bloqué.
    fireEvent.click(getByRole('button', { name: 'ai.admin.save' }));
    await waitFor(() => expect(createAiSummaryProfile).toHaveBeenCalledTimes(2));
  });

  it('un nom refusé pour un caractère invisible ou de contrôle le dit, et la saisie reste', async () => {
    vi.mocked(createAiSummaryProfile).mockRejectedValue(httpError('invalid_name_chars'));
    const { findByRole, getByLabelText, getByRole } = render(<SummaryInstructions active />);
    fireEvent.click(await findByRole('button', { name: 'ai.instructions.add' }));
    fireEvent.change(getByLabelText('ai.instructions.name'), { target: { value: 'Points\u200b' } });
    fireEvent.click(getByRole('button', { name: 'ai.admin.save' }));
    expect((await findByRole('alert')).textContent).toBe('ai.instructions.errors.invalid_name_chars');
    expect((getByLabelText('ai.instructions.name') as HTMLInputElement).value).toBe('Points\u200b');
  });

  it('une erreur inconnue donne le message générique', async () => {
    vi.mocked(createAiSummaryProfile).mockRejectedValue(new Error('réseau'));
    const { findByRole, getByLabelText, getByRole } = render(<SummaryInstructions active />);
    fireEvent.click(await findByRole('button', { name: 'ai.instructions.add' }));
    fireEvent.change(getByLabelText('ai.instructions.name'), { target: { value: 'N' } });
    fireEvent.click(getByRole('button', { name: 'ai.admin.save' }));
    expect((await findByRole('alert')).textContent).toBe('ai.instructions.errors.generic');
  });

  it('« Supprimer » demande confirmation en disant combien de comptes sont concernés', async () => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: [P('a', 'Points clés')], assignments: { 1: 'a', 2: 'a' } }));
    vi.mocked(deleteAiSummaryProfile).mockResolvedValue(undefined);
    const { findByRole, getByRole, queryByText } = render(<SummaryInstructions active />);
    fireEvent.click(await findByRole('button', { name: 'ai.admin.delete — Points clés' }));
    const dialog = getByRole('alertdialog');
    expect(dialog.textContent).toContain('ai.instructions.deleteTitle:Points clés');
    expect(dialog.textContent).toContain('ai.instructions.deleteWarning:2');
    expect(deleteAiSummaryProfile).not.toHaveBeenCalled();
    const confirm = within(dialog).getByRole('button', { name: 'ai.admin.delete' });
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    await act(async () => { fireEvent.click(confirm); });
    await waitFor(() => expect(deleteAiSummaryProfile).toHaveBeenCalledWith('a'));
    await waitFor(() => expect(queryByText('Points clés', { selector: 'span' })).toBeNull());
    // Plus de consigne : la liste des comptes n'a plus lieu d'être.
    expect(queryByText('ai.instructions.whoTitle')).toBeNull();
  });

  it('attribue une consigne à un compte dès le choix, et rend la consigne de FriRSS avec null', async () => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: [P('a', 'Points clés'), P('b', 'Court')], assignments: { 2: 'a' } }));
    vi.mocked(assignAiSummaryProfile).mockResolvedValueOnce({ 2: 'b' }).mockResolvedValueOnce({});
    const { findByLabelText } = render(<SummaryInstructions active />);
    const select = await findByLabelText('alice') as HTMLSelectElement;
    expect(select.value).toBe('a');
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['ai.instructions.original', 'Points clés', 'Court']);
    fireEvent.change(select, { target: { value: 'b' } });
    await waitFor(() => expect(assignAiSummaryProfile).toHaveBeenCalledWith(2, 'b'));
    await waitFor(() => expect(select.value).toBe('b'));
    fireEvent.change(select, { target: { value: '' } });
    await waitFor(() => expect(assignAiSummaryProfile).toHaveBeenLastCalledWith(2, null));
    await waitFor(() => expect(select.value).toBe(''));
  });

  it('une attribution qui échoue revient à l’ancienne valeur et le dit', async () => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: [P('a', 'Points clés')], assignments: {} }));
    vi.mocked(assignAiSummaryProfile).mockRejectedValue(new Error('réseau'));
    const { findByLabelText, findByRole } = render(<SummaryInstructions active />);
    const select = await findByLabelText('alice') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'a' } });
    expect((await findByRole('alert')).textContent).toBe('ai.instructions.errors.generic');
    expect(select.value).toBe('');
  });

  it('s’attribuer une consigne recharge la configuration IA (curseur de longueur)', async () => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: [P('a', 'Points clés')] }));
    vi.mocked(assignAiSummaryProfile).mockResolvedValue({ 1: 'a' });
    const { findByLabelText } = render(<SummaryInstructions active />);
    fireEvent.change(await findByLabelText('Root'), { target: { value: 'a' } });
    await waitFor(() => expect(getAiConfig).toHaveBeenCalled());
  });

  it('deux attributions dont les réponses reviennent dans le désordre gardent chacune leur valeur', async () => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: [P('a', 'Points clés')] }));
    const answers: ((v: Record<string, string>) => void)[] = [];
    vi.mocked(assignAiSummaryProfile).mockImplementation(() => new Promise((r) => { answers.push(r); }));
    const { findByLabelText, getByLabelText } = render(<SummaryInstructions active />);
    const root = await findByLabelText('Root') as HTMLSelectElement;
    const alice = getByLabelText('alice') as HTMLSelectElement;
    fireEvent.change(root, { target: { value: 'a' } });
    fireEvent.change(alice, { target: { value: 'a' } });
    await waitFor(() => expect(answers).toHaveLength(2));
    // Le serveur a traité Root puis alice ; la réponse d'alice (complète) arrive d'abord.
    await act(async () => { answers[1]({ 1: 'a', 2: 'a' }); });
    await act(async () => { answers[0]({ 1: 'a' }); });
    expect([root.value, alice.value]).toEqual(['a', 'a']);
  });

  it('l’erreur d’une attribution s’affiche près de la liste des comptes, pas en tête du bloc', async () => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: [P('a', 'Points clés')] }));
    vi.mocked(assignAiSummaryProfile).mockRejectedValue(new Error('réseau'));
    const { findByLabelText, findByRole, getByText } = render(<SummaryInstructions active />);
    fireEvent.change(await findByLabelText('alice'), { target: { value: 'a' } });
    const alert = await findByRole('alert');
    const who = getByText('ai.instructions.whoTitle');
    expect(who.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('le focus ne tombe jamais sur la page : il revient au bouton d’ajout ou au bouton « Modifier »', async () => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: [P('a', 'Points clés'), P('b', 'Court')] }));
    vi.mocked(createAiSummaryProfile).mockResolvedValue(P('n', 'Neuve'));
    vi.mocked(deleteAiSummaryProfile).mockResolvedValue(undefined);
    const { findByRole, getByRole, getByLabelText } = render(<SummaryInstructions active />);
    const add = () => getByRole('button', { name: 'ai.instructions.add' });
    // Nouvelle consigne puis Annuler : le bouton d'ajout, démonté pendant l'édition, reprend le focus.
    fireEvent.click(await findByRole('button', { name: 'ai.instructions.add' }));
    await waitFor(() => expect(document.activeElement).toBe(getByLabelText('ai.instructions.name')));
    fireEvent.click(getByRole('button', { name: 'ai.instructions.cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(add()));
    // Nouvelle consigne puis Enregistrer : pareil.
    fireEvent.click(add());
    fireEvent.change(getByLabelText('ai.instructions.name'), { target: { value: 'Neuve' } });
    fireEvent.click(getByRole('button', { name: 'ai.admin.save' }));
    await waitFor(() => expect(document.activeElement).toBe(add()));
    // Modifier puis Annuler : le bouton « Modifier » de la ligne est toujours là.
    const edit = getByRole('button', { name: 'ai.admin.edit — Court' });
    fireEvent.click(edit);
    fireEvent.click(getByRole('button', { name: 'ai.instructions.cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(edit));
    // Supprimer : la ligne disparaît avec son bouton, le focus va au bouton d'ajout.
    const del = getByRole('button', { name: 'ai.admin.delete — Court' });
    del.focus();
    fireEvent.click(del);
    const confirm = within(getByRole('alertdialog')).getByRole('button', { name: 'ai.admin.delete' });
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    await act(async () => { fireEvent.click(confirm); });
    await waitFor(() => expect(deleteAiSummaryProfile).toHaveBeenCalledWith('b'));
    await waitFor(() => expect(document.activeElement).toBe(add()));
  });

  it('marque un compte désactivé', async () => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: [P('a', 'Points clés')] }));
    const { findByLabelText, getAllByText } = render(<SummaryInstructions active />);
    await findByLabelText('bob');
    expect(getAllByText('ai.instructions.inactive')).toHaveLength(1);
  });

  it('à la limite, « Nouvelle consigne » est désactivé et dit pourquoi', async () => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: Array.from({ length: 20 }, (_, i) => P(`p${i}`, `C${i}`)) }));
    const { findByRole, getByText } = render(<SummaryInstructions active />);
    const add = await findByRole('button', { name: 'ai.instructions.add' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    const why = getByText('ai.instructions.limit:20');
    expect(add.getAttribute('aria-describedby')).toBe(why.id);
  });

  it('un chargement raté le dit, sans liste vide ni bouton trompeurs', async () => {
    vi.mocked(getAiSummaryProfiles).mockRejectedValue(new Error('réseau'));
    const { findByRole, queryByRole } = render(<SummaryInstructions active />);
    expect((await findByRole('alert')).textContent).toBe('ai.instructions.loadFailed');
    expect(queryByRole('button', { name: 'ai.instructions.add' })).toBeNull();
  });

  it('tient des noms extrêmes : sans espace, de droite à gauche, très longs', async () => {
    const long = 'M'.repeat(40);
    const rtl = 'ملخص بالعربية';
    const who = 'Utilisateur'.repeat(18);
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: [P('a', long), P('b', rtl)] }));
    vi.mocked(getAdminUsers).mockResolvedValue([{ id: 2, username: 'x', display_name: who, role: 'user', active: 1 }]);
    const { findByText, getByText } = render(<SummaryInstructions active />);
    for (const text of [long, rtl]) {
      const el = (text === long ? await findByText(text, { selector: 'span' }) : getByText(text, { selector: 'span' }));
      expect(el.getAttribute('dir')).toBe('auto');
      expect(el.className).toContain('truncate');
      // Aligné à gauche même en arabe : sinon le nom part à droite, loin de sa ligne « Utilisée par ».
      expect(el.className).toContain('text-left');
      expect(el.getAttribute('title')).toBe(text);
    }
    const name = getByText(who);
    expect(name.getAttribute('dir')).toBe('auto');
    expect(name.className).toContain('truncate');
    // Coupé à l'écran : le nom entier reste lisible au survol.
    expect(name.getAttribute('title')).toBe(who);
  });

  it('un nom affiché fait d’espaces laisse la place à l’identifiant', async () => {
    vi.mocked(getAiSummaryProfiles).mockResolvedValue(state({ profiles: [P('a', 'Points clés')] }));
    vi.mocked(getAdminUsers).mockResolvedValue([{ id: 2, username: 'alice', display_name: '   ', role: 'user', active: 1 }]);
    const { findByLabelText } = render(<SummaryInstructions active />);
    expect(await findByLabelText('alice')).toBeTruthy();
  });
});
