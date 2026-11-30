import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/*
 * Un champ qui n'a que son texte d'exemple (`placeholder`) n'a pas de nom : le
 * texte disparaît dès la première lettre, et un lecteur d'écran n'annonce que
 * « champ de saisie ». Cinq champs étaient dans ce cas (recherche, nouvelle
 * catégorie ×2, nouvelle étiquette, jeton à la connexion).
 *
 * Un champ est nommé par `aria-label`, `aria-labelledby`, ou un `id` (relié à
 * un `<label htmlFor>`, vérifié par fieldLabels.test.tsx). Les cases, curseurs
 * et sélecteurs de couleur ou de fichier ont leur propre libellé ailleurs.
 */
const ROOT = path.resolve(__dirname);

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name) ? [p] : [];
  });
}

describe('champs de saisie nommés', () => {
  it('aucun champ avec un texte d’exemple pour seul nom', () => {
    const unnamed: string[] = [];
    for (const file of sources(ROOT)) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/<(input|textarea)\b[\s\S]*?\/>/g)) {
        const tag = m[0];
        if (!/\bplaceholder=/.test(tag)) continue;
        if (/\baria-label(ledby)?=|\bid=|\{\.\.\./.test(tag)) continue;
        const line = src.slice(0, m.index).split('\n').length;
        unnamed.push(`${path.relative(ROOT, file)}:${line}`);
      }
    }
    expect(unnamed).toEqual([]);
  });
});
