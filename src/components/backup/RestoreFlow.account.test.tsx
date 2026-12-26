// @vitest-environment jsdom
//
// Une restauration remplace les comptes : le numéro noté dans ce navigateur
// peut désigner quelqu'un d'autre, qui recevrait les réglages restés ici.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }), initReactI18next: { type: '3rdParty', init: () => {} } }));
vi.mock('../../api/backend', () => ({ previewRestore: vi.fn(), applyRestore: vi.fn() }));
import { previewRestore, applyRestore } from '../../api/backend';
import RestoreFlow from './RestoreFlow';

const LAST = 'frirss_prefsLastAccount';
beforeEach(() => {
  // Appelé dans un `requestAnimationFrame` ; jsdom ne l'a pas : l'erreur, hors
  // de tout test, faisait échouer la suite de temps en temps.
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.setItem(LAST, '1');
  vi.mocked(previewRestore).mockResolvedValue({ createdAt: '', appVersion: '', summary: { users: 1, servers: 1, environment: {} } } as never);
});
afterEach(cleanup);

async function upToReplace(onRestored: () => void) {
  const { container } = render(<RestoreFlow setup={false} onRestored={onRestored} />);
  const file = new File(['{}'], 'b.json');
  Object.defineProperty(file, 'text', { value: async () => '{}' });
  await act(async () => { fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } }); });
  fireEvent.change(container.querySelector('input[type=password]')!, { target: { value: 'une phrase de passe' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'backup.check' })); });
  expect(localStorage.getItem(LAST)).toBe('1'); // l'aperçu ne change rien
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'backup.replace' })); });
}

describe('restauration et compte noté dans ce navigateur', () => {
  it('réussie : le compte est oublié avant la déconnexion', async () => {
    vi.mocked(applyRestore).mockResolvedValue(undefined as never);
    const seen: Array<string | null> = [];
    await upToReplace(() => seen.push(localStorage.getItem(LAST)));
    expect(seen).toEqual(['0']);
  });

  it('en échec : rien ne change, les comptes sont les mêmes', async () => {
    vi.mocked(applyRestore).mockRejectedValue(new Error('500'));
    const onRestored = vi.fn();
    await upToReplace(onRestored);
    expect(onRestored).not.toHaveBeenCalled();
    expect(localStorage.getItem(LAST)).toBe('1');
  });
});
