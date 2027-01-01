// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import BottomSheet from './BottomSheet';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

afterEach(cleanup);

beforeEach(() => {
  vi.useFakeTimers();
  // Le compteur de contacts actifs vit au niveau du module (un seul jeu
  // d'écouteurs pour toutes les feuilles) : le remettre à zéro entre les
  // tests pour qu'aucun ne dépende de l'ordre d'exécution des autres.
  document.dispatchEvent(touchEvent('touchcancel', []));
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * Sur iPhone, lever le doigt après l'appui long qui ouvre la feuille émet un
 * clic de compatibilité aux coordonnées du doigt — donc sur le fond de la
 * feuille qui vient de s'ouvrir sous lui. Sans fenêtre de grâce, ce clic la
 * refermait aussitôt : la feuille apparaissait puis disparaissait dès que le
 * doigt se levait.
 */
/**
 * Construit un évènement tactile minimal exploitable en jsdom : `TouchEvent`
 * n'y est pas toujours constructible, donc on part d'un `Event` générique et
 * on lui greffe la propriété `touches` lue par le module.
 */
function touchEvent(type: string, touches: unknown[]): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'touches', { value: touches, configurable: true });
  return event;
}

// Point 72 : VoiceOver ne sait ni tirer la poignée ni trouver le voile. La
// poignée est un bouton nommé, le premier de la feuille, comme sur iOS.
describe('BottomSheet — fermer sans geste', () => {
  it('la poignée est un bouton « Fermer », avant le titre, et ferme', () => {
    const onClose = vi.fn();
    const { getByRole } = render(
      <BottomSheet open onClose={onClose} title="Menu">
        <button type="button">Action</button>
      </BottomSheet>,
    );
    const grip = getByRole('button', { name: 'app.close' });
    expect(getByRole('dialog').firstElementChild).toBe(grip);
    fireEvent.click(grip);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('une feuille sans rien à toucher se ferme aussi au clavier', () => {
    const { getByRole } = render(<BottomSheet open onClose={() => {}} title="Menu"><p>Rien</p></BottomSheet>);
    fireEvent.keyDown(document.body, { key: 'Tab' });
    expect(document.activeElement).toBe(getByRole('button', { name: 'app.close' }));
  });
});

describe('BottomSheet — fenêtre de grâce du fond', () => {
  it('un clic sur le fond juste après l’ouverture ne ferme pas la feuille', () => {
    const onClose = vi.fn();
    render(
      <BottomSheet open onClose={onClose} title="Menu">
        <button type="button">Action</button>
      </BottomSheet>,
    );

    fireEvent.click(document.querySelector('.bottom-sheet__backdrop')!);

    expect(onClose).not.toHaveBeenCalled();
  });

  it('le même clic sur le fond, passé le délai de grâce, ferme la feuille', () => {
    const onClose = vi.fn();
    render(
      <BottomSheet open onClose={onClose} title="Menu">
        <button type="button">Action</button>
      </BottomSheet>,
    );

    vi.advanceTimersByTime(300);
    fireEvent.click(document.querySelector('.bottom-sheet__backdrop')!);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Échap ferme la feuille même pendant la fenêtre de grâce', () => {
    const onClose = vi.fn();
    render(
      <BottomSheet open onClose={onClose} title="Menu">
        <button type="button">Action</button>
      </BottomSheet>,
    );

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // Le navigateur donne alors le clic à l'ancêtre commun du champ et du voile.
  it('du texte sélectionné à la souris, relâchée au-dessus de la feuille, ne la ferme pas et garde la saisie', () => {
    const onClose = vi.fn();
    const around = vi.fn();
    render(<div onClick={around}><BottomSheet open onClose={onClose} title="Menu"><input defaultValue="Lecture" /></BottomSheet></div>);
    vi.advanceTimersByTime(300);
    fireEvent.click(document.querySelector('.bottom-sheet-root')!);
    expect(onClose).not.toHaveBeenCalled();
    expect(around).not.toHaveBeenCalled();
  });

  it('un clic sur le contenu de la feuille ne la ferme jamais, grâce ou pas', () => {
    const onClose = vi.fn();
    render(
      <BottomSheet open onClose={onClose} title="Menu">
        <button type="button">Action</button>
      </BottomSheet>,
    );

    vi.advanceTimersByTime(300);
    fireEvent.click(document.querySelector('.bottom-sheet')!);

    expect(onClose).not.toHaveBeenCalled();
  });
});

/**
 * Sur iPhone, le clic de compatibilité arrive au LEVER du doigt, pas à
 * l'ouverture de la feuille : si l'appui long dure une seconde de plus une
 * fois la feuille ouverte, compter la grâce depuis l'ouverture ne protège
 * plus rien. Quand un doigt est encore posé à l'ouverture, la feuille ne
 * doit s'armer qu'après le lever de CE doigt (`touchend`/`touchcancel`),
 * puis compter la grâce à partir de là.
 */
describe('BottomSheet — armement retardé au lever du doigt (appui long)', () => {
  it("un clic sur le fond juste après l'ouverture, doigt encore posé, ne ferme pas la feuille", () => {
    const onClose = vi.fn();
    document.dispatchEvent(touchEvent('touchstart', [{}]));

    render(
      <BottomSheet open onClose={onClose} title="Menu">
        <button type="button">Action</button>
      </BottomSheet>,
    );

    fireEvent.click(document.querySelector('.bottom-sheet__backdrop')!);

    expect(onClose).not.toHaveBeenCalled();
  });

  it('un clic sur le fond après le lever du doigt, dans la fenêtre de grâce, ne ferme toujours pas', () => {
    const onClose = vi.fn();
    document.dispatchEvent(touchEvent('touchstart', [{}]));

    render(
      <BottomSheet open onClose={onClose} title="Menu">
        <button type="button">Action</button>
      </BottomSheet>,
    );

    document.dispatchEvent(touchEvent('touchend', []));
    vi.advanceTimersByTime(299);
    fireEvent.click(document.querySelector('.bottom-sheet__backdrop')!);

    expect(onClose).not.toHaveBeenCalled();
  });

  it('un clic sur le fond après le lever du doigt et la fenêtre de grâce écoulée ferme la feuille', () => {
    const onClose = vi.fn();
    document.dispatchEvent(touchEvent('touchstart', [{}]));

    render(
      <BottomSheet open onClose={onClose} title="Menu">
        <button type="button">Action</button>
      </BottomSheet>,
    );

    document.dispatchEvent(touchEvent('touchend', []));
    vi.advanceTimersByTime(300);
    fireEvent.click(document.querySelector('.bottom-sheet__backdrop')!);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("cas réel : appui tenu deux secondes après l'ouverture, puis lever du doigt, puis clic d'écho immédiat — la feuille reste ouverte", () => {
    const onClose = vi.fn();
    document.dispatchEvent(touchEvent('touchstart', [{}]));

    render(
      <BottomSheet open onClose={onClose} title="Menu">
        <button type="button">Action</button>
      </BottomSheet>,
    );

    // Le doigt reste posé longtemps après que la feuille est apparue : le cas
    // qui met en défaut une grâce comptée depuis l'ouverture.
    vi.advanceTimersByTime(2000);
    document.dispatchEvent(touchEvent('touchend', []));
    // Clic de compatibilité émis par iOS au moment même du lever du doigt.
    fireEvent.click(document.querySelector('.bottom-sheet__backdrop')!);

    expect(onClose).not.toHaveBeenCalled();
  });

  it('ouverture sans contact actif (tape/clavier) : comportement inchangé, grâce comptée depuis l’ouverture', () => {
    const onClose = vi.fn();
    // Aucun touchstart : ni souris, ni clavier ne posent de doigt sur l'écran.
    render(
      <BottomSheet open onClose={onClose} title="Menu">
        <button type="button">Action</button>
      </BottomSheet>,
    );

    fireEvent.click(document.querySelector('.bottom-sheet__backdrop')!);
    expect(onClose).not.toHaveBeenCalled();

    vi.advanceTimersByTime(300);
    fireEvent.click(document.querySelector('.bottom-sheet__backdrop')!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

/*
 * La feuille arrivait en glissant et disparaissait d'un coup. Et sa poignée,
 * dessinée pour être tirée, ne se tirait pas.
 */
describe('BottomSheet — sortie et glisser pour fermer', () => {
  const root = () => document.querySelector<HTMLElement>('.bottom-sheet-root');
  const sheet = () => document.querySelector<HTMLElement>('.bottom-sheet-root:not([data-leaving]) .bottom-sheet')!;
  const ui = (open: boolean, onClose = () => {}, body: ReactNode = <button type="button">Action</button>) => (
    <BottomSheet open={open} onClose={onClose} title="Menu">{body}</BottomSheet>
  );
  let now = 0;
  beforeEach(() => { now = 0; vi.spyOn(performance, 'now').mockImplementation(() => now); });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  /** Un doigt posé sur la feuille en y, puis déplacé. */
  function drag(points: Array<[y: number, t: number]>) {
    Object.defineProperty(sheet(), 'offsetHeight', { configurable: true, value: 400 });
    const [[y0, t0], ...rest] = points;
    now = t0;
    sheet().dispatchEvent(touchEvent('touchstart', [{ clientX: 100, clientY: y0 }]));
    for (const [y, t] of rest) {
      now = t;
      act(() => { sheet().dispatchEvent(touchEvent('touchmove', [{ clientX: 100, clientY: y }])); });
    }
  }
  const lift = (t: number) => { now = t; act(() => { sheet().dispatchEvent(touchEvent('touchend', [])); }); };
  const offset = () => Number(sheet().style.transform.match(/translateY\((-?[\d.]+)px\)/)?.[1] ?? NaN);

  // jsdom n'a pas `Element.animate` : on le fournit, en gardant la main sur la
  // fin de l'animation.
  let finish: () => void = () => {};
  const frames: Array<{ transform?: string }[]> = [];
  function withAnimations() {
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value(keyframes: { transform?: string }[]) {
        frames.push(keyframes);
        return { finished: new Promise<void>((resolve) => { finish = resolve; }) };
      },
    });
  }
  afterEach(() => {
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
    frames.length = 0;
    document.querySelectorAll('[data-leaving]').forEach((n) => n.remove());
  });
  const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
  const ghost = () => document.querySelector<HTMLElement>('.bottom-sheet-root[data-leaving]');

  it('fermée, une copie finit de redescendre, puis s’en va', async () => {
    withAnimations();
    const view = render(ui(true));
    view.rerender(ui(false));
    await settle();
    expect(ghost()).not.toBeNull();
    expect(frames.some((k) => k[k.length - 1].transform === 'translateY(100%)')).toBe(true);
    finish();
    await settle();
    expect(ghost()).toBeNull();
  });

  // La plupart des appelants démontent la feuille en fermant.
  it('démontée par l’appelant, elle redescend de la même façon', async () => {
    withAnimations();
    const view = render(ui(true));
    view.unmount();
    await settle();
    expect(ghost()).not.toBeNull();
    expect(ghost()!.textContent).toContain('Action');
    finish();
    await settle();
    expect(ghost()).toBeNull();
  });

  it('pendant la sortie, ce n’est plus une boîte : ni rôle, ni clic, ni focus', async () => {
    withAnimations();
    const view = render(ui(true));
    view.rerender(ui(false));
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(ghost()?.hasAttribute('inert')).toBe(true);
    expect(ghost()?.getAttribute('aria-hidden')).toBe('true');
    finish();
    await settle();
  });

  it('mouvement réduit : elle disparaît tout de suite', async () => {
    withAnimations();
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: /reduced-motion/.test(q), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    const view = render(ui(true));
    view.rerender(ui(false));
    await settle();
    expect(root()).toBeNull();
  });

  it('sans animation possible, elle disparaît tout de suite', async () => {
    const view = render(ui(true));
    view.rerender(ui(false));
    await settle();
    expect(root()).toBeNull();
  });

  it('rouverte pendant sa sortie, la nouvelle feuille est bien une boîte', async () => {
    withAnimations();
    const view = render(ui(true));
    view.rerender(ui(false));
    await settle();
    view.rerender(ui(true));
    expect(view.queryByRole('dialog')).not.toBeNull();
    finish();
    await settle();
    expect(ghost()).toBeNull();
    expect(view.queryByRole('dialog')).not.toBeNull();
  });

  it('suit le doigt vers le bas', () => {
    render(ui(true));
    drag([[300, 0], [312, 20], [352, 60]]);
    expect(offset()).toBe(40);
  });

  it('tirée de plus d’un quart de sa hauteur, elle se ferme', () => {
    const onClose = vi.fn();
    render(ui(true, onClose));
    drag([[300, 0], [312, 300], [380, 900], [432, 1500]]);   // 120 px sur 400, lentement
    lift(1600);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('lancée d’un coup vif vers le bas, elle se ferme', () => {
    const onClose = vi.fn();
    render(ui(true, onClose));
    drag([[300, 0], [312, 10], [335, 30], [360, 50]]);       // 48 px en 40 ms
    lift(55);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('à peine tirée, lentement, elle revient à sa place', () => {
    const onClose = vi.fn();
    render(ui(true, onClose));
    drag([[300, 0], [312, 300], [335, 700], [360, 1100]]);
    lift(1200);
    expect(onClose).not.toHaveBeenCalled();
    expect(offset()).toBe(0);
  });

  it('vers le haut, elle résiste', () => {
    render(ui(true));
    drag([[300, 0], [288, 20], [188, 60]]);                  // 100 px de plus vers le haut
    expect(offset()).toBeLessThan(0);
    expect(offset()).toBeGreaterThan(-60);
  });

  // Une liste qui a défilé : le geste vers le bas la fait remonter, il ne
  // ferme pas la feuille.
  it('ne se tire pas quand son contenu a défilé', () => {
    render(ui(true));
    sheet().scrollTop = 30;
    drag([[300, 0], [312, 20], [352, 60]]);
    expect(sheet().style.transform).not.toMatch(/translateY\(40px\)/);
  });
  /*
   * Campagne 1.11.2, R1 : une liste qui déborde DANS la feuille (les 28
   * langues de « Traduire en… », `max-h-[40vh]`) ou la feuille elle-même en
   * paysage ne défilaient plus au doigt : seul le défilement de la feuille
   * était regardé, et tout geste vertical était annulé.
   */
  describe('une liste qui défile dans la feuille', () => {
    /** Un bloc qui déborde : `height` visibles sur `content`. */
    function scroller(el: HTMLElement, { height = 200, content = 600, top = 0 } = {}) {
      el.style.overflowY = 'auto';
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: height });
      Object.defineProperty(el, 'scrollHeight', { configurable: true, value: content });
      el.scrollTop = top;
      return el;
    }
    const list = (items = 28) => (
      <div data-testid="list">{Array.from({ length: items }, (_, i) => <button key={i} type="button">Langue {i}</button>)}</div>
    );
    /** Le doigt posé sur `target`, puis déplacé ; rend le dernier `touchmove`. */
    function dragOn(target: HTMLElement, points: Array<[y: number, t: number]>): Event {
      Object.defineProperty(sheet(), 'offsetHeight', { configurable: true, value: 400 });
      const [[y0, t0], ...rest] = points;
      now = t0;
      target.dispatchEvent(touchEvent('touchstart', [{ clientX: 100, clientY: y0 }]));
      let last!: Event;
      for (const [y, t] of rest) {
        now = t;
        last = touchEvent('touchmove', [{ clientX: 100, clientY: y }]);
        act(() => { target.dispatchEvent(last); });
      }
      return last;
    }
    const inner = () => document.querySelector<HTMLElement>('[data-testid="list"]')!;
    const firstItem = () => inner().querySelector('button')!;

    it('vers le haut sur la liste en tête : la liste défile, la feuille ne bouge pas', () => {
      render(ui(true, () => {}, list()));
      scroller(inner());
      const move = dragOn(firstItem(), [[300, 0], [288, 20], [188, 60]]);
      expect(move.defaultPrevented).toBe(false);
      expect(offset() || 0).toBe(0);
    });

    it('vers le bas sur la liste défilée : la liste remonte, la feuille reste', () => {
      const onClose = vi.fn();
      render(ui(true, onClose, list()));
      scroller(inner(), { top: 120 });
      const move = dragOn(firstItem(), [[300, 0], [312, 20], [352, 60]]);
      lift(70);
      expect(move.defaultPrevented).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
    });

    it('vers le bas sur la liste en tête : la feuille suit le doigt, comme avant', () => {
      render(ui(true, () => {}, list()));
      scroller(inner());
      dragOn(firstItem(), [[300, 0], [312, 20], [352, 60]]);
      expect(offset()).toBe(40);
    });

    // Comme une feuille d'iOS : la liste rebondit, la feuille ne bouge pas.
    it('vers le haut sur la liste arrivée en bas : le geste reste à la liste', () => {
      render(ui(true, () => {}, list()));
      scroller(inner(), { top: 400 });
      const move = dragOn(firstItem(), [[300, 0], [288, 20], [188, 60]]);
      expect(move.defaultPrevented).toBe(false);
      expect(offset() || 0).toBe(0);
    });

    it('la feuille elle-même déborde (paysage) : vers le haut, elle défile', () => {
      render(ui(true));
      scroller(sheet(), { height: 300, content: 500 });
      const move = dragOn(sheet().querySelector('button')!, [[300, 0], [288, 20], [188, 60]]);
      expect(move.defaultPrevented).toBe(false);
      expect(offset() || 0).toBe(0);
    });

    it('le doigt hors de la liste (sur le titre) : la feuille résiste vers le haut, comme avant', () => {
      render(ui(true, () => {}, list()));
      scroller(inner());
      const title = sheet().querySelector<HTMLElement>('h2, [id]') ?? sheet();
      dragOn(title === inner() ? sheet() : title, [[300, 0], [288, 20], [188, 60]]);
      expect(offset()).toBeLessThan(0);
    });

    it('une liste qui ne déborde pas : vers le haut, la feuille résiste', () => {
      render(ui(true, () => {}, list(3)));
      scroller(inner(), { height: 200, content: 200 });
      dragOn(firstItem(), [[300, 0], [288, 20], [188, 60]]);
      expect(offset()).toBeLessThan(0);
    });
  });
});
