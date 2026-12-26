/**
 * Les calculs que partagent les gestes de glissement (article suivant ou
 * précédent, tiroir, feuille du bas).
 *
 * Avant, chaque geste ne lisait que la distance : un coup de pouce vif mais
 * court ne passait pas, et le relâcher durait toujours autant. Ici : la vitesse
 * du doigt au moment où il se lève, la résistance au-delà d'une limite, la
 * durée du relâcher, et la décision.
 */

/** Fenêtre de mesure de la vitesse, en ms. */
const WINDOW_MS = 100;
/** Résistance de `rubberBand`. */
const STIFFNESS = 0.55;
/** Vitesse qui valide un geste court (px/ms). */
const FLICK = 0.4;

interface Sample { x: number; t: number }

/** Au-delà de ce silence avant le lever du doigt, ce n'est plus un lancer. */
const PAUSE_MS = 80;

/**
 * Vitesse du doigt en fin de geste, en px/ms, signée.
 *
 * Mesurée sur une fenêtre courte (100 ms) : la vitesse moyenne de tout le
 * geste noierait le coup final dans une approche lente.
 */
export function createVelocityTracker() {
  let samples: Sample[] = [];
  return {
    add(x: number, t: number) {
      samples.push({ x, t });
      // Un échantillon plus ancien que la fenêtre ne sert qu'à la borner.
      while (samples.length > 2 && samples[1].t <= t - WINDOW_MS) samples.shift();
    },
    /** `now` : l'instant du lever du doigt, pour reconnaître un doigt arrêté. */
    velocity(now?: number): number {
      if (samples.length < 2) return 0;
      const last = samples[samples.length - 1];
      if (now !== undefined && now - last.t > PAUSE_MS) return 0;
      const first = samples.find((s) => s.t >= last.t - WINDOW_MS) ?? samples[0];
      const dt = last.t - first.t;
      return dt > 0 ? (last.x - first.x) / dt : 0;
    },
    reset() { samples = []; },
  };
}

/**
 * Résistance au-delà d'une limite : le contenu suit le doigt de moins en
 * moins, et ne dépasse jamais `limit`. `overshoot` est la course du doigt
 * au-delà de la limite ; le résultat est le déplacement à afficher.
 */
export function rubberBand(overshoot: number, limit: number): number {
  if (!overshoot || limit <= 0) return 0;
  const o = Math.abs(overshoot);
  return Math.sign(overshoot) * ((o * limit * STIFFNESS) / (limit + STIFFNESS * o));
}

/**
 * Durée du relâcher, en ms : le temps qu'il faudrait au doigt pour finir la
 * course à la vitesse qu'il avait, borné pour rester lisible sans traîner.
 */
export function releaseDuration(remainingPx: number, velocity: number, min = 160, max = 300): number {
  const v = Math.abs(velocity);
  if (v < 0.01) return max;
  return Math.round(Math.min(max, Math.max(min, Math.abs(remainingPx) / v)));
}

export interface SwipeEnd {
  /** Déplacement du doigt depuis le début du geste, signé. */
  dx: number;
  /** Largeur de ce qui glisse. */
  width: number;
  /** Vitesse au lever du doigt, px/ms, signée. */
  velocity: number;
  /** Part de la largeur qui valide à elle seule (20 % par défaut). */
  ratio?: number;
  /** Course minimale d'un geste validé par la vitesse : pas un tremblement. */
  minTravel?: number;
}

/**
 * Le geste est-il validé ? `-1` vers la gauche, `1` vers la droite, `0` non.
 *
 * Validé par la distance, ou par un coup vif d'au moins `minTravel` px. Annulé
 * si le doigt est reparti en sens inverse avant de se lever : on a changé d'avis.
 */
export function swipeOutcome({ dx, width, velocity, ratio = 0.2, minTravel = 24 }: SwipeEnd): -1 | 0 | 1 {
  const dir = Math.sign(dx) as -1 | 0 | 1;
  if (dir === 0) return 0;
  const along = velocity * dir;
  if (along < -0.2) return 0;
  if (Math.abs(dx) > width * ratio) return dir;
  if (Math.abs(dx) >= minTravel && along >= FLICK) return dir;
  return 0;
}
