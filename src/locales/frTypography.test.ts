import { it, expect } from 'vitest';
import fr from './fr.json';

// Une espace ordinaire laisse « » », « : » ou « ? » passer seul à la ligne.
// Insécable (U+00A0) dans « » et avant « : », fine insécable (U+202F) avant ? ! ;
const texts: [string, string][] = [];
(function walk(o: object, at = '') {
  for (const [k, v] of Object.entries(o)) if (typeof v === 'string') texts.push([at + k, v]); else walk(v as object, `${at}${k}.`);
})(fr);

it.each([
  ['dans « »', /« |«\u202f| »|\u202f»/],
  ['avant « : »', /[ \u202f]:/],
  ['avant ? ! ;', /[ \u00a0][?!;]/],
])('espace insécable %s', (_where, wrong) => {
  expect(texts.filter(([, text]) => wrong.test(text)).map(([key]) => key)).toEqual([]);
});
