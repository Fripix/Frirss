// @vitest-environment jsdom
//
// Un logo que le navigateur ne sait pas lire (HEIC sur ordinateur, fichier
// abîmé, document renommé) ne faisait rien, sans un mot.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, waitFor, act } from '@testing-library/react';
import AppearanceTab from './AppearanceTab';
import { useUiStore } from '../../stores/uiStore';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

// jsdom ne décode pas les images : l'issue est donnée par le test.
let readable = true;
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  width = 100;
  height = 50;
  set src(_v: string) { setTimeout(() => (readable ? this.onload?.() : this.onerror?.())); }
}

beforeEach(() => {
  readable = true;
  vi.stubGlobal('Image', FakeImage);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AA');
  useUiStore.setState({ appLogo: null });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); useUiStore.setState({ appLogo: null }); });

const input = (c: HTMLElement) => c.querySelector<HTMLInputElement>('input[type=file][accept="image/*"]')!;
const pick = (c: HTMLElement, name: string, type: string) =>
  act(async () => { fireEvent.change(input(c), { target: { files: [new File(['x'], name, { type })] } }); });
const error = () => screen.queryByText('preferences.branding.logoUnreadable');

describe('Préférences › Apparence — choisir un logo', () => {
  it('illisible : le dit, garde le logo d’avant, et un bon fichier efface le message', async () => {
    useUiStore.setState({ appLogo: 'data:image/png;base64,BB' });
    const { container } = render(<AppearanceTab onHighlight={() => {}} />);
    readable = false;
    await pick(container, 'photo.heic', 'image/heic');
    await waitFor(() => expect(error()).toBeTruthy());
    expect(error()!.getAttribute('role')).toBe('alert');
    expect(useUiStore.getState().appLogo).toBe('data:image/png;base64,BB');

    readable = true;
    await pick(container, 'logo.png', 'image/png');
    await waitFor(() => expect(useUiStore.getState().appLogo).toBe('data:image/png;base64,AA'));
    expect(error()).toBeNull();
  });

  it('un fichier qui n’est pas une image : le dit aussi', async () => {
    const { container } = render(<AppearanceTab onHighlight={() => {}} />);
    await pick(container, 'notes.pdf', 'application/pdf');
    expect(error()).toBeTruthy();
    expect(useUiStore.getState().appLogo).toBeNull();
  });

  it('choix annulé : rien ne change, rien ne s’affiche', async () => {
    const { container } = render(<AppearanceTab onHighlight={() => {}} />);
    await act(async () => { fireEvent.change(input(container), { target: { files: [] } }); });
    expect(error()).toBeNull();
  });
});
