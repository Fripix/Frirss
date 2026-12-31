// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import MobileDrawer from './MobileDrawer';

afterEach(cleanup);

// Fermé, le tiroir n'est que poussé hors de l'écran : la tabulation entrait
// dedans et posait le focus sur des boutons invisibles, qu'un lecteur d'écran
// annonçait comme s'ils étaient là.
describe('MobileDrawer', () => {
  it('fermé, il sort de la tabulation et de l’arbre d’accessibilité', () => {
    render(<MobileDrawer open={false} onClose={() => {}}><button>Flux</button></MobileDrawer>);
    const drawer = screen.getByText('Flux').parentElement as HTMLElement;
    expect(drawer.hasAttribute('inert')).toBe(true);
  });

  it('ouvert, il est atteignable', () => {
    render(<MobileDrawer open onClose={() => {}}><button>Flux</button></MobileDrawer>);
    const drawer = screen.getByText('Flux').parentElement as HTMLElement;
    expect(drawer.hasAttribute('inert')).toBe(false);
  });
});

describe('MobileDrawer — Échap et balayage interrompu', () => {
  // Les Préférences s'ouvrent depuis le tiroir sans le fermer : une seule
  // pression d'Échap fermait les deux.
  it('ignore un Échap déjà traité par une surface au-dessus', () => {
    const onClose = vi.fn();
    render(<MobileDrawer open onClose={onClose}><button>Flux</button></MobileDrawer>);
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    ev.preventDefault();
    document.dispatchEvent(ev);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignore Échap tant qu’une boîte modale est ouverte au-dessus', () => {
    const onClose = vi.fn();
    render(<><MobileDrawer open onClose={onClose}><button>Flux</button></MobileDrawer><div role="dialog" aria-modal="true" /></>);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  // DOMPurify garde `role` et `aria-*` : un article qui embarque sa boîte de
  // newsletter (`aria-modal`) rendait le tiroir sourd à Échap.
  it('ne compte pas une « boîte » venue du corps d’un article', () => {
    const onClose = vi.fn();
    render(<><MobileDrawer open onClose={onClose}><button>Flux</button></MobileDrawer><div className="article-content"><div role="dialog" aria-modal="true" /></div></>);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // iOS reprend le contact (`touchcancel`) : le tiroir restait à moitié tiré,
  // et la tape suivante dedans le refermait.
  it('revient en place après un balayage interrompu, sans se fermer à la tape suivante', () => {
    const onClose = vi.fn();
    render(<MobileDrawer open onClose={onClose}><button>Flux</button></MobileDrawer>);
    const drawer = screen.getByText('Flux').parentElement as HTMLElement;
    const at = (x: number) => ({ touches: [{ clientX: x, clientY: 100 }] });
    fireEvent.touchStart(drawer, at(250));
    for (let i = 1; i <= 10; i++) fireEvent.touchMove(drawer, at(250 - 20 * i));
    fireEvent.touchCancel(drawer, { touches: [] });
    expect(drawer.style.transform).toBe('translateX(0px)');
    fireEvent.touchStart(drawer, at(100));
    fireEvent.touchEnd(drawer, { touches: [] });
    expect(onClose).not.toHaveBeenCalled();
  });
});


/*
 * Le tiroir ne se fermait qu'une fois tiré de 35 % de sa largeur : un coup de
 * doigt vif vers la gauche — le geste naturel — ne faisait rien. Et il sautait
 * de quelques pixels au moment où le sens du geste était décidé.
 */
describe('MobileDrawer — fermer d’un coup de doigt', () => {
  let now = 0;
  const at = (x: number) => ({ touches: [{ clientX: x, clientY: 100 }] });
  function setup() {
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const onClose = vi.fn();
    render(<MobileDrawer open onClose={onClose}><button>Flux</button></MobileDrawer>);
    const drawer = screen.getByText('Flux').parentElement as HTMLElement;
    const drag = (points: Array<[number, number]>) => {
      const [[x0, t0], ...rest] = points;
      now = t0; fireEvent.touchStart(drawer, at(x0));
      for (const [x, t] of rest) { now = t; fireEvent.touchMove(drawer, at(x)); }
    };
    const lift = (t: number) => { now = t; fireEvent.touchEnd(drawer, { touches: [] }); };
    return { onClose, drawer, drag, lift };
  }
  afterEach(() => vi.restoreAllMocks());

  it('un coup vif et court le ferme', () => {
    const { onClose, drag, lift } = setup();
    drag([[250, 0], [240, 10], [215, 30], [195, 50]]);   // 55 px sur 280, en 50 ms
    lift(55);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('le même trajet fait lentement le laisse ouvert', () => {
    const { onClose, drag, lift } = setup();
    drag([[250, 0], [240, 300], [215, 700], [195, 1100]]);
    lift(1150);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('tiré de plus d’un tiers, il se ferme, comme avant', () => {
    const { onClose, drag, lift } = setup();
    drag([[250, 0], [240, 400], [180, 900], [130, 1500]]);
    lift(1600);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('part de sa place : pas de saut quand le sens du geste est décidé', () => {
    const { drawer, drag } = setup();
    drag([[250, 0], [240, 20], [230, 40]]);
    expect(drawer.style.transform).toBe('translateX(-10px)');
  });

  it('se relâche en 280 ms, sur la courbe commune des panneaux', () => {
    const { drawer } = setup();
    expect(drawer.style.transition).toContain('transform 0.28s var(--ease-drawer)');
  });
});

/*
 * Fermé, le tiroir est poussé contre le bord gauche de l'écran : son ombre,
 * elle, débordait sur la liste, une bande grise d'une cinquantaine de pixels.
 */
describe('MobileDrawer — ombre', () => {
  const drawerOf = () => screen.getByText('Flux').parentElement as HTMLElement;
  const hasShadow = () => drawerOf().classList.contains('shadow-2xl');
  const ui = (open: boolean, width?: number) => <MobileDrawer open={open} onClose={() => {}} width={width}><button>Flux</button></MobileDrawer>;
  /** Le délai après lequel l'ombre suit son nouvel état. */
  const shadowDelay = () => /box-shadow 0s linear ([\d.]+)s/.exec(drawerOf().style.transition)?.[1];
  afterEach(() => vi.restoreAllMocks());

  it('fermé, il n’en a pas', () => {
    render(ui(false));
    expect(hasShadow()).toBe(false);
  });

  it('ouvert, il l’a tout de suite, sur téléphone comme sur tablette', () => {
    const { rerender } = render(ui(true));
    expect(hasShadow()).toBe(true);
    expect(shadowDelay()).toBe('0');
    rerender(ui(true, 300));
    expect(hasShadow()).toBe(true);
  });

  it('en se fermant, il la garde le temps de glisser hors de l’écran', () => {
    const { rerender } = render(ui(true));
    rerender(ui(false));
    expect(shadowDelay()).toBe('0.28');
    expect(drawerOf().style.transition).toContain('transform 0.28s');
  });

  it('rouvert pendant qu’il se ferme : l’ombre reste, sans attendre', () => {
    const { rerender } = render(ui(true));
    rerender(ui(false));
    rerender(ui(true));
    expect(hasShadow()).toBe(true);
    expect(shadowDelay()).toBe('0');
  });

  it('tiré au doigt, il la garde', () => {
    render(ui(true));
    const at = (x: number) => ({ touches: [{ clientX: x, clientY: 100 }] });
    fireEvent.touchStart(drawerOf(), at(250));
    for (const x of [240, 220, 200]) fireEvent.touchMove(drawerOf(), at(x));
    expect(drawerOf().style.transform).toBe('translateX(-40px)');
    expect(hasShadow()).toBe(true);
  });

  it('mouvement réduit : pas d’animation, donc pas d’ombre qui traîne', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      const { rerender } = render(ui(true));
      rerender(ui(false));
      expect(hasShadow()).toBe(false);
      expect(drawerOf().style.transition).toBe('none');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/*
 * Safari sur iPhone teinte la bande de l'heure et sa barre d'après ce qui
 * touche le bord de l'écran. Un voile et un tiroir seulement transparents ou
 * poussés dehors comptaient encore : après un changement de thème, la bande
 * gardait l'ancienne couleur jusqu'au rechargement.
 */
describe('MobileDrawer — fermé, rien ne reste au bord de l’écran', () => {
  const drawerOf = () => screen.getByText('Flux').parentElement as HTMLElement;
  const veilOf = () => drawerOf().previousElementSibling as HTMLElement;
  const ui = (open: boolean) => <MobileDrawer open={open} onClose={() => {}}><button>Flux</button></MobileDrawer>;
  // Un délai nul n'est pas réécrit par jsdom : « visibility linear ».
  const delay = (el: HTMLElement) => {
    const m = /visibility (?:0s )?linear(?: ([\d.]+)s)?/.exec(el.style.transition);
    return m && (m[1] ?? '0');
  };

  it('fermé, le voile et le tiroir sont masqués', () => {
    render(ui(false));
    for (const el of [veilOf(), drawerOf()]) expect(el.style.visibility).toBe('hidden');
  });

  it('ouvert, ils se montrent tout de suite', () => {
    const { rerender } = render(ui(false));
    rerender(ui(true));
    for (const el of [veilOf(), drawerOf()]) {
      expect(el.style.visibility).toBe('visible');
      expect(delay(el)).toBe('0');
    }
  });

  it('en se fermant, ils restent visibles le temps de sortir', () => {
    const { rerender } = render(ui(true));
    rerender(ui(false));
    for (const el of [veilOf(), drawerOf()]) expect(delay(el)).toBe('0.28');
  });

  it('un contenu du tiroir ne force pas sa propre visibilité', () => {
    render(ui(false));
    expect(getComputedStyle(screen.getByText('Flux')).visibility).toBe('hidden');
  });
});

// La page derrière devient `inert` : le bouton qui a ouvert le tiroir perd le
// focus, et la fermeture le laissait sur <body>.
describe('MobileDrawer — le focus', () => {
  it('revient au bouton qui l’a ouvert, que la page retire tant qu’il est ouvert', () => {
    const page = (open: boolean) => (
      <><div inert={open}>{!open && <button aria-label="Menu">≡</button>}<button>Autre</button></div><MobileDrawer open={open} onClose={() => {}}><button>Flux</button></MobileDrawer></>
    );
    const { rerender } = render(page(false));
    screen.getByLabelText('Menu').focus();
    rerender(page(true));
    rerender(page(false));
    expect(document.activeElement).toBe(screen.getByLabelText('Menu'));
  });

  it('ne reprend pas un focus posé ailleurs', () => {
    const page = (open: boolean) => (
      <><button>Menu</button><button>Autre</button><MobileDrawer open={open} onClose={() => {}}><button>Flux</button></MobileDrawer></>
    );
    const { rerender } = render(page(false));
    screen.getByText('Menu').focus();
    rerender(page(true));
    screen.getByText('Autre').focus();
    rerender(page(false));
    expect(document.activeElement).toBe(screen.getByText('Autre'));
  });
});
