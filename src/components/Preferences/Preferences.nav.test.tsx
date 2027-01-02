// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import type { ReactElement } from 'react';
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react';

const bp = vi.hoisted(() => {
  if (typeof window !== 'undefined' && !window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (q: string) => ({
        matches: false, media: q, onchange: null,
        addListener: () => {}, removeListener: () => {},
        addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
      }),
    });
  }
  return { value: 'desktop' as 'mobile' | 'desktop' };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'fr', changeLanguage: () => {} } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => bp.value }));
// Deux sections factices, chacune avec ses sous-parties : c'est la navigation
// qui est sous test, pas leur contenu.
vi.mock('./ReadingTab', async () => {
  const { PrefHeading } = await import('./prefsUi');
  return { default: () => <><PrefHeading>Liste</PrefHeading><PrefHeading>Aléatoire</PrefHeading></> };
});
vi.mock('./LayoutTab', async () => {
  const { PrefHeading } = await import('./prefsUi');
  return { default: () => <><PrefHeading tag="Sur ordinateur">Barre de la liste</PrefHeading><PrefHeading navLabel="Colonne">Colonne de lecture limitée</PrefHeading></> };
});
vi.mock('./FeedsTab', () => ({ default: () => null }));
vi.mock('./AdminTab', () => ({ default: () => null }));
vi.mock('./OfflineTab', () => ({ default: () => null }));
vi.mock('./LabelsTab', () => ({ default: () => <p>Contenu des étiquettes</p> }));
vi.mock('./AppearanceTab', () => ({ default: () => null }));
vi.mock('./KeyboardTab', () => ({ default: () => null }));
vi.mock('./AccountTab', () => ({ default: () => null }));
vi.mock('./AiTab', () => ({ default: () => null }));

import Preferences from './Preferences';
import { useThemeStore } from '../../stores/themeStore';
import { useUiStore } from '../../stores/uiStore';

const section = (id: string) => screen.getByRole('button', { name: `preferences.sections.${id}` });
const expanded = (id: string) => section(id).getAttribute('aria-expanded');

beforeEach(() => {
  bp.value = 'desktop';
  localStorage.clear();
  useThemeStore.setState({ preferencesTab: null });
});
afterEach(cleanup);

describe('Préférences — navigation dépliable', () => {
  it('liste les sous-titres de la section ouverte, sans l’étiquette accolée au titre', () => {
    render(<Preferences />);
    expect(expanded('reading')).toBe('true');
    fireEvent.click(section('layout'));
    expect(screen.getByRole('button', { name: 'Barre de la liste' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Sur ordinateur/ })).toBeNull();
  });

  it('montre le libellé court d’un sous-titre dans la navigation, le titre entier dans la page', () => {
    render(<Preferences />);
    fireEvent.click(section('layout'));
    expect(screen.getByRole('button', { name: 'Colonne' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Colonne de lecture limitée' })).toBeTruthy();
  });

  it('par défaut, ouvrir une autre section laisse la précédente dépliée', () => {
    useUiStore.setState({ prefsNavAutoCollapse: false });
    render(<Preferences />);
    fireEvent.click(section('layout'));
    expect(expanded('reading')).toBe('true');
    expect(expanded('layout')).toBe('true');
  });

  it('avec « Replier les autres sections », ouvrir une section replie les autres', () => {
    useUiStore.setState({ prefsNavAutoCollapse: true });
    render(<Preferences />);
    fireEvent.click(section('layout'));
    expect(expanded('reading')).toBe('false');
    expect(expanded('layout')).toBe('true');
  });

  it('un clic sur la section ouverte la replie, un second la redéplie', () => {
    render(<Preferences />);
    fireEvent.click(section('reading'));
    expect(expanded('reading')).toBe('false');
    fireEvent.click(section('reading'));
    expect(expanded('reading')).toBe('true');
  });

  it('teinte la sous-partie choisie, et seulement elle, jusqu’au changement de section', () => {
    render(<Preferences />);
    fireEvent.click(screen.getByRole('button', { name: 'Aléatoire' }));
    const marked = document.querySelectorAll('[data-pref-marked]');
    expect(marked).toHaveLength(1);
    expect(marked[0].textContent).toBe('Aléatoire');
    expect(document.querySelector('.prefs-submark')).not.toBeNull();
    fireEvent.click(section('layout'));
    expect(document.querySelector('[data-pref-marked]')).toBeNull();
    expect(document.querySelector('.prefs-submark')).toBeNull();
  });

  describe('le repère suit le défilement de l’utilisateur (M6)', () => {
    // Après un clic dans la navigation, le défilement programmé est ignoré par
    // l'espion. Une molette dans la foulée prolongeait cette pause : le repère
    // restait sur la sous-partie cliquée. Le geste de l'utilisateur y met fin.
    const sub = (name: string) => screen.getByRole('button', { name });
    const place = (tops: Record<string, number>) => {
      for (const h of document.querySelectorAll<HTMLElement>('[data-pane="reading"] h3[data-pref-sub]')) {
        const top = tops[h.textContent ?? ''] ?? 0;
        h.getBoundingClientRect = () => ({ top, bottom: top + 40, left: 0, right: 0, width: 0, height: 40, x: 0, y: top, toJSON: () => ({}) });
      }
    };
    const scroll = async (sc: HTMLElement, gesture?: string) => {
      await act(async () => {
        if (gesture) fireEvent(sc, new Event(gesture, { bubbles: true }));
        fireEvent.scroll(sc);
        await new Promise((r) => setTimeout(r, 40));
      });
    };

    it('une molette juste après le clic remet le repère sur la sous-partie à l’écran', async () => {
      render(<Preferences />);
      fireEvent.click(section('reading'));
      const sc = document.querySelector('.prefs-content') as HTMLElement;
      fireEvent.click(sub('Aléatoire'));
      expect(sub('Aléatoire').getAttribute('aria-current')).toBe('location');
      place({ Liste: 0, 'Aléatoire': 600 });
      await scroll(sc, 'wheel');
      expect(sub('Liste').getAttribute('aria-current')).toBe('location');
    });

    it('le défilement programmé seul ne déplace pas le repère', async () => {
      render(<Preferences />);
      fireEvent.click(section('reading'));
      const sc = document.querySelector('.prefs-content') as HTMLElement;
      fireEvent.click(sub('Aléatoire'));
      place({ Liste: 0, 'Aléatoire': 600 });
      await scroll(sc);
      expect(sub('Aléatoire').getAttribute('aria-current')).toBe('location');
    });

    it('une touche qui ne fait pas défiler (Tab) laisse le repère en place', async () => {
      render(<Preferences />);
      fireEvent.click(section('reading'));
      const sc = document.querySelector('.prefs-content') as HTMLElement;
      fireEvent.click(sub('Aléatoire'));
      place({ Liste: 0, 'Aléatoire': 600 });
      fireEvent.keyDown(sc, { key: 'Tab' });
      await scroll(sc);
      expect(sub('Aléatoire').getAttribute('aria-current')).toBe('location');
    });

    it('PageUp au clavier rend la main à l’espion', async () => {
      render(<Preferences />);
      fireEvent.click(section('reading'));
      const sc = document.querySelector('.prefs-content') as HTMLElement;
      fireEvent.click(sub('Aléatoire'));
      place({ Liste: 0, 'Aléatoire': 600 });
      fireEvent.keyDown(sc, { key: 'PageUp' });
      await scroll(sc);
      expect(sub('Liste').getAttribute('aria-current')).toBe('location');
    });
  });

  it('un sous-titre d’une autre section dépliée ouvre cette section', () => {
    useUiStore.setState({ prefsNavAutoCollapse: false });
    render(<Preferences />);
    fireEvent.click(section('layout'));
    fireEvent.click(screen.getByRole('button', { name: 'Aléatoire' }));
    expect(section('reading').getAttribute('aria-current')).toBe('page');
  });
});

describe('Préférences — navigation sur téléphone', () => {
  const nav = () => document.querySelector('nav') as HTMLElement;
  const content = () => document.querySelector('.prefs-content') as HTMLElement;

  it('toucher une section déplie ses sous-titres sans quitter la liste', () => {
    bp.value = 'mobile';
    render(<Preferences />);
    fireEvent.click(section('layout'));
    expect(nav().hidden).toBe(false);
    expect(content().hidden).toBe(true);
    expect(screen.getByRole('button', { name: 'Barre de la liste' })).toBeTruthy();
  });

  it('toucher un sous-titre ouvre la page de la section, avec « Retour » dans une barre', () => {
    bp.value = 'mobile';
    render(<Preferences />);
    fireEvent.click(section('layout'));
    fireEvent.click(screen.getByRole('button', { name: 'Colonne' }));
    expect(nav().hidden).toBe(true);
    expect(content().hidden).toBe(false);
    const bar = document.querySelector('.prefs-mobile-bar') as HTMLElement;
    expect(bar.textContent).toContain('preferences.sections.layout');
    fireEvent.click(screen.getByRole('button', { name: 'preferences.nav.back' }));
    expect(nav().hidden).toBe(false);
    // La liste garde la sous-partie où l'on était, pas la première de la section.
    expect(screen.getByRole('button', { name: 'Colonne' }).getAttribute('aria-current')).toBe('location');
  });

  it('une page sans aucun sous-titre s’ouvre au premier toucher', () => {
    bp.value = 'mobile';
    render(<Preferences />);
    fireEvent.click(section('feeds'));
    expect(nav().hidden).toBe(true);
  });

  it('au retour, la liste ramène à l’écran la sous-partie quittée', () => {
    bp.value = 'mobile';
    // jsdom n'a pas `scrollIntoView` : on le pose le temps du test.
    const seen: string[] = [];
    const proto = Element.prototype as unknown as { scrollIntoView?: () => void };
    proto.scrollIntoView = function (this: Element) { seen.push(this.textContent ?? ''); };
    try {
      render(<Preferences />);
      fireEvent.click(section('layout'));
      fireEvent.click(screen.getByRole('button', { name: 'Colonne' }));
      fireEvent.click(screen.getByRole('button', { name: 'preferences.nav.back' }));
      expect(seen).toContain('Colonne');
    } finally {
      delete proto.scrollIntoView;
    }
  });

  it('« Retour » rend le focus à la sous-partie quittée, pas à la page entière (M7)', () => {
    bp.value = 'mobile';
    render(<Preferences />);
    fireEvent.click(section('layout'));
    fireEvent.click(screen.getByRole('button', { name: 'Colonne' }));
    fireEvent.click(screen.getByRole('button', { name: 'preferences.nav.back' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Colonne' }));
  });

  it('ouvrir les Préférences sur téléphone ne vole pas le focus pour la liste', () => {
    bp.value = 'mobile';
    render(<Preferences />);
    expect(document.activeElement?.closest('nav')).toBeNull();
  });

  it('le premier bandeau d’une page est marqué (sa marge saute sur téléphone)', () => {
    bp.value = 'mobile';
    render(<Preferences />);
    fireEvent.click(section('layout'));
    const heads = document.querySelectorAll('[data-pane="layout"] h3[data-pref-sub]');
    expect(heads[0].hasAttribute('data-pref-lead')).toBe(true);
    expect(heads[1].hasAttribute('data-pref-lead')).toBe(false);
  });

  it('une section sans sous-titre s’ouvre tout de suite', () => {
    bp.value = 'mobile';
    render(<Preferences />);
    fireEvent.click(section('labels'));
    expect(nav().hidden).toBe(true);
    expect(screen.getByText('Contenu des étiquettes')).toBeTruthy();
  });

  // Tourner le téléphone change la disposition, pas ce qu'on lit : la page
  // revenait en haut, loin du réglage qu'on avait sous les yeux.
  describe('téléphone tourné', () => {
    const turn = (view: { rerender: (ui: ReactElement) => void }, to: 'mobile' | 'desktop') => {
      bp.value = to;
      view.rerender(<Preferences />);
    };

    it('la page ouverte garde sa place et sa sous-partie, à l’aller comme au retour', () => {
      bp.value = 'mobile';
      const view = render(<Preferences />);
      fireEvent.click(section('layout'));
      fireEvent.click(screen.getByRole('button', { name: 'Colonne' }));
      content().scrollTop = 300;
      turn(view, 'desktop');
      expect(content().scrollTop).toBe(300);
      expect(document.querySelector('[data-pref-marked]')?.textContent).toBe('Colonne de lecture limitée');
      turn(view, 'mobile');
      expect(content().scrollTop).toBe(300);
    });

    it('changer de section après avoir tourné repart bien du haut', () => {
      bp.value = 'mobile';
      const view = render(<Preferences />);
      fireEvent.click(section('layout'));
      fireEvent.click(screen.getByRole('button', { name: 'Colonne' }));
      content().scrollTop = 300;
      turn(view, 'desktop');
      fireEvent.click(section('reading'));
      expect(content().scrollTop).toBe(0);
    });

    it('sur la liste des sections, le retour en portrait la ramène à la section ouverte', () => {
      bp.value = 'mobile';
      const view = render(<Preferences />);
      turn(view, 'desktop');
      const seen: string[] = [];
      const proto = Element.prototype as unknown as { scrollIntoView?: () => void };
      proto.scrollIntoView = function (this: Element) { seen.push(this.textContent ?? ''); };
      try {
        fireEvent.click(section('layout'));
        turn(view, 'mobile');
        expect(nav().hidden).toBe(false);
        expect(seen.join()).toContain('Barre de la liste');
      } finally {
        delete proto.scrollIntoView;
      }
    });
  });
});
