// @vitest-environment jsdom
//
// Ce que l'écran des fournisseurs montre encore d'une demande dépassée : le
// résultat d'un test fait avec l'ancienne clé, ou l'échec d'un réglage qui en
// remettait un autre en arrière.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act, within } from '@testing-library/react';
import AdminProviders from './AdminProviders';
import { CONFIRM_GRACE_MS } from '../../ConfirmDialog';
import { getAiProviders, testAiProvider, updateAiProvider, updateAiSettings, type AiProviderAdmin } from '../../../api/backend';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr' } }) }));
vi.mock('../../../api/backend', () => ({
  getAiProviders: vi.fn(), createAiProvider: vi.fn(), updateAiProvider: vi.fn(), deleteAiProvider: vi.fn(),
  reorderAiProviders: vi.fn(), testAiProvider: vi.fn(), updateAiSettings: vi.fn(), listAiModels: vi.fn(),
  getAiConfig: vi.fn(() => new Promise(() => {})),
}));

const mk = (id: number, name: string): AiProviderAdmin =>
  ({ id, name, type: 'openai', baseUrl: 'http://o', model: 'm', hasAdminKey: true, shared: false, position: id }) as AiProviderAdmin;
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const button = (name: string) => screen.getByRole('button', { name });
type TestResult = Awaited<ReturnType<typeof testAiProvider>>;
const refused = { ok: false, kind: 'auth' } as TestResult;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(getAiProviders).mockResolvedValue({
    providers: [mk(1, 'Mistral'), mk(2, 'Claude')],
    settings: { enabled: true, userKeysAllowed: false, dailyCap: 50, defaultProvider: 1 },
  });
  vi.mocked(updateAiProvider).mockResolvedValue(mk(1, 'Mistral'));
  render(<AdminProviders active />);
  await settle();
});
afterEach(cleanup);

async function saveNewKey() {
  fireEvent.click(button('ai.admin.edit — Mistral'));
  fireEvent.change(screen.getByLabelText('ai.admin.key'), { target: { value: 'cle-de-test' } });
  fireEvent.click(button('ai.admin.save'));
  await settle();
}

describe('le résultat d’un test', () => {
  it('disparaît quand une nouvelle clé est enregistrée ; celui d’un autre fournisseur reste', async () => {
    vi.mocked(testAiProvider).mockResolvedValue(refused);
    fireEvent.click(button('ai.admin.test — Mistral'));
    fireEvent.click(button('ai.admin.test — Claude'));
    await settle();
    expect(screen.getAllByText('ai.admin.testAuth')).toHaveLength(2);
    await saveNewKey();
    expect(screen.getByText(/ai\.admin\.saved/)).toBeTruthy();
    expect(screen.getAllByText('ai.admin.testAuth')).toHaveLength(1);
  });

  it('reste si l’enregistrement échoue : l’ancienne clé est toujours là', async () => {
    vi.mocked(testAiProvider).mockResolvedValue(refused);
    fireEvent.click(button('ai.admin.test — Mistral'));
    await settle();
    vi.mocked(updateAiProvider).mockRejectedValue(new Error('500'));
    await saveNewKey();
    expect(screen.getByText('ai.admin.testAuth')).toBeTruthy();
  });

  it('un test encore en route est oublié aussi, et l’on peut retester', async () => {
    const slow = deferred<TestResult>();
    vi.mocked(testAiProvider).mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ ok: true } as TestResult);
    fireEvent.click(button('ai.admin.test — Mistral'));
    await saveNewKey();
    expect((button('ai.admin.test — Mistral') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button('ai.admin.test — Mistral'));
    await settle();
    slow.resolve(refused);
    await settle();
    expect(screen.getByText('ai.admin.testOk')).toBeTruthy();
    expect(screen.queryByText('ai.admin.testAuth')).toBeNull();
  });

  it('disparaît quand la clé est effacée', async () => {
    vi.mocked(testAiProvider).mockResolvedValue({ ok: true } as TestResult);
    fireEvent.click(button('ai.admin.test — Mistral'));
    await settle();
    fireEvent.click(button('ai.admin.edit — Mistral'));
    fireEvent.click(button('ai.admin.clearKey'));
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'ai.admin.clearKey' }));
    await settle();
    expect(screen.queryByText('ai.admin.testOk')).toBeNull();
  });
});

describe('deux réglages changés coup sur coup', () => {
  const toggle = (name: string) => screen.getByRole('switch', { name });
  const on = (name: string) => toggle(name).getAttribute('aria-checked');

  it('l’échec du premier ne remet pas le second en arrière', async () => {
    const first = deferred<void>();
    vi.mocked(updateAiSettings).mockReturnValueOnce(first.promise).mockResolvedValueOnce(undefined);
    fireEvent.click(toggle('ai.admin.enable'));
    fireEvent.click(toggle('ai.admin.userKeysAllowed'));
    await settle();
    first.reject(new Error('500'));
    await settle();
    expect(on('ai.admin.enable')).toBe('true');
    expect(on('ai.admin.userKeysAllowed')).toBe('true');
    expect(screen.getByText('ai.admin.saveError')).toBeTruthy();
  });

  it('ni le plafond en cours de saisie, sauf si c’est lui qui a échoué', async () => {
    const cap = () => screen.getByLabelText('ai.admin.dailyCap') as HTMLInputElement;
    const first = deferred<void>();
    vi.mocked(updateAiSettings).mockReturnValueOnce(first.promise);
    fireEvent.click(toggle('ai.admin.enable'));
    fireEvent.change(cap(), { target: { value: '75' } });
    first.reject(new Error('500'));
    await settle();
    expect(cap().value).toBe('75');
    vi.mocked(updateAiSettings).mockRejectedValueOnce(new Error('500'));
    fireEvent.blur(cap());
    await settle();
    expect(cap().value).toBe('50');
  });
});
