// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock('../../../api/backend', () => ({ addServer: vi.fn(), updateServer: vi.fn() }));
vi.mock('../../../api/auth', () => ({ login: vi.fn() }));

const backLayer = vi.hoisted(() => vi.fn());
vi.mock('../../../hooks/useAndroidBack', () => ({ useBackLayer: backLayer }));

import AddServerDialog from './AddServerDialog';
import { addServer, updateServer } from '../../../api/backend';
import { login } from '../../../api/auth';
import { useUiStore } from '../../../stores/uiStore';

afterEach(cleanup);

// Un clic sur le fond fermait la fenêtre et perdait l'adresse, l'identifiant
// et le mot de passe saisis — « Ajouter un flux » ne le faisait pas. On ferme
// par Annuler ou Échap, jamais par un clic à côté.
describe('AddServerDialog', () => {
  it('ne se ferme pas sur un clic à côté de la fenêtre', () => {
    const onClose = vi.fn();
    render(<AddServerDialog onClose={onClose} onAdded={() => {}} />);
    const backdrop = screen.getByRole('dialog').parentElement as HTMLElement;
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
  });

  // Téléphone couché : le titre était coupé en haut, « Connecter » et « Annuler »
  // restaient sous l'écran, sans défilement. jsdom ne mesure rien, on garde donc
  // ce qui la fait tenir. À toute hauteur : « Relève » ouvert à 150 %, elle
  // dépasse aussi un iPad.
  it('plus haute que l’écran, elle défile, et son titre reste atteignable', () => {
    render(<AddServerDialog onClose={() => {}} onAdded={() => {}} />);
    const dialog = screen.getByRole('dialog');
    const veil = dialog.parentElement as HTMLElement;
    expect(veil.classList.contains('overflow-y-auto')).toBe(true);
    // `items-center` laisserait le haut de la boîte hors d'atteinte du défilement.
    expect(veil.classList.contains('items-center')).toBe(false);
    expect(dialog.classList.contains('m-auto')).toBe(true);
  });

  // Le corps des Préférences (`isolate`) l'enfermait, sous le menu de gauche :
  // « IA » recouvrait le champ du mot de passe, et le clic changeait d'onglet.
  it('s’affiche sous <body>, hors du panneau des Préférences et de ses couches', () => {
    const { container } = render(<div style={{ isolation: 'isolate' }}><AddServerDialog onClose={() => {}} onAdded={() => {}} /></div>);
    const backdrop = screen.getByRole('dialog').parentElement as HTMLElement;
    expect(container.contains(backdrop)).toBe(false);
    expect(backdrop.parentElement).toBe(document.body);
  });

  // Même champ qu'à la connexion (REG-287) : le clavier de l'iPhone mettait une
  // majuscule à l'identifiant FreshRSS et proposait de le corriger.
  it('l’identifiant est tapé tel quel : ni majuscule automatique, ni correction', () => {
    render(<AddServerDialog onClose={() => {}} onAdded={() => {}} />);
    const attrs = (label: string) => {
      const el = screen.getByLabelText(label);
      return ['autocapitalize', 'autocorrect', 'spellcheck'].map((a) => el.getAttribute(a));
    };
    expect(attrs('login.freshrssUser')).toEqual(['none', 'off', 'false']);
    // Le nom du serveur, lui, est du texte libre.
    expect(attrs('login.serverName')).toEqual([null, null, null]);
  });

  it('adresse sans schéma : acceptée, complétée en quittant le champ et à l’envoi', async () => {
    vi.mocked(login).mockResolvedValue('tok');
    vi.mocked(addServer).mockResolvedValue({ id: 4 } as never);
    render(<AddServerDialog onClose={() => {}} onAdded={() => {}} />);
    const url = screen.getByLabelText('login.serverUrl') as HTMLInputElement;
    fireEvent.change(url, { target: { value: ' nas.local:8080 ' } });
    fireEvent.blur(url);
    expect(url.value).toBe('http://nas.local:8080');
    fireEvent.change(url, { target: { value: 'rss.example.com/' } });
    expect(url.checkValidity()).toBe(true);
    await act(async () => { fireEvent.submit(document.querySelector('form')!); });
    expect(login).toHaveBeenCalledWith('https://rss.example.com', '', '');
    expect(screen.getByText('login.apiAccessHint')).toBeTruthy();
  });

  // Android : le Retour ferme la fenêtre, pas les Préférences derrière elle.
  it('le Retour Android ferme la fenêtre', async () => {
    const onClose = vi.fn();
    render(<AddServerDialog onClose={onClose} onAdded={() => {}} />);
    expect(backLayer).toHaveBeenLastCalledWith(true, onClose);
  });

  // Le serveur est créé, mais le jeton de relève refusé : rien ne le disait, et
  // l'actualisation restait éteinte sans raison visible.
  it.each([[true, 1], [false, 0]])('jeton de relève non enregistré (%s) : le serveur est ajouté, et un message le dit', async (refused, said) => {
    useUiStore.setState({ toasts: [] });
    vi.mocked(login).mockResolvedValue('tok');
    vi.mocked(addServer).mockResolvedValue({ id: 4 } as never);
    if (refused) vi.mocked(updateServer).mockRejectedValueOnce(new Error('502'));
    else vi.mocked(updateServer).mockResolvedValueOnce({} as never);
    const onAdded = vi.fn();
    render(<AddServerDialog onClose={() => {}} onAdded={onAdded} />);
    const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type('login.serverUrl', 'https://rss.example.com');
    type('login.freshrssUser', 'alice');
    type('preferences.refresh.tokenLabel', 'jeton');
    await act(async () => { fireEvent.submit(document.querySelector('form')!); });
    expect(onAdded).toHaveBeenCalledTimes(1);
    const toasts = useUiStore.getState().toasts;
    expect(toasts).toHaveLength(said);
    if (refused) expect(toasts[0]).toMatchObject({ message: 'servers.refreshTokenNotSaved', tone: 'error' });
  });
});
