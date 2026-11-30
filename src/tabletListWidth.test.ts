import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/*
 * Tablette : à l'ouverture d'un article, la liste passe de 100 % à 38 % de la
 * largeur. Cette largeur était animée (150 ms) alors que sa borne de 380 px
 * s'applique d'un coup : la liste sautait, puis finissait une animation qui
 * n'avait plus rien à parcourir ; au retour, toutes les lignes se remettaient
 * en page à chaque image. Une largeur ne s'anime pas : elle change, c'est tout.
 */
describe('disposition tablette — largeur de la liste', () => {
  it('ne s’anime pas', () => {
    const app = fs.readFileSync(path.resolve(__dirname, 'App.tsx'), 'utf8');
    expect(app).not.toMatch(/transition:\s*['"`]width/);
  });
});
