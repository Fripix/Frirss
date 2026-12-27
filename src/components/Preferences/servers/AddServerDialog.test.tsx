// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock('../../../api/backend', () => ({ addServer: vi.fn(), updateServer: vi.fn() }));
vi.mock('../../../api/auth', () => ({ login: vi.fn() }));

const backLayer = vi.hoisted(() => vi.fn());
vi.mock('../../../hooks/useAndroidBack', () => ({ useBackLayer: backLayer }));

import AddServerDialog from './AddServerDialog';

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

  // Le corps des Préférences (`isolate`) l'enfermait, sous le menu de gauche :
  // « IA » recouvrait le champ du mot de passe, et le clic changeait d'onglet.
  it('s’affiche sous <body>, hors du panneau des Préférences et de ses couches', () => {
    const { container } = render(<div style={{ isolation: 'isolate' }}><AddServerDialog onClose={() => {}} onAdded={() => {}} /></div>);
    const backdrop = screen.getByRole('dialog').parentElement as HTMLElement;
    expect(container.contains(backdrop)).toBe(false);
    expect(backdrop.parentElement).toBe(document.body);
  });

  // Android : le Retour ferme la fenêtre, pas les Préférences derrière elle.
  it('le Retour Android ferme la fenêtre', async () => {
    const onClose = vi.fn();
    render(<AddServerDialog onClose={onClose} onAdded={() => {}} />);
    expect(backLayer).toHaveBeenLastCalledWith(true, onClose);
  });
});
