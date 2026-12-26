import { describe, it, expect } from 'vitest';
import { jsonTooDeep, MAX_JSON_DEPTH } from '../jsonDepth.js';

// Node 26 sérialise une imbrication que Node 24 refusait aussitôt : une réponse
// de 8 Mo imbriquée sur 4 millions de niveaux bloquait le serveur 4,1 s à la
// réécriture (`JSON.stringify`), contre 4 ms sous Node 24 (mesuré le
// 2026-11-24). La profondeur se mesure sur le texte, avant toute analyse.
describe('jsonTooDeep', () => {
  const nest = (n: number) => '['.repeat(n) + ']'.repeat(n);

  it('accepte une vraie réponse et refuse au-delà de la limite', () => {
    expect(jsonTooDeep('{"items":[{"a":{"b":[1,2,{"c":3}]}}]}')).toBe(false);
    expect(jsonTooDeep(nest(MAX_JSON_DEPTH))).toBe(false);
    expect(jsonTooDeep(nest(MAX_JSON_DEPTH + 1))).toBe(true);
  });

  it('ignore les crochets et accolades dans les chaînes, échappements compris', () => {
    const text = JSON.stringify({ t: '['.repeat(500) + '{'.repeat(500), q: 'a\\"[[[[\\\\', e: '\\' });
    expect(jsonTooDeep(text, 3)).toBe(false);
    expect(jsonTooDeep('{"a":"\\"","b":[[[[1]]]]}', 3)).toBe(true);
  });

  it('lit aussi un Buffer (corps reçu), multi-octets compris', () => {
    expect(jsonTooDeep(Buffer.from('{"é":"[[[[[","x":[1]}', 'utf8'), 2)).toBe(false);
    expect(jsonTooDeep(Buffer.from(nest(70), 'utf8'))).toBe(true);
  });

  it('répond vite sur 8 Mo, et s’arrête dès la limite franchie', () => {
    // Compté en caractères lus : une durée échoue sur une machine chargée.
    const proto = String.prototype as { charCodeAt: (i: number) => number };
    const { charCodeAt } = proto;
    const reads = (json: string, tooDeep: boolean) => {
      let read = 0;
      let answer: boolean;
      proto.charCodeAt = function (this: string, i: number) { read++; return charCodeAt.call(this, i); };
      try { answer = jsonTooDeep(json); } finally { proto.charCodeAt = charCodeAt; }
      expect(answer).toBe(tooDeep);
      return read;
    };
    const flat = '[' + Array(1_600_000).fill('"abc"').join(',') + ']';
    // Chaque caractère lu une fois.
    expect(reads(flat, false)).toBe(flat.length);
    expect(reads(nest(4_000_000), true)).toBe(MAX_JSON_DEPTH + 1);
  });
});
