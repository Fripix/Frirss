// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react';
import { useState } from 'react';
import ConfirmDialog, { CONFIRM_GRACE_MS } from './ConfirmDialog';
import BottomSheet from './BottomSheet';
import { useAuthStore } from '../stores/authStore';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

afterEach(cleanup);

function ouvrir(over: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) {
  const props = {
    open: true,
    title: 'Marquer 712 articles comme lus ?',
    message: 'Tous les flux',
    confirmLabel: 'Marquer lu',
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    ...over,
  };
  return { props, ...render(<ConfirmDialog {...props} />) };
}

/** Franchit la grâce anti-double-clic, minuteurs réels : les tests qui
 *  attendent une promesse ne peuvent pas vivre sous minuteurs factices. */
async function franchirLaGrace() {
  await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
}

/** Avance le temps ET laisse React appliquer les états différés. */
function attendre(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
}

describe('ConfirmDialog', () => {
  // Les suppressions passent toutes par cette boîte : leur bouton se distingue
  // d'une validation ordinaire (« Marquer lu ») par la couleur de danger.
  it('marque le bouton d’une action destructive', () => {
    ouvrir({ confirmLabel: 'Supprimer', danger: true });
    expect(screen.getByRole('button', { name: 'Supprimer' }).className).toContain('confirm-dialog__confirm--danger');
    cleanup();
    ouvrir();
    expect(screen.getByRole('button', { name: 'Marquer lu' }).className).not.toContain('--danger');
  });

  // Boîte plus haute que l'écran : Safari la défilait jusqu'à « Annuler » en lui
  // donnant le focus, et la question s'ouvrait sans son titre (iPhone couché).
  it('donne le focus à « Annuler » sans défiler jusqu’à lui', () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    ouvrir();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'dialog.cancel' }));
    expect(focus).toHaveBeenCalled();
    for (const [options] of focus.mock.calls) expect(options).toEqual({ preventScroll: true });
    focus.mockRestore();
  });

  it('annonce le titre et le périmètre', () => {
    ouvrir();
    expect(screen.getByText('Marquer 712 articles comme lus ?')).toBeTruthy();
    expect(screen.getByText('Tous les flux')).toBeTruthy();
  });

  // La boîte se rend dans un PORTAIL sur `document.body` : elle n'est pas sous
  // le conteneur rendu par le test, d'où les requêtes sur le document.
  it('se déclare comme boîte de dialogue modale, nommée par son titre', () => {
    ouvrir();
    const dlg = document.body.querySelector('[role="dialog"]')!;
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    const titreId = dlg.getAttribute('aria-labelledby')!;
    expect(document.getElementById(titreId)?.textContent)
      .toBe('Marquer 712 articles comme lus ?');
  });

  // Point 72 : le focus part sur « Annuler », après le message et
  // l'avertissement ; un lecteur d'écran ne lisait que le titre et le bouton.
  it('le message et l’avertissement sont la description, lue à l’ouverture', () => {
    const described = () => (document.body.querySelector('.confirm-dialog')!.getAttribute('aria-describedby') ?? '')
      .split(' ').filter(Boolean).map((id) => document.getElementById(id)?.textContent);
    ouvrir({ warning: 'Irréversible.' });
    expect(described()).toEqual(['Tous les flux', 'Irréversible.']);
    cleanup();
    ouvrir({ message: undefined, warning: 'Irréversible.' });
    expect(described()).toEqual(['Irréversible.']);
    cleanup();
    ouvrir({ message: undefined });
    expect(document.body.querySelector('.confirm-dialog')!.hasAttribute('aria-describedby')).toBe(false);
  });

  it('destructive : une alerte, le focus toujours sur « Annuler »', () => {
    ouvrir({ danger: true });
    expect(screen.getByRole('alertdialog').getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'dialog.cancel' }));
  });

  /**
   * Le cœur de l'issue #17 : le « Confirmer ? » posé à la place du bouton
   * était validé par le second clic d'un double-clic. Deux gardes ici — le
   * bouton de validation n'est pas celui qui a le focus, et il n'accepte rien
   * pendant un court instant après l'ouverture.
   */
  it('donne le focus à Annuler, pas à la validation', () => {
    ouvrir();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'dialog.cancel' }));
  });

  it('ignore une validation trop rapprochée de l’ouverture', () => {
    vi.useFakeTimers();
    try {
      const { props } = ouvrir();
      fireEvent.click(screen.getByRole('button', { name: 'Marquer lu' }));
      expect(props.onConfirm).not.toHaveBeenCalled();

      attendre(CONFIRM_GRACE_MS + 10);
      fireEvent.click(screen.getByRole('button', { name: 'Marquer lu' }));
      expect(props.onConfirm).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * Sur un gros compte, le relevé des non-lus tourne encore quand on valide —
   * mesuré à ~1 s par millier d'articles sur l'instance de dev. Sans rien à
   * l'écran, la validation semble n'avoir rien fait, et on reclique.
   *
   * Ce qui s'affiche est le travail en cours, pas son objet : un libellé du
   * genre « préparation de l'annulation » parlerait d'un filet avant même que
   * l'action soit faite — mauvais signal. Même patron que le bouton
   * d'enregistrement de `RefreshTokenField` : rotation, `aria-busy`, libellé
   * inchangé.
   */
  it('montre que ça travaille tant que la validation n’a pas rendu la main', async () => {
    let resoudre: () => void = () => {};
    const onConfirm = vi.fn(() => new Promise<void>((r) => { resoudre = r; }));
    ouvrir({ onConfirm });
    await franchirLaGrace();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Marquer lu' })); });

    const valider = screen.getByRole('button', { name: 'Marquer lu' });
    expect(valider.getAttribute('aria-busy')).toBe('true');
    expect((valider as HTMLButtonElement).disabled).toBe(true);
    expect(valider.querySelector('svg.animate-spin')).toBeTruthy();
    expect(document.body.querySelector('[role="dialog"]')).toBeTruthy();

    await act(async () => { resoudre(); });
  });

  it('ignore les clics suivants pendant le travail', async () => {
    let resoudre: () => void = () => {};
    const onConfirm = vi.fn(() => new Promise<void>((r) => { resoudre = r; }));
    ouvrir({ onConfirm });
    await franchirLaGrace();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Marquer lu' })); });
    fireEvent.click(screen.getByRole('button', { name: 'Marquer lu' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await act(async () => { resoudre(); });
  });

  it('neutralise Annuler pendant le travail — l’action est déjà partie', async () => {
    let resoudre: () => void = () => {};
    const props = { onConfirm: vi.fn(() => new Promise<void>((r) => { resoudre = r; })), onCancel: vi.fn() };
    ouvrir(props);
    await franchirLaGrace();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Marquer lu' })); });
    fireEvent.click(screen.getByRole('button', { name: 'dialog.cancel' }));
    expect(props.onCancel).not.toHaveBeenCalled();

    await act(async () => { resoudre(); });
  });

  // Échap pendant le travail ne fermait pas la boîte — mais la touche
  // continuait son chemin et refermait le panneau qui l'ouvrait (Préférences),
  // en plein milieu d'une suppression.
  it('pendant le travail, Échap ne ferme ni la boîte ni ce qui est derrière', async () => {
    let resoudre: () => void = () => {};
    const props = { onConfirm: vi.fn(() => new Promise<void>((r) => { resoudre = r; })), onCancel: vi.fn() };
    ouvrir(props);
    await franchirLaGrace();
    const behind = vi.fn();
    window.addEventListener('keydown', behind);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Marquer lu' })); });
    fireEvent.keyDown(document, { key: 'Escape' });
    window.removeEventListener('keydown', behind);
    expect(props.onCancel).not.toHaveBeenCalled();
    expect(behind).not.toHaveBeenCalled();
    await act(async () => { resoudre(); });
  });

  it('annule au clic sur Annuler', () => {
    const { props } = ouvrir();
    fireEvent.click(screen.getByRole('button', { name: 'dialog.cancel' }));
    expect(props.onCancel).toHaveBeenCalled();
  });

  it('annule sur Échap', () => {
    const { props } = ouvrir();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(props.onCancel).toHaveBeenCalled();
  });

  it('annule au clic sur le fond, une fois la grâce passée', async () => {
    const { props } = ouvrir();
    await franchirLaGrace();
    fireEvent.click(document.body.querySelector('.confirm-dialog-root')!);
    expect(props.onCancel).toHaveBeenCalled();
  });

  it('ne rend rien quand elle est fermée', () => {
    ouvrir({ open: false });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });
});

// Toutes les confirmations destructives passent par cette boîte depuis 1.8.0.
// Elle ne rendait pas le focus : il tombait sur <body>, Tab repartait du haut
// de la page, et dans les Préférences Échap ne fermait plus le panneau (son
// écouteur ne voit que les touches nées à l'intérieur).
describe('ConfirmDialog — focus rendu à la fermeture', () => {
  function Host() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Supprimer</button>
        <ConfirmDialog open={open} title="Sûr ?" confirmLabel="Oui" onConfirm={() => setOpen(false)} onCancel={() => setOpen(false)} />
      </>
    );
  }

  it('rend le focus au déclencheur après Annuler', () => {
    render(<Host />);
    const trigger = screen.getByText('Supprimer');
    trigger.focus();
    fireEvent.click(trigger);
    expect(document.activeElement?.textContent).toBe('dialog.cancel');
    fireEvent.click(screen.getByText('dialog.cancel'));
    expect(document.activeElement).toBe(trigger);
  });

  it('rend le focus au déclencheur après Échap', () => {
    render(<Host />);
    const trigger = screen.getByText('Supprimer');
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
  });

  // « Gérer les étiquettes » puis « Tout lu » avant que la fenêtre soit chargée :
  // les Préférences s'ouvrent sous la question. Le focus rendu au bouton, derrière
  // leur voile, les rendait sourdes à Échap (elles ne l'écoutent que chez elles ou
  // sur la page).
  it('une boîte ouverte entre-temps recouvre le déclencheur : le focus ne part pas derrière elle', () => {
    render(<Host />);
    const trigger = screen.getByText('Supprimer');
    trigger.focus();
    fireEvent.click(trigger);
    const prefs = document.createElement('div');
    prefs.setAttribute('aria-modal', 'true');
    document.body.appendChild(prefs);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(document.body);
    prefs.remove();
  });

  it('déclencheur dans une boîte, une autre restée dessous : le focus lui revient', () => {
    const under = document.createElement('div');
    under.setAttribute('aria-modal', 'true');
    document.body.appendChild(under);
    render(<div role="dialog" aria-modal="true"><Host /></div>);
    const trigger = screen.getByText('Supprimer');
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
    under.remove();
  });

  it('un `aria-modal` du corps d’un article ne compte pas', () => {
    render(<><div className="article-content"><div aria-modal="true">newsletter</div></div><Host /></>);
    const trigger = screen.getByText('Supprimer');
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
  });
});

// « Marquer lus les anciens articles… », dans la feuille Options : la ligne qui
// ouvre la question disparaît avec la feuille. Après Échap, le focus tombait sur
// la page, et Tab repartait du tout premier bouton.
describe('ConfirmDialog — ouverte depuis une feuille qui se ferme', () => {
  function Options({ gone = false }: { gone?: boolean }) {
    const [sheet, setSheet] = useState(false);
    const [ask, setAsk] = useState(false);
    return (
      <>
        {!(gone && ask) && <button onClick={() => setSheet(true)}>Options</button>}
        <BottomSheet open={sheet} onClose={() => setSheet(false)} title="Options de la liste">
          <button onClick={() => { setSheet(false); setAsk(true); }}>Anciens</button>
        </BottomSheet>
        <ConfirmDialog open={ask} title="Sûr ?" confirmLabel="Oui" onConfirm={() => setAsk(false)} onCancel={() => setAsk(false)} />
      </>
    );
  }
  const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const openFromSheet = async () => {
    const options = screen.getByText('Options');
    options.focus();
    fireEvent.click(options);
    const row = screen.getByText('Anciens');
    row.focus();
    fireEvent.click(row);
    await tick();
    expect(document.activeElement?.textContent).toBe('dialog.cancel');
    return options;
  };

  it.each([
    ['Échap', () => fireEvent.keyDown(document.body, { key: 'Escape' })],
    ['Annuler', () => fireEvent.click(screen.getByText('dialog.cancel'))],
  ])('%s : le focus revient au bouton qui avait ouvert la feuille', async (_n, close) => {
    render(<Options />);
    const options = await openFromSheet();
    close();
    await tick();
    expect(document.activeElement).toBe(options);
  });

  it('ce bouton disparu : le focus reste sur la page, sans erreur', async () => {
    render(<Options gone />);
    await openFromSheet();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await tick();
    expect(document.activeElement).toBe(document.body);
  });
});

// Le second clic d'un double-clic sur le déclencheur tombait sur le fond, là
// où était le bouton, et annulait aussitôt : la boîte clignotait.
describe('ConfirmDialog — fond désarmé pendant la grâce', () => {
  it('ignore un clic sur le fond juste après l’ouverture, puis l’accepte', async () => {
    const onCancel = vi.fn();
    render(<ConfirmDialog open title="Sûr ?" confirmLabel="Oui" onConfirm={() => {}} onCancel={onCancel} />);
    const root = document.querySelector('.confirm-dialog-root') as HTMLElement;
    fireEvent.click(root);
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => { await new Promise((r) => setTimeout(r, CONFIRM_GRACE_MS + 30)); });
    fireEvent.click(root);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

/*
 * Pendant la grâce, « Marquer lu » ne répondait pas et rien ne le disait : on
 * tapait, rien ne se passait, on retapait. Le bouton se montre maintenant en
 * attente (estompé, `aria-disabled`) le temps qu'il refuse, puis s'allume.
 * Pas `disabled` : le bouton garde sa place dans l'ordre de tabulation.
 */
describe('ConfirmDialog — la grâce se voit', () => {
  it('le bouton de validation est annoncé en attente, puis prêt', () => {
    vi.useFakeTimers();
    try {
      ouvrir();
      const confirm = () => screen.getByRole('button', { name: 'Marquer lu' });
      expect(confirm().getAttribute('aria-disabled')).toBe('true');
      expect((confirm() as HTMLButtonElement).disabled).toBe(false);
      attendre(CONFIRM_GRACE_MS + 10);
      expect(confirm().hasAttribute('aria-disabled')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Annuler, lui, répond tout de suite et ne se montre pas en attente', () => {
    ouvrir();
    expect(screen.getByRole('button', { name: 'dialog.cancel' }).hasAttribute('aria-disabled')).toBe(false);
  });

  it('l’attente a un style, et il s’allume en douceur', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = fs.readFileSync(path.resolve(__dirname, '../styles/index.css'), 'utf8');
    const rule = css.match(/\.confirm-dialog__confirm\[aria-disabled='true'\]\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/opacity:\s*0?\.\d+/);
    const base = css.match(/\.confirm-dialog__confirm\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(base).toMatch(/transition:\s*opacity/);
  });

  it('un nom long sans espace dans le titre se coupe au lieu de déborder de la boîte', async () => {
    // Le titre porte souvent un nom saisi (« Supprimer « … » ? ») : 40 caractères
    // sans espace sont plus larges que la boîte sur un téléphone.
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = fs.readFileSync(path.resolve(__dirname, '../styles/index.css'), 'utf8');
    const rule = css.match(/\.confirm-dialog__title\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/overflow-wrap:\s*anywhere/);
  });
});

// La question garde un numéro de flux ou un nom ; le serveur actif, lui, peut
// changer dessous (⌘K, lien d'article vers un autre serveur). « Se désabonner de
// Marée » retirait alors le flux du même numéro de l'AUTRE serveur.
describe('ConfirmDialog — le serveur ou la vue change sous la question', () => {
  const base = { open: true, title: 'Se désabonner ?', confirmLabel: 'Oui' };
  const serveur = (id: string | number | null) => act(() => { useAuthStore.setState({ activeServerId: id }); });

  it('se referme sans agir quand le serveur change', () => {
    serveur('1');
    const { props } = ouvrir();
    serveur('2');
    expect(props.onCancel).toHaveBeenCalledTimes(1);
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it('se referme à la déconnexion', () => {
    serveur('1');
    const { props } = ouvrir();
    serveur(null);
    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });

  it('reste ouverte pour le même serveur, écrit en nombre puis en texte, et quand la session se renouvelle', () => {
    serveur('1');
    const { props } = ouvrir();
    serveur(1);
    act(() => { useAuthStore.setState({ backendToken: 'nouveau', servers: [] }); });
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it('retient le serveur de CHAQUE ouverture', () => {
    serveur('1');
    const onCancel = vi.fn();
    const { rerender } = render(<ConfirmDialog {...base} open={false} onConfirm={vi.fn()} onCancel={onCancel} />);
    serveur('2');
    rerender(<ConfirmDialog {...base} onConfirm={vi.fn()} onCancel={onCancel} />);
    expect(onCancel).not.toHaveBeenCalled();
    serveur('1');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('pendant le travail, elle reste : supprimer le serveur actif le change', async () => {
    serveur('1');
    let fini!: () => void;
    const { props } = ouvrir({ onConfirm: vi.fn(() => new Promise<void>((r) => { fini = r; })) });
    await franchirLaGrace();
    fireEvent.click(screen.getByRole('button', { name: 'Marquer lu' }));
    serveur('2');
    expect(props.onCancel).not.toHaveBeenCalled();
    await act(async () => { fini(); });
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it('se referme aussi quand ce dont elle parle change, pas quand son texte change', () => {
    serveur('1');
    const onCancel = vi.fn();
    const { rerender } = render(<ConfirmDialog {...base} subject="feed/1" onConfirm={vi.fn()} onCancel={onCancel} />);
    rerender(<ConfirmDialog {...base} title="Marquer 12 articles ?" subject="feed/1" onConfirm={vi.fn()} onCancel={onCancel} />);
    expect(onCancel).not.toHaveBeenCalled();
    rerender(<ConfirmDialog {...base} subject="feed/2" onConfirm={vi.fn()} onCancel={onCancel} />);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
