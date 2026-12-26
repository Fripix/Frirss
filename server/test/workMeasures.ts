import { expect } from 'vitest';

/*
 * Mesurer un travail sans horloge murale. Une borne en millisecondes échoue
 * sur une machine chargée (la CI) sans que le code ait changé. De préférence,
 * compter : appels d'une fonction coûteuse (`vi.fn`), accès au document
 * (`src/test/domWork.ts`), caractères lus (`countedText`). `expectLinearCpu`
 * ne sert que là où rien ne se compte.
 */

/** En combien de morceaux le même volume de texte est lu, pour comparer. */
const PIECES = 32;
/** Le grand morceau coûte 1× les petits s'il est linéaire, jusqu'à 32× s'il est quadratique. */
const MAX_RATIO = 8;
/** En deçà, la mesure est du bruit ; un coût quadratique, aux tailles choisies, passe bien au-delà. */
const FLOOR_MS = 10;

/** Temps de calcul de ce fil (pas l'heure) : une machine occupée ailleurs ne l'allonge pas. */
function cpuMs(run: () => void): number {
  const usage = (since?: NodeJS.CpuUsage) => (process.threadCpuUsage ? process.threadCpuUsage(since) : process.cpuUsage(since));
  const start = usage();
  run();
  const { user, system } = usage(start);
  return (user + system) / 1000;
}

/**
 * `work` coûte-t-il en proportion de la taille du texte ? Lire un texte piégé
 * de `size` caractères est comparé à en lire 32, chacun 32 fois plus petit : le
 * même volume. Linéaire, le rapport est ~1 ; quadratique, ~32.
 *
 * Pour les expressions régulières : leurs retours en arrière se font dans le
 * moteur, où aucun compteur n'entre. Le temps est celui du processeur, les deux
 * côtés gardent leur meilleure mesure de trois, et la marge est de 8.
 */
export function expectLinearCpu(work: (hostile: string) => unknown, make: (size: number) => string, size: number): void {
  const big = make(size);
  const small = make(Math.ceil(size / PIECES));
  // Des caractères à soi : une chaîne faite par `repeat` est un arbre que sa première lecture aplatit.
  for (const text of [big, small]) text.charCodeAt(text.length - 1);
  let whole = Infinity;
  let pieces = Infinity;
  for (let attempt = 0; attempt < 3; attempt++) {
    pieces = Math.min(pieces, cpuMs(() => { for (let i = 0; i < PIECES; i++) work(small); }));
    whole = Math.min(whole, cpuMs(() => { work(big); }));
    if (whole <= pieces * MAX_RATIO + FLOOR_MS) return;
  }
  expect(whole, `${size} caractères d’un coup, contre ${pieces.toFixed(1)} ms en ${PIECES} morceaux (ms de processeur)`)
    .toBeLessThanOrEqual(pieces * MAX_RATIO + FLOOR_MS);
}

/**
 * Un texte qui compte les caractères qu'on lui lit : un par indice, la distance
 * parcourue par `indexOf`, la longueur rendue par `slice`. Pour un balayage
 * écrit à la main ; une expression régulière y compte pour une lecture entière.
 */
export function countedText(text: string): { text: string; read: () => number } {
  let read = 0;
  const methods: Record<string, (...args: never[]) => unknown> = {
    charCodeAt: (i: number) => { read++; return text.charCodeAt(i); },
    charAt: (i: number) => { read++; return text.charAt(i); },
    startsWith: (needle: string, at = 0) => { read += needle.length; return text.startsWith(needle, at); },
    slice: (from?: number, to?: number) => { const out = text.slice(from, to); read += out.length; return out; },
    indexOf: (needle: string, from = 0) => {
      const at = text.indexOf(needle, from);
      read += (at === -1 ? text.length : at + needle.length) - Math.min(from, text.length);
      return at;
    },
  };
  const proxy = new Proxy(Object(text) as object, {
    get(_target, key) {
      if (key === 'length') return text.length;
      if (typeof key === 'string' && /^\d+$/.test(key)) { read++; return text[Number(key)]; }
      if (typeof key === 'string' && Object.hasOwn(methods, key)) return methods[key];
      const value = (String.prototype as unknown as Record<PropertyKey, unknown>)[key];
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => { read += text.length; return (value as (...a: unknown[]) => unknown).apply(text, args); };
    },
  });
  return { text: proxy as unknown as string, read: () => read };
}
