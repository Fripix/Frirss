// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const bp = vi.hoisted(() => {
  if (typeof window !== 'undefined' && !window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
    });
  }
  return { value: 'desktop' as 'desktop' | 'mobile' };
});
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => bp.value }));
const admin = vi.hoisted(() => ({ answer: null as null | ((v: unknown) => void) }));
vi.mock('../../api/backend', async (original) => {
  const real = await original<Record<string, unknown>>();
  const never = Object.fromEntries(Object.entries(real).map(([k, v]) => [k, typeof v === 'function' ? vi.fn(() => new Promise(() => {})) : v]));
  return {
    ...never,
    getOidcConfig: vi.fn(async () => ({ enabled: false })),
    getAdminUsers: vi.fn(async () => []),
    getAdminSettings: vi.fn(() => new Promise((r) => { admin.answer = r; })),
  };
});

import i18n from '../../i18n';
import { getOidcConfig } from '../../api/backend';
import { useAuthStore } from '../../stores/authStore';
import { useThemeStore } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';
import { resetBackLayers } from '../../hooks/useAndroidBack';
import Preferences from './Preferences';

const field = () => screen.getByRole('combobox', { name: 'Chercher un réglage' }) as HTMLInputElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const press = (key: string) => fireEvent.keyDown(field(), { key });
const options = () => Array.from(document.querySelectorAll<HTMLElement>('.prefs-find__item'));
const selected = () => options().find((o) => o.getAttribute('aria-selected') === 'true');
const sectionButton = () => document.querySelector<HTMLElement>('[data-section="reading"]')!;
const pointed = () => Array.from(document.querySelectorAll('[data-pref-pointed]'));
const status = () => document.querySelector('[role="search"] [role="status"]')!.textContent;

beforeAll(async () => { await i18n.changeLanguage('fr'); });
beforeEach(() => {
  bp.value = 'desktop';
  localStorage.clear();
  vi.mocked(getOidcConfig).mockClear();
  useThemeStore.setState({ preferencesTab: null, preferencesOpen: true });
  useUiStore.setState({ prefsNavAutoCollapse: false });
  useAuthStore.setState({ backendUser: { id: 2, username: 'alice', role: 'user', auth_provider: 'local' } as never, backendToken: 'tok' });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Chercher un réglage', () => {
  it('au repos, la liste des sections ne change pas et rien n’est demandé au serveur', () => {
    render(<Preferences />);
    expect(options()).toEqual([]);
    expect(status()).toBe('');
    expect(sectionButton().closest('ul')!.hidden).toBe(false);
    expect(getOidcConfig).not.toHaveBeenCalled();
  });

  it('en tapant, les résultats prennent la place des sections, annoncés et avec leur chemin', () => {
    render(<Preferences />);
    type('sombre');
    expect(sectionButton().closest('ul')!.hidden).toBe(true);
    expect(options()[0].textContent).toBe('Thème sombreApparence › Thème');
    expect(status()).toBe(`${options().length} réglages`);
    expect(field().getAttribute('aria-activedescendant')).toBe(options()[0].id);
    expect(document.getElementById(field().getAttribute('aria-controls')!)?.getAttribute('role')).toBe('listbox');
    type('zzzz');
    expect(status()).toBe('Aucun réglage trouvé');
    expect(field().getAttribute('aria-expanded')).toBe('false');
    expect(field().getAttribute('aria-activedescendant')).toBeNull();
  });

  it('↑ ↓ sans sortir de la liste, et retour en haut à chaque frappe', () => {
    render(<Preferences />);
    type('police');
    press('ArrowUp');
    expect(selected()).toBe(options()[0]);
    press('ArrowDown');
    expect(selected()).toBe(options()[1]);
    for (let i = 0; i < 40; i++) press('ArrowDown');
    expect(selected()).toBe(options().at(-1));
    type('polic');
    expect(selected()).toBe(options()[0]);
  });

  it('Entrée ouvre la section, met le focus sur la commande et teinte sa ligne un moment', () => {
    vi.useFakeTimers();
    render(<Preferences />);
    type('replier les autres');
    press('Enter');
    expect(field().value).toBe('');
    expect(sectionButton().closest('ul')!.hidden).toBe(false);
    expect(document.querySelector('[data-section="layout"]')!.getAttribute('aria-current')).toBe('page');
    expect(document.activeElement).toBe(screen.getByRole('switch', { name: 'Replier les autres sections' }));
    expect(pointed()).toHaveLength(1);
    expect(pointed()[0].contains(document.activeElement)).toBe(true);
    // Une seule ligne à la fois.
    type('marquer lu au défilement');
    press('Enter');
    expect(pointed().map((r) => r.textContent)).toEqual([expect.stringContaining('Marquer lu au défilement')]);
    act(() => { vi.advanceTimersByTime(4000); });
    expect(pointed()).toEqual([]);
  });

  it('un réglage de la section déjà ouverte y va aussi, au clic', () => {
    render(<Preferences />);
    type('ordre des articles');
    fireEvent.click(options()[0]);
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Récents d’abord' }));
  });

  it('une sous-partie mène à son titre, une section au sien', () => {
    render(<Preferences />);
    type('instapaper');
    fireEvent.click(options().find((o) => o.textContent === 'InstapaperCompte')!);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Instapaper' }));
    type('étiquettes');
    fireEvent.click(options().find((o) => o.textContent === 'Étiquettes')!);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Étiquettes' }));
    expect(pointed()).toEqual([]);
  });

  // Le titre porte le nom du fournisseur : cherché sans lui, il restait introuvable.
  it.each([['Authentik', 'Authentik'], ['', 'SSO']])('« sso » mène à « Connexion par … » (nom du bouton : « %s »)', async (buttonLabel, shown) => {
    vi.mocked(getOidcConfig).mockResolvedValue({ enabled: true, buttonLabel } as never);
    render(<Preferences />);
    type('sso');
    await waitFor(() => expect(options().some((o) => o.textContent?.startsWith(`Connexion par ${shown}`))).toBe(true));
    fireEvent.click(options().find((o) => o.textContent?.startsWith(`Connexion par ${shown}`))!);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: `Connexion par ${shown}` })));
    vi.mocked(getOidcConfig).mockResolvedValue({ enabled: false } as never);
  });

  // Le bouton est DANS le bandeau, qui colle en haut et se déplace : sa place du
  // moment envoyait en bas de la sous-partie, sous le bandeau suivant.
  it('un bouton posé dans un bandeau mène au bandeau, à sa place dans la page', () => {
    const scrollTo = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const band = this.closest<HTMLElement>('.prefs-h3-row');
      const top = band ? (band.style.position === 'static' ? 300 : 900) : 0;
      return { top, bottom: top + 40, height: 40, left: 0, right: 100, width: 100, x: 0, y: top } as DOMRect;
    });
    const had = HTMLElement.prototype.scrollTo;
    HTMLElement.prototype.scrollTo = scrollTo as never;
    try {
      render(<Preferences />);
      type('réinitialiser les raccourcis');
      press('Enter');
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Réinitialiser les raccourcis' }));
      expect(scrollTo.mock.calls.at(-1)![0].top).toBe(300);
    } finally {
      HTMLElement.prototype.scrollTo = had;
      vi.restoreAllMocks();
    }
  });

  it('Échap efface d’abord, puis ferme le panneau', () => {
    render(<Preferences />);
    type('sombre');
    press('Escape');
    expect(field().value).toBe('');
    expect(useThemeStore.getState().preferencesOpen).toBe(true);
    press('Escape');
    expect(useThemeStore.getState().preferencesOpen).toBe(false);
  });

  describe('retour d’Android', () => {
    beforeEach(() => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 17; Pixel) AppleWebKit/537.36 Chrome/145.0 Mobile Safari/537.36');
      vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
      vi.spyOn(window.history, 'go').mockImplementation(() => {});
      resetBackLayers();
      bp.value = 'mobile';
    });
    afterEach(() => { cleanup(); resetBackLayers(); vi.restoreAllMocks(); });
    const settle = () => act(async () => { await Promise.resolve(); });
    const back = () => act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })); });

    it('efface la recherche, comme Échap, sans fermer le panneau', async () => {
      render(<Preferences />);
      type('sombre');
      await settle();
      expect(window.history.pushState).toHaveBeenCalledTimes(1);
      type('sombr');
      await settle();
      expect(window.history.pushState).toHaveBeenCalledTimes(1);
      back();
      expect(field().value).toBe('');
      expect(useThemeStore.getState().preferencesOpen).toBe(true);
      expect(sectionButton().closest('ul')!.hidden).toBe(false);
    });

    it('un réglage choisi rend sa place : le retour suivant n’est plus celui de la recherche', async () => {
      render(<Preferences />);
      type('mot de passe actuel');
      await settle();
      press('Enter');
      await settle();
      expect(window.history.go).toHaveBeenCalledWith(-1);
    });
  });

  it('Entrée et Échap laissent finir une saisie chinoise', () => {
    render(<Preferences />);
    type('sombre');
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true });
    expect(field().value).toBe('sombre');
  });

  it('Entrée tenue enfoncée : elle ouvre le réglage, puis ne le change plus jusqu’à être relâchée', () => {
    render(<Preferences />);
    type('replier les autres');
    press('Enter');
    const knob = screen.getByRole('switch', { name: 'Replier les autres sections' });
    expect(document.activeElement).toBe(knob);
    const heard = vi.fn();
    knob.addEventListener('keydown', heard);
    // `false` : la touche est annulée, le navigateur n'en fait pas un clic.
    for (const key of ['Enter', 'Enter', ' ']) expect(fireEvent.keyDown(knob, { key, repeat: true })).toBe(false);
    expect(heard).not.toHaveBeenCalled();
    fireEvent.keyUp(knob, { key: 'Enter' });
    for (const [key, repeat] of [['Enter', false], ['Enter', true], [' ', false]] as const) expect(fireEvent.keyDown(knob, { key, repeat })).toBe(true);
  });

  it('un relâchement perdu (fenêtre quittée) ne bloque pas la frappe suivante', () => {
    render(<Preferences />);
    type('replier les autres');
    press('Enter');
    const knob = screen.getByRole('switch', { name: 'Replier les autres sections' });
    expect(fireEvent.keyDown(knob, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(knob, { key: 'Enter', repeat: true })).toBe(true);
  });

  it('« Effacer la recherche » rend le focus au champ', () => {
    render(<Preferences />);
    type('sombre');
    fireEvent.click(screen.getByRole('button', { name: 'Effacer la recherche' }));
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
  });

  it('ce que le compte ne voit pas n’est pas proposé', () => {
    render(<Preferences />);
    for (const word of ['inscriptions', 'fournisseurs', 'sauvegarde de l', 'connexion par']) {
      type(word);
      expect(options().filter((o) => /Administration|^IA|› IA|Connexion par/.test(o.textContent ?? '')), word).toEqual([]);
    }
  });

  it('téléphone : la page s’ouvre au réglage, « Retour » retrouve la liste ; pas de clavier ouvert d’office', () => {
    bp.value = 'mobile';
    render(<Preferences />);
    type('mot de passe actuel');
    press('Enter');
    expect(document.querySelector<HTMLElement>('.prefs-nav')!.hidden).toBe(true);
    expect(pointed()).toHaveLength(1);
    expect(document.activeElement).toBe(pointed()[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Retour' }));
    expect(document.querySelector<HTMLElement>('.prefs-nav')!.hidden).toBe(false);
    expect(document.querySelector('[data-section="account"]')!.getAttribute('aria-expanded')).toBe('true');
    expect(pointed()).toEqual([]);
  });

  describe('une page qui attend le serveur', () => {
    const open = async () => {
      useAuthStore.setState({ backendUser: { id: 1, username: 'root', role: 'admin', auth_provider: 'local' } as never });
      render(<Preferences />);
      type('inscriptions');
      press('Enter');
      await waitFor(() => expect(admin.answer).toBeTruthy());
    };
    const answer = async () => {
      await act(async () => { admin.answer!({ registrationEnabled: true }); });
      // La page se complète, puis la recherche y revient à l'image suivante.
      await screen.findByRole('heading', { name: 'Inscriptions' });
      await act(async () => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); });
    };

    it('y mène une fois remplie', async () => {
      await open();
      await answer();
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Inscriptions' }));
    });

    it('même si Entrée est restée enfoncée', async () => {
      await open();
      fireEvent.keyDown(document.activeElement!, { key: 'Enter', repeat: true });
      await answer();
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Inscriptions' }));
    });

    it('sauf si on a fait autre chose entre-temps', async () => {
      await open();
      const elsewhere = sectionButton();
      fireEvent.pointerDown(elsewhere);
      elsewhere.focus();
      await answer();
      expect(document.activeElement).toBe(elsewhere);
    });
  });
});

describe('Ce qui est replié s’ouvre pour qui vient le chercher', () => {
  const server = { id: 1, name: 'Maison', url: 'https://rss.frirss.test', freshrss_user: 'alice', is_default: 1, has_refresh_token: false };
  const token = () => screen.getByLabelText('Jeton d’identification maître');
  beforeEach(() => { useAuthStore.setState({ servers: [server] as never, activeServerId: 1 as never }); });

  it('une couleur cherchée : les couleurs s’ouvrent, et sa ligne est teintée', () => {
    render(<Preferences />);
    type('accent');
    fireEvent.click(options().find((o) => o.textContent!.includes('Couleurs'))!);
    const fold = screen.getByRole('button', { name: /Personnaliser les couleurs/ });
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(pointed()).toHaveLength(1);
    expect(pointed()[0].closest('[hidden]')).toBeNull();
  });

  it('le bandeau « activer la relève » mène au champ du jeton, ouvert', async () => {
    useThemeStore.getState().openPreferences('feeds', 'refreshToken');
    render(<Preferences />);
    await act(async () => {});
    expect(token().closest('[hidden]')).toBeNull();
    expect(document.activeElement).toBe(token());
    expect(useThemeStore.getState().preferencesIntent).toBeNull();
  });

  it('« Gérer les serveurs » mène à leur titre, le jeton replié', async () => {
    useThemeStore.getState().openPreferences('feeds', 'servers');
    render(<Preferences />);
    await act(async () => {});
    expect(document.activeElement?.textContent).toContain('Serveurs');
    expect(token().closest('[hidden]')).toBeTruthy();
  });

  it('une autre section déjà ouverte : elle change, et le champ s’ouvre', async () => {
    useThemeStore.getState().openPreferences('reading');
    render(<Preferences />);
    await act(async () => { useThemeStore.getState().openPreferences('feeds', 'refreshToken'); });
    expect(document.activeElement).toBe(token());
  });

  // Une fois ouvert, un nouveau rendu de la page ne le rouvre pas de force.
  it('refermé à la main, il le reste', async () => {
    useThemeStore.getState().openPreferences('feeds', 'refreshToken');
    render(<Preferences />);
    await act(async () => {});
    const fold = screen.getByRole('button', { name: /Jeton maître/ });
    fireEvent.pointerDown(fold);
    fireEvent.click(fold);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
  });
});
