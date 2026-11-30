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
