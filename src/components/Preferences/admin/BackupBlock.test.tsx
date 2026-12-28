// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../backup/BackupExport', () => ({ default: () => null }));
// La restauration elle-même n'est pas le sujet : le bouton dit « terminée ».
vi.mock('../../backup/RestoreFlow', () => ({
  default: ({ onRestored }: { onRestored: () => void }) => <button onClick={onRestored}>restaurée</button>,
}));

import BackupBlock from './BackupBlock';
import { useAuthStore } from '../../../stores/authStore';

/*
 * REG-009 (1.4.3) : la restauration ferme toutes les sessions. La première
 * requête de fond déconnecte donc AVANT la fin du délai de 1,5 s, on se
 * reconnecte, et le minuteur périmé fermait la session toute neuve : il
 * fallait s'y reprendre à deux ou trois fois.
 */
const user = { id: 1 } as never;
const token = () => useAuthStore.getState().backendToken;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  useAuthStore.getState().setBackendAuth('jeton-avant', user);
  render(<BackupBlock />);
  fireEvent.click(screen.getByText('restaurée'));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('après une restauration', () => {
  it('déconnecte, une fois le message lu', () => {
    vi.advanceTimersByTime(1_000);
    expect(token()).toBe('jeton-avant');
    vi.advanceTimersByTime(1_000);
    expect(token()).toBeNull();
  });

  it('ne ferme pas la session de qui s’est reconnecté entre-temps', () => {
    useAuthStore.getState().logoutBackend('session_ended');
    cleanup(); // l'écran de connexion a pris la place des Préférences
    useAuthStore.getState().setBackendAuth('jeton-neuf', user);
    vi.advanceTimersByTime(10_000);
    expect(token()).toBe('jeton-neuf');
    expect(localStorage.getItem('frirss_backendToken')).toBe('jeton-neuf');
  });

  it('ne déconnecte pas une seconde fois qui l’est déjà : l’écran garde sa raison', () => {
    useAuthStore.getState().logoutBackend('session_ended');
    vi.advanceTimersByTime(10_000);
    expect(useAuthStore.getState().sessionEnded).toBe(true);
  });
});
