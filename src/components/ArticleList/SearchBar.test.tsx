// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import { useState } from 'react';
import SearchBar from './SearchBar';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { scope?: string }) => (o?.scope ? `${k}:${o.scope}` : k) }),
}));

afterEach(cleanup);

function renderBar(over: Partial<Parameters<typeof SearchBar>[0]> = {}) {
  const props = {
    value: 'docker',
    scope: 'Non lus',
    mobile: false,
    onChange: vi.fn(),
    onSubmit: vi.fn(),
    onClose: vi.fn(),
    ...over,
  };
  return { props, ...render(<SearchBar {...props} />) };
}

describe('SearchBar', () => {
  /**
   * La loupe était un décor (`pointer-events: none`) et le formulaire n'avait
   * AUCUN bouton d'envoi : la recherche ne partait que par la soumission
   * implicite du navigateur, qui dépend d'un événement `keypress`. Un clavier
   * logiciel qui ne l'émet pas — c'est le cas du pilotage d'Oya, et le vieux
   * piège du « Go » d'iOS — laissait la recherche inatteignable.
   */
  it('soumet la recherche au clic sur la loupe', () => {
    const { props } = renderBar();
    fireEvent.click(screen.getByRole('button', { name: 'articleList.search' }));
    expect(props.onSubmit).toHaveBeenCalled();
  });

  it('expose la loupe comme bouton d’envoi du formulaire', () => {
    const { container } = renderBar();
    const submit = container.querySelector('button[type="submit"]');
    expect(submit).toBeTruthy();
    expect(submit!.getAttribute('aria-label')).toBe('articleList.search');
  });

  it('place l’envoi APRÈS le champ dans l’ordre de tabulation', () => {
    // Le bouton est posé à gauche DANS le champ : s'il le précédait dans le
    // DOM, la tabulation atteindrait l'envoi avant la saisie.
    const { container } = renderBar();
    const ordre = [...container.querySelectorAll('input, button')].map((el) =>
      el.tagName === 'INPUT' ? 'champ' : el.getAttribute('type'));
    expect(ordre).toEqual(['champ', 'submit', 'button']);
  });

  it('ferme au clic sur la croix', () => {
    const { props } = renderBar();
    fireEvent.click(screen.getByRole('button', { name: 'articleList.closeSearch' }));
    expect(props.onClose).toHaveBeenCalled();
  });

  it('ferme sur Échap', () => {
    const { props } = renderBar();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalled();
  });

  it('annonce le périmètre dans le champ', () => {
    renderBar({ scope: 'CERT-FR — Avis' });
    expect(screen.getByPlaceholderText('articleList.searchIn:CERT-FR — Avis')).toBeTruthy();
  });

  it('remonte la frappe', () => {
    const { props } = renderBar();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'kubernetes' } });
    expect(props.onChange).toHaveBeenCalledWith('kubernetes');
  });

  // iOS zoome dans tout champ dont la police descend sous 16 px.
  it('force 16 px sur mobile', () => {
    renderBar({ mobile: true });
    expect((screen.getByRole('textbox') as HTMLInputElement).style.fontSize).toBe('16px');
  });

  // Une recherche en persan ou en arabe s'écrivait de gauche à droite : le
  // champ suit la direction de ce qu'on y tape.
  it('prend la direction du texte saisi', () => {
    renderBar();
    expect(screen.getByRole('textbox').getAttribute('dir')).toBe('auto');
  });
});

// Échap n'était écouté que par le champ : après un envoi par la loupe (le
// focus y reste), Échap ne fermait plus la recherche. Et sa fermeture laissait
// le focus sur <body> au lieu du bouton « Rechercher » qui l'avait ouverte.
describe('SearchBar — Échap et focus', () => {
  it('Échap ferme aussi quand le focus est sur la loupe', () => {
    const onClose = vi.fn();
    render(<SearchBar value="x" scope="Tous" mobile={false} onChange={() => {}} onSubmit={() => {}} onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'articleList.search' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('rend le focus au bouton qui l’a ouverte, à sa fermeture', () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Ouvrir la recherche</button>
          {open && <SearchBar value="" scope="Tous" mobile={false} onChange={() => {}} onSubmit={() => {}} onClose={() => setOpen(false)} />}
        </>
      );
    }
    render(<Host />);
    const opener = screen.getByText('Ouvrir la recherche');
    opener.focus();
    fireEvent.click(opener);
    (document.querySelector('[data-search-input]') as HTMLInputElement).focus();
    fireEvent.click(screen.getByRole('button', { name: 'articleList.closeSearch' }));
    expect(document.activeElement).toBe(opener);
  });
});

// Sur téléphone : la touche Retour du clavier dit « Rechercher », et ce qu'on
// cherche n'est ni mis en majuscule ni « corrigé ».
describe('SearchBar — clavier du téléphone', () => {
  it('annonce une recherche au clavier et laisse le texte tel qu’il est tapé', () => {
    const { container } = renderBar();
    const input = container.querySelector('input[data-search-input]')!;
    expect(input.getAttribute('enterkeyhint')).toBe('search');
    expect(input.getAttribute('autocapitalize')).toBe('none');
    expect(input.getAttribute('autocorrect')).toBe('off');
  });
});

// Au doigt, le clavier restait ouvert après « Rechercher » et cachait la moitié
// des résultats. Sans clavier à l'écran, le champ garde le focus : on continue
// d'y taper, et aucune lettre ne devient un raccourci.
describe('SearchBar — après l’envoi', () => {
  /** La page fait 844 px ; `visible` : ce que le clavier en laisse. */
  function screenWith(visible: number | null, { page = 844, scale = 1, offsetTop = 0 } = {}) {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)' }));
    vi.stubGlobal('visualViewport', visible === null ? undefined : { height: visible, scale, offsetTop });
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(page);
  }
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  function submit(over: Parameters<typeof renderBar>[0] = {}) {
    const { props, container } = renderBar({ mobile: true, ...over });
    const input = container.querySelector<HTMLInputElement>('input[data-search-input]')!;
    input.focus();
    fireEvent.submit(container.querySelector('form')!);
    expect(props.onSubmit).toHaveBeenCalledTimes(1);
    return { props, input };
  }

  it('clavier à l’écran : le champ rend le focus, le clavier se range', () => {
    screenWith(508);
    const { props, input } = submit();
    expect(document.activeElement).not.toBe(input);
    // Échap ferme encore la recherche.
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('page remontée par iOS : le clavier se voit encore', () => {
    screenWith(508, { offsetTop: 300 });
    const { input } = submit();
    expect(document.activeElement).not.toBe(input);
  });

  it.each<[string, number | null, Parameters<typeof screenWith>[1]]>([
    ['clavier posé sur la tablette', 844, {}],
    ['clavier posé, avec la barre de raccourcis d’iPadOS', 775, {}],
    ['page raccourcie elle aussi par le clavier : rien ne le distingue', 508, { page: 508 }],
    ['page agrandie au pincement', 422, { scale: 2 }],
    ['navigateur sans cette mesure', null, {}],
  ])('%s : le champ garde le focus', (_, visible, more) => {
    screenWith(visible, more);
    const { input } = submit({ mobile: false });
    expect(document.activeElement).toBe(input);
  });

  it('un champ vide ne cherche rien : le clavier reste', () => {
    screenWith(508);
    const { input } = submit({ value: '  ' });
    expect(document.activeElement).toBe(input);
  });
});
