// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, within, screen, act } from '@testing-library/react';
// Le nom passé à ces clés est ce que l'on vérifie : il est rendu après la clé.
const NAMED = new Set(['ai.user.preferredDefault', 'ai.translation.uiLanguage', 'ai.routing.autoSummaryFor', 'ai.routing.autoTranslateFor', 'ai.routing.summaryTranslateFor', 'ai.routing.panelFor', 'ai.routing.categoryProviderFor', 'ai.routing.feedProviderFor', 'ai.routing.byCategoryOn', 'ai.routing.byCategoryOff', 'ai.admin.editTitle']);
// « Libellé — valeur » : les deux moitiés sont rendues, c'est leur assemblage qu'on vérifie.
const tMock = (k: string, o?: Record<string, unknown>) =>
  k === 'ai.routing.labelValue' ? `${String(o?.label)} — ${String(o?.value)}` : NAMED.has(k) ? `${k}:${String(o?.name)}` : k;
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: tMock, i18n: { language: 'fr' } }) }));
vi.mock('../../api/backend', () => ({
  getAiProviders: vi.fn(), createAiProvider: vi.fn(), updateAiProvider: vi.fn(), deleteAiProvider: vi.fn(),
  reorderAiProviders: vi.fn(), testAiProvider: vi.fn(), updateAiSettings: vi.fn(), getAiConfig: vi.fn(), listAiModels: vi.fn(), setAiUserKey: vi.fn(),
  getAiSummaryProfiles: vi.fn(), createAiSummaryProfile: vi.fn(), updateAiSummaryProfile: vi.fn(), deleteAiSummaryProfile: vi.fn(),
  assignAiSummaryProfile: vi.fn(), getAdminUsers: vi.fn(),
}));
import { getAiProviders, createAiProvider, updateAiProvider, deleteAiProvider, updateAiSettings, testAiProvider, reorderAiProviders, listAiModels, setAiUserKey, getAiConfig, getAiSummaryProfiles, getAdminUsers } from '../../api/backend';
import { useAuthStore } from '../../stores/authStore';
import { useUiStore } from '../../stores/uiStore';
import { useAiStore } from '../../stores/aiStore';
import { useFeedStore } from '../../stores/feedStore';
import type { AiConfig, AiProviderView } from '../../api/backend';
import { CONFIRM_GRACE_MS } from '../ConfirmDialog';
import { AI_LANGUAGES, languageName } from '../../lib/aiLanguages';
import AiTab from './AiTab';

const admin = { id: 1, username: 'root', role: 'admin' as const };
const user = { id: 2, username: 'alice', role: 'user' as const };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAiProviders).mockResolvedValue({ providers: [], settings: { enabled: false, userKeysAllowed: false, dailyCap: 50, defaultProvider: null } });
  // La section recharge la configuration IA à chaque affichage ; en attente par
  // défaut, pour que la configuration posée par chaque test reste celle qu'il voit.
  vi.mocked(getAiConfig).mockReturnValue(new Promise(() => {}));
  // Le bloc « Consignes de résumé » de l'admin : vide par défaut.
  vi.mocked(getAiSummaryProfiles).mockResolvedValue({ profiles: [], assignments: {}, defaultText: 'Default.', limits: { maxProfiles: 20, maxNameChars: 40, maxTextChars: 2000 } });
  vi.mocked(getAdminUsers).mockResolvedValue([]);
});
afterEach(cleanup);

describe('AiTab — fresh AI config on each visit', () => {
  const cfg = (usageToday: number): AiConfig =>
    ({ enabled: true, providers: [], userKeysAllowed: false, dailyCap: 50, usageToday, defaultProvider: null });
  // Une session ouverte : `load()` ignore une réponse arrivée sans jeton.
  beforeEach(() => { useAuthStore.setState({ backendUser: user, backendToken: 'tok' }); });
  afterEach(() => { useAiStore.setState({ config: null }); useAuthStore.setState({ backendToken: null }); });

  it('reloads the config each time the section becomes active, never while hidden', async () => {
    useAiStore.setState({ config: cfg(1) });
    vi.mocked(getAiConfig).mockResolvedValue(cfg(7));
    const r = render(<AiTab active={false} />);
    expect(getAiConfig).not.toHaveBeenCalled();
    r.rerender(<AiTab active />);
    expect(getAiConfig).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(useAiStore.getState().config?.usageToday).toBe(7));
    r.rerender(<AiTab active={false} />);
    expect(getAiConfig).toHaveBeenCalledTimes(1);
    r.rerender(<AiTab active />);
    expect(getAiConfig).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(useAiStore.getState().config?.usageToday).toBe(7));
  });
});

describe('AiTab', () => {
  it('a plain user sees the « Résumés » block with the intro, never the providers block', async () => {
    useAuthStore.setState({ backendUser: user });
    const { findByText, queryByText, getByText } = render(<AiTab active />);
    expect(await findByText('ai.userIntro')).toBeTruthy();
    expect(getByText('ai.user.title')).toBeTruthy();
    expect(queryByText('ai.admin.title')).toBeNull();
    expect(getAiProviders).not.toHaveBeenCalled();
    // Ni le bloc des consignes de résumé ni ses routes, fermées à un non-admin.
    expect(queryByText('ai.instructions.title')).toBeNull();
    expect(getAiSummaryProfiles).not.toHaveBeenCalled();
    expect(getAdminUsers).not.toHaveBeenCalled();
  });
  it('the length slider goes from 5 to 50 by 5, shows the value and writes the store', () => {
    useAuthStore.setState({ backendUser: user });
    useUiStore.setState({ aiSummaryRatio: 20 });
    const { getByLabelText, getByText } = render(<AiTab active />);
    const range = getByLabelText('ai.user.ratio') as HTMLInputElement;
    expect(range.type).toBe('range');
    expect([range.min, range.max, range.step, range.value]).toEqual(['5', '50', '5', '20']);
    const hint = getByText('ai.ratioHint');
    expect(range.getAttribute('aria-describedby')).toContain(hint.id);
    fireEvent.change(range, { target: { value: '35' } });
    expect(useUiStore.getState().aiSummaryRatio).toBe(35);
    // Le pourcentage suit la langue (« 35 % » en français, « 35% » en anglais).
    const shown = getByText('35 %');
    expect(range.getAttribute('aria-valuetext')).toBe(shown.textContent);
  });
  it('with instructions assigned by the admin, the length slider is fixed and says why', () => {
    useAuthStore.setState({ backendUser: user });
    useUiStore.setState({ aiSummaryRatio: 35 });
    useAiStore.setState({ config: { enabled: true, providers: [], userKeysAllowed: false, dailyCap: 0, usageToday: 0, defaultProvider: null, summaryStyleFixed: true } });
    const { getByLabelText, getByText, queryByText } = render(<AiTab active />);
    const range = getByLabelText('ai.user.ratio') as HTMLInputElement;
    expect(range.disabled).toBe(true);
    const hint = getByText('ai.ratioFixedHint');
    expect(range.getAttribute('aria-describedby')).toContain(hint.id);
    // Ni le pourcentage ni l'aide habituelle : la longueur ne dépend plus de ce réglage.
    expect(queryByText('35 %')).toBeNull();
    expect(queryByText('ai.ratioHint')).toBeNull();
    expect(range.getAttribute('aria-valuetext')).toBe('ai.ratioFixedHint');
    // La valeur réglée est gardée : elle reprend si la consigne est retirée.
    expect(useUiStore.getState().aiSummaryRatio).toBe(35);
    useAiStore.setState({ config: null });
  });
  it('without assigned instructions, the slider stays active', () => {
    useAuthStore.setState({ backendUser: user });
    useAiStore.setState({ config: { enabled: true, providers: [], userKeysAllowed: false, dailyCap: 0, usageToday: 0, defaultProvider: null, summaryStyleFixed: false } });
    const { getByLabelText, getByText, queryByText } = render(<AiTab active />);
    expect((getByLabelText('ai.user.ratio') as HTMLInputElement).disabled).toBe(false);
    expect(getByText('ai.ratioHint')).toBeTruthy();
    expect(queryByText('ai.ratioFixedHint')).toBeNull();
    useAiStore.setState({ config: null });
  });
  it('the admin sees « Fournisseurs » first, then the blocks every user has', async () => {
    useAuthStore.setState({ backendUser: admin });
    useAiStore.setState({ config: { enabled: true, providers: [], userKeysAllowed: true, dailyCap: 0, usageToday: 0, defaultProvider: null } });
    const { findByText, getAllByRole, queryByText } = render(<AiTab active />);
    await findByText('ai.admin.title');
    const titles = getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(titles).toEqual(['ai.admin.title', 'ai.instructions.title', 'ai.user.title', 'ai.translation.title', 'ai.routing.title', 'ai.keys.title']);
    expect(getAiSummaryProfiles).toHaveBeenCalledTimes(1);
    expect(queryByText('ai.userIntro')).toBeNull();
    useAiStore.setState({ config: null });
  });
  it('a plain user keeps « Résumés » first and never gets « Fournisseurs »', async () => {
    useAuthStore.setState({ backendUser: user });
    useAiStore.setState({ config: { enabled: true, providers: [], userKeysAllowed: true, dailyCap: 0, usageToday: 0, defaultProvider: null } });
    const { getAllByRole } = render(<AiTab active />);
    const titles = getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(titles).toEqual(['ai.user.title', 'ai.translation.title', 'ai.routing.title', 'ai.keys.title']);
    useAiStore.setState({ config: null });
  });
  it('shows the user-keys switch and the daily cap flat, with no « Avancé » fold', async () => {
    useAuthStore.setState({ backendUser: admin });
    const { findByRole, getByLabelText, queryByRole } = render(<AiTab active />);
    expect(await findByRole('switch', { name: 'ai.admin.userKeysAllowed' })).toBeTruthy();
    expect(getByLabelText('ai.admin.dailyCap')).toBeTruthy();
    expect(queryByRole('button', { name: /ai\.admin\.advanced/ })).toBeNull();
  });
  it('the admin toggles the feature on', async () => {
    useAuthStore.setState({ backendUser: admin });
    vi.mocked(updateAiSettings).mockResolvedValue();
    const { findByRole } = render(<AiTab active />);
    fireEvent.click(await findByRole('switch', { name: 'ai.admin.enable' }));
    await waitFor(() => expect(updateAiSettings).toHaveBeenCalledWith({ enabled: true }));
  });
  it('the admin adds a provider; the key field is cleared after saving', async () => {
    useAuthStore.setState({ backendUser: admin });
    vi.mocked(createAiProvider).mockResolvedValue({ id: 7, name: 'Ollama', type: 'openai', baseUrl: 'http://ollama:11434', model: 'llama3', hasAdminKey: false, shared: false, position: 0 });
    const { findByRole, getByLabelText, findByText } = render(<AiTab active />);
    fireEvent.click(await findByRole('button', { name: 'ai.admin.add' }));
    fireEvent.change(getByLabelText('ai.admin.name'), { target: { value: 'Ollama' } });
    fireEvent.change(getByLabelText('ai.admin.baseUrl'), { target: { value: 'http://ollama:11434' } });
    fireEvent.change(getByLabelText('ai.admin.model'), { target: { value: 'llama3' } });
    const keyInput = getByLabelText('ai.admin.key') as HTMLInputElement;
    expect(keyInput.type).toBe('password');
    fireEvent.change(keyInput, { target: { value: 'sk-test' } });
    expect(keyInput.value).toBe('sk-test');
    fireEvent.click(await findByRole('button', { name: 'ai.admin.save' }));
    await waitFor(() => expect(createAiProvider).toHaveBeenCalledWith(expect.objectContaining({ name: 'Ollama', type: 'openai', baseUrl: 'http://ollama:11434', model: 'llama3', adminKey: 'sk-test' })));
    expect(await findByText('Ollama')).toBeTruthy();
    expect((getByLabelText('ai.admin.key') as HTMLInputElement).value).toBe('');
  });
  it('a daily cap typed then left by closing the Preferences (Escape, no blur) is still saved; Enter saves it too', async () => {
    // Une session ouverte : sans jeton (déconnexion), la fermeture n'enregistre rien.
    useAuthStore.setState({ backendUser: admin, backendToken: 'tok' });
    vi.mocked(updateAiSettings).mockResolvedValue();
    const first = render(<AiTab active />);
    const cap = await first.findByLabelText('ai.admin.dailyCap');
    fireEvent.change(cap, { target: { value: '12' } });
    first.unmount();
    expect(updateAiSettings).toHaveBeenCalledWith({ dailyCap: 12 });
    vi.mocked(updateAiSettings).mockClear();
    const second = render(<AiTab active />);
    const cap2 = await second.findByLabelText('ai.admin.dailyCap');
    fireEvent.change(cap2, { target: { value: '30' } });
    fireEvent.keyDown(cap2, { key: 'Enter' });
    await waitFor(() => expect(updateAiSettings).toHaveBeenCalledWith({ dailyCap: 30 }));
    second.unmount();
    // Déconnecté : la section qui disparaît n'envoie rien au nom du compte parti.
    vi.mocked(updateAiSettings).mockClear();
    useAuthStore.setState({ backendUser: admin, backendToken: 'tok' });
    const third = render(<AiTab active />);
    fireEvent.change(await third.findByLabelText('ai.admin.dailyCap'), { target: { value: '44' } });
    useAuthStore.setState({ backendToken: null });
    third.unmount();
    expect(updateAiSettings).not.toHaveBeenCalled();
  });
  describe('saving a provider', () => {
    const fill = (getByLabelText: (l: string) => HTMLElement) => {
      fireEvent.change(getByLabelText('ai.admin.name'), { target: { value: 'Ollama' } });
      fireEvent.change(getByLabelText('ai.admin.baseUrl'), { target: { value: 'http://ollama:11434' } });
      fireEvent.change(getByLabelText('ai.admin.model'), { target: { value: 'llama3' } });
    };
    it('a double click on « Enregistrer » creates one provider, not two', async () => {
      useAuthStore.setState({ backendUser: admin });
      vi.mocked(createAiProvider).mockReturnValue(new Promise(() => {}) as never);
      const { findByRole, getByLabelText } = render(<AiTab active />);
      fireEvent.click(await findByRole('button', { name: 'ai.admin.add' }));
      fill(getByLabelText);
      const save = await findByRole('button', { name: 'ai.admin.save' });
      fireEvent.click(save);
      fireEvent.click(save);
      expect(createAiProvider).toHaveBeenCalledTimes(1);
    });
    it('a slow save does not pull the editor back once the admin moved to another provider', async () => {
      useAuthStore.setState({ backendUser: admin });
      const a = { id: 1, name: 'A', type: 'openai' as const, baseUrl: 'http://a', model: 'm', hasAdminKey: false, shared: false, position: 0 };
      const b = { id: 2, name: 'B', type: 'openai' as const, baseUrl: 'http://b', model: 'm', hasAdminKey: false, shared: false, position: 1 };
      vi.mocked(getAiProviders).mockResolvedValue({ providers: [a, b], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 1 } });
      let done!: (v: unknown) => void;
      vi.mocked(updateAiProvider).mockReturnValue(new Promise((r) => { done = r; }) as never);
      const { findByRole, getByLabelText, getByRole } = render(<AiTab active />);
      fireEvent.click(await findByRole('button', { name: 'ai.admin.edit — A' }));
      fireEvent.change(getByLabelText('ai.admin.model'), { target: { value: 'm2' } });
      fireEvent.click(getByRole('button', { name: 'ai.admin.save' }));
      fireEvent.click(getByRole('button', { name: 'ai.admin.edit — B' }));
      await act(async () => { done({ ...a, model: 'm2' }); });
      expect((getByLabelText('ai.admin.name') as HTMLInputElement).value).toBe('B');
    });
    it('« Fermer » during a slow save keeps the editor closed when the answer lands', async () => {
      useAuthStore.setState({ backendUser: admin });
      let done!: (v: unknown) => void;
      vi.mocked(createAiProvider).mockReturnValue(new Promise((r) => { done = r; }) as never);
      const { findByRole, getByLabelText, getByRole, queryByLabelText } = render(<AiTab active />);
      fireEvent.click(await findByRole('button', { name: 'ai.admin.add' }));
      fill(getByLabelText);
      fireEvent.click(getByRole('button', { name: 'ai.admin.save' }));
      fireEvent.click(getByRole('button', { name: 'ai.admin.close' }));
      await act(async () => { done({ id: 9, name: 'Ollama', type: 'openai', baseUrl: 'http://ollama:11434', model: 'llama3', hasAdminKey: false, shared: false, position: 0 }); });
      expect(queryByLabelText('ai.admin.name')).toBeNull();
    });
    it('a field changed while the save runs keeps its new value, and is not marked « Enregistré »', async () => {
      useAuthStore.setState({ backendUser: admin });
      let done!: (v: unknown) => void;
      vi.mocked(createAiProvider).mockReturnValue(new Promise((r) => { done = r; }) as never);
      const { findByRole, getByLabelText, getByRole, queryByText } = render(<AiTab active />);
      fireEvent.click(await findByRole('button', { name: 'ai.admin.add' }));
      fill(getByLabelText);
      fireEvent.click(getByRole('button', { name: 'ai.admin.save' }));
      fireEvent.change(getByLabelText('ai.admin.model'), { target: { value: 'llama4' } });
      await act(async () => { done({ id: 9, name: 'Ollama', type: 'openai', baseUrl: 'http://ollama:11434', model: 'llama3', hasAdminKey: false, shared: false, position: 0 }); });
      expect((getByLabelText('ai.admin.model') as HTMLInputElement).value).toBe('llama4');
      expect(queryByText('ai.admin.saved')).toBeNull();
    });
    it('« Enregistré » disappears as soon as the form is changed again', async () => {
      useAuthStore.setState({ backendUser: admin });
      vi.mocked(createAiProvider).mockResolvedValue({ id: 7, name: 'Ollama', type: 'openai', baseUrl: 'http://ollama:11434', model: 'llama3', hasAdminKey: false, shared: false, position: 0 });
      const { findByRole, getByLabelText, findByText, queryByText } = render(<AiTab active />);
      fireEvent.click(await findByRole('button', { name: 'ai.admin.add' }));
      fill(getByLabelText);
      fireEvent.click(await findByRole('button', { name: 'ai.admin.save' }));
      expect(await findByText('ai.admin.saved')).toBeTruthy();
      fireEvent.change(getByLabelText('ai.admin.model'), { target: { value: 'llama4' } });
      expect(queryByText('ai.admin.saved')).toBeNull();
    });
    it('a key typed with stray spaces is sent trimmed, and spaces alone keep the stored key', async () => {
      useAuthStore.setState({ backendUser: admin });
      vi.mocked(createAiProvider).mockResolvedValue({ id: 7, name: 'Ollama', type: 'openai', baseUrl: 'http://ollama:11434', model: 'llama3', hasAdminKey: true, shared: false, position: 0 });
      const { findByRole, getByLabelText } = render(<AiTab active />);
      fireEvent.click(await findByRole('button', { name: 'ai.admin.add' }));
      fill(getByLabelText);
      fireEvent.change(getByLabelText('ai.admin.key'), { target: { value: '  sk-test \n' } });
      fireEvent.click(await findByRole('button', { name: 'ai.admin.save' }));
      await waitFor(() => expect(createAiProvider).toHaveBeenCalledWith(expect.objectContaining({ adminKey: 'sk-test' })));
    });
  });
  it('a new provider is not shared until the admin turns the switch on: sharing a paid key is deliberate', async () => {
    useAuthStore.setState({ backendUser: admin });
    vi.mocked(createAiProvider).mockResolvedValue({ id: 8, name: 'GPT', type: 'openai', baseUrl: 'https://api.example.com', model: 'm', hasAdminKey: true, shared: false, position: 0 });
    const { findByRole, getByLabelText, getByRole } = render(<AiTab active />);
    fireEvent.click(await findByRole('button', { name: 'ai.admin.add' }));
    const share = getByRole('switch', { name: 'ai.admin.shared' });
    expect(share.getAttribute('aria-checked')).toBe('false');
    fireEvent.change(getByLabelText('ai.admin.name'), { target: { value: 'GPT' } });
    fireEvent.change(getByLabelText('ai.admin.baseUrl'), { target: { value: 'https://api.example.com' } });
    fireEvent.change(getByLabelText('ai.admin.model'), { target: { value: 'm' } });
    fireEvent.click(await findByRole('button', { name: 'ai.admin.save' }));
    await waitFor(() => expect(createAiProvider).toHaveBeenCalledWith(expect.objectContaining({ shared: false })));
  });
  it('the base URL field explains to leave out the trailing /v1', async () => {
    useAuthStore.setState({ backendUser: admin });
    const { findByRole, getByLabelText, getByText } = render(<AiTab active />);
    fireEvent.click(await findByRole('button', { name: 'ai.admin.add' }));
    const hint = getByText('ai.admin.baseUrlHint');
    expect(getByLabelText('ai.admin.baseUrl').getAttribute('aria-describedby')).toBe(hint.id);
  });
  it('an emptied or invalid daily cap reverts on blur and saves nothing; a valid one saves', async () => {
    useAuthStore.setState({ backendUser: admin });
    vi.mocked(getAiProviders).mockResolvedValue({ providers: [], settings: { enabled: true, userKeysAllowed: false, dailyCap: 20, defaultProvider: null } });
    vi.mocked(updateAiSettings).mockResolvedValue();
    const { findByLabelText } = render(<AiTab active />);
    const cap = await findByLabelText('ai.admin.dailyCap') as HTMLInputElement;
    await waitFor(() => expect(cap.value).toBe('20'));
    for (const bad of ['', '-3', '2.5']) {
      fireEvent.change(cap, { target: { value: bad } });
      fireEvent.blur(cap);
      expect(cap.value).toBe('20');
    }
    expect(updateAiSettings).not.toHaveBeenCalled();
    fireEvent.change(cap, { target: { value: '0' } });
    fireEvent.blur(cap);
    await waitFor(() => expect(updateAiSettings).toHaveBeenCalledWith({ dailyCap: 0 }));
  });
  it('the test button reports the outcome', async () => {
    useAuthStore.setState({ backendUser: admin });
    vi.mocked(getAiProviders).mockResolvedValue({ providers: [{ id: 7, name: 'Ollama', type: 'openai', baseUrl: 'http://o', model: 'm', hasAdminKey: false, shared: false, position: 0 }], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 7 } });
    const { findByRole, findByText, getByText } = render(<AiTab active />);
    const button = await findByRole('button', { name: /ai\.admin\.test/ });
    // Une cause par message : jamais « vérifiez l'URL » pour un manque de crédits.
    for (const [kind, key] of [['auth', 'ai.admin.testAuth'], ['quota', 'ai.admin.testQuota'], ['technical', 'ai.admin.testFailed'], ['refused', 'ai.admin.testFailed']] as const) {
      vi.mocked(testAiProvider).mockResolvedValueOnce({ ok: false, kind, message: `detail ${kind}` });
      fireEvent.click(button);
      expect(await findByText(key)).toBeTruthy();
      expect(getByText(`detail ${kind}`)).toBeTruthy();
    }
    vi.mocked(testAiProvider).mockRejectedValueOnce(new Error('network'));
    fireEvent.click(button);
    await waitFor(() => expect(getByText('ai.admin.testFailed')).toBeTruthy());
    vi.mocked(testAiProvider).mockResolvedValueOnce({ ok: true, model: 'm', durationMs: 5 });
    fireEvent.click(button);
    expect(await findByText('ai.admin.testOk')).toBeTruthy();
  });
  it('the key mention sits outside the truncated model, so a narrow screen still shows it; the type is a short tag', async () => {
    useAuthStore.setState({ backendUser: admin });
    vi.mocked(getAiProviders).mockResolvedValue({ providers: [
      { id: 7, name: 'GPT', type: 'openai', baseUrl: 'https://api.example.com', model: 'gpt-6-sol', hasAdminKey: true, shared: true, position: 0 },
      { id: 8, name: 'Claude', type: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-haiku', hasAdminKey: false, shared: true, position: 1 },
    ], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 7 } });
    const { findByText, getByText, getAllByText } = render(<AiTab active />);
    const badge = await findByText('ai.admin.keySet');
    expect(badge.closest('.truncate')).toBeNull();
    expect(getAllByText('ai.admin.keySet')).toHaveLength(1);
    const model = getByText('gpt-6-sol');
    expect(model.classList.contains('truncate')).toBe(true);
    expect(model.getAttribute('title')).toBe('gpt-6-sol');
    // L'étiquette de type est la forme courte, pas l'intitulé du choix de l'éditeur.
    expect(getByText('ai.admin.typeOpenaiShort')).toBeTruthy();
    expect(getByText('ai.admin.typeAnthropicShort')).toBeTruthy();
  });

  it('reordering sends the full id list; the default provider goes out as a number', async () => {
    useAuthStore.setState({ backendUser: admin });
    const mk = (id: number, name: string, position: number) => ({ id, name, type: 'openai' as const, baseUrl: 'http://o', model: 'm', hasAdminKey: false, shared: true, position });
    vi.mocked(getAiProviders).mockResolvedValue({ providers: [mk(3, 'A', 0), mk(5, 'B', 1), mk(9, 'C', 2)], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: null } });
    vi.mocked(reorderAiProviders).mockResolvedValue();
    vi.mocked(updateAiSettings).mockResolvedValue();
    const { findByRole, getByRole } = render(<AiTab active />);
    fireEvent.click(await findByRole('button', { name: 'ai.admin.more — A' }));
    fireEvent.click(getByRole('menuitem', { name: 'ai.admin.moveDown' }));
    await waitFor(() => expect(reorderAiProviders).toHaveBeenCalledWith([5, 3, 9]));
    fireEvent.click(getByRole('button', { name: 'ai.admin.more — C' }));
    fireEvent.click(getByRole('menuitem', { name: 'ai.admin.setDefault' }));
    await waitFor(() => expect(updateAiSettings).toHaveBeenCalledWith({ defaultProvider: 9 }));
  });

  it('editing: the key field starts empty and an empty key means keep, never clear', async () => {
    useAuthStore.setState({ backendUser: admin });
    const p = { id: 7, name: 'Ollama', type: 'openai' as const, baseUrl: 'http://o', model: 'm', hasAdminKey: true, shared: false, position: 0 };
    vi.mocked(getAiProviders).mockResolvedValue({ providers: [p], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 7 } });
    vi.mocked(updateAiProvider).mockResolvedValue({ ...p, model: 'm2' });
    const { findByRole, getByLabelText } = render(<AiTab active />);
    fireEvent.click(await findByRole('button', { name: /ai\.admin\.edit/ }));
    expect((getByLabelText('ai.admin.key') as HTMLInputElement).value).toBe('');
    fireEvent.change(getByLabelText('ai.admin.model'), { target: { value: 'm2' } });
    fireEvent.click(await findByRole('button', { name: 'ai.admin.save' }));
    await waitFor(() => expect(updateAiProvider).toHaveBeenCalledWith(7, expect.objectContaining({ model: 'm2' })));
    expect(updateAiProvider).toHaveBeenCalledWith(7, expect.not.objectContaining({ adminKey: expect.anything() }));
  });
  it('editing: a new address or type warns that every stored key will be forgotten, the same address written differently does not', async () => {
    useAuthStore.setState({ backendUser: admin });
    const p = { id: 7, name: 'Ollama', type: 'openai' as const, baseUrl: 'http://o:11434', model: 'm', hasAdminKey: true, shared: false, position: 0 };
    vi.mocked(getAiProviders).mockResolvedValue({ providers: [p], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 7 } });
    const { findByRole, getByLabelText, queryByText, getByText } = render(<AiTab active />);
    fireEvent.click(await findByRole('button', { name: /ai\.admin\.edit/ }));
    expect(queryByText('ai.admin.keyMoved')).toBeNull();
    fireEvent.change(getByLabelText('ai.admin.baseUrl'), { target: { value: 'http://o:11434/v1/' } });
    expect(queryByText('ai.admin.keyMoved')).toBeNull();
    fireEvent.change(getByLabelText('ai.admin.baseUrl'), { target: { value: 'https://gateway.example.com' } });
    const warning = getByText('ai.admin.keyMoved');
    const key = getByLabelText('ai.admin.key');
    expect(key.getAttribute('aria-describedby')).toContain(warning.id);
    // Plus de « Laisser vide pour conserver » : il n'y a plus rien à conserver.
    expect(key.getAttribute('placeholder')).toBeNull();
  });
  it('clears a saved admin key after confirmation, never without', async () => {
    useAuthStore.setState({ backendUser: admin });
    const p = { id: 7, name: 'GPT', type: 'openai' as const, baseUrl: 'https://api.example.com', model: 'm', hasAdminKey: true, shared: true, position: 0 };
    vi.mocked(getAiProviders).mockResolvedValue({ providers: [p], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 7 } });
    vi.mocked(updateAiProvider).mockResolvedValue({ ...p, hasAdminKey: false });
    const { findByRole, getByRole, queryByRole, queryByText } = render(<AiTab active />);
    fireEvent.click(await findByRole('button', { name: /ai\.admin\.edit/ }));
    fireEvent.click(getByRole('button', { name: 'ai.admin.clearKey' }));
    expect(updateAiProvider).not.toHaveBeenCalled();
    const dialog = await findByRole('dialog');
    // La boîte ignore les validations pendant sa période de grâce : on réessaie.
    await waitFor(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'ai.admin.clearKey' }));
      expect(updateAiProvider).toHaveBeenCalledWith(7, { adminKey: null });
    });
    await waitFor(() => expect(queryByText('ai.admin.keySet')).toBeNull());
    expect(queryByRole('button', { name: 'ai.admin.clearKey' })).toBeNull();
    expect(queryByRole('dialog')).toBeNull();
  });
  it('cancelling the confirmation leaves the key alone', async () => {
    useAuthStore.setState({ backendUser: admin });
    const p = { id: 7, name: 'GPT', type: 'openai' as const, baseUrl: 'https://api.example.com', model: 'm', hasAdminKey: true, shared: true, position: 0 };
    vi.mocked(getAiProviders).mockResolvedValue({ providers: [p], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 7 } });
    const { findByRole, getByRole, getByText, queryByRole } = render(<AiTab active />);
    fireEvent.click(await findByRole('button', { name: /ai\.admin\.edit/ }));
    fireEvent.click(getByRole('button', { name: 'ai.admin.clearKey' }));
    fireEvent.click(within(await findByRole('dialog')).getByRole('button', { name: 'dialog.cancel' }));
    await waitFor(() => expect(queryByRole('dialog')).toBeNull());
    expect(updateAiProvider).not.toHaveBeenCalled();
    expect(getByText('ai.admin.keySet')).toBeTruthy();
  });
  it('a failed clear keeps the key and says so', async () => {
    useAuthStore.setState({ backendUser: admin });
    const p = { id: 7, name: 'GPT', type: 'openai' as const, baseUrl: 'https://api.example.com', model: 'm', hasAdminKey: true, shared: true, position: 0 };
    vi.mocked(getAiProviders).mockResolvedValue({ providers: [p], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 7 } });
    vi.mocked(updateAiProvider).mockRejectedValue(new Error('network'));
    const { findByRole, getByRole, getByText } = render(<AiTab active />);
    fireEvent.click(await findByRole('button', { name: /ai\.admin\.edit/ }));
    fireEvent.click(getByRole('button', { name: 'ai.admin.clearKey' }));
    const dialog = await findByRole('dialog');
    await waitFor(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'ai.admin.clearKey' }));
      expect(updateAiProvider).toHaveBeenCalled();
    });
    expect((await findByRole('alert')).textContent).toBe('ai.admin.saveError');
    expect(getByText('ai.admin.keySet')).toBeTruthy();
  });
  it('offers no clear button when there is no saved key, nor when adding a provider', async () => {
    useAuthStore.setState({ backendUser: admin });
    const p = { id: 7, name: 'Ollama', type: 'openai' as const, baseUrl: 'http://o', model: 'm', hasAdminKey: false, shared: false, position: 0 };
    vi.mocked(getAiProviders).mockResolvedValue({ providers: [p], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 7 } });
    const { findByRole, queryByRole, getByRole } = render(<AiTab active />);
    fireEvent.click(await findByRole('button', { name: /ai\.admin\.edit/ }));
    expect(queryByRole('button', { name: 'ai.admin.clearKey' })).toBeNull();
    fireEvent.click(getByRole('button', { name: 'ai.admin.close' }));
    fireEvent.click(getByRole('button', { name: 'ai.admin.add' }));
    expect(queryByRole('button', { name: 'ai.admin.clearKey' })).toBeNull();
  });
  it('deleting asks first, then removes the provider and its default badge', async () => {
    useAuthStore.setState({ backendUser: admin });
    const mk = (id: number, name: string, position: number) => ({ id, name, type: 'openai' as const, baseUrl: 'http://o', model: 'm', hasAdminKey: false, shared: true, position });
    vi.mocked(getAiProviders).mockResolvedValue({ providers: [mk(7, 'Ollama', 0), mk(8, 'Other', 1)], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 7 } });
    vi.mocked(deleteAiProvider).mockResolvedValue();
    const { findByRole, getByRole, getByText, queryByText, queryByRole } = render(<AiTab active />);
    fireEvent.click(await findByRole('button', { name: 'ai.admin.more — Ollama' }));
    expect(getByText('ai.admin.defaultBadge')).toBeTruthy();
    fireEvent.click(getByRole('menuitem', { name: 'ai.admin.delete — Ollama' }));
    expect(queryByRole('menu')).toBeNull();
    expect(deleteAiProvider).not.toHaveBeenCalled();
    const dialog = await findByRole('dialog');
    // La boîte ignore les validations pendant sa période de grâce : on réessaie.
    await waitFor(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'ai.admin.delete' }));
      expect(deleteAiProvider).toHaveBeenCalledWith(7);
    });
    await waitFor(() => expect(queryByText('Ollama')).toBeNull());
    // Le défaut supprimé ne laisse aucun badge derrière lui.
    expect(queryByText('ai.admin.defaultBadge')).toBeNull();
  });

  describe('the providers list', () => {
    const mk = (id: number, name: string, position: number) => ({ id, name, type: 'openai' as const, baseUrl: 'http://o', model: `m${id}`, hasAdminKey: false, shared: true, position });
    async function renderList(defaultProvider: number | null = 3) {
      useAuthStore.setState({ backendUser: admin });
      vi.mocked(getAiProviders).mockResolvedValue({ providers: [mk(3, 'A', 0), mk(5, 'B', 1), mk(9, 'C', 2)], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider } });
      vi.mocked(updateAiSettings).mockResolvedValue();
      vi.mocked(reorderAiProviders).mockResolvedValue();
      const r = render(<AiTab active />);
      await r.findByRole('button', { name: 'ai.admin.more — A' });
      return r;
    }
    afterEach(() => { useUiStore.setState({ layoutMode: 'auto' }); });

    it('one row per provider, with Test, Edit and More actions named after it', async () => {
      const { getAllByRole, getByRole } = await renderList();
      const rows = getAllByRole('listitem').filter((li) => li.querySelector('[aria-haspopup]'));
      expect(rows).toHaveLength(3);
      for (const name of ['A', 'B', 'C']) {
        const row = rows.find((li) => within(li).queryByRole('button', { name: `ai.admin.more — ${name}` }))!;
        expect(within(row).getByRole('button', { name: `ai.admin.test — ${name}` })).toBeTruthy();
        expect(within(row).getByRole('button', { name: `ai.admin.edit — ${name}` })).toBeTruthy();
        // Plus de boutons à la ligne pour monter, descendre ou supprimer : le menu les porte.
        expect(within(row).queryByRole('button', { name: /moveUp|moveDown|delete/ })).toBeNull();
      }
      const more = getByRole('button', { name: 'ai.admin.more — A' });
      expect(more.getAttribute('aria-haspopup')).toBe('menu');
      expect(more.getAttribute('aria-expanded')).toBe('false');
    });

    it('the name is bold, truncated and titled; only the default carries the badge', async () => {
      const { getByText, getAllByText } = await renderList(5);
      const name = getByText('B');
      expect(name.classList.contains('truncate')).toBe(true);
      expect(name.getAttribute('title')).toBe('B');
      expect(getAllByText('ai.admin.defaultBadge')).toHaveLength(1);
      expect(getByText('ai.admin.defaultBadge').parentElement?.textContent).toContain('B');
    });

    it('the menu offers Move up, Move down, Set as default and Delete, with impossible moves disabled', async () => {
      const { getByRole } = await renderList(null);
      const more = getByRole('button', { name: 'ai.admin.more — A' });
      fireEvent.click(more);
      const menu = getByRole('menu');
      expect(more.getAttribute('aria-expanded')).toBe('true');
      expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
        'ai.admin.moveUp', 'ai.admin.moveDown', 'ai.admin.setDefault', 'ai.admin.delete',
      ]);
      // Désactivés mais focalisables : les flèches du menu passent dessus.
      expect(within(menu).getByRole('menuitem', { name: 'ai.admin.moveUp' }).getAttribute('aria-disabled')).toBe('true');
      expect(within(menu).getByRole('menuitem', { name: 'ai.admin.moveDown' }).getAttribute('aria-disabled')).toBeNull();
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'ai.admin.moveUp' }));
      expect(reorderAiProviders).not.toHaveBeenCalled();
      expect(getByRole('menu')).toBeTruthy();
    });

    it('the last row cannot move down', async () => {
      const { getByRole } = await renderList();
      fireEvent.click(getByRole('button', { name: 'ai.admin.more — C' }));
      expect(getByRole('menuitem', { name: 'ai.admin.moveDown' }).getAttribute('aria-disabled')).toBe('true');
      expect(getByRole('menuitem', { name: 'ai.admin.moveUp' }).getAttribute('aria-disabled')).toBeNull();
    });

    it('Set as default saves defaultProvider and moves the badge; the default row says so instead', async () => {
      const { getByRole, getByText, queryByRole } = await renderList(3);
      fireEvent.click(getByRole('button', { name: 'ai.admin.more — A' }));
      const current = getByRole('menuitem', { name: 'ai.admin.defaultProvider' });
      expect(current.getAttribute('aria-disabled')).toBe('true');
      expect(queryByRole('menuitem', { name: 'ai.admin.setDefault' })).toBeNull();
      fireEvent.click(current);
      expect(updateAiSettings).not.toHaveBeenCalled();
      fireEvent.keyDown(document, { key: 'Escape' });
      fireEvent.click(getByRole('button', { name: 'ai.admin.more — B' }));
      fireEvent.click(getByRole('menuitem', { name: 'ai.admin.setDefault' }));
      await waitFor(() => expect(updateAiSettings).toHaveBeenCalledWith({ defaultProvider: 5 }));
      expect(queryByRole('menu')).toBeNull();
      expect(getByText('ai.admin.defaultBadge').parentElement?.textContent).toContain('B');
    });

    it('the « Fournisseur par défaut » select is gone', async () => {
      const { queryByLabelText, getByRole } = await renderList();
      expect(queryByLabelText('ai.admin.defaultProvider')).toBeNull();
      // Les autres blocs ont leurs propres listes : seul « Fournisseurs » compte ici.
      const block = getByRole('heading', { name: 'ai.admin.title' }).closest('section')!;
      expect(within(block).queryAllByRole('combobox')).toHaveLength(0);
    });

    it('closing the menu, by Escape or after an action, gives the focus back to its button', async () => {
      const { getByRole, queryByRole } = await renderList();
      const more = getByRole('button', { name: 'ai.admin.more — B' });
      fireEvent.click(more);
      expect(document.activeElement).toBe(getByRole('menuitem', { name: 'ai.admin.moveUp' }));
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(queryByRole('menu')).toBeNull();
      expect(document.activeElement).toBe(more);
      fireEvent.click(more);
      fireEvent.click(getByRole('menuitem', { name: 'ai.admin.moveUp' }));
      await waitFor(() => expect(reorderAiProviders).toHaveBeenCalledWith([5, 3, 9]));
      expect(queryByRole('menu')).toBeNull();
      // La ligne a bougé ; son bouton est le même, et il garde le focus.
      expect(document.activeElement).toBe(getByRole('button', { name: 'ai.admin.more — B' }));
      // Redescendre déplace CE nœud-là dans le DOM. jsdom ne retire pas le focus
      // d'un nœud déplacé (Chrome, si) : ceci fixe le résultat, pas la cause.
      fireEvent.click(more);
      fireEvent.click(getByRole('menuitem', { name: 'ai.admin.moveDown' }));
      await waitFor(() => expect(reorderAiProviders).toHaveBeenLastCalledWith([3, 5, 9]));
      expect(document.activeElement).toBe(more);
    });

    it('on touch the same actions open in a bottom sheet named after the provider', async () => {
      useUiStore.setState({ layoutMode: 'mobile' });
      const { getByRole, queryByRole } = await renderList();
      const more = getByRole('button', { name: 'ai.admin.more — B' });
      expect(more.getAttribute('aria-haspopup')).toBe('dialog');
      fireEvent.click(more);
      const sheet = getByRole('dialog', { name: 'B' });
      expect(queryByRole('menu')).toBeNull();
      for (const name of ['ai.admin.moveUp', 'ai.admin.moveDown', 'ai.admin.setDefault', 'ai.admin.delete']) {
        expect(within(sheet).getByRole('button', { name: new RegExp(`^${name}`) })).toBeTruthy();
      }
      fireEvent.click(within(sheet).getByRole('button', { name: 'ai.admin.setDefault' }));
      await waitFor(() => expect(updateAiSettings).toHaveBeenCalledWith({ defaultProvider: 5 }));
      expect(queryByRole('dialog')).toBeNull();
    });

    it('a test result sits under its row, behind a coloured dot', async () => {
      vi.mocked(testAiProvider).mockResolvedValue({ ok: true, model: 'm', durationMs: 5 });
      const { getByRole, findByText } = await renderList();
      fireEvent.click(getByRole('button', { name: 'ai.admin.test — B' }));
      const ok = await findByText('ai.admin.testOk');
      const status = ok.closest('[role="status"]')!;
      expect(status.closest('li')?.textContent).toContain('m5');
      const dot = status.querySelector('[aria-hidden="true"]') as HTMLElement;
      expect(dot.style.background).toBe('var(--accent)');
    });
  });

  describe('the editor', () => {
    it('is titled « New provider » when adding and « Edit X » when editing', async () => {
      useAuthStore.setState({ backendUser: admin });
      const p = { id: 7, name: 'Ollama', type: 'openai' as const, baseUrl: 'http://o', model: 'm', hasAdminKey: false, shared: false, position: 0 };
      vi.mocked(getAiProviders).mockResolvedValue({ providers: [p], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 7 } });
      const { findByRole, getByRole, queryByRole } = render(<AiTab active />);
      fireEvent.click(await findByRole('button', { name: 'ai.admin.add' }));
      expect(getByRole('group', { name: 'ai.admin.newTitle' })).toBeTruthy();
      expect(getByRole('heading', { level: 4, name: 'ai.admin.newTitle' })).toBeTruthy();
      fireEvent.click(getByRole('button', { name: 'ai.admin.close' }));
      expect(queryByRole('group', { name: 'ai.admin.newTitle' })).toBeNull();
      fireEvent.click(getByRole('button', { name: 'ai.admin.edit — Ollama' }));
      expect(getByRole('group', { name: 'ai.admin.editTitle:Ollama' })).toBeTruthy();
    });

    it('lays the fields in a single column (the content column is too narrow for two) and puts the clear-key button beside the key', async () => {
      useAuthStore.setState({ backendUser: admin });
      const p = { id: 7, name: 'GPT', type: 'openai' as const, baseUrl: 'https://api.example.com', model: 'm', hasAdminKey: true, shared: true, position: 0 };
      vi.mocked(getAiProviders).mockResolvedValue({ providers: [p], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 7 } });
      const { findByRole, getByLabelText, getByRole } = render(<AiTab active />);
      fireEvent.click(await findByRole('button', { name: 'ai.admin.edit — GPT' }));
      const grid = getByLabelText('ai.admin.name').closest('.grid')!;
      expect(grid.className).not.toMatch(/grid-cols-2/);
      for (const label of ['ai.admin.type', 'ai.admin.baseUrl', 'ai.admin.model']) expect(grid.contains(getByLabelText(label))).toBe(true);
      expect(grid.contains(getByLabelText('ai.admin.key'))).toBe(false);
      const keyRow = getByLabelText('ai.admin.key').parentElement!;
      expect(keyRow.contains(getByRole('button', { name: 'ai.admin.clearKey' }))).toBe(true);
      expect(getByRole('switch', { name: 'ai.admin.shared' }).getAttribute('aria-checked')).toBe('true');
    });

    it('the share switch goes out with the provider', async () => {
      useAuthStore.setState({ backendUser: admin });
      const p = { id: 7, name: 'GPT', type: 'openai' as const, baseUrl: 'https://api.example.com', model: 'm', hasAdminKey: true, shared: false, position: 0 };
      vi.mocked(getAiProviders).mockResolvedValue({ providers: [p], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 7 } });
      vi.mocked(updateAiProvider).mockResolvedValue({ ...p, shared: true });
      const { findByRole, getByRole } = render(<AiTab active />);
      fireEvent.click(await findByRole('button', { name: 'ai.admin.edit — GPT' }));
      fireEvent.click(getByRole('switch', { name: 'ai.admin.shared' }));
      fireEvent.click(getByRole('button', { name: 'ai.admin.save' }));
      await waitFor(() => expect(updateAiProvider).toHaveBeenCalledWith(7, expect.objectContaining({ shared: true })));
    });
  });
});

describe('AiTab — model list', () => {
  const saved = { id: 7, name: 'GPT', type: 'openai' as const, baseUrl: 'https://api.example.com', model: 'gpt-5-mini', hasAdminKey: true, shared: true, position: 0 };
  async function openEditor() {
    useAuthStore.setState({ backendUser: admin });
    vi.mocked(getAiProviders).mockResolvedValue({ providers: [saved], settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 7 } });
    const r = render(<AiTab active />);
    fireEvent.click(await r.findByRole('button', { name: 'ai.admin.edit — GPT' }));
    return r;
  }

  it('lists with the saved provider, marks the current model, and a pick fills the field then closes', async () => {
    vi.mocked(listAiModels).mockResolvedValue({ ok: true, models: ['gpt-5', 'gpt-5-mini'] });
    const { getByRole, findByRole, getByLabelText, queryByRole } = await openEditor();
    fireEvent.click(getByRole('button', { name: 'ai.admin.models.list' }));
    await findByRole('button', { name: 'gpt-5' });
    // Clé laissée vide : le serveur reprend la clé enregistrée.
    expect(listAiModels).toHaveBeenCalledWith({ type: 'openai', baseUrl: 'https://api.example.com', providerId: 7 });
    expect(getByRole('button', { name: 'gpt-5-mini' }).getAttribute('aria-current')).toBe('true');
    expect(getByRole('button', { name: 'gpt-5' }).getAttribute('aria-current')).toBeNull();
    fireEvent.click(getByRole('button', { name: 'gpt-5' }));
    expect((getByLabelText('ai.admin.model') as HTMLInputElement).value).toBe('gpt-5');
    expect(queryByRole('button', { name: 'gpt-5-mini' })).toBeNull();
  });
  it('sends the typed key, and a filter appears for a long list', async () => {
    const many = Array.from({ length: 20 }, (_, i) => `model-${i}`).concat('special-one');
    vi.mocked(listAiModels).mockResolvedValue({ ok: true, models: many });
    const { getByRole, getByLabelText, findByLabelText, queryByRole, getByText } = await openEditor();
    fireEvent.change(getByLabelText('ai.admin.key'), { target: { value: 'typed' } });
    fireEvent.click(getByRole('button', { name: 'ai.admin.models.list' }));
    const filter = await findByLabelText('ai.admin.models.filter');
    expect(listAiModels).toHaveBeenCalledWith(expect.objectContaining({ adminKey: 'typed' }));
    fireEvent.change(filter, { target: { value: 'SPECIAL' } });
    expect(getByRole('button', { name: 'special-one' })).toBeTruthy();
    expect(queryByRole('button', { name: 'model-3' })).toBeNull();
    fireEvent.change(filter, { target: { value: 'zzz' } });
    expect(getByText('ai.admin.models.noMatch')).toBeTruthy();
  });
  it('no filter for a short list', async () => {
    vi.mocked(listAiModels).mockResolvedValue({ ok: true, models: ['a', 'b'] });
    const { getByRole, findByRole, queryByLabelText } = await openEditor();
    fireEvent.click(getByRole('button', { name: 'ai.admin.models.list' }));
    await findByRole('button', { name: 'a' });
    expect(queryByLabelText('ai.admin.models.filter')).toBeNull();
  });
  it('says why it failed: refused key, anything else, or nothing found', async () => {
    const { getByRole, findByText } = await openEditor();
    vi.mocked(listAiModels).mockResolvedValueOnce({ ok: false, kind: 'auth', message: 'HTTP 401' });
    fireEvent.click(getByRole('button', { name: 'ai.admin.models.list' }));
    expect((await findByText('ai.admin.models.authFailed')).closest('[role="alert"]')).toBeTruthy();
    vi.mocked(listAiModels).mockResolvedValueOnce({ ok: false, kind: 'technical', message: 'HTTP 404' });
    fireEvent.click(getByRole('button', { name: 'ai.admin.models.list' }));
    expect(await findByText('ai.admin.models.failed')).toBeTruthy();
    vi.mocked(listAiModels).mockRejectedValueOnce(new Error('network'));
    fireEvent.click(getByRole('button', { name: 'ai.admin.models.list' }));
    expect(await findByText('ai.admin.models.failed')).toBeTruthy();
    vi.mocked(listAiModels).mockResolvedValueOnce({ ok: true, models: [] });
    fireEvent.click(getByRole('button', { name: 'ai.admin.models.list' }));
    expect(await findByText('ai.admin.models.empty')).toBeTruthy();
  });
  it('a changed URL, type or key drops a list that no longer applies', async () => {
    vi.mocked(listAiModels).mockResolvedValue({ ok: true, models: ['gpt-5'] });
    const { getByRole, findByRole, getByLabelText, queryByRole } = await openEditor();
    fireEvent.click(getByRole('button', { name: 'ai.admin.models.list' }));
    await findByRole('button', { name: 'gpt-5' });
    fireEvent.change(getByLabelText('ai.admin.baseUrl'), { target: { value: 'https://other.example.com' } });
    expect(queryByRole('button', { name: 'gpt-5' })).toBeNull();
  });
  it('the close button hides the list without changing the model', async () => {
    vi.mocked(listAiModels).mockResolvedValue({ ok: true, models: ['gpt-5'] });
    const { getByRole, findByRole, getByLabelText, queryByRole } = await openEditor();
    fireEvent.click(getByRole('button', { name: 'ai.admin.models.list' }));
    await findByRole('button', { name: 'gpt-5' });
    fireEvent.click(getByRole('button', { name: 'ai.admin.models.close' }));
    expect(queryByRole('button', { name: 'gpt-5' })).toBeNull();
    expect((getByLabelText('ai.admin.model') as HTMLInputElement).value).toBe('gpt-5-mini');
  });
  it('the button waits for a base URL', async () => {
    useAuthStore.setState({ backendUser: admin });
    const { findByRole, getByRole, getByLabelText } = render(<AiTab active />);
    fireEvent.click(await findByRole('button', { name: 'ai.admin.add' }));
    expect((getByRole('button', { name: 'ai.admin.models.list' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(getByLabelText('ai.admin.baseUrl'), { target: { value: 'https://api.example.com' } });
    expect((getByRole('button', { name: 'ai.admin.models.list' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('AiTab — routing and usage in the « Résumés » block', () => {
  const view = (o: Partial<AiProviderView> & { id: number; name: string }): AiProviderView =>
    ({ type: 'openai', hasAdminKey: true, shared: true, hasUserKey: false, available: true, ...o });
  const setConfig = (o: Partial<AiConfig> = {}) =>
    useAiStore.setState({ config: { enabled: true, providers: [], userKeysAllowed: false, dailyCap: 0, usageToday: 0, defaultProvider: null, ...o } });
  beforeEach(() => {
    useAuthStore.setState({ backendUser: user });
    useUiStore.setState({ aiPreferredProvider: null, aiFallback: true, aiAutoSummary: false, aiAutoSummaryConfirmed: false, aiPanelAlways: true });
    setConfig();
  });
  afterEach(() => {
    useAiStore.setState({ config: null });
    useUiStore.setState({ aiPreferredProvider: null, aiFallback: true, aiAutoSummary: false, aiAutoSummaryConfirmed: false, aiPanelAlways: true });
  });

  it('lists available providers, greys the ones without a key, and stores the choice', () => {
    setConfig({ providers: [view({ id: 1, name: 'Ollama' }), view({ id: 2, name: 'Claude', available: false })], defaultProvider: 1 });
    const { getByLabelText } = render(<AiTab active />);
    const select = getByLabelText('ai.user.preferred') as HTMLSelectElement;
    expect([...select.options].map((o) => [o.value, o.textContent, o.disabled])).toEqual([
      ['', 'ai.user.preferredDefault:Ollama', false], ['1', 'Ollama', false], ['2', 'ai.user.keyRequired', true],
    ]);
    fireEvent.change(select, { target: { value: '1' } });
    expect(useUiStore.getState().aiPreferredProvider).toBe(1);
    fireEvent.change(select, { target: { value: '' } });
    expect(useUiStore.getState().aiPreferredProvider).toBeNull();
  });
  const firstOption = () => (screen.getByLabelText('ai.user.preferred') as HTMLSelectElement).options[0].textContent;
  it('names the first available provider when the admin set no default', () => {
    setConfig({ providers: [view({ id: 1, name: 'Claude', available: false }), view({ id: 2, name: 'Ollama' })], defaultProvider: null });
    render(<AiTab active />);
    expect(firstOption()).toBe('ai.user.preferredDefault:Ollama');
  });
  it('names the provider resolution will use, not an admin default this user cannot reach', () => {
    setConfig({ providers: [view({ id: 1, name: 'Claude', available: false }), view({ id: 2, name: 'Ollama' })], defaultProvider: 1 });
    render(<AiTab active />);
    expect(firstOption()).toBe('ai.user.preferredDefault:Ollama');
  });
  it('says « automatic » when no provider is available to this user', () => {
    setConfig({ providers: [view({ id: 1, name: 'Claude', available: false })], defaultProvider: 1 });
    render(<AiTab active />);
    expect(firstOption()).toBe('ai.user.preferredAuto');
  });
  it('shows a deleted preferred provider as such instead of falling back silently', () => {
    setConfig({ providers: [view({ id: 1, name: 'Ollama' })], defaultProvider: 1 });
    useUiStore.setState({ aiPreferredProvider: 42 });
    const { getByLabelText } = render(<AiTab active />);
    const select = getByLabelText('ai.user.preferred') as HTMLSelectElement;
    expect(select.value).toBe('42');
    expect(select.selectedOptions[0].textContent).toBe('ai.user.removedProvider');
  });
  it('fallback is a switch, on by default, described by its hint', () => {
    const { getByRole, getByText } = render(<AiTab active />);
    const sw = getByRole('switch', { name: 'ai.user.fallback' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(sw.getAttribute('aria-describedby')).toContain(getByText('ai.user.fallbackHint').id);
    // La seconde aide (ce que le repli ne fait pas : « Réessayer avec… ») est toujours là.
    expect(sw.getAttribute('aria-describedby')).toContain(getByText('ai.user.fallbackManualHint').id);
    fireEvent.click(sw);
    expect(useUiStore.getState().aiFallback).toBe(false);
    expect(getByText('ai.user.fallbackManualHint')).toBeTruthy();
  });
  it('auto-summary asks for confirmation before turning on, and turns off without asking', async () => {
    const { getByRole, queryByRole } = render(<AiTab active />);
    fireEvent.click(getByRole('switch', { name: 'ai.user.auto' }));
    expect(useUiStore.getState().aiAutoSummary).toBe(false);
    const dialog = getByRole('dialog');
    expect(within(dialog).getByText('ai.user.autoConfirmMessage')).toBeTruthy();
    await waitFor(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'ai.user.autoConfirm' }));
      expect(useUiStore.getState().aiAutoSummary).toBe(true);
    });
    // Confirmée ici, la boîte ne revient pas pour le « Résumer » d’un flux ou d’une catégorie.
    expect(useUiStore.getState().aiAutoSummaryConfirmed).toBe(true);
    expect(queryByRole('dialog')).toBeNull();
    expect(getByRole('switch', { name: 'ai.user.auto' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(getByRole('switch', { name: 'ai.user.auto' }));
    expect(useUiStore.getState().aiAutoSummary).toBe(false);
    expect(queryByRole('dialog')).toBeNull();
  });
  it('the global auto-summary switch does not ask again once confirmed', () => {
    useUiStore.setState({ aiAutoSummaryConfirmed: true });
    const { getByRole, queryByRole } = render(<AiTab active />);
    fireEvent.click(getByRole('switch', { name: 'ai.user.auto' }));
    expect(queryByRole('dialog')).toBeNull();
    expect(useUiStore.getState().aiAutoSummary).toBe(true);
    fireEvent.click(getByRole('switch', { name: 'ai.user.auto' }));
    expect(queryByRole('dialog')).toBeNull();
    expect(useUiStore.getState().aiAutoSummary).toBe(false);
  });
  it('panel visibility is a switch right after auto-summary, on by default, described by its hint', () => {
    const { getByRole, getByText } = render(<AiTab active />);
    const sw = getByRole('switch', { name: 'ai.user.panel' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(sw.getAttribute('aria-describedby')).toContain(getByText('ai.user.panelHint').id);
    const auto = getByRole('switch', { name: 'ai.user.auto' });
    expect(auto.compareDocumentPosition(sw) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(sw);
    expect(useUiStore.getState().aiPanelAlways).toBe(false);
    expect(getByRole('switch', { name: 'ai.user.panel' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(getByRole('switch', { name: 'ai.user.panel' }));
    expect(useUiStore.getState().aiPanelAlways).toBe(true);
  });
  it('summary translation is a switch right after auto-summary, off by default, described by its hint, without a confirmation', () => {
    useUiStore.setState({ aiAutoSummaryTranslate: false });
    const { getByRole, getByText, queryByRole } = render(<AiTab active />);
    const sw = getByRole('switch', { name: 'ai.user.summaryTranslate' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(sw.getAttribute('aria-describedby')).toContain(getByText('ai.user.summaryTranslateHint').id);
    const auto = getByRole('switch', { name: 'ai.user.auto' });
    const panel = getByRole('switch', { name: 'ai.user.panel' });
    expect(auto.compareDocumentPosition(sw) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sw.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(sw);
    expect(queryByRole('dialog')).toBeNull();
    expect(useUiStore.getState().aiAutoSummaryTranslate).toBe(true);
    fireEvent.click(getByRole('switch', { name: 'ai.user.summaryTranslate' }));
    expect(useUiStore.getState().aiAutoSummaryTranslate).toBe(false);
  });
  it('cancelling the confirmation leaves auto-summary off', async () => {
    const { getByRole, queryByRole } = render(<AiTab active />);
    fireEvent.click(getByRole('switch', { name: 'ai.user.auto' }));
    fireEvent.click(within(getByRole('dialog')).getByRole('button', { name: 'dialog.cancel' }));
    await waitFor(() => expect(queryByRole('dialog')).toBeNull());
    expect(useUiStore.getState().aiAutoSummary).toBe(false);
  });
  it('shows today\'s usage only when a cap applies to an instance-paid provider', () => {
    const paid = view({ id: 1, name: 'Ollama' });
    setConfig({ providers: [paid], dailyCap: 50, usageToday: 3 });
    const first = render(<AiTab active />);
    expect(first.getByText('ai.user.usage')).toBeTruthy();
    first.unmount();
    // Un administrateur ne voit pas de plafond qui ne le concerne pas.
    useAuthStore.setState({ backendUser: admin });
    const second = render(<AiTab active />);
    expect(second.queryByText('ai.user.usage')).toBeNull();
    second.unmount();
    useAuthStore.setState({ backendUser: user });
    for (const cfg of [
      { providers: [paid], dailyCap: 0 },
      { providers: [view({ id: 1, name: 'Ollama', hasUserKey: true })], dailyCap: 50 },
      { providers: [view({ id: 1, name: 'Ollama', shared: false })], dailyCap: 50 },
      { providers: [view({ id: 1, name: 'Ollama', available: false })], dailyCap: 50 },
      { providers: [], dailyCap: 50 },
    ]) {
      setConfig(cfg);
      const r = render(<AiTab active />);
      expect(r.queryByText('ai.user.usage')).toBeNull();
      r.unmount();
    }
  });
});

describe('AiTab — « Traduction »', () => {
  const provider = (id: number, name: string): AiProviderView =>
    ({ id, name, type: 'openai', hasAdminKey: true, shared: true, hasUserKey: false, available: true });
  beforeEach(() => {
    useAuthStore.setState({ backendUser: user });
    useUiStore.setState({ aiTranslationLanguage: 'ui', aiTranslationProvider: null });
    useAiStore.setState({ config: { enabled: true, providers: [provider(1, 'Ollama')], userKeysAllowed: false, dailyCap: 0, usageToday: 0, defaultProvider: null } });
  });
  afterEach(() => {
    useAiStore.setState({ config: null });
    useUiStore.setState({ aiTranslationLanguage: 'ui', aiTranslationProvider: null });
  });

  it('sits between « Résumés » and « Par flux et catégorie »', () => {
    const { getByText } = render(<AiTab active />);
    const title = getByText('ai.translation.title');
    expect(getByText('ai.user.title').compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(title.compareDocumentPosition(getByText('ai.routing.title')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('the translation block offers the UI language first, then the 28 languages named in the UI language', () => {
    const { getByLabelText } = render(<AiTab active />);
    const select = getByLabelText('ai.translation.language') as HTMLSelectElement;
    const options = [...select.options];
    expect(options).toHaveLength(29);
    expect([options[0].value, options[0].textContent]).toEqual(['ui', `ai.translation.uiLanguage:${languageName('fr', 'fr')}`]);
    const rest = options.slice(1);
    expect(rest.map((o) => o.value).sort()).toEqual([...AI_LANGUAGES].sort());
    for (const o of rest) expect(o.textContent).toBe(languageName(o.value as typeof AI_LANGUAGES[number], 'fr'));
    const names = rest.map((o) => o.textContent as string);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'fr')));
    expect(select.value).toBe('ui');
    fireEvent.change(select, { target: { value: 'ja' } });
    expect(useUiStore.getState().aiTranslationLanguage).toBe('ja');
    fireEvent.change(select, { target: { value: 'ui' } });
    expect(useUiStore.getState().aiTranslationLanguage).toBe('ui');
  });
  it('the translation provider defaults to « same as the summary » and stores a choice', () => {
    const { getByLabelText } = render(<AiTab active />);
    const select = getByLabelText('ai.translation.provider') as HTMLSelectElement;
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([['', 'ai.translation.sameAsSummary'], ['1', 'Ollama']]);
    fireEvent.change(select, { target: { value: '1' } });
    expect(useUiStore.getState().aiTranslationProvider).toBe(1);
    fireEvent.change(select, { target: { value: '' } });
    expect(useUiStore.getState().aiTranslationProvider).toBeNull();
  });
});

describe('AiTab — « Par flux et catégorie »', () => {
  const cat = (label: string) => ({ id: `user/-/label/${label}`, label });
  const sub = (n: number, categories: { id: string; label: string }[] = []) => ({ id: `feed/${n}`, title: `Flux ${n}`, categories });
  const provider = (id: number, name: string, available = true): AiProviderView =>
    ({ id, name, type: 'openai', hasAdminKey: true, shared: true, hasUserKey: false, available });
  const reset = () => {
    useUiStore.setState({
      aiCategoryProviders: {}, feedSettings: {}, aiCategoryAutoTranslate: {}, aiCategoryAutoSummary: {}, aiCategoryPanel: {},
      aiCategoryAutoSummaryTranslate: {}, aiAutoSummaryTranslate: false,
      aiPanelAlways: true, aiAutoSummary: false, aiAutoSummaryConfirmed: false, aiAutoTranslateConfirmed: false, layoutMode: 'auto',
    });
    useFeedStore.setState({ subscriptions: [] });
  };
  type Kind = 'Summary' | 'Translate' | 'SummaryTranslate' | 'Panel';
  const LABEL: Record<Kind, string> = {
    Summary: 'ai.routing.autoSummary', Translate: 'ai.routing.autoTranslate', SummaryTranslate: 'ai.routing.summaryTranslateShort', Panel: 'ai.routing.panel',
  };
  const FOR: Record<Kind, string> = {
    Summary: 'ai.routing.autoSummaryFor', Translate: 'ai.routing.autoTranslateFor', SummaryTranslate: 'ai.routing.summaryTranslateFor', Panel: 'ai.routing.panelFor',
  };
  /** Montre un réglage : un seul à la fois, choisi en tête du bloc. */
  const show = (label: string) => fireEvent.click(screen.getByRole('radio', { name: label }));
  const showProvider = () => show('ai.routing.providerColumn');
  /** Le bouton d'une ligne : son nom dit la valeur, le réglage et la ligne. */
  const control = (kind: Kind, name: string) => {
    show(LABEL[kind]);
    return screen.getByRole('button', { name: new RegExp(` — ${FOR[kind].replace(/\./g, '\\.')}:${name}$`) });
  };
  const value = (kind: Kind, name: string) => control(kind, name).textContent;
  const [YES, NO, ABOVE_YES, ABOVE_NO] = ['ai.routing.yes', 'ai.routing.no', 'ai.routing.inheritOn', 'ai.routing.inheritOff'];
  /** Le bouton de fournisseur d'une ligne : son nom dit la ligne ET la valeur. */
  const providerBtn = (name: string, category = false) => {
    showProvider();
    return screen.getByRole('button', { name: new RegExp(`^ai\\.routing\\.${category ? 'category' : 'feed'}ProviderFor:${name} — `) });
  };
  const pick = (button: HTMLElement, option: string) => {
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('menuitemradio', { name: option }));
  };
  const set = (kind: Kind, name: string, option: string) => pick(control(kind, name), option);
  const band = (name: RegExp) => screen.getByRole('button', { name }).closest('[data-routing-row]') as HTMLElement;
  beforeEach(() => {
    reset();
    useAuthStore.setState({ backendUser: user });
    useFeedStore.setState({ subscriptions: [sub(1, [cat('Tech')]), sub(2, [cat('Tech')]), sub(3)] });
    useAiStore.setState({ config: { enabled: true, providers: [provider(1, 'Ollama')], userKeysAllowed: false, dailyCap: 0, usageToday: 0, defaultProvider: null } });
  });
  afterEach(() => {
    reset();
    useAiStore.setState({ config: null });
  });

  it('shows one setting at a time, chosen at the top, with what it does; categories collapsed with their feed count', () => {
    useUiStore.setState({ feedSettings: { 'feed/2': { aiProvider: 1 } } });
    render(<AiTab active />);
    expect(screen.getByText('ai.routing.title')).toBeTruthy();
    const group = screen.getByRole('radiogroup', { name: 'ai.routing.chooseSetting' });
    expect(within(group).getAllByRole('radio').map((r) => [r.textContent, r.getAttribute('aria-checked')])).toEqual([
      ['ai.routing.autoSummary', 'true'], ['ai.routing.autoTranslate', 'false'], ['ai.routing.summaryTranslateShort', 'false'],
      ['ai.routing.panel', 'false'], ['ai.routing.providerColumn', 'false'],
    ]);
    const what = () => document.querySelector('[data-routing-what]')!.textContent;
    const seen = [what()];
    for (const label of ['ai.routing.autoTranslate', 'ai.routing.summaryTranslateShort', 'ai.routing.panel', 'ai.routing.providerColumn']) { show(label); seen.push(what()); }
    expect(seen).toEqual(['ai.routing.keySummary', 'ai.routing.keyTranslate', 'ai.routing.keySummaryTranslate', 'ai.routing.keyPanel', 'ai.routing.keyProvider']);
    expect(screen.getByRole('button', { name: /^Tech/ }).getAttribute('aria-expanded')).toBe('false');
    expect(within(band(/^Tech/)).getByText('ai.routing.feedCount')).toBeTruthy();
    expect(document.querySelectorAll('[data-routing-row="feed"]')).toHaveLength(0);
  });
  it('« N réglés » counts the feeds tuned for the setting shown, not for another one', () => {
    useUiStore.setState({ feedSettings: { 'feed/2': { aiProvider: 1 } } });
    render(<AiTab active />);
    expect(screen.queryByText('ai.routing.overrides')).toBeNull();
    showProvider();
    expect(within(band(/^Tech/)).getByText('ai.routing.overrides')).toBeTruthy();
  });
  it('keeps the open categories when another setting is shown', () => {
    render(<AiTab active />);
    fireEvent.click(screen.getByRole('button', { name: /^Tech/ }));
    show('ai.routing.panel');
    expect(document.querySelectorAll('[data-routing-row="feed"]')).toHaveLength(2);
  });
  it('sets the category provider from its band, through a menu, and gives the focus back', () => {
    render(<AiTab active />);
    // Sur la bande, catégorie repliée : rien à déplier pour régler la catégorie.
    const button = providerBtn('Tech', true);
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-label')).toBe('ai.routing.categoryProviderFor:Tech — ai.routing.default');
    expect(button.getAttribute('title')).toBe(button.getAttribute('aria-label'));
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const menu = screen.getByRole('menu', { name: 'ai.routing.categoryProviderFor:Tech' });
    expect(within(menu).getByRole('menuitemradio', { name: 'ai.routing.default' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Ollama' }));
    expect(useUiStore.getState().aiCategoryProviders).toEqual({ Tech: 1 });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute('aria-label')).toBe('ai.routing.categoryProviderFor:Tech — Ollama');
    pick(providerBtn('Tech', true), 'ai.routing.default');
    expect(useUiStore.getState().aiCategoryProviders).toEqual({});
  });
  it('closes the provider menu on Escape without changing anything, focus back on the button', () => {
    render(<AiTab active />);
    const button = providerBtn('Tech', true);
    fireEvent.click(button);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(useUiStore.getState().aiCategoryProviders).toEqual({});
  });
  it('one written choice per row, named with its value, its setting and its row; the uncategorised band has none', () => {
    render(<AiTab active />);
    for (const kind of ['Summary', 'Translate', 'SummaryTranslate', 'Panel'] as const) {
      const button = control(kind, 'Tech');
      expect(button.parentElement).toBe(band(/^Tech/));
      expect(button.getAttribute('aria-label')).toBe(`${button.textContent} — ${FOR[kind]}:Tech`);
      expect(button.getAttribute('title')).toBe(button.getAttribute('aria-label'));
      expect(document.querySelectorAll('.ai-routing__pick')).toHaveLength(1);
    }
    // « Sans catégorie » n'a rien à régler au niveau du groupe.
    expect(band(/^ai\.routing\.uncategorised/).querySelector('.ai-routing__pick')).toBeNull();
  });
  it('gives long names two lines and keeps the full name in a title', () => {
    const url = 'https://example.com/a-very-long-feed-address-without-any-space/feed.xml';
    const long = 'Une catégorie au nom vraiment très long, bien plus que la ligne';
    useFeedStore.setState({ subscriptions: [{ ...sub(1, [cat(long)]), title: url }] });
    render(<AiTab active />);
    fireEvent.click(screen.getByRole('button', { name: /^Une catégorie/ }));
    for (const name of [long, url]) {
      const label = screen.getByText(name);
      expect(label.classList.contains('ai-routing__text')).toBe(true);
      expect(label.getAttribute('title')).toBe(name);
    }
    const css = fs.readFileSync(path.join(process.cwd(), 'src/styles/index.css'), 'utf8');
    const at = css.indexOf('.ai-routing__text {');
    expect(css.slice(at, css.indexOf('}', at))).toMatch(/-webkit-line-clamp: 2;[^}]*overflow-wrap: break-word;/);
  });
  it('shows one row per feed: the name and one choice, in the body the band controls', () => {
    render(<AiTab active />);
    const toggle = screen.getByRole('button', { name: /^Tech/ });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const rows = document.querySelectorAll('[data-routing-row="feed"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].children).toHaveLength(2);
    expect(control('Summary', 'Flux 1').parentElement).toBe(rows[0]);
    expect(document.getElementById(toggle.getAttribute('aria-controls') as string)?.contains(rows[0])).toBe(true);
    fireEvent.click(toggle);
    expect(document.querySelectorAll('[data-routing-row="feed"]')).toHaveLength(0);
    expect(toggle.getAttribute('aria-controls')).toBeNull();
  });
  it('the menu offers « Comme au-dessus », « Oui », « Non », marks the current one, and picking it again writes nothing', () => {
    useUiStore.setState({ aiCategoryAutoSummary: { Tech: true }, aiAutoSummaryConfirmed: true });
    render(<AiTab active />);
    fireEvent.click(control('Summary', 'Tech'));
    // « Comme au-dessus » dit ce qu'il donnerait, même quand la ligne a sa propre valeur.
    expect(within(screen.getByRole('menu', { name: 'ai.routing.autoSummaryFor:Tech' })).getAllByRole('menuitemradio').map((o) => [o.textContent, o.getAttribute('aria-checked')]))
      .toEqual([[ABOVE_NO, 'false'], [YES, 'true'], [NO, 'false']]);
    const before = useUiStore.getState().aiCategoryAutoSummary;
    fireEvent.click(screen.getByRole('menuitemradio', { name: YES }));
    expect(useUiStore.getState().aiCategoryAutoSummary).toBe(before);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(control('Summary', 'Tech'));
  });
  it('a feed under a category says what it follows, and writes its own value until sent back above', () => {
    useUiStore.setState({ aiCategoryAutoSummary: { Tech: true }, aiAutoSummaryConfirmed: true });
    render(<AiTab active />);
    expect(value('Summary', 'Tech')).toBe(YES);
    fireEvent.click(screen.getByRole('button', { name: /^Tech/ }));
    expect(value('Summary', 'Flux 1')).toBe(ABOVE_YES);
    set('Summary', 'Flux 1', NO);
    expect(useUiStore.getState().feedSettings['feed/1'].aiAutoSummary).toBe(false);
    expect(value('Summary', 'Flux 1')).toBe(NO);
    set('Summary', 'Flux 1', YES);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useUiStore.getState().feedSettings['feed/1'].aiAutoSummary).toBe(true);
    expect(value('Summary', 'Flux 1')).toBe(YES);
    expect(value('Summary', 'Flux 2')).toBe(ABOVE_YES);
    expect(screen.getByText('ai.routing.overrides')).toBeTruthy();
    set('Summary', 'Flux 1', ABOVE_YES);
    expect(useUiStore.getState().feedSettings['feed/1']).toBeUndefined();
    expect(value('Summary', 'Flux 1')).toBe(ABOVE_YES);
    expect(screen.queryByText('ai.routing.overrides')).toBeNull();
  });
  describe('a feed in two categories', () => {
    const two = () => {
      useFeedStore.setState({ subscriptions: [sub(1, [cat('Actualités'), cat('Culture')]), sub(2, [cat('Actualités')]), sub(3, [cat('Culture')])] });
      render(<AiTab active />);
      for (const name of [/^Actualités/, /^Culture/]) fireEvent.click(screen.getByRole('button', { name }));
    };
    const under = (group: RegExp) => within(band(group).closest('li')!).getByRole('button', { name: /:Flux 1$/ });
    const BY = (on: boolean, name: string) => `ai.routing.${on ? 'byCategoryOn' : 'byCategoryOff'}:${name}`;

    it('names the category that decides when it is not the one shown above, on the row, in its name and in the list', () => {
      useUiStore.setState({ aiCategoryAutoSummary: { Actualités: false, Culture: true } });
      two();
      const row = under(/^Actualités/);
      expect(row.textContent).toBe(BY(true, 'Culture'));
      expect(row.getAttribute('aria-label')).toContain(BY(true, 'Culture'));
      expect(under(/^Culture/).textContent).toBe(ABOVE_YES);
      // Un flux de cette seule catégorie suit bien ce qui est au-dessus.
      expect(value('Summary', 'Flux 2')).toBe(ABOVE_NO);
      fireEvent.click(row);
      expect(screen.getByRole('menuitemradio', { name: BY(true, 'Culture') }).getAttribute('aria-checked')).toBe('true');
    });

    it('names it too under a category without a value, for a « Non » as for a « Oui », and for each setting', () => {
      useUiStore.setState({ aiCategoryPanel: { Culture: false }, aiCategoryAutoTranslate: { Culture: true }, aiCategoryAutoSummaryTranslate: { Culture: true } });
      two();
      show(LABEL.Panel);
      expect(under(/^Actualités/).textContent).toBe(BY(false, 'Culture'));
      show(LABEL.Translate);
      expect(under(/^Actualités/).textContent).toBe(BY(true, 'Culture'));
      show(LABEL.SummaryTranslate);
      // « Traduire » impose déjà le résumé traduit : c'est lui qui est nommé.
      expect(under(/^Actualités/).textContent).toBe('ai.routing.viaTranslate');
    });

    it('says « Comme au-dessus » when both categories agree or say nothing, and keeps its own value first', () => {
      useUiStore.setState({ aiCategoryAutoSummary: { Actualités: true, Culture: true } });
      two();
      expect(under(/^Actualités/).textContent).toBe(ABOVE_YES);
      expect(under(/^Culture/).textContent).toBe(ABOVE_YES);
      act(() => { useUiStore.setState({ aiCategoryAutoSummary: {} }); });
      expect(under(/^Actualités/).textContent).toBe(ABOVE_NO);
      act(() => { useUiStore.setState({ aiCategoryAutoSummary: { Culture: true }, feedSettings: { 'feed/1': { aiAutoSummary: false } } }); });
      expect(under(/^Actualités/).textContent).toBe(NO);
    });
  });
  it('the row set here stands out by weight, the words say the state', () => {
    useUiStore.setState({ aiCategoryPanel: { Tech: false } });
    render(<AiTab active />);
    fireEvent.click(screen.getByRole('button', { name: /^Tech/ }));
    const [own, above] = [control('Panel', 'Tech'), control('Panel', 'Flux 1')];
    expect([own.style.fontWeight, own.style.color, own.dataset.own]).toEqual(['600', 'var(--list-title)', 'true']);
    expect([above.style.fontWeight, above.style.color, above.dataset.own]).toEqual(['', 'var(--list-summary)', undefined]);
  });
  it('« Résumé traduit » says « Oui (par Traduire) » on a row whose article is translated automatically', () => {
    useUiStore.setState({ aiCategoryAutoTranslate: { Tech: true }, aiCategoryAutoSummaryTranslate: {}, aiAutoSummaryTranslate: false });
    render(<AiTab active />);
    expect(value('SummaryTranslate', 'Tech')).toBe('ai.routing.viaTranslate');
    fireEvent.click(screen.getByRole('button', { name: /^Tech/ }));
    // Même un « Non » propre cède : le volet de lecture traduit quand même.
    expect(value('SummaryTranslate', 'Flux 1')).toBe('ai.routing.viaTranslate');
    act(() => { useUiStore.setState({ feedSettings: { 'feed/1': { aiAutoSummaryTranslate: false } } }); });
    expect(value('SummaryTranslate', 'Flux 1')).toBe('ai.routing.viaTranslate');
    act(() => { useUiStore.setState({ feedSettings: { 'feed/1': { aiAutoSummaryTranslate: true } } }); });
    expect(value('SummaryTranslate', 'Flux 1')).toBe(YES);
    // Traduire coupé sur le flux : le réglage retrouve ce qui est au-dessus.
    act(() => { useUiStore.setState({ feedSettings: { 'feed/1': { aiAutoTranslate: false } } }); });
    expect(value('SummaryTranslate', 'Flux 1')).toBe(ABOVE_NO);
  });
  it('« Résumé traduit » forced by Translate: « Non » is listed but inert, « Oui » and back above still work', () => {
    useUiStore.setState({ aiCategoryAutoTranslate: { Tech: true }, aiCategoryAutoSummaryTranslate: { Tech: false } });
    render(<AiTab active />);
    fireEvent.click(control('SummaryTranslate', 'Tech'));
    const no = screen.getByRole('menuitemradio', { name: NO });
    expect(no.getAttribute('aria-disabled')).toBe('true');
    // La liste coche ce que la ligne affiche ; le « Non » enregistré reprend si Traduire s'éteint.
    expect(screen.getAllByRole('menuitemradio').filter((x) => x.getAttribute('aria-checked') === 'true').map((x) => x.textContent)).toEqual(['ai.routing.viaTranslate']);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'ai.routing.viaTranslate' }));
    expect(useUiStore.getState().aiCategoryAutoSummaryTranslate).toEqual({ Tech: false });
    fireEvent.click(control('SummaryTranslate', 'Tech'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: NO }));
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitemradio', { name: YES }));
    expect(useUiStore.getState().aiCategoryAutoSummaryTranslate).toEqual({ Tech: true });
    // Sous un « Oui » propre, la liste annonce déjà ce que la ligne dira sans lui, et « Non » reste inerte.
    fireEvent.click(control('SummaryTranslate', 'Tech'));
    expect(screen.getAllByRole('menuitemradio').map((x) => [x.textContent, x.getAttribute('aria-checked'), x.getAttribute('aria-disabled')]))
      .toEqual([['ai.routing.viaTranslate', 'false', null], [YES, 'true', null], [NO, 'false', 'true']]);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'ai.routing.viaTranslate' }));
    expect(useUiStore.getState().aiCategoryAutoSummaryTranslate).toEqual({});
    expect(value('SummaryTranslate', 'Tech')).toBe('ai.routing.viaTranslate');
  });
  it('a feed without a category follows the general settings', () => {
    render(<AiTab active />);
    fireEvent.click(screen.getByRole('button', { name: /^ai\.routing\.uncategorised/ }));
    // Le panneau est allumé d'origine (aiPanelAlways), Traduire n'a pas de réglage général.
    expect(value('Panel', 'Flux 3')).toBe(ABOVE_YES);
    expect(value('Translate', 'Flux 3')).toBe(ABOVE_NO);
  });
  it('« Panneau » and « Résumé traduit » write an explicit value without a cost confirmation, on a category and on a feed', () => {
    useUiStore.setState({ aiPanelAlways: false, aiAutoSummaryTranslate: true });
    render(<AiTab active />);
    expect(value('Panel', 'Tech')).toBe(ABOVE_NO);
    set('Panel', 'Tech', YES);
    expect(value('SummaryTranslate', 'Tech')).toBe(ABOVE_YES);
    set('SummaryTranslate', 'Tech', NO);
    expect([useUiStore.getState().aiCategoryPanel, useUiStore.getState().aiCategoryAutoSummaryTranslate]).toEqual([{ Tech: true }, { Tech: false }]);
    fireEvent.click(screen.getByRole('button', { name: /^Tech/ }));
    set('Panel', 'Flux 1', NO);
    set('SummaryTranslate', 'Flux 1', YES);
    expect(useUiStore.getState().feedSettings['feed/1']).toMatchObject({ aiPanel: false, aiAutoSummaryTranslate: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect([value('Panel', 'Flux 1'), value('Panel', 'Flux 2'), value('SummaryTranslate', 'Flux 2')]).toEqual([NO, ABOVE_YES, ABOVE_NO]);
    set('Panel', 'Tech', ABOVE_NO);
    expect(useUiStore.getState().aiCategoryPanel).toEqual({});
  });
  it('a feed provider is set and set back to default from its row', () => {
    render(<AiTab active />);
    fireEvent.click(screen.getByRole('button', { name: /^Tech/ }));
    showProvider();
    expect(screen.getAllByRole('button', { name: /^ai\.routing\.feedProviderFor/ })).toHaveLength(2);
    pick(providerBtn('Flux 1'), 'Ollama');
    expect(useUiStore.getState().feedSettings['feed/1'].aiProvider).toBe(1);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(providerBtn('Flux 1').getAttribute('aria-label')).toBe('ai.routing.feedProviderFor:Flux 1 — Ollama');
    pick(providerBtn('Flux 1'), 'ai.routing.default');
    expect(useUiStore.getState().feedSettings['feed/1']).toBeUndefined();
  });
  it('keeps feeds without a category reachable, in their own group without group settings', () => {
    useFeedStore.setState({ subscriptions: [sub(3)] });
    render(<AiTab active />);
    expect(screen.queryAllByRole('button', { name: /^ai\.routing\.categoryProviderFor/ })).toHaveLength(0);
    const toggle = screen.getByRole('button', { name: /^ai\.routing\.uncategorised/ });
    expect(screen.queryAllByRole('button', { name: /^ai\.routing\.feedProviderFor/ })).toHaveLength(0);
    fireEvent.click(toggle);
    pick(providerBtn('Flux 3'), 'Ollama');
    expect(useUiStore.getState().feedSettings['feed/3'].aiProvider).toBe(1);
  });
  it('shows a deleted provider as such, on the button and checked in the menu', () => {
    useUiStore.setState({ aiCategoryProviders: { Tech: 42 } });
    render(<AiTab active />);
    const button = providerBtn('Tech', true);
    expect(button.getAttribute('aria-label')).toBe('ai.routing.categoryProviderFor:Tech — ai.user.removedProvider');
    fireEvent.click(button);
    expect(screen.getByRole('menuitemradio', { name: 'ai.user.removedProvider' }).getAttribute('aria-checked')).toBe('true');
  });
  it('lists a provider without a usable key as unavailable, and ignores a tap on it', () => {
    useAiStore.setState({ config: { enabled: true, providers: [provider(1, 'Ollama'), provider(2, 'Claude', false)], userKeysAllowed: true, dailyCap: 0, usageToday: 0, defaultProvider: null } });
    render(<AiTab active />);
    fireEvent.click(providerBtn('Tech', true));
    const locked = screen.getByRole('menuitemradio', { name: 'ai.user.keyRequired' });
    expect(locked.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(locked);
    expect(useUiStore.getState().aiCategoryProviders).toEqual({});
    expect(screen.getByRole('menu')).toBeTruthy();
  });
  it('reads a category named like an Object property as unset, and ignores a corrupt feed value', () => {
    useFeedStore.setState({ subscriptions: [sub(1, [cat('constructor')]), sub(2, [cat('Tech')])] });
    useUiStore.setState({ feedSettings: { 'feed/2': { aiProvider: '3' as unknown as number } } });
    render(<AiTab active />);
    showProvider();
    for (const b of screen.getAllByRole('button', { name: /^(constructor|Tech)/ })) fireEvent.click(b);
    for (const b of screen.getAllByRole('button', { name: /^ai\.routing\.(category|feed)ProviderFor/ })) {
      expect(b.getAttribute('aria-label')).toMatch(/ — ai\.routing\.default$/);
    }
    expect(screen.queryByText('ai.routing.overrides')).toBeNull();
  });
  it('a category « Traduire » asks for confirmation once, then not again', async () => {
    useFeedStore.setState({ subscriptions: [sub(1, [cat('Tech')]), sub(2, [cat('Science')])] });
    render(<AiTab active />);
    set('Translate', 'Tech', YES);
    expect(useUiStore.getState().aiCategoryAutoTranslate).toEqual({});
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('ai.routing.translateConfirmTitle')).toBeTruthy();
    // « Chaque article de ce flux » était faux pour une catégorie entière.
    expect(within(dialog).getByText('ai.routing.translateConfirmMessageCategory')).toBeTruthy();
    await waitFor(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'ai.user.autoConfirm' }));
      expect(useUiStore.getState().aiCategoryAutoTranslate).toEqual({ Tech: true });
    });
    expect(useUiStore.getState().aiAutoTranslateConfirmed).toBe(true);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(value('Translate', 'Tech')).toBe(YES);
    set('Translate', 'Science', YES);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useUiStore.getState().aiCategoryAutoTranslate).toEqual({ Tech: true, Science: true });
    // Revenir au-dessus ne demande rien.
    set('Translate', 'Tech', ABOVE_NO);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useUiStore.getState().aiCategoryAutoTranslate).toEqual({ Science: true });
  });
  it('a feed « Traduire » asks for the cost confirmation the first time too', () => {
    render(<AiTab active />);
    fireEvent.click(screen.getByRole('button', { name: /^Tech/ }));
    set('Translate', 'Flux 1', YES);
    expect(within(screen.getByRole('dialog')).getByText('ai.routing.translateConfirmTitle')).toBeTruthy();
    expect(within(screen.getByRole('dialog')).getByText('ai.routing.translateConfirmMessage')).toBeTruthy();
    expect(useUiStore.getState().feedSettings['feed/1']).toBeUndefined();
  });
  it('cancelling leaves the row as it was', async () => {
    render(<AiTab active />);
    set('Translate', 'Tech', YES);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'dialog.cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(useUiStore.getState().aiCategoryAutoTranslate).toEqual({});
    expect(useUiStore.getState().aiAutoTranslateConfirmed).toBe(false);
    expect(value('Translate', 'Tech')).toBe(ABOVE_NO);
  });
  it('« Non » on a feed under a translated category is an explicit false, without a question', () => {
    useUiStore.setState({ aiCategoryAutoTranslate: { Tech: true } });
    render(<AiTab active />);
    fireEvent.click(screen.getByRole('button', { name: /^Tech/ }));
    set('Translate', 'Flux 1', NO);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useUiStore.getState().feedSettings['feed/1'].aiAutoTranslate).toBe(false);
    expect([value('Translate', 'Flux 1'), value('Translate', 'Flux 2')]).toEqual([NO, ABOVE_YES]);
  });
  it('a feed « Résumer » opens the global confirmation when never confirmed', async () => {
    render(<AiTab active />);
    fireEvent.click(screen.getByRole('button', { name: /^Tech/ }));
    set('Summary', 'Flux 1', YES);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('ai.user.autoConfirmMessage')).toBeTruthy();
    expect(useUiStore.getState().feedSettings['feed/1']).toBeUndefined();
    await waitFor(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'ai.user.autoConfirm' }));
      expect(useUiStore.getState().feedSettings['feed/1'].aiAutoSummary).toBe(true);
    });
    expect(useUiStore.getState().aiAutoSummaryConfirmed).toBe(true);
    // Le réglage global n'est pas touché : seul ce flux est résumé.
    expect(useUiStore.getState().aiAutoSummary).toBe(false);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    set('Summary', 'Tech', YES);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useUiStore.getState().aiCategoryAutoSummary).toEqual({ Tech: true });
  });
  it('under a global auto-summary: rows say « Comme au-dessus (oui) », no confirmation, and a category can be turned off', () => {
    // Retour du propriétaire : « Panneau » suivait le global, « Résumer » non.
    useUiStore.setState({ aiAutoSummary: true, aiPanelAlways: true });
    render(<AiTab active />);
    fireEvent.click(screen.getByRole('button', { name: /^Tech/ }));
    expect([value('Summary', 'Tech'), value('Panel', 'Tech'), value('Summary', 'Flux 1')]).toEqual([ABOVE_YES, ABOVE_YES, ABOVE_YES]);
    // Traduire n'a pas de réglage général.
    expect(value('Translate', 'Tech')).toBe(ABOVE_NO);
    set('Summary', 'Tech', NO);
    expect(useUiStore.getState().aiCategoryAutoSummary).toEqual({ Tech: false });
    expect([value('Summary', 'Tech'), value('Summary', 'Flux 1')]).toEqual([NO, ABOVE_NO]);
    set('Summary', 'Tech', YES);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useUiStore.getState().aiCategoryAutoSummary).toEqual({ Tech: true });
  });
  it('no legend is left: one line says what « Comme au-dessus » follows', () => {
    render(<AiTab active />);
    expect(screen.getByText('ai.routing.hint')).toBeTruthy();
    expect(document.querySelector('[data-routing-key], [data-sample], .ai-routing svg:not([aria-hidden])')).toBeNull();
  });
  it('on a touch tablet in the desktop layout: 44 px for the five buttons, the rows and the menu', () => {
    render(<AiTab active />);
    const tabs = screen.getByRole('radiogroup', { name: 'ai.routing.chooseSetting' });
    expect(tabs.classList).toContain('ai-routing__settings');
    fireEvent.click(control('Panel', 'Tech'));
    expect(screen.getByRole('menu').classList).toContain('anchored-menu');
    const css = fs.readFileSync(path.join(process.cwd(), 'src/styles/index.css'), 'utf8');
    const coarse = [...css.matchAll(/@media \(pointer: coarse\)\s*\{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');
    for (const selector of ['.ai-routing__settings > button', 'button.ai-routing__name', '.ai-routing__pick', '.anchored-menu [role^="menuitem"]']) {
      const rule = coarse.split('}').find((r) => r.split('{')[0].split(',').some((x) => x.trim() === selector));
      expect(rule, selector).toMatch(/min-height: 44px/);
    }
  });
  it('on touch: 44 px targets, and the choices in a bottom sheet named after the setting and the row', () => {
    useUiStore.setState({ layoutMode: 'mobile' });
    render(<AiTab active />);
    for (const el of [control('Panel', 'Tech'), screen.getByRole('button', { name: /^Tech/ })]) {
      expect(el.classList.contains('prefs-tap-row')).toBe(true);
    }
    const button = control('Panel', 'Tech');
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    fireEvent.click(button);
    const sheet = screen.getByRole('dialog', { name: 'ai.routing.panelFor:Tech' });
    expect(within(sheet).getByRole('button', { name: ABOVE_YES }).getAttribute('aria-current')).toBe('true');
    fireEvent.click(within(sheet).getByRole('button', { name: NO }));
    expect(useUiStore.getState().aiCategoryPanel).toEqual({ Tech: false });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});

describe('AiTab — « Mes clés »', () => {
  const provider = (id: number, name: string, hasUserKey = false): AiProviderView =>
    ({ id, name, type: 'openai', hasAdminKey: false, shared: false, hasUserKey, available: hasUserKey });
  const config = (providers: AiProviderView[], userKeysAllowed = true): AiConfig =>
    ({ enabled: true, providers, userKeysAllowed, dailyCap: 0, usageToday: 0, defaultProvider: null });
  beforeEach(() => {
    useAuthStore.setState({ backendUser: user });
    // Le rechargement à l'affichage reste en attente ; celui qui suit un
    // enregistrement répond.
    vi.mocked(getAiConfig)
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValue(config([provider(1, 'Claude', true), provider(2, 'Ollama')]));
    useAiStore.setState({ config: config([provider(1, 'Claude'), provider(2, 'Ollama')]) });
  });
  afterEach(() => useAiStore.setState({ config: null }));
  // Le rechargement à l'affichage est oublié : les assertions sur `getAiConfig`
  // ne portent que sur celui qui suit l'enregistrement ou l'effacement.
  const renderTab = () => { const r = render(<AiTab active />); vi.mocked(getAiConfig).mockClear(); return r; };

  it('is absent while personal keys are not allowed', () => {
    useAiStore.setState({ config: config([provider(1, 'Claude')], false) });
    const { queryByText } = renderTab();
    expect(queryByText('ai.keys.title')).toBeNull();
  });
  it('shows one row per provider, with its state and a password field', () => {
    useAiStore.setState({ config: config([provider(1, 'Claude', true), provider(2, 'Ollama')]) });
    const { getByText, getAllByLabelText, getAllByText, queryAllByRole } = renderTab();
    expect(getByText('ai.keys.title')).toBeTruthy();
    expect(getByText('ai.keys.hint')).toBeTruthy();
    expect(getAllByText('ai.keys.set')).toHaveLength(1);
    expect(getAllByText('ai.keys.none')).toHaveLength(1);
    const fields = getAllByLabelText('ai.keys.field') as HTMLInputElement[];
    expect(fields).toHaveLength(2);
    for (const f of fields) {
      expect([f.type, f.autocomplete, f.value]).toEqual(['password', 'new-password', '']);
    }
    // « Effacer » n'existe que sur la ligne qui a une clé.
    expect(queryAllByRole('button', { name: 'ai.keys.clear' })).toHaveLength(1);
  });
  it('keeps « Enregistrer » disabled while the field is empty', () => {
    const { getAllByRole } = renderTab();
    for (const b of getAllByRole('button', { name: 'ai.keys.save' }) as HTMLButtonElement[]) expect(b.disabled).toBe(true);
  });
  it('saves a typed key, empties the field and reloads the config', async () => {
    vi.mocked(setAiUserKey).mockResolvedValue({ ok: true, hasUserKey: true });
    const { getAllByLabelText, getAllByRole, queryByDisplayValue } = renderTab();
    fireEvent.change(getAllByLabelText('ai.keys.field')[0], { target: { value: 'sk-mine' } });
    fireEvent.click(getAllByRole('button', { name: 'ai.keys.save' })[0]);
    await waitFor(() => expect(setAiUserKey).toHaveBeenCalledWith(1, 'sk-mine'));
    // Une région de statut par fournisseur, montée en permanence : celle de
    // la ligne enregistrée dit « Enregistrée ».
    await waitFor(() => expect(getAllByRole('status').some((s) => s.textContent === 'ai.keys.saved')).toBe(true));
    expect((getAllByLabelText('ai.keys.field')[0] as HTMLInputElement).value).toBe('');
    expect(getAiConfig).toHaveBeenCalled();
    // La clé tapée n'est répétée nulle part.
    expect(queryByDisplayValue('sk-mine')).toBeNull();
    expect(document.body.textContent).not.toContain('sk-mine');
  });
  it('keeps what was typed in another row while one row saves', async () => {
    vi.mocked(setAiUserKey).mockResolvedValue({ ok: true, hasUserKey: true });
    const { getAllByLabelText, getAllByRole } = renderTab();
    fireEvent.change(getAllByLabelText('ai.keys.field')[0], { target: { value: 'sk-one' } });
    fireEvent.change(getAllByLabelText('ai.keys.field')[1], { target: { value: 'sk-two' } });
    fireEvent.click(getAllByRole('button', { name: 'ai.keys.save' })[0]);
    await waitFor(() => expect(setAiUserKey).toHaveBeenCalledWith(1, 'sk-one'));
    await waitFor(() => expect((getAllByLabelText('ai.keys.field')[0] as HTMLInputElement).value).toBe(''));
    expect((getAllByLabelText('ai.keys.field')[1] as HTMLInputElement).value).toBe('sk-two');
  });
  it('disables the row buttons while its request is in flight', async () => {
    useAiStore.setState({ config: config([provider(1, 'Claude', true), provider(2, 'Ollama')]) });
    let done: (v: { ok: true; hasUserKey: boolean }) => void = () => {};
    vi.mocked(setAiUserKey).mockReturnValue(new Promise((r) => { done = r; }));
    const { getAllByLabelText, getAllByRole } = renderTab();
    fireEvent.change(getAllByLabelText('ai.keys.field')[0], { target: { value: 'sk-mine' } });
    fireEvent.click(getAllByRole('button', { name: 'ai.keys.save' })[0]);
    expect((getAllByRole('button', { name: 'ai.keys.save' })[0] as HTMLButtonElement).disabled).toBe(true);
    expect((getAllByRole('button', { name: 'ai.keys.clear' })[0] as HTMLButtonElement).disabled).toBe(true);
    done({ ok: true, hasUserKey: true });
    await waitFor(() => expect(getAiConfig).toHaveBeenCalled());
  });
  it('clears a saved key', async () => {
    useAiStore.setState({ config: config([provider(1, 'Claude', true)]) });
    vi.mocked(setAiUserKey).mockResolvedValue({ ok: true, hasUserKey: false });
    const { getByRole, findByRole } = renderTab();
    fireEvent.click(getByRole('button', { name: 'ai.keys.clear' }));
    // L'effacement se confirme (la clé serait à recoller).
    const confirm = within(getByRole('dialog')).getByRole('button', { name: 'ai.keys.clear' });
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    await act(async () => { fireEvent.click(confirm); });
    await waitFor(() => expect(setAiUserKey).toHaveBeenCalledWith(1, null));
    expect((await findByRole('status')).textContent).toBe('ai.keys.cleared');
    expect(getAiConfig).toHaveBeenCalled();
  });
  it('says so when saving fails, and keeps the typed key for a retry', async () => {
    vi.mocked(setAiUserKey).mockRejectedValue(new Error('boom'));
    const { getAllByLabelText, getAllByRole, findByRole } = renderTab();
    fireEvent.change(getAllByLabelText('ai.keys.field')[0], { target: { value: 'sk-mine' } });
    fireEvent.click(getAllByRole('button', { name: 'ai.keys.save' })[0]);
    const alert = await findByRole('alert');
    expect(alert.textContent).toBe('ai.keys.error');
    expect((getAllByLabelText('ai.keys.field')[0] as HTMLInputElement).value).toBe('sk-mine');
    expect(getAiConfig).not.toHaveBeenCalled();
  });
});
